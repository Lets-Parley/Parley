#!/usr/bin/env bash
# Exercise the verifier with fixtures for its registry, release, and verification tools.
set -euo pipefail
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export INVENTORY_FIXTURE="$tmp"
mkdir "$tmp/bin" "$tmp/assets"
export PATH="$tmp/bin:$PATH"

notice_fixture=${1:-}
tag=v0.27.0
export FIXTURE_TAG=$tag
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
    printf '%s\n' '{"spdxVersion":"SPDX-2.3","packages":[{}]}' >"$tmp/assets/parley-$tag$suffix$source.spdx.json"
    printf '%s\n' '{"bomFormat":"CycloneDX","components":[{}]}' >"$tmp/assets/parley-$tag$suffix$source.cdx.json"
  done
  cp "$tmp/standard" "$tmp/assets/parley-$tag$suffix.sigstore.json"
done
version=$(jq -r .version "$root/plugins/retrospective/manifest.json")
cp "$root/plugins/retrospective/manifest.json" "$tmp/manifest.json"
tar -czf "$tmp/assets/retrospective-$version.parley" -C "$tmp" manifest.json
# shellcheck disable=SC2016 # backticks are literal text in the sed pattern
sed -n 's/^- public key (for `PLUGIN_TRUSTED_KEYS`): `\([^\x60]*\)`$/\1/p' "$root/SECURITY.md" >"$tmp/assets/parley-plugin-signing.pub"

cat >"$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  "api repos/Lets-Parley/Parley/releases/tags/$FIXTURE_TAG") cat "$INVENTORY_FIXTURE/release.json" ;;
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
  *'inspect --raw '*"/charts/parley:${FIXTURE_TAG#v}") cat "$INVENTORY_FIXTURE/chart.json" ;;
  *'inspect --raw '*-fips) cat "$INVENTORY_FIXTURE/fips" ;;
  *'inspect --raw '*) cat "$INVENTORY_FIXTURE/standard" ;;
  *'plugin verify -allow-unsigned '*) printf '%s\n' 'key id: (unsigned)' ;;
  *'plugin verify -key '*) printf '%s\n' 'key id: fixture' ;;
  *) exit 2 ;;
esac
STUB
cat >"$tmp/bin/helm" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
version=${FIXTURE_TAG#v}
case "$1 $2" in
  'pull oci://ghcr.io/lets-parley/charts/parley')
    cp "$INVENTORY_FIXTURE/chart.tgz" "$6/parley-$version.tgz"
    ;;
  'show chart') printf 'name: parley\nversion: %s\nappVersion: "%s"\n' "$version" "$version" ;;
  'template parley')
    image="$FIXTURE_IMAGE:$version"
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
    "sha256:$standard" "sha256:$fips" skopeo-fixture >"$tmp/report" 2>"$tmp/errors"
}
expect_failure() {
  if run || ! grep -qF "$1" "$tmp/errors" || [ -s "$tmp/report" ]; then
    cat "$tmp/errors" >&2
    echo "expected inventory failure mentioning $1" >&2
    exit 1
  fi
}

metadata
jq -e '.assets | length == 14' "$tmp/release.json" >/dev/null
run || { cat "$tmp/errors" >&2; exit 1; }
grep -qF 'Verified signed plugin' "$tmp/report"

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

mv "$tmp/assets/retrospective-$version.parley" "$tmp/assets/retrospective-$version-UNSIGNED.parley"
metadata
expect_failure 'ambiguous plugin inventory'
mv "$tmp/assets/parley-plugin-signing.pub" "$tmp/signing-key"
metadata
run || { cat "$tmp/errors" >&2; exit 1; }
grep -qF '**Unsigned plugin**' "$tmp/report"
if grep -qF 'Verified signed plugin' "$tmp/report"; then
  echo 'unsigned plugin reported as signed' >&2
  exit 1
