#!/usr/bin/env bash
set -euo pipefail

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export PATH="$tmp:$PATH" RECEIPT="$tmp/receipt"
binfmt=tonistiigi/binfmt@sha256:400a4873b838d1b89194d982c45e5fb3cda4593fbfd7e08a02e76b03b21166f0
buildkit=moby/buildkit@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c
mirror=mirror.gcr.io
ecr=public.ecr.aws/vend

cat >"$tmp/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == --config && -d $2 ]]
grep -Fxq '{"auths":{"anonymous.invalid":{}}}' "$2/config.json"
shift 2
ref=${*: -1}
case "$1" in
  pull)
    printf '%s\n' "$ref" >> "$RECEIPT"
    case "$MODE:$ref" in
      fallback:mirror.gcr.io/*|down:*)
        echo 'unexpected status from registry: 429 Too Many Requests' >&2; exit 1 ;;
      missing-layer:mirror.gcr.io/*)
        echo 'failed to copy: 503 Service Unavailable' >&2; exit 1 ;;
      digest-error:mirror.gcr.io/*)
        echo 'unexpected status from registry: 503 Service Unavailable' >&2
        echo 'failed to verify layer: digest mismatch' >&2; exit 1 ;;
      unknown:mirror.gcr.io/*)
        echo 'daemon unexpectedly interrupted' >&2; exit 1 ;;
    esac
    ;;
  image)
    [[ $2 == inspect ]]
    if [[ $MODE == bad-inspect ]]; then printf '%s\n' "${ref%@*}@sha256:$(printf '%064d' 0)"
    else printf '%s\n' "$ref"
    fi
    ;;
  *) exit 1 ;;
esac
STUB
cat >"$tmp/timeout" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == --kill-after=5s && $2 == 90s ]]
shift 2
ref=${*: -1}
if [[ $MODE == timed-out && $ref == mirror.gcr.io/* ]]; then
  printf '%s\n' "$ref" >> "$RECEIPT"
  exit 124
fi
exec "$@"
STUB
chmod +x "$tmp/docker" "$tmp/timeout"

choose() {
  MODE=$1 "$root/scripts/ci-bootstrap-image.sh" "$2"
}

test "$(choose mirror "$ecr/$binfmt")" = "$mirror/$binfmt"
test "$(cat "$RECEIPT")" = "$mirror/$binfmt"

: > "$RECEIPT"
test "$(choose fallback "$ecr/$buildkit")" = "$ecr/$buildkit"
test "$(cat "$RECEIPT")" = "$(printf '%s\n' "$mirror/$buildkit" "$ecr/$buildkit")"

for mode in missing-layer timed-out; do
  : > "$RECEIPT"
  test "$(choose "$mode" "$ecr/$binfmt")" = "$ecr/$binfmt"
  test "$(cat "$RECEIPT")" = "$(printf '%s\n' "$mirror/$binfmt" "$ecr/$binfmt")"
done

for mode in bad-inspect digest-error unknown; do
  : > "$RECEIPT"
  if choose "$mode" "$ecr/$buildkit" >"$tmp/out" 2>"$tmp/err"; then exit 1; fi
  test ! -s "$tmp/out"
  test "$(cat "$RECEIPT")" = "$mirror/$buildkit"
done

: > "$RECEIPT"
if choose down "$ecr/$buildkit" >"$tmp/out" 2>"$tmp/err"; then exit 1; fi
test ! -s "$tmp/out"
test "$(cat "$RECEIPT")" = "$(printf '%s\n' "$mirror/$buildkit" "$ecr/$buildkit")"

: > "$RECEIPT"
for bad in "$ecr/tonistiigi/binfmt:latest" "$ecr/other/binfmt@${binfmt#*@}" "$mirror/$binfmt"; do
  if choose mirror "$bad" >"$tmp/out" 2>"$tmp/err"; then exit 1; fi
  test ! -s "$tmp/out"
done
test ! -s "$RECEIPT"

echo 'CI bootstrap image selection checks passed'
