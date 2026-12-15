# Parley frontend

Vite + React + TypeScript. `npm run build` writes `dist/`, which `go:embed`
compiles into the Parley binary — there is no second service in production, and
a stale `dist/` means the binary serves a stale UI.

Start with the [first build and tests](../CONTRIBUTING.md#first-build-and-tests)
from the repository root. Use these commands in `web/` during frontend work.

```sh
npm ci
npm run build     # required before `go build` / `go test ./...`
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

## Notices shipped with the web app

The production build writes `third-party-notices/` into the same embedded
asset tree as the app. On a running install, open
`/third-party-notices/NOTICE.txt` for art and asset credits,
`/third-party-notices/fonts.tsv` for the byte-matched font inventory, and
`/third-party-notices/javascript-licenses.md` for bundled dependencies.
The font inventory names the accompanying full license texts. These
files are also available in the container at `/third-party-notices` and
in the release attachment named `parley-vX.Y.Z-web-notices.tar.gz`. The release
job compares the archive with the notices in both standard and FIPS images
for `linux/amd64` and `linux/arm64` before attaching it.

The inventory includes the two fonts copied from `public/embed-fonts/`
as well as fonts emitted by Vite. Instrument Sans is used by the embeds.
For the standalone app, only the fonts imported into its production build
are included. Site-only assets, the Storybook build, development tools, Go
modules, and base-image packages have separate distribution paths and scope.
Update the pinned digest and accompanying license when replacing the
Instrument Sans binary. The file bytes must match the approved source,
regardless of changes to Vite-generated filenames.
