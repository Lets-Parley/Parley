#!/usr/bin/env bash
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$repo_root"
work=$(mktemp -d)
fixture="$repo_root/scripts/tests/fixtures/compose-overrides.env"
origin=http://localhost:8080
base=http://127.0.0.1:8080
compose=(docker compose -p parley-ci-settings -f docker-compose.yml -f docker-compose.ci.yml)
export POSTGRES_PASSWORD=smoke
unset WS_MAX_PER_TOKEN DECK_LIMIT_PER_SPACE KUDO_LIMIT_PER_SPACE METRICS_ENABLED
trap '"${compose[@]}" --env-file /dev/null down -v >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

"${compose[@]}" --env-file /dev/null up -d --wait --wait-timeout 120
curl -fsS --max-time 10 "$base/readyz"
# The SPA fallback can return 200 HTML when the Prometheus route is absent.
curl -fsS --max-time 10 -D "$work/metrics-headers" -o "$work/metrics" "$base/metrics"
if grep -Eiq '^content-type: (text/plain|application/openmetrics-text)' "$work/metrics-headers" \
    || grep -q '^# HELP parley_' "$work/metrics"; then
  echo 'metrics were served without opting in' >&2
  exit 1
fi

"${compose[@]}" --env-file "$fixture" up -d --wait --wait-timeout 120
curl -fsS --max-time 10 -o "$work/metrics" "$base/metrics"
grep -q '^# HELP parley_listener_reconnects_total ' "$work/metrics"

post_json() {
  curl -sS --max-time 10 -o "$work/response" -w '%{http_code}' \
    -b "$work/cookies" -c "$work/cookies" -H "Origin: $origin" \
    -H 'Content-Type: application/json' --data "$2" "$base$1"
}
touch "$work/cookies"
status=$(post_json /api/me '{"name":"Smoke Owner"}')
case "$status" in
  200|201) ;;
  *) echo "creating smoke identity returned HTTP $status" >&2; exit 1 ;;
esac
test "$(post_json /api/spaces '{"name":"Compose Smoke"}')" = 201
slug=$(jq -er .slug "$work/response")
route="/api/orgs/default/spaces/$slug/decks"
for number in {1..7}; do
  deck=$(jq -nc --arg name "Smoke deck $number" '{name:$name,cards:["1","2"]}')
  test "$(post_json "$route" "$deck")" = 201
done
test "$(post_json "$route" '{"name":"Over the cap","cards":["1","2"]}')" = 409
jq -e '.error == "deck limit reached for this space"' "$work/response" >/dev/null
echo 'metrics opt-in and the seven-deck ceiling verified'

assert_invalid() {
  local setting=$1 value=$2 diagnostic=$3 status=0
  timeout 30s env "$setting=$value" "${compose[@]}" --env-file "$fixture" run --rm --no-deps app \
    >"$work/invalid-log" 2>&1 || status=$?
  if [[ "$status" != 1 ]] || ! grep -Fq "$setting" "$work/invalid-log" \
      || ! grep -Fq "$diagnostic" "$work/invalid-log"; then
    printf 'expected Parley to refuse invalid %s with %s (exit %s)\n' "$setting" "$diagnostic" "$status" >&2
    return 1
  fi
}
assert_invalid WS_MAX_PER_TOKEN 0 'not a positive integer'
assert_invalid DECK_LIMIT_PER_SPACE 0 'not a positive integer'
assert_invalid KUDO_LIMIT_PER_SPACE 0 'not a positive integer'
assert_invalid METRICS_ENABLED invalid 'not a boolean'
echo 'invalid Compose settings refused at startup'
