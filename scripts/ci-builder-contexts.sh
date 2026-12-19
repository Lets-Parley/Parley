#!/usr/bin/env bash
# Give CI an independent source for the pinned Dockerfile builder images.
set -euo pipefail

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)

select_contexts() (
  declare -a sources
  mapfile -t sources < <(awk '$1 == "FROM" && $3 == "AS" && ($4 == "webbuild" || $4 == "gobuild") {print $2}' "$root/Dockerfile")
  if [[ ${#sources[@]} != 2 ||
        ! ${sources[0]} =~ ^public[.]ecr[.]aws/docker/library/node:[a-zA-Z0-9._-]+@sha256:[0-9a-f]{64}$ ||
        ! ${sources[1]} =~ ^public[.]ecr[.]aws/docker/library/golang:[a-zA-Z0-9._-]+@sha256:[0-9a-f]{64}$ ]]; then
    echo 'Expected pinned Public ECR Node and Go builder stages in Dockerfile' >&2
    return 1
  fi

  manifest=$(mktemp) || return
  trap 'rm -f -- "$manifest"' EXIT
  for source in "${sources[@]}"; do
    digest=${source#*@}
    mirror=${source#public.ecr.aws/docker/}
    mirror=${mirror%%:*}
    if ! curl --fail --silent --show-error --location --connect-timeout 12 --max-time 25 \
      --header 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
      --output "$manifest" "https://mirror.gcr.io/v2/$mirror/manifests/$digest"; then
      echo "Builder mirror unavailable for $mirror. Keep the Dockerfile's Public ECR reference." >&2
      continue
    fi
    checksum=$(sha256sum "$manifest") || return
    if [[ sha256:${checksum%% *} != "$digest" ]]; then
      echo "Builder mirror returned a mismatched manifest for $mirror" >&2
      return 1
    fi
    printf '%s=docker-image://mirror.gcr.io/%s@%s\n' "$source" "$mirror" "$digest"
  done
)

case ${1-} in
  '')
    select_contexts
    ;;
  build)
    shift
    contexts=$(select_contexts)
    args=()
    while IFS= read -r context; do
      if [[ -n "$context" ]]; then args+=(--build-context "$context"); fi
    done <<<"$contexts"
    exec docker build "${args[@]}" "$@"
    ;;
  *)
    echo "Usage: $0 [build docker-build-options...]" >&2
    exit 2
    ;;
esac
