#!/bin/sh
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
a=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
b=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb

# The registry already serves cache:2 at digest b, and nothing else.
cat > "$tmp/skopeo" <<STUB
#!/bin/sh
case "\$1 \$*" in
  inspect*"docker://ghcr.io/o/mirror/cache:2") echo sha256:$b ;;
  inspect*) exit 1 ;;
  copy*) echo "\$*" >> "$tmp/copies" ;;
esac
STUB
chmod +x "$tmp/skopeo"
run() { PATH="$tmp:$PATH" "$root/scripts/mirror-images.sh" "$1" ghcr.io/o/mirror; }

printf '# comment\nFROM reg.example/lib/app:1.2-x@sha256:%s\nFROM reg.example/lib/cache:2@sha256:%s\n' "$a" "$b" > "$tmp/list"
run "$tmp/list" >/dev/null
want="copy --all --preserve-digests --retry-times 5 docker://reg.example/lib/app@sha256:$a docker://ghcr.io/o/mirror/app:1.2-x"
[ "$(cat "$tmp/copies")" = "$want" ] || { echo "wrong copies:" >&2; cat "$tmp/copies" >&2; exit 1; }

for bad in "FROM reg.example/lib/app:1.2" "FROM reg.example/lib/app@sha256:$a" "# nothing"; do
  printf '%s\n' "$bad" > "$tmp/list"
  if run "$tmp/list" >/dev/null 2>&1; then echo "accepted: $bad" >&2; exit 1; fi
done

# The shipped list parses.
rm "$tmp/copies"
run "$root/.github/mirror/Dockerfile" >/dev/null
[ "$(wc -l < "$tmp/copies")" -eq 5 ] || { echo "expected 5 shipped images" >&2; exit 1; }
echo "mirror-images: ok"
