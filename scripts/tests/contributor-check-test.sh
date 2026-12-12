#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

logs=$(mktemp -d)
sentinel=$(mktemp -d /tmp/parley-test.XXXXXXXX)
trap 'rm -rf -- "$logs" "$sentinel"' EXIT
touch "$sentinel/keep"
lock_before=$(git hash-object web/package-lock.json)

check_cleanup() {
  local directory
  directory=$(sed -n 's/^Disposable PostgreSQL cluster: //p' "$1")
  [[ "$directory" == /tmp/parley-test.* && ! -e "$directory" ]] ||
    { echo "Disposable cluster was not logged and removed: $directory" >&2; exit 1; }
  [[ -f "$sentinel/keep" ]] ||
    { echo "Setup removed a directory owned by another process" >&2; exit 1; }
}

scripts/contributor-check.sh 2>&1 | tee "$logs/success"
check_cleanup "$logs/success"
grep -q "^--- PASS: TestSpaceCreateRejectsDuplicateSlug " "$logs/success"
[[ $(git hash-object web/package-lock.json) == "$lock_before" ]]

if scripts/contributor-check.sh --go ./internal/missing-contributor-check-package \
    >"$logs/failure" 2>&1; then
  echo "Setup should have forwarded the test failure" >&2
  exit 1
fi
cat "$logs/failure"
grep -q 'missing-contributor-check-package' "$logs/failure"
check_cleanup "$logs/failure"
echo "Contributor bootstrap passed, forwarded a failure, and cleaned up both clusters."
