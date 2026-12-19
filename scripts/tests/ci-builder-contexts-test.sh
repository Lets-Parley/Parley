#!/usr/bin/env bash
set -euo pipefail

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/scripts" "$tmp/bin"
cp "$root/scripts/ci-builder-contexts.sh" "$tmp/scripts/"
helper="$tmp/scripts/ci-builder-contexts.sh"
cd "$tmp"
printf 'node index\n' > node.index
printf 'go index\n' > golang.index
node_digest=$(sha256sum node.index)
go_digest=$(sha256sum golang.index)
node_digest=sha256:${node_digest%% *}
go_digest=sha256:${go_digest%% *}
node="public.ecr.aws/docker/library/node:26-alpine@$node_digest"
go="public.ecr.aws/docker/library/golang:1-alpine@$go_digest"
printf 'FROM %s AS webbuild\nFROM %s AS gobuild\n' "$node" "$go" > Dockerfile
node_mapping="$node=docker-image://mirror.gcr.io/library/node@$node_digest"
go_mapping="$go=docker-image://mirror.gcr.io/library/golang@$go_digest"

cat > bin/curl <<'SH'
#!/usr/bin/env bash
set -euo pipefail
url=${*: -1}
[[ $url =~ ^https://mirror[.]gcr[.]io/v2/library/(node|golang)/manifests/sha256:[a-f0-9]{64}$ ]]
image=${BASH_REMATCH[1]}
while [[ $1 != --output ]]; do shift; done
case "$MODE:$image" in
  unavailable:*) exit 22 ;;
  node-unavailable:node) exit 22 ;;
  wrong-digest:node) printf 'wrong content\n' > "$2" ;;
  *) cp "$image.index" "$2" ;;
esac
SH
cat > bin/docker <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$@"
SH
chmod +x bin/curl bin/docker
export PATH="$tmp/bin:$PATH" MODE=available

[[ $("$helper") == "$(printf '%s\n%s' "$node_mapping" "$go_mapping")" ]]
[[ $("$helper" build --pull --target fips .) == "$(printf '%s\n' build --build-context "$node_mapping" --build-context "$go_mapping" --pull --target fips .)" ]]
MODE='node-unavailable'
[[ $("$helper") == "$go_mapping" ]]
MODE=unavailable
[[ $("$helper" build --pull .) == "$(printf '%s\n' build --pull .)" ]]

MODE='wrong-digest'
if "$helper" build . > output 2> error; then exit 1; fi
test ! -s output
grep -Fq 'mismatched manifest' error

printf 'FROM %s AS webbuild\n' "$node" > Dockerfile
if "$helper" > output 2> error; then exit 1; fi
test ! -s output
grep -Fq 'Expected pinned Public ECR' error
echo 'CI builder context checks passed'
