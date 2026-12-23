# Open-source practices checklist

Reviewed December 12, 2026 against [Parley source at `55f09a6`](https://github.com/Lets-Parley/Parley/tree/55f09a6c82a1035bca244726e4912df3f00462b9). The next review is tracked in [#1263](https://github.com/Lets-Parley/Parley/issues/1263). Dates in the table are public evidence checks.

| Practice | Dated evidence | Responsible role | Remaining gap |
| --- | --- | --- | --- |
| Release notes and artifact integrity | 2026-12-12. [v0.27.0](https://github.com/Lets-Parley/Parley/releases/tag/v0.27.0), the latest release at review time (2026-12-12), has a generated PR list and a publication receipt. All 14 attached asset byte sizes and SHA-256 digests matched GitHub release metadata. | Release maintainer | Write an operator summary for each release and record the clean-machine upgrade and restore results. Establish full inventory and signing verification. [#842](https://github.com/Lets-Parley/Parley/issues/842), [#1255](https://github.com/Lets-Parley/Parley/issues/1255), [#1256](https://github.com/Lets-Parley/Parley/issues/1256) |
| Continuity | 2026-12-12. The temporary solo-owner exception deadline was 2026-09-17 and has expired. Releases have continued since; adding a second owner is tracked in #1245. See [Governance](../../GOVERNANCE.md). | Project lead | Confirm current backup access privately, exercise recovery, and publish the dated outcome. [#1245](https://github.com/Lets-Parley/Parley/issues/1245) |
| Independent review | 2026-12-12. [Main branch rules](https://github.com/Lets-Parley/Parley/rules?ref=refs%2Fheads%2Fmain) permitted zero approving reviews and had code-owner approval disabled. [CODEOWNERS](../../.github/CODEOWNERS) identifies a team. | Project lead | Confirm staffed coverage, exercise the gates, and report the rolling measure. [#1246](https://github.com/Lets-Parley/Parley/issues/1246) |
| Contributor setup and public support | 2026-12-12. [Contribution guide](../../CONTRIBUTING.md), [support routing](../../SUPPORT.md), [bug form](../../.github/ISSUE_TEMPLATE/bug.yml), and [feature form](../../.github/ISSUE_TEMPLATE/feature.yml) exist. GitHub's [community profile API](https://api.github.com/repos/Lets-Parley/Parley/community/profile) returned an empty issue template field despite the YAML forms. | Maintainer | Verify a clean setup and sample public report responses in the applicable window. [#1252](https://github.com/Lets-Parley/Parley/issues/1252) |
| Tests and static analysis | 2026-12-12. [CI](https://github.com/Lets-Parley/Parley/actions/runs/48936221208) and [CodeQL](https://github.com/Lets-Parley/Parley/actions/runs/48936221220) passed on the reviewed revision. [Code standards](../../CODE_STANDARDS.md#testing) define when to add regression coverage. | Maintainer | Check recent major feature changes for adherence to the test policy. Track bounded property tests in [#1262](https://github.com/Lets-Parley/Parley/issues/1262). |
| Fixture provenance | 2026-12-12. [#1261](https://github.com/Lets-Parley/Parley/issues/1261) identifies two committed SDK Wasm golden files used to test SDK behavior. Scorecard's Binary-Artifacts check detects binaries in the tree. | SDK maintainer | Rebuild both fixtures from recorded source and toolchain and compare bytes. |
| Dependency response | 2026-12-12. [Dependabot configuration](../../.github/dependabot.yml) covers repository dependency updates. The Scorecard scan reported three known dependency vulnerabilities. | Maintainer | Review affected builds and track remediation, including the documentation build advisories in [#1260](https://github.com/Lets-Parley/Parley/issues/1260). |
| Private vulnerability reporting | 2026-12-12. [Security policy](../../SECURITY.md) lists private channels and response targets. | Project lead | Verify privately whether actual initial responses met the upstream 14-day criterion in the last six months, or document why the criterion is inapplicable. Keep submissions and personal information private. |

## Temporary site SVG override

`site/package.json` overrides SVGO's `css-select` and `css-what` so the docs build
resolves no version affected by the three advisories in
[#1260](https://github.com/Lets-Parley/Parley/issues/1260). The override stays until a
released SVGO accepts `css-what` 8.1.0 or later
([upstream change](https://github.com/svg/svgo/pull/2357)). On December 23, 2026 that
change was still open and the latest release was SVGO 4.1.0.

The maintainer responsible for dependency response rechecks by **January 18, 2027**. If
the override is still needed then, record the next date here.

To remove it, delete the `svgo` entry under `overrides`, regenerate the lockfile and run a
clean `npm ci` in `site`. `npm ls css-what --all` must show 8.1.0 or later on every path,
`npm audit` must report none of the three advisories, and `npm run build` must pass with
SVG styling intact.

## Scorecard snapshot

The [Scorecard result for `55f09a6`](https://api.securityscorecards.dev/projects/github.com/Lets-Parley/Parley?commit=55f09a6c82a1035bca244726e4912df3f00462b9) at **2026-12-12 05:27:55 UTC** was **7.3/10**. Confirm the payload reports commit `55f09a6c82a1035bca244726e4912df3f00462b9` and compare it with the commit on each Actions run before interpreting the result. `CI-Tests` and `SAST` were unavailable (`-1`) because the scanner reported a GitHub API access error. The same-revision Actions evidence is linked in the table. The `Fuzzing` and `CII-Best-Practices` checks scored zero. The `Code-Review` check counted 0/30 approved changesets under its own method. The `Signed-Releases` check sampled five releases and detected signed artifacts. Use the per-release inventory for deployment decisions.

## Passing badge decision

**December 12, 2026 — defer application.** The [OpenSSF Passing criteria](https://www.bestpractices.dev/en/criteria/0) require, among other items, human-readable release notes (`release_notes`), evidence that tests accompany recent major changes (`tests_are_added`), and a record of applicable initial vulnerability response times (`vulnerability_report_response`). The current evidence has gaps in all three areas. At the next review, verify that evidence, check the remaining Passing criteria individually against dated references, and record a new decision in #1263.
