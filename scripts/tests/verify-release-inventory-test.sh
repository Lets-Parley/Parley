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
for deployment in compose kubernetes; do
  printf 'image: %s@sha256:%s\n' "$image" "$standard" >"$tmp/assets/parley-$tag-$deployment.yml"
done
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
  *'inspect --raw '*-fips) cat "$INVENTORY_FIXTURE/fips" ;;
  *'inspect --raw '*) cat "$INVENTORY_FIXTURE/standard" ;;
  *'plugin verify -allow-unsigned '*) printf '%s\n' 'key id: (unsigned)' ;;
  *'plugin verify -key '*) printf '%s\n' 'key id: fixture' ;;
  *) exit 2 ;;
esac
STUB
cat >"$tmp/bin/helm" <<'STUB'
#!/usr/bin/env bash
printf 'version: 0.27.0\nappVersion: "0.27.0"\n'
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
run || { cat "$tmp/errors" >&2; exit 1; }
grep -qF 'Verified signed plugin' "$tmp/report"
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
rm "$tmp/assets/parley-plugin-signing.pub"
metadata
run || { cat "$tmp/errors" >&2; exit 1; }
grep -qF '**Unsigned plugin**' "$tmp/report"
if grep -qF 'Verified signed plugin' "$tmp/report"; then
  echo 'unsigned plugin reported as signed' >&2
  exit 1
fi
echo "release inventory fixture checks passed"
