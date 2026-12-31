#!/usr/bin/env bash
# Exercise the verifier with fixtures for its registry, release, and verification tools.
set -euo pipefail
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export INVENTORY_FIXTURE="$tmp"
mkdir "$tmp/bin" "$tmp/assets"
export PATH="$tmp/bin:$PATH"

tag=v0.27.0
image=ghcr.io/lets-parley/parley
printf '%s\n' 'standard index' >"$tmp/standard"
printf '%s\n' 'FIPS index' >"$tmp/fips"
standard=$(sha256sum "$tmp/standard")
fips=$(sha256sum "$tmp/fips")
standard=${standard%% *}
fips=${fips%% *}
export FIXTURE_IMAGE="$image" FIXTURE_STANDARD="$standard"
cat >"$tmp/assets/parley-$tag-compose.yml" <<YAML
services:
  app:
    image: "$image@sha256:$standard"
    labels:
      image.provenance: "$image@sha256:$standard"
YAML
render_deployment() {
  cat <<YAML
apiVersion: apps/v1
kind: Deployment
metadata:
  name: parley
  annotations:
    image.provenance: "$image@sha256:$standard"
spec:
  template:
    spec:
      containers:
        - name: parley
          image: "$1"
YAML
}
render_deployment "$image@sha256:$standard" >"$tmp/assets/parley-$tag-kubernetes.yml"
printf '%s\n' 'chart package fixture' >"$tmp/chart.tgz"
archive_digest=$(sha256sum "$tmp/chart.tgz")
jq -n --arg digest "sha256:${archive_digest%% *}" \
  '{layers:[{mediaType:"application/vnd.cncf.helm.chart.content.v1.tar+gzip",digest:$digest}]}' >"$tmp/chart.json"
for suffix in '' '-fips'; do
  for source in '' '-source'; do
    printf '{"spdxVersion":"SPDX-2.3","packages":[{"name":"parley%s%s"}]}\n' "$suffix" "$source" >"$tmp/assets/parley-$tag$suffix$source.spdx.json"
    printf '%s\n' '{"bomFormat":"CycloneDX","components":[{}]}' >"$tmp/assets/parley-$tag$suffix$source.cdx.json"
  done
  cp "$tmp/standard" "$tmp/assets/parley-$tag$suffix.sigstore.json"
done
version=$(jq -r .version "$root/plugins/lean-coffee/manifest.json")
cp "$root/plugins/lean-coffee/manifest.json" "$tmp/manifest.json"
tar -czf "$tmp/assets/lean-coffee-$version.parley" -C "$tmp" manifest.json
# shellcheck disable=SC2016 # backticks are literal text in the sed pattern
sed -n 's/^- public key (for `PLUGIN_TRUSTED_KEYS`): `\([^\x60]*\)`$/\1/p' "$root/SECURITY.md" >"$tmp/assets/parley-plugin-signing.pub"

cat >"$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  'api repos/Lets-Parley/Parley/releases/tags/v0.27.0') cat "$INVENTORY_FIXTURE/release.json" ;;
  'release download')
    shift 3
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --repo) shift 2 ;;
        --dir) dest=$2; shift 2 ;;
        --pattern) cp "$INVENTORY_FIXTURE/assets/$2" "$dest/$2"; shift 2 ;;
        *) exit 2 ;;
      esac
    done
    ;;
  'attestation verify')
    hash=$(sha256sum "$3")
    jq -n --arg hash "${hash%% *}" '[{verificationResult:{statement:{subject:[{name:"ghcr.io/lets-parley/parley",digest:{sha256:$hash}}]}}}]'
    ;;
  *) exit 2 ;;
esac
STUB
cat >"$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  *'inspect --raw '*'/charts/parley:0.27.0') cat "$INVENTORY_FIXTURE/chart.json" ;;
  *'inspect --raw '*-fips) cat "$INVENTORY_FIXTURE/fips" ;;
  *'inspect --raw '*) cat "$INVENTORY_FIXTURE/standard" ;;
  *'plugin verify -allow-unsigned '*) printf 'key id: %s\n' "${FIXTURE_SIGNER:-(unsigned)}" ;;
  *'plugin verify -key '*)
    if [ "${FIXTURE_BAD_SIGNATURE:-}" = yes ]; then
      echo 'signature rejected' >&2
      exit 1
    fi
    printf '%s\n' 'key id: fixture'
    ;;
  *) exit 2 ;;
