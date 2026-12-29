#!/usr/bin/env bash
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$repo_root"
# shellcheck source=scripts/lib/release-pins.sh
source scripts/lib/release-pins.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
version=$(read_version "$VERSION_FILE")

workflow=.github/workflows/compose-install-smoke.yml
action_refs=$(awk '$1 == "-" && $2 == "uses:" { print $3 }' "$workflow")
if [[ -z "$action_refs" ]] || grep -Evq '^[^@[:space:]]+@[0-9a-f]{40}$' <<< "$action_refs"; then
  echo "$workflow: pin every action to a full 40-character commit SHA" >&2
  exit 1
fi
approved_checkout=$(awk '$1 == "-" && $2 == "uses:" && $3 ~ /^actions[/]checkout@/ { print $3; exit }' .github/workflows/ci.yml)
if ! grep -Fxq "$approved_checkout" <<< "$action_refs"; then
  echo "$workflow: use the checkout pin from ci.yml" >&2
  exit 1
fi
entrypoint=$(awk '$1 == "run:" && $NF == "--live" { print $2 }' "$workflow")
if [[ "$entrypoint" != scripts/tests/release-quickstart-test.sh || ! -x "$entrypoint" ]]; then
  echo "$workflow: the live smoke must call the executable quickstart test" >&2
  exit 1
fi

extract() {
  local path=$1 heading=$2
  awk -v heading="$heading" '
    $0 == heading { section = 1; next }
    section && /^##/ { exit }
    section && /^```sh$/ { snippet = 1; next }
    snippet && /^```$/ { exit }
    snippet { print }
  ' "$path"
}

quickstart=site/src/content/docs/quickstart.mdx
extract README.md '### The short way' > "$work/short.sh"
extract "$quickstart" '## The short way' > "$work/site-short.sh"
extract README.md '### On your own machine' > "$work/install.sh"
extract "$quickstart" '## On your own machine' > "$work/site-install.sh"
extract README.md '### Against a Postgres you already run' > "$work/template.sh"
extract "$quickstart" '### Template for your own Postgres' > "$work/site-template.sh"
extract "$quickstart" '### Try Docker run locally' > "$work/local.sh"
extract site/src/content/docs/operations/upgrading.mdx '### Upgrade a tagged Compose install' > "$work/upgrade.sh"
for snippet in "$work/"*.sh; do
  test -s "$snippet"
  sed -i "s/%VERSION%/$version/g" "$snippet"
  sh -n "$snippet"
done
cmp "$work/short.sh" "$work/site-short.sh"
cmp "$work/install.sh" "$work/site-install.sh"
cmp "$work/template.sh" "$work/site-template.sh"
grep -Fq "/releases/download/v$version/parley-v$version-compose.yml" "$work/short.sh"
grep -Fxq "  tag=v$version" "$work/install.sh"
grep -Fq "ghcr.io/lets-parley/parley:$version" "$work/local.sh"
grep -Fq "ghcr.io/lets-parley/parley:$version" "$work/template.sh"

clean_live() {
  if [[ -f "$work/parley/docker-compose.yml" && -f "$work/parley/.env" ]]; then
    docker compose -p "$live_project" --project-directory "$work/parley" down -v >/dev/null 2>&1 || true
  fi
  docker rm -fv "$live_project-app" "$live_project-db" >/dev/null 2>&1 || true
  docker network rm "$live_project" >/dev/null 2>&1 || true
  rm -rf "$work"
}

