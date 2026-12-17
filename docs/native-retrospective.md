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
| Hide authors until reveal, then allow concealment | Project only displayable fields. Withhold voter and sticker owner identities throughout. Narrow revealed authors to the guest roster and exclude history for guests. |
| Carry work across meetings | Claim the latest ended native room in the same space during creation. A unique claim prevents duplicate successors even after successor deletion. Save decisions in the new room. |
| Persist through reconnect, close and reopen | Serialize edits on the active session row. Commit the board, reveal flag and session version together before broadcasting. Keep ended rooms read-only. |

Migration 0076 stores a schema-versioned JSON document per session. This keeps
cross-card changes atomic and replaces the plugin's shared storage quota with
per-board limits. The room uses the session dispatcher and ordinary WebSocket
updates. The plugin host, grants, frame and key-value store stay independent.

Parity covers meeting behavior. The native interface has its own controls and
the CSV uses rows for notes, actions and follow-ups. It reports projected data
only. There is no CSV import, plugin conversion or rollback. Existing plugin
installs and histories keep their original identity. See the
[upgrade and optional cleanup procedure](../site/src/content/docs/features/retrospective.mdx#upgrading).

## Verification scope

Controls P-01 through P-03 remain **implemented but unverified**. Review
same-space claims, cross-org isolation, role changes and guest access, then
compare HTTP, WebSocket and CSV views before reveal, after reveal and after
concealment. Include reconnects, concurrent edits, close and reopen, removal
and a second replica. The [register](security/control-register.csv) tracks
implementation references. This decision records no test outcome.
