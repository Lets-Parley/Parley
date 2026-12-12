#!/usr/bin/env bash
set -euo pipefail
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export NOTICE_FIXTURE="$work"
mkdir "$work/bin"
export PATH="$work/bin:$PATH"

for variant in standard fips; do
  for architecture in amd64 arm64; do
    dir="$work/$variant-$architecture/third-party-notices"
    mkdir -p "$dir"
    printf 'notices\n' >"$dir/NOTICE.txt"
    printf 'bundled package licenses\n' >"$dir/javascript-licenses.md"
    printf 'font license\n' >"$dir/Test.txt"
    printf 'Distributed file\tFamily\tSource file\tSHA-256\tLicense file\n' >"$dir/fonts.tsv"
    printf 'test.woff2\tTest\tupstream/font.woff2\t%064d\tTest.txt\n' 0 >>"$dir/fonts.tsv"
  done
done

cat >"$work/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  pull) [ "$2" = --platform ] ;;
  create)
    [ "$*" = "create --pull never --read-only --platform $6 $7" ]
    printf '%s-%s\n' "${7##*@sha256:}" "${6#linux/}"
    ;;
  container) printf '%s\n' "$5" ;;
  image)
    case "$5" in
      fips-arm64) printf 'linux/%s\n' "${FIXTURE_FIPS_ARM_PLATFORM:-arm64}" ;;
      *) printf 'linux/%s\n' "${5##*-}" ;;
    esac
    ;;
  cp)
    [ "${2#*:}" = /third-party-notices ]
    printf '%s\n' "${2%:*}" >>"$NOTICE_FIXTURE/copies"
    cp -r "$NOTICE_FIXTURE/${2%:*}/third-party-notices" "$3"
    ;;
  rm) ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$work/bin/docker"
run() {
  "$root/scripts/package-release-notices.sh" ghcr.io/example/parley sha256:standard sha256:fips "$work/notices.tar.gz" >"$work/output" 2>&1
}

run || { cat "$work/output" >&2; exit 1; }
printf '%s\n' standard-amd64 standard-arm64 fips-amd64 fips-arm64 | cmp - "$work/copies"
python3 "$root/scripts/verify-web-notices.py" "$work/notices.tar.gz"

rm "$work/notices.tar.gz"
printf 'different license bytes\n' >"$work/standard-arm64/third-party-notices/Test.txt"
if run || [ -e "$work/notices.tar.gz" ] || ! grep -qF 'notice bundles differ' "$work/output"; then
  cat "$work/output" >&2
  echo 'an arm64 mismatch must block the release attachment' >&2
  exit 1
fi
cp "$work/standard-amd64/third-party-notices/Test.txt" "$work/standard-arm64/third-party-notices/Test.txt"
if FIXTURE_FIPS_ARM_PLATFORM=amd64 run || [ -e "$work/notices.tar.gz" ] ||
  ! grep -qF 'fips resolved to linux/amd64 instead of linux/arm64' "$work/output"; then
  cat "$work/output" >&2
  echo 'a fallback image must block the release attachment' >&2
  exit 1
fi
echo 'release notice packaging checks passed'
