# Throw sweep

Runs the throw engine (`throw.ts`, physics-first on Planck.js) over fixed
scenarios and asserts the engine-independent invariants (#1501). The engine
was chosen in #1502 against two others on these same scenarios. The sweep
drives `createWorld`, `addDisc`, `stepWorld`, `columnOf`, `restY`, `DISC`,
`COLUMN_GAP` and `THROW_G` (the `SweepEngine` type in `throwSweep.ts`).
`THROW_G` is derived in `world.ts` terms: `WORLD_G` x `THROWS_PX_PER_M`, per frame squared.

## Run

```sh
cd web
systemd-run --user --scope -q -p MemoryMax=5G -p MemorySwapMax=0 \
  env NODE_OPTIONS=--max-old-space-size=3072 SWEEP_REPORT=1 \
  npx vitest run src/lib/motion/throwSweep.test.ts --maxWorkers=2
```

`SWEEP_REPORT=1` prints a table and writes `web/throw-sweep.throw.json` and
`web/throw-sweep.lone.json` (git-ignored). `SWEEP_DEEP=1` runs the seeded groups
at 60 seeds instead of 12 (1,151 scenarios, about 10 seconds), as the old
suite's 5,000-burst fuzz did; it holds the same invariants.

Scenarios live in `throwFixtures.ts`, which `throw.test.ts` imports too, so the
tests and the sweep share one fixture source. Runs are fixed-seed (`mulberry`).

## Scenario groups

- `390-sweep`: the old engine's test seeds 1, 7, 1162, 1434, 1795 at every 390 seat (a self emote, then three from other seats), plus Derek to Carrie.
- `390-named`: #1409's seeds. 5719 was pinned in the old engine's tests (Derek, from Yolanda, Meghan, Kyle, Carrie). 337, 482 and 596 are not pinned anywhere in the repo, so they are the tight `arrivals()` draw at Derek (the seat beside the right rail); an assumption.
- `pinned`: seeds the old engine pinned as regressions (3846, 7043, 11255 at 390; 128, 6643, 9556 as `arrivals()` at Derek; 16 at the 1440 top center). `throw.test.ts` holds each to the invariants below.
- `390-arrivals`, `390-arrivals-staggered`: `arrivals()` seeds 1 to 12 at every seat.
- `1440-burst`: four discs at each of the 1440 seats, seeds 1 to 12, one in four placed.
- `1440-up`: a throw up from the bottom center to Yolanda and Meghan, seeds 1 to 5.
- `390-up-far`: the same upward throw to Yolanda and Derek (171 and 257px sideways under the same 32px of headroom), seeds 1 to 5. Not `up`, so the #1409 set stays ten.
- `390-up`: #1409. At 390x844 the thrower sits in the bottom row (Meghan) and throws to Carrie or Kyle above, seeds 1 to 5. Heads are built as `seat()` does: felt clips x 22..368, top 22, cap 2, no `sky`.
- `flick-390`, `flick-1440` (#1521): one flown disc per flick, `ang` {-15, -8, 0, 8, 15} x `spd` {75, 100, 130} x seat pair x seeds 1 to 3. At 390: the #1409 upward pairs (Meghan to Carrie and Kyle), Meghan to Derek, Derek to Carrie, Kyle to Yolanda. At 1440: you to topC and L (upward), L to R, TR to BL. The engine caps `spd` at 125 (`FLICK` in `throw.ts`), so the 130 bin flies at 125. `flick-held-*` throws a 125% flick at +-15 degrees onto a head already holding a placed disc; `flick-rail-*` flicks toward a side rail.
- `cost-390`, `cost-1440`: twelve discs, one a tick.

## Engine-independent metrics (asserted)

Computed only from where the discs are painted and from the heads' clips.

| Metric | Definition | Pass |
| --- | --- | --- |
| `railX` | steps a disc's center is outside `xmin + DISC/2 .. xmax - DISC/2` | 0 |
| `ceilFlight` | steps a center is above the flight ceiling: `sky + DISC/2` if the head has a sky, else `top + DISC/2` | 0 |
| `ceilRest` | steps a disc at rest (3 steps under 0.05px) is above `top + DISC/2` | 0 |
| `energyGain` | steps where a disc with no contact this step or the last has `E = step^2/2 - g*y` rise by more than 1e-6, `step` being its displacement that step (y is down, so `-g*y` is potential). Free flight loses `g^2/2` a step, so a gain is energy from nowhere. Contact steps are exempt: a bounce, push, or dish slide is the engine's to account for. | 0 |
| `cleared`, `clearFrames` | every disc is removed before the run ends; the frame it empties, after the last throw | cleared |
| `maxJump` | largest one-step vertical move of a disc's mass after its second step, while it flies to or sits on its head (throw.test.ts's 1440 check, 22px). A `free` disc, off its head and falling behind the seats, is not held to it: a 1440 flight at up to 42px a step can knock one off downward, and it falls past 22px a step (#1507); `energyGain` holds its contact-free steps | under 22 |
| `overlapSettled` | deepest shortfall under `MIN_PAIR` (21px, COLUMN_GAP less 1) of a pair that meets on one head (both landed, or one under the other) and stays short for more than 6 steps | at most 2 |
| `maxFlightStep` | largest one-step move of a disc's mass before it first lands (#1521). Under it a flying bullet's continuous collision still meets a landed disc, and it is half Planck's `maxTranslation` (100px a step at 50px a meter), past which Planck would cap the speed | under 76 (`MAX_FLIGHT_STEP`) |
| `tunnel` | flight steps whose segment passes within `DISC/2` of a resting disc on the same head, or drops from over the cup's floor to under it within a disc of the head's middle. Without bullets on flights, 1440 bursts trip it | 0 |
| `restOffset` | largest `|x - head.cx|` of a disc asleep on a head | at most 55, the cup's half width |

Reported, not asserted: `overlapHead` (the same shortfall, transient
arrivals included), `overlapAny` (any two discs in play, flights passing
each other included), `maxSpeed` (largest one-step displacement; a flight
across a 1440 table is ~54px, so it is not a jump).

Transient overlap and the seat checks below are reported, not asserted: the
owner relaxed choreography for physics in #1502, so a disc may rest off center
or tilted, and two may overlap while they meet.

## Flick bins (reported)

Per `flick-*` group, `ang` and `spd`: the share of throws whose disc came to rest in its target's cup (`rested`: 3 steps
under 0.05px, landed, in its seat) against the rest, which missed, glanced off or rolled away. Misses are the physics'
(owner decision, #1501): nothing is asserted on the share.

## Seat checks (reported)

Computed from painted positions and angles only (`spinStill`) or from the first flown disc of a scenario (`seat`).

| Metric | Definition |
| --- | --- |
| `spinStill` | steps after first contact where a disc in a seat (mode `air`) turns more than 0.5 degrees while moving under 0.1px sideways |
| `seat.cross` | sign changes of `x - head.cx` after touchdown (a lone disc) |
| `seat.peak` | farthest `|x - head.cx|` from touchdown to 66 steps after (THROW_HOLD_MS) |
| `seat.finalX`, `seat.finalAng` | `|x - head.cx|` and `|ang|` 66 steps after touchdown, or at the last step still in a seat |
| `seat.settleFrames` | steps from touchdown until both stay within 3px and 3 degrees (-1: not by the end) |
| `seat.arrival` | `hit.speed / |hit.vx|` at first contact: normal over tangential speed (engine state) |

A lone disc is one flown disc and nothing else (`lone`).

## Model-specific metrics (reported; the engine's state)

`spacingMin`
and `spacingMax` (distance between neighbors of one column, both asleep, against
`COLUMN_GAP`) and `maxResting` against the head's `cap`.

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

## Weighted disc (#1505, #1507)

Every disc has its mass below its middle, and the cup a flat floor (`weight` in `throw.ts`). The sweep adds, for
the first flown disc of each scenario (read until it is flicked off):

| Metric | Definition |
| --- | --- |
| `tilt.at1s`, `tilt.atHold` | `|angle|` in degrees 60 and 66 steps after touchdown |
| `tilt.settle` | steps from touchdown until the tilt is under 5 degrees and stays so to the end of the hold (-1: never) |
| upside down | `at1s` or `atHold` over 150 degrees |
| `spinNoTravel` | steps, 12 or more after touchdown, of a landed disc in contact turning over 0.5 degrees while its center moves under a quarter of a roll's `R dtheta` |
| `rockTravel` | the same turning steps with the center moving at least that: rocking while translating, allowed |

`centerOf` gives the mass's position; `energyGain` and `maxJump` read it, since a weighted disc's middle wobbles about
the mass's parabola while it spins. The pass bar is asserted on the 150 lone arrivals (`lone390()`): at least 95% upright by 1.0s, at least 95%
settled before 66 steps (THROW_HOLD_MS), none upside down, no `spinNoTravel`. On the whole list, whose bursts,
stacks and long flights may rest tilted (owner decision, #1505), they are reported only.
