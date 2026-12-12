# Governance

Parley is currently a solo-maintainer project. This document records how
decisions are made now and how responsibility expands when another maintainer
joins.

## Roles

- **Contributors** report problems, join design discussions, improve code or
  documentation, and sign off their commits under the Developer Certificate of
  Origin.
- **Maintainers** triage work, review changes, moderate community spaces, manage
  releases, and administer the project repositories and services.
- **The project lead** is the current maintainer and has final responsibility
  when consensus cannot be reached.

Maintainer status is earned through sustained, constructive contributions,
sound technical judgment, dependable review, and conduct consistent with the
[Code of Conduct](CODE_OF_CONDUCT.md). The project lead appoints maintainers in
a public governance issue after describing the candidate's responsibilities.
A maintainer may step down at any time. Removal for inactivity, security risk,
or Code of Conduct violations is documented publicly when privacy and safety
allow.

## Decisions and work tracking

Use [Discussions](https://github.com/lets-parley/parley/discussions) for support,
questions, and proposals that still need design. Once work is accepted and
actionable, track it in an Issue. Substantial changes should have an accepted
Issue before implementation.

Maintainers seek rough consensus, weighing user impact, security, operational
cost, maintenance burden, and alignment with the roadmap. The project lead makes
the final call when consensus is unavailable and records significant decisions
in the relevant Discussion or Issue.

## Changes and releases

All commits require a Developer Certificate of Origin sign-off. Pull requests
must pass the repository's required CI and DCO checks. Today, with one
maintainer, the documented review policy requires zero approving reviews so the
project is not deadlocked; the maintainer must still use pull requests and may
not bypass required checks. This describes the intended repository policy, not
a claim that GitHub settings have already been enabled.

When a second maintainer joins, protected changes require one approval from an
independent member of `@Lets-Parley/maintainers`, as selected by
[CODEOWNERS](.github/CODEOWNERS). The author cannot approve their own change,
stale approvals are dismissed after relevant updates, required conversations
must be resolved, and owners do not bypass the policy.

Releases follow the documented [release and supply-chain
process](https://www.letsparley.io/security/supply-chain/). Security fixes may
use a private fork or advisory until coordinated disclosure, but the resulting
release still follows the normal integrity checks.

### Independent review coverage

On **December 12, 2026**, the public main branch rules required a pull
request, the merge queue, the `required / gate` and `analyze` status checks,
and resolved conversations. Stale-review dismissal was enabled. The number
of required approvals was zero and code-owner approval was disabled.
[Main branch rules](https://github.com/Lets-Parley/Parley/rules?ref=refs%2Fheads%2Fmain)

The project lead owns the review coverage follow-up in
[#1246](https://github.com/Lets-Parley/Parley/issues/1246). The accountable
review team is specified in [CODEOWNERS](.github/CODEOWNERS). Staffed
independent coverage is unverified for identity and authorization, database
migrations, plugins, and releases. Confirm coverage in each area, including
who covers absences, before applying the approval requirement above.

Confirm staffing separately from enforcement. Once the project lead has
confirmed coverage and enabled the actual code-owner approval rule, use a safe
test pull request that changes a CODEOWNERS-covered path. With the required
CI and DCO checks passing, verify that the rules block entry to the merge queue
in each of these cases:

- The pull request has no approval.
- The author attempts to approve their own pull request.
- An independent reviewer outside the applicable CODEOWNERS team approves.

Then confirm that approval from an eligible code owner who is independent of
the author clears the review gate, and that the change can enter the queue when
all other gates pass. Verify that a relevant edit invalidates the approval and
that an unresolved required conversation blocks the change. Record the check
links and outcomes in #1246.

#### Rolling review measure

At each follow-up, record a UTC cutoff. From the
[merged pull requests](https://github.com/Lets-Parley/Parley/pulls?q=is%3Apr+is%3Amerged+base%3Amain),
page through the results for the relevant merge date window. Keep the most
recent 30 merges into `main` before the cutoff by `merged_at` (break ties by
pull request number). Exclude bot accounts and report the actual denominator
if there are fewer than 30 eligible merges. For each pull request, fetch its
final head SHA and its paginated submitted reviews. Count a pull request once
when a human reviewer distinct from the author approved that head on or
before merge and that review was neither dismissed nor superseded by a change
request or a later approval for another revision. Record unavailable review
data separately as unknown.

The first sample used a **2026-12-12 06:00 UTC** cutoff. Its 30 merges span
2026-12-11 18:21:52 UTC (#1177) to 2026-12-12 05:26:34 UTC (#1235). All 30
had zero GitHub review submissions, so the measured result is **0 of 30**
with an independent final-head approval. The measure covers recorded GitHub
approvals. The project lead should publish the first follow-up in #1246
after 30 more eligible merges or when review coverage is confirmed, whichever
comes first.

## Security and conduct

Vulnerabilities are handled under [SECURITY.md](SECURITY.md). Confidential
conduct reports go to
[conduct@letsparley.io](mailto:conduct@letsparley.io) under the
[Code of Conduct](CODE_OF_CONDUCT.md). The project lead handles both today; a
maintainer who is named in a report is excluded from its handling whenever
another eligible maintainer is available.

## Continuity and temporary solo-owner exception

The temporary solo-owner exception expired on **September 17, 2026**. The
December 12, 2026 public-record review found releases published after the
deadline and no dated confirmation of the continuity arrangement. The project
lead owns the private verification and public status update in
[#1245](https://github.com/Lets-Parley/Parley/issues/1245).

If a second trusted owner is absent, routine releases and organization-level
settings changes pause until the second owner is added. Before resuming those
activities, the project lead privately confirms the ownership arrangement,
secured access, and recovery coverage for the repository, package publishing,
domain, and private reporting channels. Emergency actions to contain an active
incident or to recover project access remain allowed. Document them afterward
when doing so is safe.

The project lead schedules a private recovery rehearsal with the authorized
backup after confirming access. Use a disposable or otherwise isolated drill
with no changes to live resources. Cover repository, package, domain, and
private reporting recovery. Record gaps and follow-up privately. Publish the
exercise date, scope, outcome, and next review date in #1245. The project lead
owns repeat exercises after ownership or access changes and at the next review
date recorded in the exercise summary.
