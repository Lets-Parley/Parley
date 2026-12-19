#!/usr/bin/env bash
# Select a source for a pinned CI bootstrap image after a complete anonymous pull.
set -euo pipefail

primary=${1-}
if [[ $# != 1 || ! $primary =~ ^public[.]ecr[.]aws/vend/(tonistiigi/binfmt|moby/buildkit)@sha256:[a-f0-9]{64}$ ]]; then
  echo 'Expected one digest-pinned Public ECR binfmt or BuildKit reference' >&2
  exit 1
fi
mirror="mirror.gcr.io/${primary#public.ecr.aws/vend/}"

config=$(mktemp -d)
trap 'rm -rf -- "$config"' EXIT
# A credential-free entry prevents Docker from auto-detecting a host helper.
printf '%s\n' '{"auths":{"anonymous.invalid":{}}}' > "$config/config.json"
docker_cmd=(docker --config "$config")
pull() {
  timeout --kill-after=5s 90s "${docker_cmd[@]}" pull "$1"
}

selected=$mirror
if receipt=$(pull "$mirror" 2>&1); then
  printf '%s\n' "$receipt" >&2
else
  status=$?
  printf '%s\n' "$receipt" >&2
  # Only retry availability errors. Do not mask a no-match/validation error
  # or a failed local Docker operation by changing registries.
  if grep -Ei 'digest.*mismatch|digest.*did not match|unexpected.*digest|failed to verify|verification failed|checksum|does not match' <<<"$receipt" >/dev/null; then
    exit 1
  fi
  if [[ $status != 124 ]] && ! grep -Ei '429[ :]+too many requests|toomanyrequests|manifest unknown|404 not found|50[234][ :]+(bad gateway|service unavailable|gateway timeout)|i/o timeout|context deadline exceeded|TLS handshake timeout' <<<"$receipt" >/dev/null; then
    exit 1
  fi
  echo 'Bootstrap mirror unavailable; trying the same digest in Public ECR' >&2
  pull "$primary" >&2
  selected=$primary
fi

digests=$("${docker_cmd[@]}" image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$selected")
if ! grep -Fxq "$selected" <<<"$digests"; then
  echo "Pulled bootstrap image lacks expected RepoDigest: $selected" >&2
  exit 1
fi
printf '%s\n' "$selected"