esac
STUB
cat >"$tmp/bin/helm" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  'pull oci://ghcr.io/lets-parley/charts/parley')
    cp "$INVENTORY_FIXTURE/chart.tgz" "$6/parley-0.27.0.tgz"
    ;;
  'show chart') printf 'name: parley\nversion: 0.27.0\nappVersion: "0.27.0"\n' ;;
  'template parley')
    image="$FIXTURE_IMAGE:0.27.0"
    case "${*: -1}" in
      image.tag=*) image="$FIXTURE_IMAGE:${@: -1}"; image=${image/:image.tag=/:} ;;
      image.digest=*) image="$FIXTURE_IMAGE@${@: -1}"; image=${image/@image.digest=/@} ;;
    esac
    if [ "${FIXTURE_WRONG_CHART:-}" = yes ]; then image=ghcr.io/example/wrong:1; fi
    cat <<YAML
apiVersion: apps/v1
kind: Deployment
metadata:
  name: parley
  annotations:
    image.provenance: "$FIXTURE_IMAGE@sha256:$FIXTURE_STANDARD"
spec:
  template:
    spec:
      containers:
        - name: parley
          image: "$image"
YAML
    ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$tmp/bin/"*

metadata() {
  for path in "$tmp/assets/"*; do
    hash=$(sha256sum "$path")
    size=$(wc -c <"$path")
    jq -nc --arg name "${path##*/}" --arg digest "sha256:${hash%% *}" --argjson size "$size" '{name:$name,size:$size,digest:$digest}'
  done | jq -s --arg tag "$tag" '{tag_name:$tag,draft:false,prerelease:false,published_at:"2026-12-11T23:37:40Z",assets:.}' >"$tmp/release.json"
}
run() {
  "$root/scripts/verify-release-inventory.sh" Lets-Parley/Parley "$tag" "$(git -C "$root" rev-parse HEAD)" \
    "sha256:$standard" "sha256:$fips" skopeo-fixture "$tmp/verified" >"$tmp/report" 2>"$tmp/errors"
}
expect_failure() {
  if run || ! grep -qF "$1" "$tmp/errors" || [ -s "$tmp/report" ]; then
    cat "$tmp/errors" >&2
    echo "expected inventory failure mentioning $1" >&2
    exit 1
  fi
}

for variant in "" "-fips"; do
  hash=$(cd "$tmp/assets" && sha256sum "parley-$tag$variant"{,-source}.{spdx,cdx}.json | sha256sum)
  if [ -z "$variant" ]; then
    export EXPECTED_SBOM_SHA256=${hash%% *}
  else
    export EXPECTED_FIPS_SBOM_SHA256=${hash%% *}
  fi
done
metadata
run || { cat "$tmp/errors" >&2; exit 1; }
grep -qF "Verified inventory for" "$tmp/report"
grep -qF 'Verified signed plugin' "$tmp/report"

chart_hash=$(sha256sum "$tmp/chart.json")
compose_hash=$(sha256sum "$tmp/assets/parley-$tag-compose.yml")
kube_hash=$(sha256sum "$tmp/assets/parley-$tag-kubernetes.yml")
jq -e --arg source "$(git -C "$root" rev-parse HEAD)" \
  --arg standard "sha256:$standard" --arg fips "sha256:$fips" --arg chart "sha256:${chart_hash%% *}" \
  --arg compose "sha256:${compose_hash%% *}" --arg kube "sha256:${kube_hash%% *}" '
  .schemaVersion == 1 and .version == "0.27.0" and .publishedAt == "2026-12-11T23:37:40Z" and
  .commit == $source and .images == {standard:$standard, fips:$fips} and .chartDigest == $chart and
  .manifests == {"parley-v0.27.0-compose.yml":$compose,"parley-v0.27.0-kubernetes.yml":$kube} and
  .migrationVersion >= 83 and (.operatorActions | length > 0) and
  .documentation.releaseNotes == "https://github.com/Lets-Parley/Parley/releases/tag/v0.27.0"
' "$tmp/verified/release.json" >/dev/null

