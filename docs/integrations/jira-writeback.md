# Jira estimate write-back: write-capable grants

Decision date: December 14, 2026. Tracks [#766](https://github.com/Lets-Parley/Parley/issues/766)
(phase 1) under the Feature "write estimates back with your own Jira
connection"; phase 2 is [#768](https://github.com/Lets-Parley/Parley/issues/768).

## Decision

Write a saved poker estimate back to Jira with the facilitator's own
per-user OAuth 2.0 (3LO) connection from #1187, asking for the granular scope
`write:issue:jira` on top of `read:jira-work offline_access`. Phase 1 ships
dark: the grant is representable (`jira_user_connections.scopes`,
`grant_generation`), the consent tier rides in the sealed flow cookie, and
`internal/jira` gains `WriteNumber`, `ReadNumber` and `NumberFields`. Nothing in
production calls them, every consent still asks for the read tier, and there
is no profile button.

## Scope evidence

From Atlassian's Jira Cloud platform REST v3 OpenAPI document
(`x-atlassian-oauth2-scopes`), checked December 14, 2026:

| Operation | Classic (Current) | Granular |
| --- | --- | --- |
| `PUT /rest/api/3/issue/{issueIdOrKey}` | `write:jira-work` | `write:issue:jira` (**Beta**) |
| `GET /rest/api/3/issue/{issueIdOrKey}` | `read:jira-work` | nine `read:*:jira` scopes (Beta) |
| `GET /rest/api/3/field` | `read:jira-work` | five `read:*:jira` scopes (Beta) |

The reads use the classic `read:jira-work` the connection already holds. The
write tier asks for `read:jira-work write:issue:jira offline_access`. Whether
Atlassian grants a classic and a granular scope in one consent is not yet
verified; that is the maintainer's manual check (below).

## What `write:issue:jira` unlocks

This is a lower bound. Every operation the document lists with exactly
`write:issue:jira`, all Beta:

- `PUT /rest/api/3/issue/{issueIdOrKey}`: edit any field the user can edit,
  through `fields` or `update`.
- `PUT /rest/api/3/issue/{issueIdOrKey}/assignee`.
- `POST` and `PUT /rest/api/3/issue/archive`, `PUT /rest/api/3/issue/unarchive`.
- `POST` and `PUT /rest/api/3/version/{id}/relatedwork`,
  `DELETE /rest/api/3/version/{versionId}/relatedwork/{relatedWorkId}`.

Operations that list `write:issue:jira` with one more granular scope may also
be reachable: `POST /rest/api/3/bulk/issues/delete`, `/bulk/issues/move`,
`/bulk/issues/transition`, `/bulk/issues/fields`, `/bulk/issues/watch` and
`/unwatch` (with `read:issue:jira`), and `POST /issue/{key}/transitions` (with
`write:issue.property:jira`). Whether classic `read:jira-work` satisfies
`read:issue:jira` is unknown, so whether bulk delete, move, transition and
field edits are reachable is unproven until the manual check.

The grant reaches further than Parley uses: Parley's code sends only
`PUT .../issue/{key}` with
`{"fields":{"customfield_N":<number>}}`, and the key, field id and value are
validated before anything is sent. A grant that also holds `write:jira-work`
or any `delete:` scope is not write-capable (`jira.WriteCapable`), because it
is broader than asked for.

## Side effect: watcher email

`PUT /issue/{key}` takes `notifyUsers`, default `true`: "Whether a notification
email about the issue update is sent to all watchers. To disable the
notification, administer Jira or administer project permissions are required."
Parley does not send it, so every write emails the issue's watchers as the
facilitator. The operations and security pages say so.

## Why per-user first

The per-user connection is live, so Jira enforces the facilitator's own
permissions on every write and attributes the edit to them. The org service
account path (#765, #767, PR #823) needs an admin-held credential, a second
identity in Jira's history, and its own custody story; it stays parked behind
this work, not closed.

## Why not `internal/poker/publication`

The publication engine is a preview, approve and run unit for creating work
items. #391 keeps Jira on Save: one number on one existing issue, written as the
saver. Phase 2 queues one row per story on save instead of a publication run.

## Grant identity and revocation

`generation` rotates on every refresh, so it cannot name a grant.
`grant_generation` changes only on connect or reconnect; a disconnect deletes
the row. Phase 2 stamps queued writes with it and drops any that no longer
match. Stored scopes are a hint read from token responses (a refresh that
omits `scope` keeps them); Atlassian enforces the real grant on every call, so
phase 2 treats a 403 as authoritative over `WriteCapable`. Revoking upstream
is seen at the next refresh: an access token already
fetched stays usable until it expires, up to about an hour. A 401 forces one
refresh and one retry; only `invalid_grant` marks the connection for reconnect.

## Parked

Org service account (#765, #767, PR #823), transitions, comments, rank, remote
compare-and-set (#769), editmeta pre-checks, display-name receipts, Data Center.

## Pending manual check (maintainer)

Add `write:issue:jira` to the Atlassian app; consent once with
`read:jira-work write:issue:jira offline_access` (Profile → Jira → **Allow
writing estimates**); record the redacted token
response's `scope` string; write and read back one number on a scratch issue;
try a bulk delete
(`POST /rest/api/3/bulk/issues/delete`) against a scratch issue and record
whether it is refused.
#766 closes only after this.

## Phase 2 status

Shipped as a manual write (#768, plan section 13, PR B): the facilitator
presses **Write to Jira** for one story or every saved estimate, in a live or
ended room (`POST /api/sessions/{id}/jira/write`, `internal/api/jira_write.go`).
It is synchronous and sequential, at most 50 stories and 20 seconds per
request (the rest answer `later`), and a 429 stops it with `try_again` for the
rest. Each story answers `written`,
`replaced`, `conflict` (with Jira's current value), `needs_confirm` (key and
summary of a legacy story), `refused` (with a reason), `try_again`, or
`not_applied` when the readback differs. `stories.jira_last_sent` (migration
0073) holds the last value Jira was read back holding, so only a value set in
Jira asks before it is replaced. The check is a read just before the write;
Jira has no compare-and-set (#769 is parked), so a change in that instant can
be overwritten. There is no queue and no write on save; `grant_generation` stamping
and auto-on-save stay with PR C. The live check above is still manual.

A writer must match the space's saved `jira_cloud_id` against the site chosen on their own connection before writing; a mismatch is refused, never sent.
