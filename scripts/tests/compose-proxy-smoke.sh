#!/usr/bin/env bash
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$repo_root"
work=$(mktemp -d)
project=parley-ci-proxy
compose=(docker compose -p "$project" -f docker-compose.yml -f docker-compose.ci.yml)
export POSTGRES_PASSWORD=smoke
unset BASE_URL TRUST_PROXY_HEADERS TRUSTED_PROXY_CIDRS
proxy_pid=
cleanup() {
  if [[ -n "$proxy_pid" ]]; then
    kill "$proxy_pid" 2>/dev/null || true
    wait "$proxy_pid" 2>/dev/null || true
  fi
  "${compose[@]}" --env-file /dev/null down -v >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

# Keep the operator's published bind while checking direct access with trust off.
"${compose[@]}" --env-file /dev/null up -d --wait --wait-timeout 120
curl -fsS --max-time 10 http://127.0.0.1:8080/readyz
curl -fsS --max-time 10 -D "$work/direct-headers" -o /dev/null \
  -H 'X-Request-Id: compose-proxy-smoke' http://127.0.0.1:8080/readyz
if grep -Eiq '^x-request-id: compose-proxy-smoke[[:space:]]*$' "$work/direct-headers"; then
  echo 'direct deployment accepted a caller-supplied request ID' >&2
  exit 1
fi

# Exercise the canonical guide's env block with the runner's real bridge peer.
awk '
  /^## Configure Parley for the proxy$/ { in_section = 1; next }
  in_section && /^## / { exit }
  in_section && /^```env$/ { in_example = 1; next }
  in_example && /^```$/ { exit }
  in_example { print }
' site/src/content/docs/operations/reverse-proxy.mdx > "$work/example.env"
grep -q '^BASE_URL=https://parley.example.com$' "$work/example.env"
grep -q '^TRUST_PROXY_HEADERS=true$' "$work/example.env"
grep -q '^TRUSTED_PROXY_CIDRS=172.18.0.1/32$' "$work/example.env"

sed '/^TRUSTED_PROXY_CIDRS=/d' "$work/example.env" > "$work/missing.env"
status=0
timeout 30s "${compose[@]}" --env-file "$work/missing.env" run --rm --no-deps app \
  >"$work/invalid-log" 2>&1 || status=$?
if [[ "$status" != 1 ]] || ! grep -Fq 'TRUSTED_PROXY_CIDRS is not set' "$work/invalid-log"; then
  echo "Parley did not report the missing trusted proxy CIDRs (exit $status)" >&2
  exit 1
fi

gateway=$(docker network inspect "${project}_default" \
  | jq -er '.[0].IPAM.Config | map(.Gateway | select(test("^[0-9.]+$"))) | first')
sed -e 's,^BASE_URL=.*,BASE_URL=https://parley.example.com:8443,' \
    -e "s,^TRUSTED_PROXY_CIDRS=.*,TRUSTED_PROXY_CIDRS=$gateway/32," \
    "$work/example.env" > "$work/proxy.env"
"${compose[@]}" --env-file "$work/proxy.env" up -d --wait --wait-timeout 120

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=parley.example.com \
  -addext 'subjectAltName=DNS:parley.example.com' \
  -keyout "$work/key.pem" -out "$work/cert.pem" >/dev/null 2>&1
python3 - "$work" <<'PY' &
import http.client
import http.server
import ssl
import sys

class Proxy(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        upstream = http.client.HTTPConnection("127.0.0.1", 8080, timeout=5)
        try:
            headers = {
                "Host": self.headers["Host"],
                "X-Forwarded-For": self.client_address[0],
                "X-Forwarded-Proto": "https",
                "X-Request-Id": self.headers.get("X-Request-Id", ""),
            }
            upstream.request("GET", self.path, headers=headers)
            response = upstream.getresponse()
            body = response.read()
            self.send_response(response.status)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Request-Id", response.headers.get("X-Request-Id", ""))
            self.end_headers()
            self.wfile.write(body)
        finally:
            upstream.close()

context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(sys.argv[1] + "/cert.pem", sys.argv[1] + "/key.pem")
with http.server.HTTPServer(("127.0.0.1", 8443), Proxy) as server:
    server.socket = context.wrap_socket(server.socket, server_side=True)
    server.serve_forever()
PY
proxy_pid=$!
proxy_curl=(curl -fsS --noproxy '*' --max-time 10 --cacert "$work/cert.pem" \
  --resolve 'parley.example.com:8443:127.0.0.1')
"${proxy_curl[@]}" --retry 5 --retry-connrefused \
  -D "$work/proxy-headers" -H 'X-Request-Id: compose-proxy-smoke' \
  https://parley.example.com:8443/readyz
grep -Eiq '^x-request-id: compose-proxy-smoke[[:space:]]*$' "$work/proxy-headers"
"${proxy_curl[@]}" -o "$work/proxy-page" https://parley.example.com:8443/
grep -Fq '<link rel="canonical" href="https://parley.example.com:8443/"' "$work/proxy-page"
echo 'documented proxy settings verified through HTTPS'
