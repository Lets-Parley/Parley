#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for action in backup restore; do
  awk -v marker="# $action.sh" '
    $0 == marker { script = 1; next }
    script && /^```/ { exit }
    script { print }
  ' site/src/content/docs/operations/backups-and-recovery.mdx > "$work/$action.sh"
  test -s "$work/$action.sh"
done
cd "$work"
export PATH="$work:$PATH" AGE_RECIPIENT=fixture AGE_KEY=key
cat > age <<'STUB'
#!/bin/sh
case "$1" in
  -r) cat ;;
  -d) cat "$4" ;;
  *) exit 2 ;;
esac
STUB
cat > docker <<'STUB'
#!/bin/sh
echo "$*" >> calls
case "$*" in
  'compose exec -T db pg_dump -U parley parley') echo 'SELECT 1;'; exit "${DUMP_EXIT:-0}" ;;
  'compose ps -q app') echo "${APP_ID:-}" ;;
  'compose up -d --wait db') touch socket ;;
  'compose exec -T db pg_isready -h 127.0.0.1 -U parley -d parley')
    test -f socket && test -z "${INIT_ONLY:-}" || exit 1
    mv socket ready ;;
  'compose exec -T db psql -XAt '*)
    test -f ready || exit 2
    mv ready checked
    echo "${EMPTY:-t}" ;;
  'compose exec -T db psql -X -v ON_ERROR_STOP=1 -U parley -d parley')
    test -f checked && grep -q 'SELECT 1;' || exit 2
    rm checked
    exit "${RESTORE_EXIT:-0}" ;;
  *) exit 2 ;;
esac
STUB
chmod +x age docker
backup=$(bash backup.sh)
test -f "$backup/dump.sql.age"
if DUMP_EXIT=1 bash backup.sh; then exit 1; fi
test "$(find backups -name dump.sql.age | wc -l)" -eq 1
if env -u TMPDIR bash restore.sh "$backup"; then exit 1; fi
export TMPDIR="$work"
if APP_ID=running bash restore.sh "$backup"; then exit 1; fi
test ! -e socket
if INIT_ONLY=1 bash restore.sh "$backup"; then exit 1; fi
if grep -q 'psql ' calls; then exit 1; fi
if EMPTY=f bash restore.sh "$backup"; then exit 1; fi
if grep -q 'psql -X ' calls; then exit 1; fi
rm checked
bash restore.sh "$backup"
test "$(grep -c 'psql -X ' calls)" -eq 1
status=0
RESTORE_EXIT=3 bash restore.sh "$backup" || status=$?
test "$status" -eq 3
test "$(grep -c 'psql -X ' calls)" -eq 2
: > calls
mkdir -p "other/$backup"
cp "$backup/"* "other/$backup/"
export CDPATH="$work/other"
printf 'truncated' > "$backup/dump.sql.age"
if bash restore.sh "$backup"; then exit 1; fi
test ! -s calls
echo 'Backup publication, checksum and restore failure checks passed'
