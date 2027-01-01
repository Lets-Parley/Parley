#!/usr/bin/env bash
# Run from the independently reviewed release checkout. Writes a report to stdout.
set -euo pipefail

fail() { printf '%s\n' "release inventory: $*" >&2; exit 1; }

[ "$#" -eq 6 ] || [ "$#" -eq 7 ] || fail "usage: $0 OWNER/REPO TAG SOURCE_COMMIT IMAGE_DIGEST FIPS_DIGEST SKOPEO_IMAGE [NEW_PLUGIN_DIR]"
repo=$1
tag=$2
commit=$3
digest=$4
fips_digest=$5
skopeo=$6
semver='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
[[ "$tag" =~ ^v$semver$ ]] || fail "invalid version tag"
[[ "$repo" =~ ^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$ ]] || fail "invalid repository"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "invalid commit"
for expected in "$digest" "$fips_digest"; do
  [[ "$expected" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "invalid image digest"
done

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
[ "$(git -C "$root" rev-parse HEAD)" = "$commit" ] || fail "checkout must match the verified tag commit"
version=${tag#v}
image="ghcr.io/${repo,,}"
chart="oci://ghcr.io/${repo%%/*}/charts/parley"
chart=${chart,,}
manifest="$root/plugins/lean-coffee/manifest.json"
plugin_name=$(jq -er .name "$manifest")
[ "$plugin_name" = lean-coffee ] || fail "invalid plugin name"
plugin_version=$(jq -er .version "$manifest")
[[ "$plugin_version" =~ ^$semver$ ]] || fail "invalid plugin version"
plugin="$plugin_name-$plugin_version.parley"
unsigned="$plugin_name-$plugin_version-UNSIGNED.parley"
key="parley-plugin-signing.pub"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
metadata="$tmp/release.json"
gh api "repos/$repo/releases/tags/$tag" >"$metadata"
jq -e --arg tag "$tag" '(.tag_name == $tag) and (.draft == false) and (.prerelease == false) and (.published_at != null)' "$metadata" >/dev/null ||
  fail "expected published stable release $tag"

assets=("parley-$tag-compose.yml" "parley-$tag-kubernetes.yml")
for suffix in '' '-fips'; do
  for source in '' '-source'; do
    assets+=("parley-$tag$suffix$source.spdx.json" "parley-$tag$suffix$source.cdx.json")
  done
  assets+=("parley-$tag$suffix.sigstore.json")
done

signing=signed
if jq -e --arg name "$unsigned" 'any(.assets[]; .name == $name)' "$metadata" >/dev/null; then
  signing=unsigned
  plugin=$unsigned
  assets+=("$unsigned")
else
  assets+=("$plugin" "$key")
fi

download=(gh release download "$tag" --repo "$repo" --dir "$tmp/assets")
mkdir "$tmp/assets"
chmod 755 "$tmp/assets"
for asset in "${assets[@]}"; do
  download+=(--pattern "$asset")
  jq -er --arg name "$asset" '
    [.assets[] | select(.name == $name)] |
    if length == 1 and .[0].size > 0 and (.[0].digest | type == "string") and
        (.[0].digest | test("^sha256:[0-9a-f]{64}$")) then
      .[0] | "\(.digest[7:])  \(.name)"
    else error("missing, empty, duplicate or unhashed asset: " + $name) end
  ' "$metadata" >>"$tmp/checksums"
done
# Reject an alternative or stale plugin attachment alongside the expected one.
jq -e --arg name "$plugin" --arg signing "$signing" --arg key "$key" '
  ([.assets[] | select(.name | endswith(".parley")) | .name] == [$name]) and
  ([.assets[] | select(.name == $key)] | length == (if $signing == "signed" then 1 else 0 end))
' "$metadata" >/dev/null || fail "ambiguous plugin inventory"

"${download[@]}" >&2
(cd "$tmp/assets" && sha256sum --strict -c "$tmp/checksums") >&2
if [[ -n ${EXPECTED_SBOM_SHA256:-} || -n ${EXPECTED_FIPS_SBOM_SHA256:-} ]]; then
  for suffix in '' '-fips'; do
    expected=${EXPECTED_SBOM_SHA256:-}
    if [[ -n "$suffix" ]]; then expected=${EXPECTED_FIPS_SBOM_SHA256:-}; fi
    hash=$(cd "$tmp/assets" && sha256sum "parley-$tag$suffix"{,-source}.{spdx,cdx}.json | sha256sum)
    [[ "${hash%% *}" == "$expected" ]] || fail "parley-$tag$suffix SBOM differs from the producing job"
  done
fi
if [[ -n ${EXPECTED_PLUGIN:-} || -n ${EXPECTED_PLUGIN_SHA256:-} ]]; then
  archive_hash=$(sha256sum "$tmp/assets/$plugin")
  [[ "$plugin" == "${EXPECTED_PLUGIN:-}" && "${archive_hash%% *}" == "${EXPECTED_PLUGIN_SHA256:-}" ]] ||
    fail "plugin differs from the signing job"
fi
for asset in "${assets[@]}"; do
  size=$(wc -c <"$tmp/assets/$asset")
  jq -e --arg name "$asset" --argjson size "$size" 'any(.assets[]; .name == $name and .size == $size)' "$metadata" >/dev/null ||
    fail "incorrect byte size for $asset"
  case "$asset" in
    *.spdx.json) jq -e '.spdxVersion and (.packages | type == "array" and length > 0)' "$tmp/assets/$asset" >/dev/null ;;
    *.cdx.json) jq -e '.bomFormat == "CycloneDX" and (.components | type == "array" and length > 0)' "$tmp/assets/$asset" >/dev/null ;;
  esac
done

manifest_check="$root/scripts/verify-release-manifests.py"
python3 "$manifest_check" compose "$tmp/assets/parley-$tag-compose.yml" "$image@$digest"
python3 "$manifest_check" deployment "$tmp/assets/parley-$tag-kubernetes.yml" "$image@$digest"

verify_image() {
  local image_tag=$1 expected=$2 bundle=$3
  docker run --rm "$skopeo" inspect --raw "docker://$image:$image_tag" >"$tmp/manifest.json"
  printf '%s  %s\n' "${expected#sha256:}" "$tmp/manifest.json" | sha256sum --strict -c >&2
  gh attestation verify "$tmp/manifest.json" --bundle "$tmp/assets/$bundle" \
    --repo "$repo" --signer-workflow "$repo/.github/workflows/release.yml" \
    --source-ref "refs/tags/$tag" --source-digest "$commit" \
    --predicate-type https://slsa.dev/provenance/v1 --format json >"$tmp/provenance.json"
  jq -e --arg image "$image" --arg hash "${expected#sha256:}" '
    any(.[]; any(.verificationResult.statement.subject[]; .name == $image and .digest.sha256 == $hash))
  ' "$tmp/provenance.json" >/dev/null || fail "wrong provenance subject for $image:$image_tag"
}
verify_image "$version" "$digest" "parley-$tag.sigstore.json"
verify_image "$version-fips" "$fips_digest" "parley-$tag-fips.sigstore.json"

# Resolve the OCI manifest and confirm the chart package is its content layer.
docker run --rm "$skopeo" inspect --raw "docker://${chart#oci://}:$version" >"$tmp/chart-manifest.json"
chart_digest=$(sha256sum "$tmp/chart-manifest.json")
chart_digest="sha256:${chart_digest%% *}"
chart_layer=$(jq -er '
  [.layers[] | select(.mediaType == "application/vnd.cncf.helm.chart.content.v1.tar+gzip") | .digest] |
  if length == 1 and (.[0] | test("^sha256:[0-9a-f]{64}$")) then .[0]
  else error("expected one Helm chart content layer") end
' "$tmp/chart-manifest.json")
helm pull "$chart" --version "$version" --destination "$tmp" >&2
chart_archive="$tmp/parley-$version.tgz"
printf '%s  %s\n' "${chart_layer#sha256:}" "$chart_archive" | sha256sum --strict -c >&2
helm show chart "$chart_archive" >"$tmp/chart.yaml"
python3 "$manifest_check" chart "$tmp/chart.yaml" "$version"

verify_chart_render() {
  local expected=$1
  shift
  helm template parley "$chart_archive" --set-string database.existingSecret=parley "$@" >"$tmp/chart-rendered.yaml"
  python3 "$manifest_check" deployment "$tmp/chart-rendered.yaml" "$expected"
}
verify_chart_render "$image:$version"
verify_chart_render "$image@$digest" --set-string "image.digest=$digest"
verify_chart_render "$image:$version-fips" --set-string "image.tag=$version-fips"
verify_chart_render "$image@$fips_digest" --set-string "image.digest=$fips_digest"

# Use the already-attested runtime's real bundle verifier. It rejects an
# unexpected signer, malformed tar entries and bad payload checksums.
verify_plugin=(docker run --rm --network none --volume "$tmp/assets:/inventory:ro" "$image@$digest" plugin verify)
if [ "$signing" = signed ]; then
  # shellcheck disable=SC2016 # backticks are literal text in the sed pattern
  trusted_key=$(sed -n 's/^- public key (for `PLUGIN_TRUSTED_KEYS`): `\([^\x60]*\)`$/\1/p' "$root/SECURITY.md")
  [[ "$trusted_key" =~ ^[A-Za-z0-9+/]{43}=$ ]] || fail "missing published trusted plugin key"
  [ "$(cat "$tmp/assets/$key")" = "$trusted_key" ] || fail "plugin key differs from the reviewed source key"
  fingerprint=$(printf '%s' "$trusted_key" | base64 -d | sha256sum)
  fingerprint=${fingerprint%% *}
  verify_plugin+=(-key "$trusted_key")
  signing_result="Verified signed plugin (key SHA-256 \`$fingerprint\`)"
else
  verify_plugin+=(-allow-unsigned)
  signing_result="**Unsigned plugin**. Bundle checksums passed. Publisher signature is absent."
fi
verify_output=$("${verify_plugin[@]}" "/inventory/$plugin")
if [ "$signing" = unsigned ]; then
  grep -qxF 'key id: (unsigned)' <<<"$verify_output" || fail "an unsigned filename did not match bundle contents"
fi
tar -xzOf "$tmp/assets/$plugin" manifest.json |
  jq -e --slurpfile reviewed "$manifest" '. == $reviewed[0]' >/dev/null ||
  fail "plugin identity or version differs from the reviewed manifest"

if [ "$#" -eq 7 ]; then
  mkdir -- "$7"
  python3 "$root/scripts/release_metadata.py" inventory "$metadata" "$commit" \
    "$digest" "$fips_digest" "$chart_digest" >"$7/release.json"
  cp "$tmp/assets/$plugin" "$7/"
  if [ "$signing" = signed ]; then
    cp "$tmp/assets/$key" "$7/"
  fi
fi

# shellcheck disable=SC2016
printf '## Verified inventory for `%s`\n\n' "$tag"
# shellcheck disable=SC2016
printf 'Source commit `%s`\n\n' "$commit"
# shellcheck disable=SC2016
printf -- '- Standard image `%s:%s@%s`\n' "$image" "$version" "$digest"
# shellcheck disable=SC2016
printf -- '- FIPS image `%s:%s-fips@%s`\n' "$image" "$version" "$fips_digest"
# shellcheck disable=SC2016
printf -- '- Chart `%s` version `%s`, OCI digest `%s`, archive digest `%s`\n' "$chart" "$version" "$chart_digest" "$chart_layer"
printf -- '- %s\n\n' "$signing_result"
printf '| Release asset | SHA-256 |\n| --- | --- |\n'
while read -r hash asset; do
# shellcheck disable=SC2016
  printf '| `%s` | `%s` |\n' "$asset" "$hash"
done <"$tmp/checksums"
