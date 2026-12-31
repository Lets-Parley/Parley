# Parley frontend

Vite + React + TypeScript. `npm run build` writes `dist/`, which `go:embed`
compiles into the Parley binary — there is no second service in production, and
a stale `dist/` means the binary serves a stale UI.

Start with the [first build and tests](../CONTRIBUTING.md#first-build-and-tests)
from the repository root. Use these commands in `web/` during frontend work.

```sh
npm ci
npm run build     # required before `go build` / `go test ./...`
npm run build:demo   # the playable demo page, into dist-demo/; the docs site publishes it at /demo/
npm run dev       # Vite dev server, proxies /api and /ws to :8080
npm test -- --maxWorkers=2   # Vitest
npm run lint      # Oxlint
```

`npm run dev` needs the Go server running on `:8080` for anything past the
landing page.

## Layout

| Path | What lives there |
|---|---|
| `src/pages` | one file per route — `PokerRoom`, `StandupRoom`, `SpacePage` |
| `src/components` | shared UI: `AppShell`, `MemberCard`, timers |
| `src/lib` | API client, WebSocket wiring, derived state (`derive.ts`), `kinds.ts` |

Adding a session kind touches `src/lib/kinds.ts` and adds a page; the Go side
and the migration are covered in
[Adding a session kind](https://www.letsparley.io/project/contributing/#adding-a-session-kind).

`src/lib/links.ts` keeps a signed link's token in the URL fragment rather than
the query string, since a query string reaches the `Referer` header and every
access log along the way.

## Third-party notices

`npm run build` writes `dist/third-party-notices/`: the root `NOTICE`, the licenses
of the bundled npm packages, the font licenses, and `fonts.tsv`, which maps every
font in the build to its license. The build fails on a font it cannot map; add the
package to `scripts/write-third-party-notices.mjs`. A running install serves the
files under `/third-party-notices/`, and the image holds them in the same path.