if [[ "${1:-}" == --live ]]; then
  # Only the dedicated, manually dispatched smoke reaches the public release.
  published=${PARLEY_SMOKE_TAG:-v$version}
  if [[ ! "$published" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "expected a published semantic-version tag, got $published" >&2
    exit 1
  fi
  sed -i -e "s/^  tag=v.*$/  tag=$published/" \
    -e "s|ghcr.io/lets-parley/parley:[0-9.]*|ghcr.io/lets-parley/parley:${published#v}|" \
    -e "s|/v[0-9.]*/parley-v[0-9.]*-compose.yml|/$published/parley-$published-compose.yml|" \
    "$work/install.sh" "$work/local.sh" "$work/short.sh"
  live_project="parley-ci-quickstart-$(openssl rand -hex 6)"
  sed -i "s/parley-local/$live_project/g" "$work/local.sh"
  sed -i -e "s/parley_parley-data/${live_project}_parley-data/g" \
    -e "s/docker compose /docker compose -p $live_project /g" "$work/install.sh" "$work/short.sh"
  unset COMPOSE_PROJECT_NAME PARLEY_PREPARE_ONLY
  trap 'clean_live' EXIT
  . /etc/os-release
  printf 'OS: %s. Release: %s\n' "$PRETTY_NAME" "$published"
  docker version --format 'Docker Engine: {{.Server.Version}}'
  docker compose version
  cd "$work"
  start=$SECONDS
  sh install.sh
  printf '\nClean Compose install healthy after %ss\n' "$((SECONDS - start))"
  (cd ./parley && docker compose -p "$live_project" config --format json | jq -er .services.app.image)
  docker compose -p "$live_project" --project-directory "$work/parley" down -v
  rm -rf parley
  sh -e short.sh
  curl -fsS http://localhost:8080/readyz
  printf '\nShort install reached readiness\n'
  docker compose -p "$live_project" --project-directory "$work/parley" down -v
  sh -e local.sh
  printf '\nLocal Docker run example reached readiness\n'
  exit 0
fi

unset POSTGRES_PASSWORD BASE_URL PARLEY_HOST_PORT COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE PARLEY_PREPARE_ONLY
image=ghcr.io/lets-parley/parley
digest=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
old_digest=sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210
printf 'POSTGRES_PASSWORD=\n' > "$work/.env.example"
cat > "$work/manifest.yml" <<EOF
services:
  app:
    image: $image@$digest
    environment:
      BASE_URL: \${BASE_URL:-http://localhost:8080}
  db:
    image: postgres:16-alpine
    volumes:
      - parley-data:/var/lib/postgresql/data
volumes:
  parley-data:
EOF
checksum=$(shasum -a 256 "$work/manifest.yml" | cut -d' ' -f1)
jq -n --arg name "parley-v$version-compose.yml" \
  --arg checksum "sha256:$checksum" --arg digest "$digest" --arg image "$image:$version" '
  {body: ("- image `" + $image + "` @ `" + $digest + "`"),
   assets: [{name: $name, digest: $checksum}]}
' > "$work/release.json"
jq '.assets = []' "$work/release.json" > "$work/in-progress.json"
jq '.body = "Incomplete image receipt"' "$work/release.json" > "$work/corrupt-receipt.json"
jq --arg old "$old_digest" '.body |= sub("sha256:[0-9a-f]{64}"; $old)' \
  "$work/release.json" > "$work/mismatch.json"

export FIXTURES="$work" TEST_VERSION="$version"
REAL_DOCKER=$(command -v docker)
export REAL_DOCKER
mkdir "$work/bin"
cat > "$work/bin/curl" <<'CURL'
#!/bin/sh
set -eu
if [ "$2" = 'http://localhost:8080/readyz' ]; then
  printf 'ok\n'
  exit 0
fi
if [ "$1 $2" = '-fsSLo docker-compose.yml' ]; then
  test "$3" = "https://github.com/Lets-Parley/Parley/releases/download/v$TEST_VERSION/parley-v$TEST_VERSION-compose.yml"
  if [ "$CASE" = transient ]; then exit 22; fi
  cp "$FIXTURES/manifest.yml" "$2"
  exit 0
fi
# The fake transport checks that a transient failure reaches bounded retries.
test "$2 $3" = '--retry 3'
test "$4 $5 $6 $7" = '--connect-timeout 10 --max-time 60'
case "$8" in
  "https://api.github.com/repos/Lets-Parley/Parley/releases/tags/v$TEST_VERSION")
    case "$CASE" in
      in-progress|corrupt-receipt|mismatch) cp "$FIXTURES/$CASE.json" "${10}" ;;
      *) cp "$FIXTURES/release.json" "${10}" ;;
    esac ;;
  "https://github.com/Lets-Parley/Parley/releases/download/v$TEST_VERSION/parley-v$TEST_VERSION-compose.yml")
    if [ "$CASE" = transient ]; then
      echo 'simulated HTTP 503 after retries' >&2
      exit 22
    fi
    cp "$FIXTURES/manifest.yml" "${10}"
    if [ "$CASE" = corrupt ]; then printf '# changed manifest\n' >> "${10}"; fi ;;
  "https://raw.githubusercontent.com/Lets-Parley/Parley/v$TEST_VERSION/.env.example")
    cp "$FIXTURES/.env.example" "${10}" ;;
  *) printf 'unexpected URL %s\n' "$8" >&2; exit 2 ;;
