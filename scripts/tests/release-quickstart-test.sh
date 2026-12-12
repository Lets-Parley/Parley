#!/usr/bin/env bash
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$repo_root"
# shellcheck source=scripts/lib/release-pins.sh
source scripts/lib/release-pins.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
version=$(read_version "$VERSION_FILE")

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
extract README.md '### On your own machine' > "$work/install.sh"
extract "$quickstart" '## On your own machine' > "$work/site-install.sh"
extract README.md '### Against a Postgres you already run' > "$work/template.sh"
extract "$quickstart" '### Template for your own Postgres' > "$work/site-template.sh"
extract "$quickstart" '### Try Docker run locally' > "$work/local.sh"
for snippet in "$work/"*.sh; do
  test -s "$snippet"
  sed -i "s/%VERSION%/$version/g" "$snippet"
  sh -n "$snippet"
done
cmp "$work/install.sh" "$work/site-install.sh"
cmp "$work/template.sh" "$work/site-template.sh"
grep -Fxq "  tag=v$version" "$work/install.sh"
grep -Fq "ghcr.io/lets-parley/parley:$version" "$work/local.sh"
grep -Fq "ghcr.io/lets-parley/parley:$version" "$work/template.sh"

clean_live() {
  if [[ -f "$work/parley/docker-compose.yml" && -f "$work/parley/.env" ]]; then
    docker compose --project-directory "$work/parley" down -v >/dev/null 2>&1 || true
  fi
  docker rm -fv parley-local-app parley-local-db >/dev/null 2>&1 || true
  docker network rm parley-local >/dev/null 2>&1 || true
  rm -rf "$work"
}

if [[ "${1:-}" == --live ]]; then
  # A version bump merges before its release tag exists. Smoke the same
  # snippets with the current published release when the pin is ahead of it.
  published=$(curl -fsSL https://api.github.com/repos/Lets-Parley/Parley/releases/latest \
    | jq -er '.tag_name | select(test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))')
  sed -i -e "s/^  tag=v.*$/  tag=$published/" \
    -e "s|ghcr.io/lets-parley/parley:[0-9.]*|ghcr.io/lets-parley/parley:${published#v}|" \
    "$work/install.sh" "$work/local.sh"
  export COMPOSE_PROJECT_NAME=parley-ci-quickstart
  trap 'clean_live' EXIT
  . /etc/os-release
  printf 'OS: %s. Release: %s\n' "$PRETTY_NAME" "$published"
  docker version --format 'Docker Engine: {{.Server.Version}}'
  docker compose version
  cd "$work"
  start=$SECONDS
  sh install.sh
  printf '\nClean Compose install healthy after %ss\n' "$((SECONDS - start))"
  (cd parley && docker compose config --format json | jq -er .services.app.image)
  docker compose --project-directory "$work/parley" down -v
  sh -e local.sh
  printf '\nLocal Docker run example reached readiness\n'
  exit 0
fi

image=ghcr.io/lets-parley/parley
digest=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
printf 'POSTGRES_PASSWORD=\n' > "$work/.env.example"
printf 'services:\n  app:\n    image: %s@%s\n' "$image" "$digest" > "$work/manifest.yml"
checksum=$(shasum -a 256 "$work/manifest.yml" | cut -d' ' -f1)
jq -n --arg name "parley-v$version-compose.yml" \
  --arg checksum "sha256:$checksum" --arg digest "$digest" --arg image "$image:$version" '
  {body: ("- image `" + $image + "` @ `" + $digest + "`"),
   assets: [{name: $name, digest: $checksum}]}
' > "$work/release.json"
jq '.assets = []' "$work/release.json" > "$work/missing.json"

export FIXTURES="$work" TEST_VERSION="$version" TEST_IMAGE="$image@$digest"
mkdir "$work/bin"
cat > "$work/bin/curl" <<'CURL'
#!/bin/sh
set -eu
case "$2" in
  "https://api.github.com/repos/Lets-Parley/Parley/releases/tags/v$TEST_VERSION")
    if [ "$CASE" = missing ]; then
      cp "$FIXTURES/missing.json" "$4"
    else
      cp "$FIXTURES/release.json" "$4"
    fi ;;
  "https://github.com/Lets-Parley/Parley/releases/download/v$TEST_VERSION/parley-v$TEST_VERSION-compose.yml")
    cp "$FIXTURES/manifest.yml" "$4"
    if [ "$CASE" = corrupt ]; then printf '# changed manifest\n' >> "$4"; fi ;;
  "https://raw.githubusercontent.com/Lets-Parley/Parley/v$TEST_VERSION/.env.example")
    cp "$FIXTURES/.env.example" "$4" ;;
  "http://localhost:8080/readyz") printf 'ok\n' ;;
  *) printf 'unexpected URL %s\n' "$2" >&2; exit 2 ;;
esac
CURL
cat > "$work/bin/docker" <<'DOCKER'
#!/bin/sh
set -eu
case "$*" in
  'compose config --format json')
    test -s .env
    if [ "$CASE" = mismatch ]; then
      printf '{"services":{"app":{"image":"unexpected"}}}\n'
    else
      printf '{"services":{"app":{"image":"%s"}}}\n' "$TEST_IMAGE"
    fi ;;
  'compose up -d --wait --wait-timeout 120') touch "$PWD/started" ;;
  *) printf 'unexpected Docker command %s\n' "$*" >&2; exit 2 ;;
esac
DOCKER
chmod +x "$work/bin/curl" "$work/bin/docker"
export PATH="$work/bin:$PATH"

run_install() {
  mkdir "$work/$1"
  (cd "$work/$1" && CASE=$1 sh "$work/install.sh")
}
run_install success
test -f "$work/success/parley/started"
for failure in missing corrupt mismatch; do
  if run_install "$failure" >"$work/$failure.log" 2>&1; then
    echo "quickstart accepted $failure release contents" >&2
    exit 1
  fi
  test ! -e "$work/$failure/parley/started"
done
grep -Fq 'Expected image' "$work/mismatch.log"
echo 'release quickstart checks passed'
