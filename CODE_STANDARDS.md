# Code standards

This file is the normative standard for style, testing, and lint policy. It
binds people and agents. [AGENTS.md](AGENTS.md) owns operational traps and says
which sections to open. [CONTRIBUTING.md](CONTRIBUTING.md) owns contribution
process: setup, sign-off, commit format, and branch names. Research notes are
rationale, not a second standard.

The standard states intended policy. Workflow and configuration files show what
actually runs. When they disagree, report that and fix it in the change that
notices it. [`.github/workflows/ci.yml`](.github/workflows/ci.yml) is the main
CI workflow. Other workflows, including CodeQL, keep their own role. This file
does not list every job, and it is not a gate specification.

<a id="working-rules"></a>

## Working rules

Read this section before editing the repository. Then read every section the
change needs, in full. For Go, read [Format and review](#go-format),
[Names and packages](#go-names), and [Errors](#go-errors), plus
[HTTP](#go-http), [Logging and configuration](#go-logging), and the SQL section
when the change touches them. For frontend work, read
[TypeScript and React](#ts-style). For a behavior or test change, read
[Testing](#testing) and the matching subsection. For lint or CI, read
[Lint policy](#lint-policy). A documentation-only edit needs this section,
[Language](#language), and [Changes](#scope). A fragment link helps you find a
section. It does not replace reading that section.

One concern per change. Leave unrelated code untouched: no drive-by refactor,
repo-wide reformatting, or speculative abstraction. Match the code around the
edit. Prefer clear, simple, concise expression. Use the standard library and
dependencies the repository already has. A new dependency, lint tool, or large
change needs an issue first.

Write US English. See [Language](#language).

A behavior change needs a behavioral test that was seen to fail without the
change. See [Testing](#testing). Update the public docs that change affects,
in the same pull request. See [Changes](#scope).

Report what you actually ran: the commands, whether `TEST_DATABASE_URL` was
set, any skip opt-out, the memory and concurrency bounds, and what you did not
run. Claim a check only after you have seen it pass.

## Go

<a id="go-format"></a>

### Format and review

Format Go with `gofmt`. `go vet ./...` must pass. CI runs both in the `go` job.

Group imports with the standard library first, as in the
[Go review guidance on imports](https://go.dev/wiki/CodeReviewComments#imports).
Review is the check. A later issue may replace that with goimports. That
change has to review imports that were added or removed, and it has to retire
the separate formatting check. Two formatter gates at once are not the goal.

<a id="go-names"></a>

### Names and packages

Use idiomatic Go names, stable initialisms, and packages with a clear
responsibility. Add an interface when a real caller needs one. Match nearby
code. Review is the check. This standard adds no naming analyzer and no list
of forbidden package names.

<a id="go-errors"></a>

### Errors

Wrap library errors with context: `fmt.Errorf("reading foo: %w", err)`. Keep
messages lowercase and readable by a person. Handle errors explicitly. An
unexpected discarded error needs review. Intentional best-effort cleanup is
judged in its own context. This standard adds no errcheck gate, and it does
not require unrelated edits to existing cleanup.

<a id="go-http"></a>

## HTTP

Success responses use the package-local `writeJSON`. New JSON API handlers in
`internal/api` use `writeError(w, status, message)` for an error with one message.
Use `writeJSON` with the existing response shape for structured errors that
carry fields. Set `Retry-After` and other response headers before writing the
status. Error messages are lowercase and explain the problem to a person.

Migrate existing handlers a route family at a time. The first family is the
identity handlers for `/api/me`, `/api/me/avatar`, and `/api/me/settings`.
Other handlers and middleware may still send JSON error bodies through
`http.Error` with a `text/plain` media type. Search for JSON literals in
`http.Error` calls and uses of `httprequest.WriteDecodeError` to enumerate that
migration. Browser navigations under `/auth/`, WebSocket upgrade failures,
calendar feeds under `/ics/`, and the API's unmatched-route response may
intentionally use non-JSON responses.

Kind configs decode with `DisallowUnknownFields`. A `StateFunc` returns only
redacted, client-safe data, because that result is broadcast to every
participant. That decoding rule applies to kind configs. Extending unknown-field
rejection to other endpoints is a separate change. How kinds are registered,
redacted, and broadcast is an operational mechanism under `docs/agents/`.

<a id="go-logging"></a>

## Logging and configuration

Log with `log/slog` as JSON on stdout. Boot and config failures log `FATAL:`
through `slog` and exit via `os.Exit(1)`. The message tells the operator what
to change.

Read configuration with `os.Getenv` and the local `envOr` helper. Validate it
once in `loadConfig`. Request-ID trust and secret-free security-event logging
are operational rules under `docs/agents/`.

## SQL

A shipped migration is append-only. Never edit or renumber one that has already
shipped. New migrations are forward and additive, run one per transaction, and
use a purely numeric filename prefix (`0010_thing.sql`). A prefix such as
`0010a` is rejected at startup. A migration must stay safe while more than one
replica is running.

"Shipped" means a migration the running database may already have applied. A
future immutability check has to define its protected set in its own issue.
Startup refusal, embedding, and the migration lock are operational mechanisms
under `docs/agents/`.

<a id="ts-style"></a>

## TypeScript and React

### Toolchain

TypeScript strictness follows the compiler default. Project references cover
the application, Node, and test configs. The references do not themselves turn
strictness on.

oxlint is the JavaScript linter, configured for `web/` and invoked with
`npm run lint`. CI runs that script in the `web` job, under the warning
ceiling in [Lint policy](#lint-policy). This standard adds no second
JavaScript lint stack.

The lockfile is the toolchain. An older local install is not evidence of what
CI runs. Verify with a clean install from the lockfile.

### Layout

Use PascalCase components in `web/src/components/`, pages in `web/src/pages/`,
helpers in `web/src/lib/`, and design tokens in `web/src/tokens.css`. Use the
existing tokens and match the surrounding code. Moving to feature folders is
separate work.

### Storybook

Storybook (`@storybook/react-vite`) is the component library, adopted for the
Tabletop redesign. A new reusable component in `web/src/components/` ships with
a colocated `*.stories.tsx`. Stories have a light/dark theme toolbar and run as
a11y tests in CI (`npm run test:stories`, `build-storybook`); give each
component a `Dark` story (`globals: { theme: "dark" }`) so dark contrast is
gated too. Under TypeScript 7 the Controls panel and Docs args table show no
props (Storybook docgen needs the TS 6 compiler API); stories still render and
test. Story files are excluded from `tsconfig.app.json` and typechecked by
`tsconfig.stories.json`, which must stay out of the `tsconfig.json` references:
the Dockerfile copies tsconfigs by name, so a referenced new file breaks the
image build (TS6053).

### Tabletop tokens

Every page draws from the Tabletop tokens: put `data-world="tabletop"` on the
page root and use the `--tt-*` tokens from `web/src/tabletop.css`. Do not add
`--tt-*` declarations outside that scope. The sixteen `--color-*` tokens are the
public contract for plugin frames: each repeats the value of one `--tt-*` token,
so change both together. `tokens.test.ts` enforces both rules. The mapping is in
DESIGN.md, "Public color tokens". A theme pack may set every solid color token,
so draw with a token rather than a literal, and add a new color pairing to
`GATED_PAIRS` in `web/src/lib/theme.ts`. `tabletop-contrast.test.ts` holds the
built-in palette to that list at AA, and the pack gate holds a pack to it.
The phone breakpoint is a literal `max-width: 760px`, since
a custom property cannot sit in a media query. See DESIGN.md, "Adopting the
Tabletop scope".

### Memoization

Memoize when a measurement shows it is needed. Leave existing memoization in
place unless a measurement justifies the change.

<a id="testing"></a>

## Testing

### When a test earns a place

A behavior change needs a meaningful behavioral test, and that test must have
been seen to fail without the change. Assert observable outcomes, including
denial, redaction, persistence, and lifecycle order. A test whose only goal is
coverage of a private helper does not meet this bar.

Two tests may both fail under one mutation when they cover different
transports, principals, or serializers. Keep both when each protects a real
boundary. Negative and failure requirements in
[docs/security/README.md](docs/security/README.md) stay in force. This standard
sets no coverage threshold.

<a id="go-tests"></a>

### Go

Use the standard library `testing` package. Keep helpers in the package's
`_test.go` files. Exercise HTTP with `httptest.Server` against a real
`pgxpool`. Database behavior runs against real Postgres.

Database-backed tests fail when `TEST_DATABASE_URL` is unset. They do not
skip. `PARLEY_SKIP_DB_TESTS=1` is the only opt-out, and it is parsed strictly.
Accepted values are listed in [CONTRIBUTING.md](CONTRIBUTING.md). CI rejects
the variable and any skipped test. When you report a passing run, say whether
the database was set and whether the opt-out was used. A pure test may skip
the database. Its report must still say that the database suite was not run.

`-p 1` is required. Packages share one test database and migrate it. See
[Test resources](#test-resources) for memory and worker bounds.

A handler test builds its own `api.Options`, so it cannot prove the binary
wires a field. An `api.Options` field is inert unless `cmd/parley` maps it.
Wire new fields in `apiOptions` and cover that mapping from `cmd/parley`,
including `cmd/parley/plugin_wiring_test.go`, which enumerates exported fields.
The same rule applies to any configuration `main` passes through a struct
literal.

A guard's test must fail when the guard is broken. `scripts/guard-mutation.sh`
is that check. Moving a line a mutation anchors on means moving the mutation
with it.

<a id="test-resources"></a>

### Test resources

Before running tests, choose an enforced memory budget that covers
subprocesses, and use finite worker counts.

Prefer a shared cgroup, container, or systemd limit. When that is unavailable,
document a validated inherited process memory limit and bound subprocess and
worker counts. That fallback applies per process. It is not a shared pool.
`GOMEMLIMIT`, or a Node heap limit, does not by itself bound the whole run.

Go uses `-p 1` and, where a package starts its own workers, an explicit
in-package concurrency bound. Frontend runs set a finite worker count. Avoid
overlapping large suites.

The execution procedure is a bounded recipe for the environment you are using.
An illustrative command with no memory or worker bound is not that procedure.
This requirement stands on its own. It does not claim that current CI already
applies these bounds.

<a id="ts-tests"></a>

### Frontend

The frontend suite is Vitest, jsdom, and Testing Library. Run it with
`npm test` from `web/`. Tests sit beside their subject as `*.test.ts` or
`*.test.tsx`. `src/test/render.tsx` supplies the providers screens assume. The
suite stays thin: no jest-dom matchers and no Vitest `globals`. The test
TypeScript project remains part of type-checking.

Accessibility uses axe-core. `src/test/axe.ts` exposes `expectNoViolations`,
and a component that owns fetches asserts in its own test, where its mock
already exists. jsdom has no layout, so it does not check color contrast or
target size. Those need a real browser.

CI runs this suite with `npm test` in the `web` job. A later split of that
job must keep the behavior tests.
A build and lint job alone does not replace them.

### Leaves

Prefer a public behavior over an incidental snapshot, a log-wording assertion,
or the shape of a helper. A constant or a log line still deserves a test when
a product or security invariant depends on it. Test a SQL claim with SQL.
These rules are not grounds for deleting a negative test that still has no
equivalent.

<a id="lint-policy"></a>

## Lint policy

Adopted checks are `gofmt`, `go vet ./...`, oxlint via `npm run lint`, the
TypeScript build, actionlint on `.github/workflows`, and shellcheck on the
tracked `*.sh` files under `scripts/`, `site/scripts/`, and `deploy/`.
`gofmt` and `go vet` run in the `go` job. `npm run lint` runs in the `web`
job. actionlint and shellcheck run in the `dco` job. actionlint keeps
`-shellcheck=` and `-pyflakes=` empty, so workflow `run:` blocks are outside
this shellcheck gate. shellcheck is version 0.9.0 from the ubuntu-24.04
image. It follows each file's shebang and `source` directives, from the
repository root, with `--norc`. shellcheck has no severity cutoff.
Behavioral suites and security controls are separate checks. Workflows and
config files show where each command runs. This file does not drive CI, and
it is not a catalog of image, release, Helm, or DCO jobs.

A new analyzer, wrapper, formatter, or blocking threshold needs its own issue,
a compatible pinned toolchain, a review of the findings, measurements of
execution time and resources, and a scoped decision to adopt it. Staticcheck,
including its SA checks, and type-aware rules for unhandled promises are
candidates for that kind of trial. They are not gates. A findings inventory is
allowed. A bulk suppression file whose purpose is to hide defects is not the
end state. Adopting Staticcheck keeps `go vet`. Adopting type-aware lint keeps
`tsc -b`. A second compiler-diagnostics pass needs its own justification.

oxlint warnings have a ceiling: `npm run lint` passes `--max-warnings` from
`web/package.json` and fails when the count rises above it. A change that
fixes warnings lowers the ceiling to the new count in the same pull request.
A change that adds warnings fixes them instead of raising the ceiling. The
ceiling counts the warnings the current configuration already reports; it
does not turn any rule into an error, and it is not the adoption of a new
analyzer.

Web CI also checks each diagnostic's primary span against added or edited
lines and the retained lines next to a pure deletion. It reads source
positions from the candidate commit and requires a clean web checkout. The
warning ceiling still applies to the entire lint run.

The repository has no golangci-lint config. Adding one is a new tool, so it
needs the issue and the measurements above. Folding a new linter into an
unrelated change is out of scope. This standard sets no coverage gate, no
prose linter, and no second JavaScript lint stack.

<a id="language"></a>

## Language

Write US English (en-US) in UI copy, consent text, errors, comments, and docs.
No en-GB spellings. This standard adds no prose linter.

<a id="scope"></a>

## Changes

One concern per pull request. Leave unrelated refactors, repo-wide
reformatting, and speculative abstractions out of the change. A new
dependency, lint tool, or large change needs an issue before code is written.

A behavior change updates the affected public docs in the same pull request.
That duty is broader than defaults, limits, and security properties. Those
three also require the relevant `site/` page in that same pull request, and
its `VerifiedStamp` when that page has one. When no public doc is affected,
say so briefly in the review.

Report the verification you ran. Name the commands, whether
`TEST_DATABASE_URL` was set, any skip opt-out, the memory and concurrency
bounds, and the limits of what you could not run. Procedure for commits,
sign-off, and branches stays in [CONTRIBUTING.md](CONTRIBUTING.md). Read it
when you do those things.

<a id="not-here"></a>

## Not part of this standard

Incident history, route catalogs, lock identifiers, the operator configuration
reference, the assurance register, generated consent wording, release and
screenshot procedure, and the full CI job inventory already have owners.

Adopting a design-system package, React Compiler, a second Go
module, a route-chunk strategy, new dependency automation, or a permanent
analyzer ban would each be its own decision. This standard does not make those
decisions.
