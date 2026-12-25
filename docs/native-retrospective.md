# Native retrospective decision (#1210)

Use a distinct instance-wide kind, `core.retro`, so every space can create a
board without operator setup. Preserve the 23 room actions of the first-party
0.5.0 ceremony. The [action and limits table](../site/src/content/docs/features/retrospective.mdx#actions-and-limits)
records their names, roles and bounds.

## Source map

Source paths refer to `plugins/retrospective/` at revision `2f6e6dc8`.
They remain useful after removal of the bundled plugin.

| Plugin source or grant | Native replacement |
| --- | --- |
| `manifest.json` and `session:act` | `internal/retro/state.go` registers the POST verbs and facilitator flags with the core dispatcher. `routes.go` checks access again inside the active session transaction. |
| `kv` scoped to `board`, `guest.js` | `internal/store/sessions.go` creates a board with its session. Migration 0076 makes board lifetime follow the session. The server clock replaces the guest clock. |
| `board.js` and `board.test.mjs` | `internal/retro/board/` owns the document, rules, limits and tests. Action fields distinguish omitted keys from explicit null for votes and moves. |
| `session:read` and frame projection | `board.State` supplies the shared HTTP, socket and CSV view. `ForGuest` filters link viewers. Private votes and sticker attribution stay in storage. |
| `session:history` | `retro_predecessors` records the single successor. `Open` supplies unresolved items and the new board stores decisions with their origin. |
| `slots.json`, `ui/bridge/`, `ui/features/` and `ui/components/` | `web/src/pages/SessionPage.tsx` mounts `RetroRoom.tsx` with the shared room connection. `RetroRoomStickers.tsx` and `RetroRoomArt.ts` render the sticker set. |
| `guest.test.mjs` and `ui.test.mjs` | `internal/api/retro_test.go`, the link verb matrix, `RetroRoom.test.tsx` and `web/scripts/retro-smoke.mjs` cover native behavior. Bundle and iframe packaging checks retire separately. |

## Meeting behavior

| Behavior to retain | Native implementation |
| --- | --- |
| Write, group, vote and decide in any order | The React room offers movement, local sorting, shared ranking, stickers, linked actions and a server timer. The server checks authorship, sticker ownership and facilitator privileges. |
| Hide authors until reveal, then allow concealment | Project only displayable fields. Withhold voter and sticker owner identities throughout. Narrow revealed authors to the guest roster and exclude history for guests. Refuse a new note or an edit sent as `authorsHidden` once authors are revealed. The check uses the locked session row, so a reveal cannot land between it and the save. |
| Carry work across meetings | Claim the latest ended native room in the same space during creation. A unique claim prevents duplicate successors even after successor deletion. Save decisions in the new room. |
| Persist through reconnect, close and reopen | Serialize edits on the active session row. Commit the board, reveal flag and session version together before broadcasting. Keep ended rooms read-only. |

Migration 0076 stores a schema-versioned JSON document per session. This keeps
cross-card changes atomic and replaces the plugin's shared storage quota with
per-board limits. The room uses the session dispatcher and ordinary WebSocket
updates. The plugin host, grants, frame and key-value store stay independent.

Parity covers meeting behavior. The native interface has its own controls and
the CSV uses rows for notes, actions and follow-ups. It reports projected data
only. The transition uses coexistence. Existing plugin rooms keep their URLs,
provider, storage and grants. New native rooms have separate history. No
automatic conversion or CSV import is planned for this transition. Rollback
requires the pre-upgrade backup and matching build. See the
[upgrade and optional cleanup procedure](../site/src/content/docs/features/retrospective.mdx#upgrading).

## Transition checks

Migration 0076 reserves `core.retro` for the native provider. A conflict
aborts the migration. Never claim a legacy kind by its display name. The
[database fixtures](../internal/db/native_retro_test.go) exercise both the
default and a second org as legacy owner, pinned and disabled installs,
repeated upgrades, recovery from a pre-upgrade copy and a conflicting
provider. The fixtures check database preservation using synthetic bundles.
They do not execute an operator’s archived plugin or an older binary.

A PostgreSQL 16 recovery exercise on December 22, 2026 used the 0075
fixtures with the migrations from `541b1898`. For each owner, a custom-format
`pg_dump` taken before upgrade was restored with `pg_restore -e` into an
empty database. The old migration set accepted the restore and refused the
upgraded schema. Two forward runs preserved the legacy room, link, board,
grants, bundle bytes, pins and enabled states. Native boards could be created
in both orgs. The automated regression test uses a database template for
the pre-upgrade copy.

| Control | Checks for native Retro |
| --- | --- |
| P-01 · Tenant isolation | [Space-local predecessor claims](../internal/store/retro_test.go) cover matching slugs across orgs, simultaneous successors and deletion. [Room access](../internal/api/retro_controls_test.go) checks HTTP, CSV and WebSocket admission from another org. |
| P-02 · Permissions | [Handoff and removal](../internal/api/retro_controls_test.go) check the former facilitator’s authority and access after removal. [Guest actions](../internal/api/retro_test.go) cover reveal and follow-up denials. |
| P-03 · Projection | [HTTP and CSV](../internal/api/retro_test.go) check reveal and concealment. [Second-replica sockets](../internal/api/retro_controls_test.go) check member and guest authorship, vote privacy, history and reconnects. |

The [v0.36.1 release inventory](https://github.com/Lets-Parley/Parley/actions/runs/50974350654/job/157379760556)
passed the [browser smoke test](../web/scripts/retro-smoke.mjs) on both the
standard and FIPS images. The [room tests](../web/src/pages/RetroRoom.test.tsx)
also exercise keyboard movement and focus after reopening.

These checks cover the transition. They do not establish every permission
or projection invariant across the product. The [control register](security/control-register.csv)
retains its broader verification requirements.
