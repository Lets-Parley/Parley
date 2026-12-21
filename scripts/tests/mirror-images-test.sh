#!/bin/sh
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
a=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
b=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb

# The registry already serves cache:2 and stale:3 at digest b, and nothing else.
cat > "$tmp/skopeo" <<STUB
#!/bin/sh
case "\$1 \$*" in
  inspect*"docker://ghcr.io/o/mirror/cache:2"|inspect*"docker://ghcr.io/o/mirror/stale:3") echo sha256:$b ;;
  inspect*) exit 1 ;;
  copy*) echo "\$*" >> "$tmp/copies"; [ ! -e "$tmp/refuse" ] ;;
esac
STUB
chmod +x "$tmp/skopeo"
run() { PATH="$tmp:$PATH" "$root/scripts/mirror-images.sh" "$1" ghcr.io/o/mirror; }

printf '# comment\nFROM reg.example/lib/app:1.2-x@sha256:%s\nFROM reg.example/lib/cache:2@sha256:%s\n  from\treg.example/lib/stale:3@sha256:%s\n' "$a" "$b" "$a" > "$tmp/list"
run "$tmp/list" >/dev/null
want="copy --all --preserve-digests --retry-times 5 docker://reg.example/lib/app@sha256:$a docker://ghcr.io/o/mirror/app:1.2-x
copy --all --preserve-digests --retry-times 5 docker://reg.example/lib/stale@sha256:$a docker://ghcr.io/o/mirror/stale:3"
[ "$(cat "$tmp/copies")" = "$want" ] || { echo "wrong copies:" >&2; cat "$tmp/copies" >&2; exit 1; }

touch "$tmp/refuse"
if run "$tmp/list" >/dev/null 2>&1; then echo "a refused copy passed" >&2; exit 1; fi
rm "$tmp/refuse" "$tmp/copies"

# One bad line stops the run before anything is copied.
for bad in "FROM reg.example/lib/app:1.2" "FROM reg.example/lib/app@sha256:$a" "FROM reg.example/lib/app:1.2@sha256:abc"; do
  printf 'FROM reg.example/lib/app:1.2-x@sha256:%s\n%s\n' "$a" "$bad" > "$tmp/list"
  if run "$tmp/list" >/dev/null 2>&1; then echo "accepted: $bad" >&2; exit 1; fi
done

[ ! -e "$tmp/copies" ] || { echo "copied before checking every line" >&2; exit 1; }
echo "# nothing" > "$tmp/list"
if run "$tmp/list" >/dev/null 2>&1; then echo "accepted an empty list" >&2; exit 1; fi

# The shipped list parses.
run "$root/.github/mirror/Dockerfile" >/dev/null
[ "$(wc -l < "$tmp/copies")" -eq 5 ] || { echo "expected 5 shipped images" >&2; exit 1; }
echo "mirror-images: ok"
