#!/usr/bin/env bash
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
helper=${1:-$repo_root/scripts/ci-postgres.sh}
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export CI_POSTGRES_IMAGE RUNNER_TEMP="$tmp" DOCKER_LOG="$tmp/docker.log" CASE
CI_POSTGRES_IMAGE=$(awk '$1 == "CI_POSTGRES_IMAGE:" {print $2}' "$repo_root/.github/workflows/ci.yml")
mirror=mirror.gcr.io/library/postgres@${CI_POSTGRES_IMAGE#*@}

cat > "$tmp/timeout" <<'SHELL'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == --kill-after=10s && $2 == 90s && $3 == docker && $4 == pull ]]
shift 2
exec "$@"
SHELL
cat > "$tmp/docker" <<'SHELL'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$DOCKER_LOG"
case $1 in
  pull)
    grep -Fxq '{"auths":{"public.ecr.aws":{},"mirror.gcr.io":{}}}' "$DOCKER_CONFIG/config.json"
    case $CASE in
      fallback) [[ $2 != "$CI_POSTGRES_IMAGE" ]] || exit 124 ;;
      unavailable) exit 1 ;;
    esac
    ;;
  image)
    if [[ $CASE == mismatch ]]; then
      printf '%s@sha256:%064d\n' "${5%@*}" 0
    else
      printf '%s\n' "$5"
    fi
    ;;
  run)
    [[ $2 == --pull=never && $3 == --detach && $4 == --cidfile ]]
    printf 'test-container\n' > "$5"
    printf 'test-container\n'
    ;;
  inspect)
    if [[ $CASE == unhealthy ]]; then printf 'unhealthy\n'; else printf 'healthy\n'; fi
    ;;
  logs|rm) ;;
  *) exit 2 ;;
esac
SHELL
chmod +x "$tmp/timeout" "$tmp/docker"
export PATH="$tmp:$PATH"

CASE=primary
[[ $("$helper" pull) == "$CI_POSTGRES_IMAGE" ]]
[[ $(grep -c '^pull ' "$DOCKER_LOG") == 1 ]]

CASE=fallback
: > "$DOCKER_LOG"
[[ $("$helper" pull) == "$mirror" ]]
[[ $(grep '^pull ' "$DOCKER_LOG") == "$(printf 'pull %s\npull %s' "$CI_POSTGRES_IMAGE" "$mirror")" ]]

CASE=unavailable
: > "$DOCKER_LOG"
if "$helper" pull >"$tmp/output" 2>"$tmp/error"; then exit 1; fi
[[ $(grep -c '^pull ' "$DOCKER_LOG") == 2 && ! -s "$tmp/output" ]]
grep -q 'Both PostgreSQL registries failed' "$tmp/error"

CASE=mismatch
: > "$DOCKER_LOG"
if "$helper" pull >"$tmp/output" 2>"$tmp/error"; then exit 1; fi
[[ $(grep -c '^pull ' "$DOCKER_LOG") == 1 && ! -s "$tmp/output" ]]
grep -q 'did not record the requested digest' "$tmp/error"

CASE=primary
"$helper" start
grep -Fxq "run --pull=never --detach --cidfile $tmp/parley-ci-postgres.cid --publish 5432:5432 --env POSTGRES_USER=test --env POSTGRES_PASSWORD=test --env POSTGRES_DB=test --health-cmd pg_isready -U test --health-interval 5s --health-timeout 3s --health-retries 10 $CI_POSTGRES_IMAGE" "$DOCKER_LOG"
"$helper" stop
grep -Fxq 'rm --force --volumes test-container' "$DOCKER_LOG"
[[ ! -e "$tmp/parley-ci-postgres.cid" ]]

CASE=unhealthy
if "$helper" start 2>"$tmp/error"; then exit 1; fi
grep -q 'CI PostgreSQL did not become healthy' "$tmp/error"
"$helper" stop
"$helper" stop
[[ ! -e "$tmp/parley-ci-postgres.cid" ]]

echo 'CI PostgreSQL registry and service checks passed'
