#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

logs=$(mktemp -d)
sentinel=
failure_package=
trap 'rm -rf -- "$logs" "$sentinel" "$failure_package"' EXIT
sentinel=$(mktemp -d /tmp/parley-test.XXXXXXXX)
failure_package=$(mktemp -d ./scripts/tests/contributor-check-failure.XXXXXXXX)
touch "$sentinel/keep"
lock_before=$(git hash-object web/package-lock.json)

# A disposable, intentionally unreachable target represents the caller's
# database configuration. The helper must neither connect to it nor read
# the inherited service and runtime options.
export DATABASE_URL="postgres://parley@localhost:6543/postgres?host=$sentinel&sslmode=disable"
export TEST_DATABASE_URL="$DATABASE_URL"
export PGPORT=6543 PGSERVICE=caller PGSERVICEFILE="$sentinel/pg_service.conf"
export PGOPTIONS='-c bootstrap_option_should_not_be_read=1'
printf '[caller]\nhost=%s\nport=6543\n' "$sentinel" >"$PGSERVICEFILE"
cp "$PGSERVICEFILE" "$logs/original-service"

check_cleanup() {
  local directory
  directory=$(sed -n 's/^Disposable PostgreSQL cluster: //p' "$1")
  [[ "$directory" == /tmp/parley-test.* && ! -e "$directory" ]] ||
    { echo "Disposable cluster was not logged and removed: $directory" >&2; exit 1; }
  if [[ ! -f "$sentinel/keep" ]] || ! cmp -s "$PGSERVICEFILE" "$logs/original-service"; then
    echo "Setup changed a directory owned by another process" >&2
    exit 1
  fi
  [[ "$TEST_DATABASE_URL" == "$DATABASE_URL" && "$PGPORT" == 6543 ]]
}

scripts/contributor-check.sh 2>&1 | tee "$logs/success"
check_cleanup "$logs/success"
grep -q "^--- PASS: TestSpaceCreateRejectsDuplicateSlug " "$logs/success"
[[ $(git hash-object web/package-lock.json) == "$lock_before" ]]

cat >"$failure_package/failure_test.go" <<'GO'
package bootstrapfailure

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestFailureAfterDatabaseReady(t *testing.T) {
	conn, err := pgx.Connect(t.Context(), os.Getenv("TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.Background())

	var port int
	if err := conn.QueryRow(t.Context(), "SELECT current_setting('port')::integer").Scan(&port); err != nil {
		t.Fatal(err)
	}
	if port != 5432 {
		t.Fatalf("unexpected disposable cluster port: %d", port)
	}
	t.Fatal("intentional failure after a query on the disposable cluster")
}
GO

if scripts/contributor-check.sh --go "$failure_package" 'TestFailureAfterDatabaseReady' \
    >"$logs/failure" 2>&1; then
  echo "Setup should have forwarded the test failure" >&2
  exit 1
fi
cat "$logs/failure"
grep -q 'intentional failure after a query on the disposable cluster' "$logs/failure"
check_cleanup "$logs/failure"
echo "Contributor bootstrap passed, forwarded a failure, and cleaned up both clusters."
