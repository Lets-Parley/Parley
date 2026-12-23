# Contributing

Bug reports, design discussions, and pull requests are welcome. Participation is
governed by the [Code of Conduct](CODE_OF_CONDUCT.md) and
[GOVERNANCE.md](GOVERNANCE.md).

Use [GitHub Discussions](https://github.com/lets-parley/parley/discussions) for
questions, support, and ideas that still need design. Use Issues for accepted,
actionable work. See [SUPPORT.md](SUPPORT.md) for routing and do not disclose a
suspected vulnerability publicly.

Style, testing philosophy, and lint policy are in
[CODE_STANDARDS.md](CODE_STANDARDS.md). Repository gotchas agents and
contributors cannot infer from the code are in [AGENTS.md](AGENTS.md) and
`docs/agents/`.

See [Contributor architecture](https://www.letsparley.io/project/architecture/) for the package map, request flow, and room delivery across replicas.

## Find a first issue

Browse the [issues tagged `good first issue`](https://github.com/Lets-Parley/Parley/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
Some tagged issues already have work in progress. Read the issue comments and
search open pull requests by issue number, including references in PR descriptions.
Ask a maintainer to confirm the issue is available before starting.

## Before you start on something large

Open an issue first. The [roadmap](ROADMAP.md) has the direction, and a
substantial change is much easier to accept when the shape of it was agreed
before it was written.

## Development

### First build and tests

Start from the repository root on Linux, macOS, or Windows with WSL. Install
Node.js 26 with npm, Go at least as new as the version in [go.mod](go.mod), a C
compiler for Go's race detector, and PostgreSQL 16 server tools. Put the
PostgreSQL binaries on your PATH. On Ubuntu 24.04 with `postgresql-16`
installed, use `export PATH="/usr/lib/postgresql/16/bin:$PATH"`. With
Homebrew's `postgresql@16`, use `export PATH="$(brew --prefix postgresql@16)/bin:$PATH"`.

Read the [local test resource limits](CODE_STANDARDS.md#test-resources) and run:

```sh
./scripts/contributor-check.sh
```

The command uses the web lockfile, builds `web/dist` for Go to embed, and runs
`web/src/lib/links.test.ts` and the store's duplicate-space-slug test. The Go
test uses a temporary, socket-only PostgreSQL cluster. The helper creates and
removes that cluster without using a running database or the URLs in your
environment. Have network access for the first dependency install.

### Continue developing

```sh
# Run a focused web test using the installed dependencies
(cd web && npm test -- --maxWorkers=2 src/lib/links.test.ts)

# Run a focused Go test with a fresh temporary database
./scripts/contributor-check.sh --go ./internal/store '^TestSpaceCreateRejectsDuplicateSlug$'
```

To run the app, use a separate development database and start the backend
with `go run ./cmd/parley`. See [Configuration](https://www.letsparley.io/reference/configuration/)
for `DATABASE_URL`. For frontend development, run `npm run dev` in [web/](web/README.md).
Vite proxies `/api` and `/ws` to the backend on port 8080.

See [Development](https://www.letsparley.io/project/contributing/) for the
repository layout.

## Tests

After the first build, run `./scripts/contributor-check.sh --go ./...` to use
a disposable cluster for the full Go suite. To supply your own test database,
use one dedicated to tests:

```sh
export TEST_DATABASE_URL=postgres://test:test@localhost:5432/test
go test -p 1 -race ./...
```

`-p 1` is load-bearing: packages share one test database and will collide if
they migrate it concurrently.

Database-backed tests **fail** when `TEST_DATABASE_URL` is unset — most of the
suite needs Postgres, and a green run that quietly tested nothing is worse than
a red one. If you genuinely have no database to hand, set
`PARLEY_SKIP_DB_TESTS=1`; the run then skips those tests and prints a warning
naming every package it silenced. CI asserts the variable is unset and fails on
any skipped test, so the opt-out cannot creep back in.

The variable is parsed strictly. `1`, `true`, `yes`, `y` and `on` opt out;
`0`, `false`, `no`, `n` and `off` do not; anything else is a hard test failure,
because a typo must never be read as consent to silence most of the suite.

One honest caveat about that warning: `go test` discards everything a *passing*
package printed, on stdout and stderr alike. The banner therefore reaches you
via `/dev/tty` when you have a terminal, and via stderr under `go test -v` or
`go test -json` (what CI runs). A plain non-verbose `go test ./...` piped into a
file with no terminal attached will show neither — if you script the suite,
script it with `-json` or `-v`.

Behavioral changes need a test that was seen to fail first. Details:
[CODE_STANDARDS.md#testing](CODE_STANDARDS.md#testing).

### Go property tests

The normal Go test suite runs the checked-in seeds. The weekly fuzz workflow
extends those seeds with a 200-execution budget per target and one fuzz worker
at a time. The round tests use the same transactional actions as the server
with in-memory state. The CSV and config tests use synthetic inputs. These
three targets need no database or network.

Build the embedded frontend as above, then run the same bounded commands
from the repository root.

```sh
(
  ulimit -v 6291456
  export GOMAXPROCS=2
  go test -p 1 -run '^$' -parallel 1 -fuzz '^FuzzRoundTransitions$' -fuzztime 200x ./internal/poker
  go test -p 1 -run '^$' -parallel 1 -fuzz '^FuzzPokerCSV$' -fuzztime 200x ./internal/poker
  go test -p 1 -run '^$' -parallel 1 -fuzz '^FuzzConfigMetricsSetting$' -fuzztime 200x ./cmd/parley
)
```

Go prints the path of a minimized failing input under
`testdata/fuzz/<Target>/`. Replay that path with
`go test -p 1 -run '<Target>/<seed>' <package>`. Keep a regression as a
reviewed synthetic input in that directory or as an `f.Add` call.

## What a good pull request looks like

- **One thing.** A focused diff gets reviewed; a mixed one waits.
- **A test that has been seen to fail.** If it is a bug fix, reintroduce the bug
  and watch the test fail before you keep it. A regression test that has never
  failed is decoration.
- **Migrations are forward-only and additive.** They are numbered, embedded, and
  run one per transaction. Never edit a migration that has shipped. The
  filename prefix is the version, so it must be purely numeric
  (`0010_thing.sql`); a name like `0010a_thing.sql` is rejected at startup.
- **Documentation changes with the behavior.** If you change behavior that
  public docs describe, update `site/` in the same pull request. Changed
  defaults, limits, or security properties specifically require the relevant
  pages, and their `VerifiedStamp` when the page has one.
- **Do not overclaim.** If something is half-built, say so in the docs rather
  than describing the intended version.

Security-sensitive changes use the [security program and evidence register](docs/security/README.md).
Identify the affected trust boundary, retain its negative/failure tests, and
update affected control references and stale evidence. Connector work follows
the [integration acceptance criteria](site/src/content/docs/security/integrations.mdx).
CI reductions preserve the protected invariant; quarantine requires a tracked
issue, owner, expiry, and compensating check and does not override CI's no-skips
rule. Framework targets and release artifacts are not completed assessments.

## Style

Match the surrounding code. Normative style, testing, and lint rules:
[CODE_STANDARDS.md](CODE_STANDARDS.md). In short: `gofmt`, `go vet`, TypeScript
via the locked toolchain, `npm run lint` (oxlint) for `web/`, actionlint on
`.github/workflows` (its shellcheck and pyflakes integrations off), and
shellcheck 0.9.0 on tracked shell scripts in `scripts/`, `site/scripts/`, and
`deploy/`. Write US English (en-US) everywhere.

On public surfaces (site, README, release titles, social cards, directory
listings), write "Parley planning poker" on the first mention wherever the
category is not already clear, and keep the category in titles. "Parley" alone
is a crowded name.

## Commits and branches

Commit messages are Conventional Commits: lowercase, imperative, and say what
changed and why (`feat(web): …`, `fix: …`, `docs: …`, `chore: …`). Branches are
`type/kebab-slug` (for example `feat/oidc-and-hardening`).

Every commit must carry the Developer Certificate of Origin trailer. Configure
your Git identity, then create signed-off commits with:

```sh
git commit -s
```

The sign-off records that you have the right to submit the change under the
project's MIT license. CI checks every commit in a pull request; signing the
pull-request description is not a substitute for signing each commit.

## Reporting a vulnerability

Not here — see [SECURITY.md](SECURITY.md).
