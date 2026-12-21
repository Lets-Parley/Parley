#!/bin/sh
# Copy every image named in a Dockerfile's FROM lines to a registry prefix,
# keeping its digest, so a pin resolves to the same bytes in either place.
#   scripts/mirror-images.sh .github/mirror/Dockerfile ghcr.io/lets-parley/mirror
set -eu

list=$1
prefix=$2
refs=$(sed -nE 's/^[[:space:]]*[Ff][Rr][Oo][Mm][[:space:]]+//p' "$list")
[ -n "$refs" ] || { echo "no FROM lines in $list" >&2; exit 1; }

for ref in $refs; do
  if ! printf '%s\n' "$ref" | grep -qE '^[a-z0-9./_-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$'; then
    echo "not pinned as name:tag@sha256:digest: $ref" >&2
    exit 1
  fi
done

for ref in $refs; do
  digest=${ref#*@}
  named=${ref%@*}
  source="${named%:*}@$digest"
  target="$prefix/${named##*/}"

  if [ "$(skopeo inspect --format '{{.Digest}}' "docker://$target" 2>/dev/null)" = "$digest" ]; then
    echo "current   $target@$digest"
    continue
  fi
  # --all keeps every platform; without it the index digest could not survive.
  skopeo copy --all --preserve-digests --retry-times 5 "docker://$source" "docker://$target"
  echo "mirrored  $target@$digest"
done
