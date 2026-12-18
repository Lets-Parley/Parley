# Contact-solver sweep

Compares engines that resolve contacts between thrown discs on identical
scenarios (#1501 phase 1, issue #1502). Candidates: **C** (`throw.ts`, status
quo), **A** (in-house sub-step solver), **B** (Planck.js adapter), **B2** (`throwB2.ts`: physics-first on Planck, no scripted seat; `SWEEP_ENGINE=b2`). A candidate
exports the same API as `throw.ts`; the sweep needs `createWorld`, `addDisc`,
`stepWorld`, `columnOf`, `restY`, `DISC`, `COLUMN_GAP`, `THROW_G` (the
`SweepEngine` type in `throwSweep.ts`).

## Run

```sh
cd web
systemd-run --user --scope -q -p MemoryMax=5G -p MemorySwapMax=0 \
  env NODE_OPTIONS=--max-old-space-size=3072 SWEEP_REPORT=1 SWEEP_ENGINE=throw \
  npx vitest run src/lib/motion/throwSweep.test.ts --maxWorkers=2
```

`SWEEP_REPORT=1` prints a table and writes `web/throw-sweep.<engine>.json`
(git-ignored). Register a candidate by adding one line to `ENGINES` in
`throwSweep.test.ts` and its overlap limit to `LIMITS`.

Scenarios live in `throwFixtures.ts`, which `throw.test.ts` imports too, so the
tests and the sweep share one fixture source. Runs are fixed-seed (`mulberry`).

## Scenario groups

- `390-sweep`: throw.test.ts's seeds 1, 7, 1162, 1434, 1795 at every 390 seat (a self emote, then three from other seats), plus Derek to Carrie.
- `390-named`: #1409's seeds. 5719 is pinned in throw.test.ts (Derek, from Yolanda, Meghan, Kyle, Carrie). 337, 482 and 596 are not pinned anywhere in the repo, so they are the tight `arrivals()` draw at Derek (the seat beside the right rail); an assumption.
- `390-arrivals`, `390-arrivals-staggered`: `arrivals()` seeds 1 to 12 at every seat.
- `1440-burst`: four discs at each of the 1440 seats, seeds 1 to 12, one in four placed.
- `1440-up`: a throw up from the bottom center to Yolanda and Meghan, seeds 1 to 5.
- `390-up-far`: the same upward throw to Yolanda and Derek (171 and 257px sideways under the same 32px of headroom), seeds 1 to 5. Not `up`, so the #1409 set stays ten.
- `390-up`: #1409. At 390x844 the thrower sits in the bottom row (Meghan) and throws to Carrie or Kyle above, seeds 1 to 5. Heads are built as `seat()` does: felt clips x 22..368, top 22, cap 2, no `sky`.
- `cost-390`, `cost-1440`: twelve discs, one a tick.

## Engine-independent metrics (asserted for every candidate)

Computed only from where the discs are painted and from the heads' clips.

| Metric | Definition | Pass |
| --- | --- | --- |
| `railX` | steps a disc's center is outside `xmin + DISC/2 .. xmax - DISC/2` | 0 |
| `ceilFlight` | steps a center is above the flight ceiling: `sky + DISC/2` if the head has a sky, else `top + DISC/2` | 0 |
| `ceilRest` | steps a disc at rest (3 steps under 0.05px) is above `top + DISC/2` | 0 |
| `energyGain` | steps where a disc with no contact this step or the last has `E = step^2/2 - g*y` rise by more than 1e-6, `step` being its displacement that step (y is down, so `-g*y` is potential). Free flight loses `g^2/2` a step, so a gain is energy from nowhere. Contact steps are exempt: a bounce, push, or dish slide is the engine's to account for. | 0 |
| `cleared`, `clearFrames` | every disc is removed before the run ends; the frame it empties, after the last throw | cleared |
| `maxJump` | largest one-step vertical move of a disc after its second step, rolling excluded (throw.test.ts's 1440 check, 22px) | under 22 |
| `overlapSettled` | deepest shortfall under `MIN_PAIR` (21px, COLUMN_GAP less 1) of a pair that meets on one head (both landed, or one under the other, as `belowOf` has it) and stays short for more than 6 steps | see below |

Reported, not asserted: `overlapHead` (the same shortfall, transient
arrivals included), `overlapAny` (any two discs in play, flights passing
each other included), `maxSpeed` (largest one-step displacement; a flight
across a 1440 table is ~54px, so it is not a jump).

Overlap is the number the candidates are compared on. C measures up to
20.68px settled (a leaving disc and the one behind it share a seat for ~20
steps), so C's test holds it to that as a ratchet. A candidate sets its own
limit once the decision names one.

## Seat checks (engine-independent, asserted for A, reported for C)

Computed from painted positions and angles only (`spinStill`) or from the first flown disc of a scenario (`seat`).

| Metric | Definition | A |
| --- | --- | --- |
| `spinStill` | steps after first contact where a disc in a seat (mode `air`) turns more than 0.5 degrees while moving under 0.1px sideways | 0 |
| `seat.cross` | sign changes of `x - head.cx` after touchdown (a lone disc) | at most 1 |
| `seat.peak` | farthest `|x - head.cx|` from touchdown to 66 steps after (THROW_HOLD_MS) | reported |
| `seat.finalX`, `seat.finalAng` | `|x - head.cx|` and `|ang|` 66 steps after touchdown, or at the last step still in a seat | at most 3px and 3 degrees (lone discs) |
| `seat.settleFrames` | steps from touchdown until both stay within those bounds (-1: not by the end) | reported |
| `seat.arrival` | `hit.speed / |hit.vx|` at first contact: normal over tangential speed (engine state) | reported |

A lone disc is one flown disc and nothing else (`lone`): only it has a seat to itself, so the cross and final checks are
asserted there (390-up, 390-up-far, 1440-up, and the Derek to Carrie bursts of 390-sweep) and reported elsewhere.

## Model-specific metrics (reported; throw.ts's state)

`restOffset` (largest `|x - head.cx|` of a disc asleep on a head), `spacingMin`
and `spacingMax` (distance between neighbors of one column, both asleep, against
`COLUMN_GAP`), `maxResting` against the head's `cap`, and `keGain` (steps the
engine's own `stepWorld().ke` rose, asserted 0 for C only: throw.test.ts's 1e-9
bound). A candidate with a different resting model reports these without
failing on them.

## #1409 upward throw

`up` on a `390-up` scenario: `apex` (rest y less the lowest y reached before
first contact), `rebound` (rest y less the highest point after first contact,
until asleep or 40 steps), `touchdown` (`d.hit.speed`, else the contact step's
vertical move), `frames` (the step of first contact). Rest is the y where the
disc first sleeps.

## Cost

Mean and p99 wall time of one `stepWorld` call over a 12-disc burst, five
repeats after a warm-up, via `performance.now` in Node. This is unthrottled
desktop-class Node; the 4x CPU throttle budget (under 4 ms) is measured
separately in the browser demo.