plugin="lean-coffee-$version.parley"
key=parley-plugin-signing.pub
cmp "$tmp/verified/$plugin" "$tmp/assets/$plugin"
cmp "$tmp/verified/$key" "$tmp/assets/$key"
mv "$tmp/verified" "$tmp/signed"
sbom="$tmp/assets/parley-$tag.spdx.json"
cp "$sbom" "$tmp/original"
cp "$tmp/assets/parley-$tag-fips.spdx.json" "$sbom"
metadata
expect_failure "SBOM differs"
mv "$tmp/original" "$sbom"
metadata
EXPECTED_PLUGIN="$plugin" EXPECTED_PLUGIN_SHA256="$standard" expect_failure "plugin differs from the signing job"
EXPECTED_PLUGIN="lean-coffee-$version-UNSIGNED.parley" EXPECTED_PLUGIN_SHA256="$(sha256sum "$tmp/assets/$plugin" | cut -d" " -f1)" expect_failure "plugin differs from the signing job"
FIXTURE_BAD_SIGNATURE=yes expect_failure 'signature rejected'
for stale in retrospective-0.5.0.parley retrospective-0.5.0-UNSIGNED.parley lean-coffee-0.0.0.parley "lean-coffee-$version-UNSIGNED.parley"; do
  printf 'stale asset\n' >"$tmp/assets/$stale"
  metadata
  expect_failure 'ambiguous plugin inventory'
  rm "$tmp/assets/$stale"
done
mv "$tmp/assets/$key" "$tmp/key"
metadata
expect_failure 'missing, empty, duplicate or unhashed asset'
printf 'wrong key\n' >"$tmp/assets/$key"
metadata
expect_failure 'plugin key differs'
mv "$tmp/key" "$tmp/assets/$key"
mv "$tmp/assets/$plugin" "$tmp/plugin"
metadata
expect_failure 'missing, empty, duplicate or unhashed asset'
jq '.version = "9.9.9"' "$root/plugins/lean-coffee/manifest.json" >"$tmp/manifest.json"
tar -czf "$tmp/assets/$plugin" -C "$tmp" manifest.json
metadata
expect_failure 'plugin identity or version differs'
mv "$tmp/plugin" "$tmp/assets/$plugin"

compose="$tmp/assets/parley-$tag-compose.yml"
cp "$compose" "$tmp/compose"
sed -i 's@^    image:.*@    image: ghcr.io/example/wrong:1@' "$compose"
metadata
expect_failure 'Compose app image'
mv "$tmp/compose" "$compose"
deployment="$tmp/assets/parley-$tag-kubernetes.yml"
cp "$deployment" "$tmp/deployment"
render_deployment ghcr.io/example/wrong:1 >"$deployment"
metadata
expect_failure 'Parley Deployment container image'
mv "$tmp/deployment" "$deployment"
metadata
export FIXTURE_WRONG_CHART=yes
expect_failure 'Parley Deployment container image'
unset FIXTURE_WRONG_CHART
cp "$tmp/chart.tgz" "$tmp/chart-original.tgz"
printf changed >>"$tmp/chart.tgz"
expect_failure 'FAILED'
mv "$tmp/chart-original.tgz" "$tmp/chart.tgz"

test_asset="$tmp/assets/parley-$tag-fips-source.cdx.json"
mv "$test_asset" "$tmp/sbom"
metadata
expect_failure 'missing, empty, duplicate or unhashed asset'
mv "$tmp/sbom" "$test_asset"
metadata
printf changed >>"$test_asset"
expect_failure 'FAILED'
bundle="$tmp/assets/parley-$tag.sigstore.json"
mv "$bundle" "$tmp/attestation"
touch "$bundle"
metadata
expect_failure 'missing, empty, duplicate or unhashed asset'
mv "$tmp/attestation" "$bundle"
printf '%s\n' '{"bomFormat":"CycloneDX","components":[{}]}' >"$test_asset"

mv "$tmp/assets/lean-coffee-$version.parley" "$tmp/assets/lean-coffee-$version-UNSIGNED.parley"
metadata
expect_failure 'ambiguous plugin inventory'
rm "$tmp/assets/parley-plugin-signing.pub"
metadata
FIXTURE_SIGNER=fixture expect_failure 'unsigned filename'

run || { cat "$tmp/errors" >&2; exit 1; }
cmp "$tmp/verified/lean-coffee-$version-UNSIGNED.parley" "$tmp/assets/lean-coffee-$version-UNSIGNED.parley"
test ! -e "$tmp/verified/$key"
grep -qF '**Unsigned plugin**' "$tmp/report"
if grep -qF 'Verified signed plugin' "$tmp/report"; then
  echo 'unsigned plugin reported as signed' >&2
  exit 1
fi
echo "release inventory fixture checks passed"
