# Jira estimate write-back: write-capable grants

Decision date: December 14, 2026. Tracks [#766](https://github.com/Lets-Parley/Parley/issues/766)
(phase 1) under the Feature "write estimates back with your own Jira
connection"; phase 2 is [#768](https://github.com/Lets-Parley/Parley/issues/768).

## Decision

Write a saved poker estimate back to Jira with the facilitator's own
per-user OAuth 2.0 (3LO) connection from #1187, asking for the granular scope
`write:issue:jira` on top of `read:jira-work offline_access`. The profile offers
**Allow writing estimates** separately from the initial read grant. The
callback reads the requested tier from the sealed flow cookie. A provider
response cannot promote a read request to write. The stored scope list
describes what Parley can use, so it cannot serve as evidence of the exact
scope string Atlassian returned.

## Scope evidence

From Atlassian's Jira Cloud platform REST v3 OpenAPI document
(`x-atlassian-oauth2-scopes`), checked December 14, 2026:

| Operation | Classic (Current) | Granular |
| --- | --- | --- |
| `PUT /rest/api/3/issue/{issueIdOrKey}` | `write:jira-work` | `write:issue:jira` (**Beta**) |
| `GET /rest/api/3/issue/{issueIdOrKey}` | `read:jira-work` | nine `read:*:jira` scopes (Beta) |
| `GET /rest/api/3/field` | `read:jira-work` | five `read:*:jira` scopes (Beta) |

The reads use the classic `read:jira-work` the connection already holds. The
write tier asks for `read:jira-work write:issue:jira offline_access`. The maintainer reported
successful consent and a live write in [#766](https://github.com/Lets-Parley/Parley/issues/766).
The remaining evidence is listed below.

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

## Watcher notifications

Parley leaves `notifyUsers` unset on the
[issue edit](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-put).
Jira may notify watchers according to the site's configuration.

## Why per-user first

The per-user connection is live, so Jira enforces the facilitator's own
permissions on every write and attributes the edit to them. The org service
account path (#765, #767, PR #823) needs an admin-held credential, a second
identity in Jira's history, and its own custody story; it stays parked behind
this work, not closed.

## Why not `internal/poker/publication`

The publication engine is a preview, approve and run unit for creating work
items. A Jira write updates one field on an existing issue when the
facilitator explicitly submits a saved estimate. There is no background queue.

## Grant identity and revocation

`generation` rotates on every refresh, so it cannot name a grant.
`grant_generation` changes only on connect or reconnect; a disconnect deletes
the row. A refresh that omits `scope` preserves the effective scopes.
An explicit empty or non-string scope removes write access. Restoring
write access requires explicit consent.
Drain Jira traffic before upgrading. An old replica handling a callback or
refresh during an import can still persist write access for a read connection.
Existing eligible connections keep their access. Earlier versions did not
persist the requested tier, so operators who need fresh proof of consent
should have users disconnect and reconnect after upgrading every replica.
Atlassian enforces the grant on every call, so Parley treats a 403 as
authoritative over `WriteCapable`. Revoking upstream
is seen at the next refresh: an access token already
fetched stays usable until it expires, up to about an hour. A 401 can trigger one refresh. A reviewed
successor requires a fresh review before resubmission. Only `invalid_grant`
marks the connection for reconnect.

## Parked

Org service account (#765, #767, PR #823), transitions, comments, rank, remote
compare-and-set (#769), editmeta pre-checks, display-name receipts, Data Center.

## Pending manual check (maintainer)

The maintainer reported mixed read and write consent on v0.30.0.
The v0.31.0 check in [#766](https://github.com/Lets-Parley/Parley/issues/766)
covered field selection, confirmation of a legacy story in an ended room,
and the resulting value in Jira. Retain the redacted scope string and scratch
issue readback as evidence. The extent of bulk-delete access remains
unverified. Keep #766 open pending that check. The
[acceptance matrix](jira-pilot.md) distinguishes local evidence from
observations that require a real team and an authorized Jira test project.

## Manual write contract

A facilitator selects up to 50 saved estimates in a live or ended room.
`POST /api/sessions/{id}/jira/write` takes an `items` array. Each item names
the story ID, reference, saved estimate, content revision and scope revision.
An old browser tab must reload to submit the new request format. Finish the
server rollout before enabling writes across replicas. Older servers still
accept implicit batches and cannot validate the new approval format.

The server processes up to two independent stories per request at once within
a shared 20-second budget. Each replica allows at most two Jira write lock
holders across all requests. A story can wait for capacity within that budget.
A 429 prevents the next pair from starting. Check both results in the current
pair before retrying after the indicated delay.

Within one organization, rooms on upgraded replicas coordinate through
PostgreSQL on the Jira site, issue key and field. The writer reads the Jira
field after acquiring the lock and holds it through local verification. If
another writer still holds that lock when acquisition is attempted, the
competing writer gets a retry result and reads Jira again on the next attempt.
A moved key cannot authorize a write to the new key. Recheck the issue
and its binding before retrying.

Before dispatch, Parley commits a separate recovery record for the destination.
It survives a rollback of the lock transaction, a server restart and a lost
HTTP response. Finish upgrading all replicas and reload open tabs before
resuming writes. Older servers do not check these records. Migration 0080
cannot reconstruct attempts made before the upgrade.

On the next authorized attempt Parley reads the field again. If Jira holds
the expected number, Parley can reconcile the attempt without claiming
credit for the edit. Otherwise the facilitator must review the live value,
even when the field is empty. A normal retry or replacement cannot approve
an unresolved attempt. The review names the site, field, issue key, observed
number or explicit null, and the review identifier. Each review is bound to
the submitted story, revisions, estimate, facilitator and Jira grant. If the
observation or approval changes, recheck before proceeding.

A reconnect invalidates the remaining batch. A token refresh for the same
grant can continue ordinary writes. If Jira rejects a reviewed write with
a 401, the facilitator must recheck before sending it again. When Jira
definitively rejects a successor, the earlier unresolved attempt still
requires review. If that successor is itself interrupted, a matching value
alone cannot prove the earlier request has finished. Explicitly confirming
a match clears the warning without another PUT or a new verified baseline.

A review permits a new write. It cannot recall a request still in transit.
A late arrival could overwrite the new value. Another organization and
direct Jira edits also fall outside this coordination.

Confirmation names the site, field and resolved key. Replacement also names
the value the facilitator saw. If Jira already holds the requested number,
`matched` avoids a PUT and leaves ownership unchanged. Only a successful
readback records a new baseline for that issue and field. Pre-upgrade values
without a known field cannot authorize an overwrite. The baseline records the
site, key, field and verified number together so a legacy server updating
only the number cannot transfer approval to another value. A failed readback leaves
delivery uncertain. For a resolved issue the client includes the original
site, field and key in `retry`. That restricts the destination without
authorizing replacement. Parley reads Jira again before any write. A concurrent
edit in the gap between the final read and PUT can still be overwritten.

A writer must match the space's saved `jira_cloud_id` against the site chosen on their own connection before writing; a mismatch is refused, never sent.
