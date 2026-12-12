#!/usr/bin/env bash
# Build from the web lockfile and smoke-test against a private Postgres cluster.
set -euo pipefail

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

mode=smoke
package=./internal/store
pattern='^TestSpaceCreateRejectsDuplicateSlug$'
if [[ "${1:-}" == --go ]]; then
  [[ $# -ge 2 && $# -le 3 && "$2" == ./* ]] ||
    die "Usage: $0 --go ./package [test pattern]"
  mode=go
  package=$2
  pattern=${3:-.}
elif [[ $# -ne 0 ]]; then
  die "Usage: $0 [--go ./package [test pattern]]"
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
command -v go >/dev/null || die "Install Go at least as new as the version in go.mod."
go_minimum=$(awk '$1 == "go" {print $2; exit}' go.mod)
go_version=$(go env GOVERSION) || die "Go could not select the toolchain required by go.mod."
awk -v installed="${go_version#go}" -v required="$go_minimum" 'BEGIN {
  if (installed !~ /^[0-9]+\.[0-9]+\.[0-9]+$/) exit 1
  split(installed, actual, ".")
  split(required, minimum, ".")
  for (i = 1; i <= 3; i++) {
    if (actual[i] + 0 != minimum[i] + 0) exit (actual[i] + 0 < minimum[i] + 0)
  }
}' || die "Go $go_minimum or newer is required (found $go_version)."
[[ "$(go env CGO_ENABLED)" == 1 ]] ||
  die "Enable cgo and install a C compiler to run Go tests with -race."

if [[ "$mode" == smoke ]]; then
  # Keep this major aligned with actions/setup-node in .github/workflows/ci.yml.
  if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
    die "Install Node.js 26 and npm."
  fi
  [[ "$(node --version)" == v26.* ]] ||
    die "Node.js 26 is required (found $(node --version))."
fi

[[ $EUID -ne 0 ]] || die "Run as a regular user. PostgreSQL cannot run as root."
if pg_initdb=$(command -v initdb); then
  pg_bin=$(dirname -- "$pg_initdb")
elif command -v pg_config >/dev/null; then
  pg_bin=$(pg_config --bindir)
else
  die "Install the PostgreSQL 16 server tools and add their bin directory to PATH."
fi
for binary in initdb pg_ctl postgres; do
  [[ -x "$pg_bin/$binary" ]] ||
    die "Install the PostgreSQL 16 server tools and add their bin directory to PATH (missing $binary)."
done
pg_version=$("$pg_bin/postgres" --version)
[[ "$pg_version" == 'postgres (PostgreSQL) 16.'* ]] ||
  die "PostgreSQL 16 server tools are required (found $pg_version)."

unset DATABASE_URL TEST_DATABASE_URL PARLEY_SKIP_DB_TESTS

if [[ "$mode" == smoke ]]; then
  (
    cd web
    npm ci
    npm run build
    npm test -- --maxWorkers=2 src/lib/links.test.ts
  )
fi
[[ -f web/dist/index.html ]] ||
  die "Build the embedded frontend first: (cd web && npm ci && npm run build)"

# Ignore inherited libpq and pgx defaults in this helper process. Service
# entries and runtime options can still change a fully specified DSN.
unset PGDATA PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGPASSFILE
unset PGSERVICE PGSERVICEFILE PGOPTIONS PGAPPNAME PGCONNECT_TIMEOUT PGTZ
unset PGSSLMODE PGSSLKEY PGSSLCERT PGSSLCERTMODE PGSSLSNI PGSSLROOTCERT
unset PGSSLPASSWORD PGSSLNEGOTIATION PGTARGETSESSIONATTRS PGCHANNELBINDING
unset PGMINPROTOCOLVERSION PGMAXPROTOCOLVERSION PGREQUIREAUTH

# The private Unix socket can use a fixed port suffix without binding TCP.
socket_port=5432
cluster=$(mktemp -d /tmp/parley-test.XXXXXXXX)
cleanup() {
  local result=$?
  if [[ -f "$cluster/data/postmaster.pid" ]] &&
      ! "$pg_bin/pg_ctl" -D "$cluster/data" -w -m fast stop >/dev/null; then
    printf 'Could not stop PostgreSQL. Retained test cluster at %s\n' "$cluster" >&2
    exit 1
  fi
  if [[ $result -ne 0 && -f "$cluster/postgres.log" ]]; then
    tail -n 15 "$cluster/postgres.log" >&2
  fi
  rm -rf -- "$cluster" || exit 1
  exit "$result"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
printf 'Disposable PostgreSQL cluster: %s\n' "$cluster"

"$pg_bin/initdb" -D "$cluster/data" --username=parley --auth=trust --no-locale --encoding=UTF8 >/dev/null
"$pg_bin/pg_ctl" -D "$cluster/data" -l "$cluster/postgres.log" -w start \
  -o "-p $socket_port -c listen_addresses='' -c unix_socket_directories=$cluster"

export TEST_DATABASE_URL="postgres://parley@localhost:$socket_port/postgres?host=$cluster&sslmode=disable"
export GOMAXPROCS="${GOMAXPROCS:-2}"
flags=(-p 1 -parallel 2 -race -count=1 -run "$pattern")
if [[ "$mode" == smoke ]]; then
  flags+=(-v)
fi
go test "${flags[@]}" "$package"
