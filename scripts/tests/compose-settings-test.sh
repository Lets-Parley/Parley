#!/usr/bin/env bash
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
manifest=$1
fixture="$repo_root/scripts/tests/fixtures/compose-overrides.env"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Only report the settings under test. Compose's full model contains the DSN.
assert_settings() {
  local env_file=$1 expected=$2 actual
  shift 2
  actual=$(POSTGRES_PASSWORD=smoke docker compose --env-file "$env_file" -f "$manifest" "$@" config --format json \
    | jq -c '.services.app.environment | {WS_MAX_PER_TOKEN, DECK_LIMIT_PER_SPACE, KUDO_LIMIT_PER_SPACE, METRICS_ENABLED}')
  if [[ "$actual" != "$expected" ]]; then
    printf '%s (%s): expected %s, got %s\n' "$manifest" "$env_file" "$expected" "$actual" >&2
    return 1
  fi
}

cat > "$work/service.env" <<'EOF'
WS_MAX_PER_TOKEN=5
DECK_LIMIT_PER_SPACE=8
KUDO_LIMIT_PER_SPACE=31
METRICS_ENABLED=false
EOF
jq -n --arg file "$work/service.env" '{services:{app:{env_file:[$file]}}}' > "$work/overlay.json"

unset WS_MAX_PER_TOKEN DECK_LIMIT_PER_SPACE KUDO_LIMIT_PER_SPACE METRICS_ENABLED
overrides='{"WS_MAX_PER_TOKEN":"4","DECK_LIMIT_PER_SPACE":"7","KUDO_LIMIT_PER_SPACE":"30","METRICS_ENABLED":"true"}'
# Unset keys leave the app defaults or a service configuration file in charge.
assert_settings /dev/null '{"WS_MAX_PER_TOKEN":null,"DECK_LIMIT_PER_SPACE":null,"KUDO_LIMIT_PER_SPACE":null,"METRICS_ENABLED":null}'
assert_settings "$fixture" "$overrides"
assert_settings /dev/null '{"WS_MAX_PER_TOKEN":"5","DECK_LIMIT_PER_SPACE":"8","KUDO_LIMIT_PER_SPACE":"31","METRICS_ENABLED":"false"}' -f "$work/overlay.json"
assert_settings "$fixture" "$overrides" -f "$work/overlay.json"

PARLEY_HOST_PORT=8181 docker compose --env-file "$fixture" -f "$manifest" config --format json |
  jq -e '(.services.db.healthcheck.test[1] | contains("-h 127.0.0.1")) and
    (.services.app.ports | length == 1 and
      (.[0] | .host_ip == "127.0.0.1" and .target == 8080 and .published == "8181"))' >/dev/null

# Every sample assignment must work through the stock project environment.
sed -nE 's/^#? *([A-Z_]+)=.*/\1/p' "$repo_root/.env.example" | sort -u > "$work/sample"
grep -oE '\$\{[A-Z_]+' "$manifest" | cut -c3- | sort -u > "$work/inputs"
diff -u "$work/inputs" "$work/sample"

for guide in deployment google-meet; do
  awk '/^```yaml$/ { copy = 1; next } copy && /^```/ { exit } copy' \
    "$repo_root/site/src/content/docs/operations/$guide.mdx" > "$work/$guide.yml"
done
BASE_URL=https://team.example.org docker compose --env-file "$fixture" -f "$manifest" \
  -f "$work/deployment.yml" -f "$work/google-meet.yml" config --format json |
  jq -e '.services.app.environment |
    .SESSION_IDLE_TTL == "24h" and .SESSION_MAX_TTL == "168h" and
    .EMBED_PROVIDERS == "meet" and .MEET_CLOUD_PROJECT_NUMBER == "123456789012"' >/dev/null
printf 'Compose settings checked for %s\n' "$manifest"