esac
CURL
cat > "$work/bin/docker" <<'DOCKER'
#!/bin/sh
set -eu
case "$*" in
  'compose -f docker-compose.yml '*'ps -q db') echo database-id ;;
  'inspect --format '*' database-id') echo existing-parley_parley-data ;;
  'compose up -d --wait --wait-timeout 120'|'compose -f docker-compose.yml '*'up -d --wait --wait-timeout 120') touch "$PWD/started" ;;
  'volume ls -q')
    case "$CASE" in
      no-daemon) exit 1 ;;
      existing-volume) printf 'other\nparley_parley-data\n' ;;
    esac ;;
  'compose config --format json'|'compose --project-directory '*)
    exec "$REAL_DOCKER" "$@" ;;
  *) printf 'unexpected Docker command %s\n' "$*" >&2; exit 2 ;;
esac
DOCKER
chmod +x "$work/bin/curl" "$work/bin/docker"
export PATH="$work/bin:$PATH"

run_install() {
  mkdir -p "$work/$1"
  (cd "$work/$1" && CASE="${2:-$1}" sh "$work/install.sh")
}
mkdir -p "$work/other/parley"
echo keep > "$work/other/parley/.env"
CDPATH="$work/other" run_install success
grep -qx keep "$work/other/parley/.env"
test -f "$work/success/parley/started"
for failure in in-progress transient corrupt corrupt-receipt mismatch; do
  if run_install "$failure" >"$work/$failure.log" 2>&1; then
    echo "quickstart accepted $failure release contents" >&2
    exit 1
  fi
  test ! -e "$work/$failure/parley"
done
grep -Fq 'Missing verified asset' "$work/in-progress.log"
grep -Fq 'simulated HTTP 503 after retries' "$work/transient.log"
grep -Fq 'Missing published image digest' "$work/corrupt-receipt.log"
grep -Fq 'Expected image' "$work/mismatch.log"
run_install transient success
test -f "$work/transient/parley/started"

run_short() {
  (cd "$work/short" && CASE="$1" sh "$work/short.sh")
}
mkdir "$work/short"
for failure in existing-volume no-daemon; do
  if run_install "verified-$failure" "$failure" >"$work/verified-$failure.log" 2>&1; then
    echo "verified install carried on with $failure" >&2
    exit 1
  fi
  test ! -e "$work/verified-$failure/parley"
done
for var in POSTGRES_PASSWORD BASE_URL PARLEY_HOST_PORT COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE; do
  (
    export "$var=other"
    if run_short success 2>"$work/short-$var.log" || run_install "conflict-$var" success 2>"$work/conflict-$var.log"; then
      echo "installer ignored inherited $var" >&2
      exit 1
    fi
    test ! -e "$work/short/parley"
    test ! -e "$work/conflict-$var/parley"
    grep -q "$var" "$work/short-$var.log"
    grep -q "$var" "$work/conflict-$var.log"
  )
done
# An existing database keeps its old password, so a new one would lock Parley out.
for failure in no-daemon existing-volume; do
  if run_short "$failure" 2>"$work/$failure.log"; then
    echo "short install carried on with $failure" >&2
    exit 1
  fi
  test ! -e "$work/short/parley"