fi
retag_assets() {
  local old_tag=$tag artifact name
  tag=$1
  export FIXTURE_TAG=$tag
  for artifact in "$tmp/assets/parley-$old_tag".* "$tmp/assets/parley-$old_tag-"*; do
    name=${artifact##*/}
    mv "$artifact" "$tmp/assets/parley-$tag${name#"parley-$old_tag"}"
  done
}

# v0.31.0 shipped the 14-asset signed inventory without a web notice archive.
retag_assets v0.31.0
mv "$tmp/assets/retrospective-$version-UNSIGNED.parley" "$tmp/assets/retrospective-$version.parley"
mv "$tmp/signing-key" "$tmp/assets/parley-plugin-signing.pub"
metadata
jq -e '.assets | length == 14' "$tmp/release.json" >/dev/null
run || { cat "$tmp/errors" >&2; exit 1; }
grep -qF 'Verified signed plugin' "$tmp/report"
for required in "$tmp/assets/"*; do
  name=${required##*/}
  mv "$required" "$tmp/missing-asset"
  metadata
  expect_failure "missing, empty, duplicate or unhashed asset: $name"
  mv "$tmp/missing-asset" "$required"
done

# The historical exemption permits absence. An attached archive still has to validate.
archive="$tmp/assets/parley-$tag-web-notices.tar.gz"
printf '%s\n' 'not a tar.gz archive' >"$archive"
metadata
expect_failure 'web notices:'
rm "$archive"

# These releases shipped a signed inventory before web notice archives.
# Their retrospective bundle is still required.
for historical in v0.32.0 v0.33.0; do
  retag_assets "$historical"
  metadata
  jq -e '.assets | length == 14' "$tmp/release.json" >/dev/null
  run || { cat "$tmp/errors" >&2; exit 1; }
  grep -qF 'Verified signed plugin' "$tmp/report"
  plugin="$tmp/assets/retrospective-$version.parley"
  mv "$plugin" "$tmp/missing-plugin"
  metadata
  expect_failure "missing, empty, duplicate or unhashed asset: ${plugin##*/}"
  mv "$tmp/missing-plugin" "$plugin"
done

# A future tag still needs a valid notice archive even with all other assets present.
retag_assets v0.34.0
archive="$tmp/assets/parley-$tag-web-notices.tar.gz"
metadata
expect_failure "missing, empty, duplicate or unhashed asset: ${archive##*/}"

notice_dir="$tmp/third-party-notices"
mkdir "$notice_dir"
cp "$root/NOTICE" "$notice_dir/NOTICE.txt"
printf '%s\n' 'JavaScript dependency fixture' >"$notice_dir/javascript-licenses.md"
printf '%s\n' 'Font license fixture' >"$notice_dir/Fixture Font.txt"
printf 'Distributed file\tFamily\tSource file\tSHA-256\tLicense file\n' >"$notice_dir/fonts.tsv"
printf 'assets/test.woff2\tFixture Font\tfiles/test.woff2\t%064d\tFixture Font.txt\n' 0 >>"$notice_dir/fonts.tsv"
if [ -n "$notice_fixture" ]; then
  cp "$notice_fixture" "$archive"
else
  tar -czf "$archive" -C "$tmp" third-party-notices
fi
metadata
run || { cat "$tmp/errors" >&2; exit 1; }
grep -Fq "${archive##*/}" "$tmp/report"

printf changed >>"$archive"
expect_failure 'FAILED'

printf '%s\n' 'not a tar.gz archive' >"$archive"
metadata
expect_failure 'web notices:'

printf '%s\n' 'mismatched source notice' >"$notice_dir/NOTICE.txt"
tar -czf "$archive" -C "$tmp" third-party-notices
metadata
expect_failure 'NOTICE.txt differs from the release source'

cp "$root/NOTICE" "$notice_dir/NOTICE.txt"
rm "$notice_dir/Fixture Font.txt"
tar -czf "$archive" -C "$tmp" third-party-notices
metadata
expect_failure 'missing license Fixture Font.txt'

echo "release inventory fixture checks passed"
