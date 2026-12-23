# Jira Cloud estimate acceptance

Tracks [#773](https://github.com/Lets-Parley/Parley/issues/773) and
[grant evidence for #766](jira-writeback.md#pending-manual-check-maintainer).
The shipped flow uses personal connections and a separate **Write to Jira**
action. The service account and automatic publication on Save are parked.

## Before the pilot

Use an approved scratch project for each Jira Cloud project style, team-managed
and company-managed. Use disposable issues, a numeric field and accounts with
only the permissions needed for each role. Check who could receive notifications
and what automation could run. Never use customer issues for the pilot.

Give each role only the [operator guide](../../site/src/content/docs/operations/jira.mdx)
and the product UI. Recruit at least one unfamiliar participant per role.
Record combined roles and their permissions. Before offering help, ask the
participant to explain who can edit Jira and what has been saved in each system.

## Observed journeys

| Role | Task | Evidence of success |
| --- | --- | --- |
| Operator | Register the app and enable OAuth. Test an account without project edit permission. | The participant identifies the permission boundary and the denied edit leaves Jira unchanged. |
| Space owner | Choose the intended site and number field. Change fields with a review open. | The participant verifies the field ID and no approval carries over to the new destination. |
| Facilitator | Connect for import. Decline a write upgrade, import again, then grant writing. | Import continues after refusal. Writing becomes available only after consent. |
| Participant without Jira | Join and vote while the facilitator imports and writes. | No Jira setup prompt or credential is required to vote. |
| Facilitator | Save, inspect Jira, explicitly publish, correct the estimate and publish again. Repeat in an ended room. | Save is local. A second observer checks the issue history, actor, field and numeric value after each action. |
| New facilitator | Transfer control, disconnect and reconnect. Recheck a changed field and a conflicting number. | Previous approvals cannot authorize the new write. The participant can explain whether a further edit is needed. |
| Facilitator and observer | In an isolated test environment simulate a delay, a rate limit and a lost acknowledgment. Reopen on a second replica. | Local estimates survive. An interrupted write needs a fresh read. Confirming a match causes no second edit. Record any manual entry or late arrival. |

For each journey record build, project style, role, elapsed time, actions, errors,
help requested, recovery outcome and remaining manual work. Retain redacted
evidence of the actual granted scope string separately from Parley's effective
permissions. Keep tokens, codes, cookies, user names and issue content out of
the record. Record whether the team understood watcher notifications and the
difference between saved, confirmed and unresolved estimates.

Repeat with keyboard and screen reader, touch, light, dark and system themes,
supported theme packs, reduced motion, 320 CSS pixels, 200% zoom and 400% reflow.
Check the phone tray, visible focus and restoration, announcements, contrast,
long labels and the ability to continue local work during a slow response.
Record blockers and retest fixes before acceptance.

## Repeatable local checks

Use the [repository test setup](../../CONTRIBUTING.md#tests) with a dedicated
PostgreSQL database. Run from the repository root after building the web app.

```sh
go test -race -p 1 -parallel 2 ./internal/api ./internal/jira -run 'Test(Jira|RefreshCannotEnableEstimateWrite|GrantGeneration|WriteNumber|ReadNumber|EmbeddedRouteTable|LinkGuestRouteTable)' -count=1
cd web
npm test -- --maxWorkers=2 src/components/JiraConnection.test.tsx src/pages/SpaceSettingsPage.test.tsx src/pages/PokerRoom.test.tsx
npm run test:stories -- src/components/JiraConnection.stories.tsx src/components/JiraEstimateField.stories.tsx src/components/JiraWrite.stories.tsx
```

The provider in these tests is simulated. The callback checks use returned
scopes, including broader-than-requested responses. The recovery tests
exercise independent routers, a dropped response, a changed grant, an
interrupted successor and isolation between organizations.

## Local browser observations

In Chromium with simulated Jira responses, the light and dark Storybook
fixtures reproduced two problems at 320 CSS pixels. The **Write to Jira**
disclosure measured 40 px high and a 40-character issue reference pushed
the row button outside the panel. The disclosure now measures 44 px and
the panel's scroll width fell from 248 to 228 px, matching its client width.
On desktop the same panel fits in 312 px. With a delayed response, moving
focus to the next row keeps it there when the first row finishes. The
long-key check also covers confirmation, an unbroken issue summary,
a moved issue and clearing a retry.

The organization and estimate-field selectors originally measured 36 and
40 px high at 320 px. After the change, all sampled setup controls were at
least 44 px high at that width. Eleven profile and field-selection fixtures
in each theme fit without horizontal page scrolling at 320 and 1440 px.
At both widths, the disconnect prompt opened on **Cancel** and Escape
returned keyboard focus to **Disconnect**. These checks cover
isolated components. The fixed phone tray, screen reader behavior, browser
zoom and full theme matrix still need a room-level check.

## Evidence still needed

The maintainer reported consent and an ended-room edit in
[#766](https://github.com/Lets-Parley/Parley/issues/766). The observed team
journeys, independent issue-history checks and complete accessibility matrix
remain open. No bulk deletion is part of this pilot. Keep the mixed grant's
bulk-operation reach unverified until separate evidence establishes it.