done
grep -Fq 'already has a database' "$work/existing-volume.log"
# Without a generated password there is nothing to start.
printf '#!/bin/sh\nexit 1\n' > "$work/bin/openssl"
chmod +x "$work/bin/openssl"
if run_short success; then
  echo 'short install carried on without a password' >&2
  exit 1
fi
test ! -e "$work/short/parley/.env"
rm "$work/bin/openssl"
rm -r "$work/short/parley"
if run_short transient; then
  echo 'short install carried on after a failed download' >&2
  exit 1
fi
test ! -e "$work/short/parley/started"
rm -r "$work/short/parley"
CDPATH="$work/other" run_short success
grep -qx keep "$work/other/parley/.env"
test -f "$work/short/parley/started"
grep -Exq 'POSTGRES_PASSWORD=[0-9a-f]{48}' "$work/short/parley/.env"
test "$(stat -c %a "$work/short/parley/.env")" = 600
# Pasted again into the same shell, it must stop at the existing folder. A
# nested second install would reuse the volume with a new database password.
if cat "$work/short.sh" "$work/short.sh" | (cd "$work/short" && CASE=success sh) 2>/dev/null; then
  echo 'short install ran again over an existing folder' >&2
  exit 1
fi
rm -r "$work/short/parley"
cat "$work/short.sh" "$work/short.sh" | (cd "$work/short" && CASE=success sh) 2>/dev/null || true
test -f "$work/short/parley/started"
test ! -e "$work/short/parley/parley"
test "$(ls -A "$work/short")" = parley

PARLEY_PREPARE_ONLY=1 run_install staged no-daemon
verified="$work/staged/parley/docker-compose.yml"
test ! -e "$work/staged/parley/started"
mkdir "$work/deployed"
sed "s/$digest/$old_digest/" "$verified" > "$work/deployed/docker-compose.yml"
printf 'COMPOSE_PROJECT_NAME=existing-parley\nBASE_URL=https://parley.example.com\n' > "$work/deployed/.env"
cp "$work/deployed/.env" "$work/original.env"
sed "s|/absolute/path/to/staging/parley/docker-compose.yml|$verified|" "$work/upgrade.sh" > "$work/upgrade-staged.sh"
(
  cd "$work/deployed"
  docker compose config --format json | jq -e --arg image "$image@$old_digest" '
    .services.app.image == $image
  ' >/dev/null
  sh "$work/upgrade-staged.sh"
  cmp .env "$work/original.env"
  test -f started
  docker compose config --format json | jq -e --arg image "$image@$digest" '
    .services.app.image == $image and
    .services.app.environment.BASE_URL == "https://parley.example.com" and
    .volumes["parley-data"].name == "existing-parley_parley-data" and
    any(.services.db.volumes[]; .source == "parley-data" and .target == "/var/lib/postgresql/data")
  ' >/dev/null
)

# A local overlay must survive upgrades, but cannot replace the verified image.
(
  cd "$work/deployed"
  cp "$work/upgrade-staged.sh" upgrade.sh
  sed "s/$digest/$old_digest/" "$verified" > docker-compose.yml
  printf 'services:\n  app:\n    image: example.invalid/other:1\n' > docker-compose.override.yml
  rm started
  if sh upgrade.sh || test -e started; then
    echo "upgrade accepted an image override" >&2
    exit 1
  fi
  grep -q "$old_digest" docker-compose.yml
  printf 'volumes:\n  parley-data:\n    name: unrelated\n' > docker-compose.override.yml
  if sh upgrade.sh || test -e started; then
    echo "upgrade accepted a different database volume" >&2
    exit 1
  fi
  grep -q "$old_digest" docker-compose.yml
  printf 'services:\n  app:\n    environment:\n      SESSION_IDLE_TTL: 24h\n' > docker-compose.override.yml
  sh upgrade.sh
  test -f started
  docker compose config --format json | jq -e --arg image "$image@$digest" '
    .services.app.image == $image and .services.app.environment.SESSION_IDLE_TTL == "24h"
  ' >/dev/null
)
echo 'release quickstart and upgrade checks passed'
