# Jira backlog and implementation status · December 22, 2026

The audit covered 21 open GitHub issues mentioning Jira or Atlassian at
`03b86386`. The changes below are tracked in [#1579](https://github.com/Lets-Parley/Parley/pull/1579).
Issue statuses describe GitHub at audit time.

The import and manual estimate loop shipped in [#1187](https://github.com/Lets-Parley/Parley/issues/1187)
and [#768](https://github.com/Lets-Parley/Parley/issues/768). A facilitator
imports keys and summaries, saves estimates locally, then explicitly writes
numeric values. The space owner chooses a site and field. The facilitator
grants write access on their own account. #768 records the v0.31.0 live check.

## Implemented in #1579

- [x] **P0 · Limit publication to approved stories.** Even the single-story
  button previously sent `all: true`. The [client](../../web/src/components/JiraWrite.tsx)
  now submits up to 50 explicit IDs, refs, estimates and revisions. The [handler](../../internal/api/jira_write.go)
  rejects changed or removed stories and estimates awaiting scope review.
  A single database result replaces the loop that could overlook a partial read.
- [x] **P1 · Recheck approvals.** A legacy confirmation names the resolved
  key, site and field. A replacement also names the observed number. The
  [field-specific baseline](../../internal/db/migrations/0079_jira_write_baseline.sql)
  prevents an equal value on a different field from bypassing confirmation.
  A case-only edit of a moved key keeps provenance (#1434).
- [x] **P1 · Reconcile writes.** A retry reads Jira before writing. A match
  skips the PUT without claiming the value. A 429 stops new work and delays
  retry when Jira supplies a delay. The UI drops stale results and offers a
  recheck for refusals and mismatches. [Room tests](../../web/src/pages/PokerRoom.test.tsx)
  cover 101 stories and partial completion.
- [x] **P1 · Keep search and import on the same site.** [Import](../../internal/api/jira.go)
  checks the search site before reading issues. The [lookup](../../internal/jira/search.go)
  follows short pages, deduplicates moved keys and shares a 20-second
  budget with per-key fallback.
  Reconnecting pauses the composer, import and write controls (#1415).
- [x] **Documentation.** Updated the [roadmap](../../ROADMAP.md#L69),
  [decision record](jira-writeback.md), [operator guide](../../site/src/content/docs/operations/jira.mdx)
  and [security evidence](../../site/src/content/docs/security/integrations.mdx).

## Remaining actions

- [x] **P1 · #769, simultaneous submissions.** Upgraded replicas coordinate
  writes across rooms in one organization by site, issue key and field.
  A busy destination requires a fresh read on retry. Independent stories
  can run in pairs. See the [write contract](jira-writeback.md#manual-write-contract).
- [x] **P1 · #769, uncertain delivery.** Retain unresolved writes across
  restarts. Check Jira again and require a fresh decision before writing
  over an unresolved value, including an empty field.
- [ ] **P1 · #769, remaining risks.** Evaluate conditional writes if Jira
  supports them. Include late arrivals and external edits between the final
  GET and PUT in the pilot. Decide which completed receipts to retain and
  how long to keep them.
- [ ] **P1 · #766 and #773.** Retain redacted grant and scratch readback
  evidence, resolve the open scope question, and run a real-team pilot with
  revocation, lost responses and independent verification of Jira history.
- [ ] **P2 · Performance.** Repeat the measurements below for distributions
  and end-to-end completion, including throttling and lost responses. Measure
  import fallback latency. [Story insertion](../../internal/poker/routes.go#L160)
  currently uses a duplicate lookup and an insert or guarded provenance
  update per returned issue. Measure database time for new and duplicate keys
  before changing concurrency.

## Local timing samples

The sequential baseline used one run per combination, using PostgreSQL and an in-process Jira test double
with a fixed delay on each issue request. The first press selected up to 50
new numeric estimates. A successful write used two reads and one PUT. The
101-story rooms produced the same first-batch counts as the 50-story rooms.

| Simulated delay per call | One story | First batch of 50 | Confirmed | Calls | Retry / deferred |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100 ms | 0.32 s | 15.72 s | 50 | 150 | 0 / 0 |
| 250 ms | 0.78 s | 20.01 s | 26 | 79 | 1 / 23 |
| 500 ms | 1.53 s | 20.01 s | 13 | 40 | 1 / 36 |

With two independent stories at a time, the same experiment produced the
following first-batch results. The 101-story rooms again had the same counts.

| Simulated delay per call | One story | First batch of 50 | Confirmed | Calls | Retry / deferred |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100 ms | 0.33 s | 7.87 s | 50 | 150 | 0 / 0 |
| 250 ms | 0.78 s | 19.13 s | 50 | 150 | 0 / 0 |
| 500 ms | 1.53 s | 20.01 s | 26 | 80 | 2 / 22 |

These samples illustrate the deadline. They do not estimate live Jira
latency or production percentiles.

## GitHub disposition

| Issues | Recommended action |
| --- | --- |
| #378 | Keep as umbrella. Check off JQL import. Mark export partial until the owner accepts manual writes or ships automatic publication on consensus. Decide separately on board/sprint picker, description updates, issue creation and status sync. |
| #391, #1363 | #1363 amends #391. Propose consolidating under #1363 and closing #391 for per-user delivery once the owner accepts explicit writes or moves automatic Save and persistent status to a separate ticket. Update #1363 to reflect the decision. |
| #766 | Keep for the outstanding scope review. Record the existing consent and live write evidence in the [decision record](jira-writeback.md#pending-manual-check-maintainer). Verify the redacted scope response and scratch readback evidence separately from the live check. The bulk-delete scope question remains explicitly open. |
| #774 | Retire the superseded service-account checklist. The operator and security guides cover manual per-user writes. Track service accounts under #765 and #767 and the remaining grant evidence under #766. |
| #765, #767, #771 | Keep parked together. Maintainers explicitly retained the service-account option on #765 and #767. Revisit setup guidance only if that path resumes. |
| #769, #773 | Rewrite for manual per-user delivery. Use #769 for conflict and recovery tests. Keep #773 for the [real-team pilot](jira-pilot.md) covering permissions, revocation, failure recovery and independent verification in Jira. One successful live write covers only part of that pilot. |
| #1434, #1415 | Closed by #1579. |
| #1364, #776, #775 | Separate enhancements for ticket detail snapshots, remote scope changes and estimate rationale. Resolve sharing and refresh rules before storing descriptions. Local review enforcement above can ship independently. |
| #383, #385, #788, #798, #845, #846 | Related tracker, planning or site work. Exclude from the Jira completion count. |
| #1187–#1190, #1405, #768 | Already closed as completed. |
| #1191, #772, #770 | Already closed as not planned. Leave closed. |

The audit did not close any issues directly.
