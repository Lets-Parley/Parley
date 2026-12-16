#!/usr/bin/env bash
# Compare the packaged notices across the two variants and both release platforms.
set -euo pipefail

if [ "$#" -ne 4 ]; then
  echo "usage: $0 IMAGE STANDARD_DIGEST FIPS_DIGEST OUTPUT_ARCHIVE" >&2
  exit 2
fi

image=$1
standard_digest=$2
fips_digest=$3
output_archive=$4
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
tmp=$(mktemp -d)
containers=()
cleanup() {
  for container in "${containers[@]}"; do
    docker rm "$container" >/dev/null || true
  done
  rm -rf "$tmp"
}
trap cleanup EXIT

for variant in standard fips; do
  digest=$standard_digest
  if [ "$variant" = fips ]; then digest=$fips_digest; fi
  for architecture in amd64 arm64; do
    platform="linux/$architecture"
    reference="$image@$digest"
    docker pull --platform "$platform" "$reference"
    container=$(docker create --pull never --read-only --platform "$platform" "$reference")
    containers+=("$container")
    image_id=$(docker container inspect --format '{{.Image}}' "$container")
    actual_platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image_id")
    if [ "$actual_platform" != "$platform" ]; then
      printf '%s resolved to %s instead of %s\n' "$variant" "$actual_platform" "$platform" >&2
      exit 1
    fi
    mkdir "$tmp/$variant-$architecture"
    docker cp "$container:/third-party-notices" "$tmp/$variant-$architecture/"
  done
done

archive="$tmp/web-notices.tar.gz"
tar -C "$tmp/standard-amd64" -czf "$archive" third-party-notices
for variant_platform in standard-arm64 fips-amd64 fips-arm64; do
  printf 'Comparing notice archive with %s\n' "$variant_platform"
  python3 "$root/scripts/verify-web-notices.py" "$archive" --compare "$tmp/$variant_platform/third-party-notices"
done
mv "$archive" "$output_archive"
