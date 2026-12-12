#!/usr/bin/env bash
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
manifest=$1
fixture="$repo_root/scripts/tests/fixtures/compose-overrides.env"

# Only report the settings under test. Compose's full model contains the DSN.
assert_settings() {
  local env_file=$1 expected=$2 actual
  actual=$(POSTGRES_PASSWORD=smoke docker compose --env-file "$env_file" -f "$manifest" config --format json \
    | jq -c '.services.app.environment | {WS_MAX_PER_TOKEN, DECK_LIMIT_PER_SPACE, KUDO_LIMIT_PER_SPACE, METRICS_ENABLED}')
  if [[ "$actual" != "$expected" ]]; then
    printf '%s (%s): expected %s, got %s\n' "$manifest" "$env_file" "$expected" "$actual" >&2
    return 1
  fi
}
unset WS_MAX_PER_TOKEN DECK_LIMIT_PER_SPACE KUDO_LIMIT_PER_SPACE METRICS_ENABLED
assert_settings /dev/null '{"WS_MAX_PER_TOKEN":"8","DECK_LIMIT_PER_SPACE":"20","KUDO_LIMIT_PER_SPACE":"500","METRICS_ENABLED":"false"}'
assert_settings "$fixture" '{"WS_MAX_PER_TOKEN":"4","DECK_LIMIT_PER_SPACE":"7","KUDO_LIMIT_PER_SPACE":"30","METRICS_ENABLED":"true"}'
printf 'Compose settings checked for %s\n' "$manifest"
