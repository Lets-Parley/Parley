/**
 * Contact-resolution sweep: runs scenarios against any engine that exports
 * throw.ts's API and reports comparable numbers. Engine-independent metrics
 * use only what a painted disc shows (positions, per-step displacement, the
 * heads' clips), so a solver that integrates differently is judged on the
 * same terms as the current one. Model-specific metrics read throw.ts's own
 * state (asleep, landed, hit) and are reported, not asserted, for other
 * engines. Definitions are in SWEEP.md.
 *
 * DOM-free and Node-only: timing uses performance.now, so frame cost under a
 * throttled browser is measured separately in the demo.
 */
import type { Disc, Head, World } from "./throw";
import { ev, mulberry, type Scenario } from "./throwFixtures";

/** What a candidate engine must export: the API throw.ts has, restricted to what the sweep drives. */
export type SweepEngine = Pick<typeof import("./throw"), "createWorld" | "addDisc" | "stepWorld" | "columnOf" | "restY" | "DISC" | "COLUMN_GAP" | "THROW_G">;

/** Center distance a pair of discs on one head keeps (COLUMN_GAP less 1px of slop), as throw.test.ts holds them. */
export const MIN_PAIR = 21;
/** A vertical step this far or more is a jump (throw.test.ts's 1440 sweep; a flight's sideways speed, up to ~54px a step across a table, is not one). */
export const JUMP = 22;
/** Steps a pair may stay under MIN_PAIR before it counts as unresolved (throw.test.ts holds a rail bounce's pair to 6). */
export const SETTLE = 6;
/** A rise in a disc's mechanical energy per step, in px^2 per frame^2, that is not integrator noise. */
export const ENERGY_TOL = 1e-6;
/** A turn this many degrees a step, in a disc that has moved under MOVED px sideways, is rotation without motion. */
export const TURN = 0.5, MOVED = 0.1;
/** Where the final seat is read: this many steps after touchdown (THROW_HOLD_MS, the least a disc is held, before it tips off). */
const HOLD_STEPS = 66;
/** Steps at (almost) no speed before a disc counts as at rest. */
const REST_STEPS = 3, REST_SPEED = 0.05;

export type ScenarioMetrics = {
  id: string;
  group: string;
  /** Engine-independent. */
  railX: number; // steps a disc's center was outside xmin+r..xmax-r
  ceilFlight: number; // steps a center was above the flight ceiling (the sky, or the top clip)
  ceilRest: number; // steps a disc at rest was above the top clip's ceiling
  overlapHead: number; // deepest transient shortfall under MIN_PAIR between discs that meet on one head (landed pair, or one under the other)
  overlapSettled: number; // the same, counting only pairs still short after SETTLE steps
  overlapAny: number; // the same shortfall between any two discs in play, flights passing each other included
  energyGain: number; // steps a disc with no contact gained energy
  maxJump: number; // largest one-step vertical move after a disc's second step, roll excluded
  maxSpeed: number; // largest one-step displacement of any disc, for context
  cleared: boolean;
  clearFrames: number | null;
  /** Model-specific (throw.ts's state). */
  restOffset: number; // largest |x - head.cx| of a disc asleep on a head
  spacingMin: number | null; // closest and farthest center distance between neighbors of one column, both asleep
  spacingMax: number | null;
  maxResting: number; // most discs asleep on one head at once
  cap: number; // the head's declared cap, or null in the stage's default
  keGain: number; // steps the engine's own stepWorld energy report rose (when it reports one)
  /** #1409 (scenarios with `up`). */
  /** One flown disc and nothing else: it has a seat to itself. */
  lone: boolean;
  up?: { apex: number; rebound: number; touchdown: number; frames: number };
  /** Rotation without motion (any disc): steps after first contact with the disc in a seat (mode air) turning more than TURN degrees while moving under 0.1px sideways. */
  spinStill: number;
  /** The first flown disc's seat, from touchdown to rest. `arrival` is vn/vt at first contact (engine state `hit`; null if it never landed). */
  seat: { arrival: number | null; vn: number; vt: number; cross: number; peak: number; finalX: number; finalAng: number; settleFrames: number } | null;
};

export type Cost = { scenario: string; steps: number; meanMs: number; p99Ms: number; maxMs: number };

export type SweepReport = {
  engine: string;
  scenarios: ScenarioMetrics[];
  groups: Record<string, GroupSummary>;
  cost: Cost[];
  breaches: string[];
};

export type GroupSummary = { n: number; railX: number; ceilFlight: number; ceilRest: number; overlapHead: number; overlapSettled: number; overlapAny: number; energyGain: number; maxJump: number; maxSpeed: number; uncleared: number; maxClearFrames: number; keGain: number; spinStill: number; maxCross: number; maxPeak: number; maxFinalX: number; maxFinalAng: number; maxSettle: number; minArrival: number | null };

type Track = { x: number; y: number; a: number; age: number; e: number; contact: boolean; still: number };
/** An angle difference taken the short way round, in degrees. */
const wrap = (a: number) => a - 360 * Math.round(a / 360);

/** A disc's center may go no higher than this in flight: the sky when the head has one, else the top clip. */
const flightCeil = (h: Head, disc: number) => (h.sky !== undefined ? h.sky + disc / 2 : (h.top ?? -Infinity) + disc / 2);
const restCeil = (h: Head, disc: number) => (h.top ?? -Infinity) + disc / 2;

export function runScenario(e: SweepEngine, s: Scenario): ScenarioMetrics {
  const world: World = e.createWorld(), rnd = mulberry(s.seed), D = e.DISC;
  const others = s.seats.filter((o) => o !== s.to);
  // "?" seats are drawn up front, before any launch, as throw.test.ts's burst does.
  const from = s.throws.map((t) => (t.from === "?" ? others[Math.floor(rnd() * others.length)] : t.from));
  const at = new Map<number, number[]>();
  s.throws.forEach((t, i) => at.set(t.tick, [...(at.get(t.tick) ?? []), i]));
  const lastTick = Math.max(...s.throws.map((t) => t.tick));
  const track = new Map<Disc, Track>(), short = new Map<string, number>();
  const m: ScenarioMetrics = { id: s.id, group: s.group, railX: 0, ceilFlight: 0, ceilRest: 0, overlapHead: 0, overlapSettled: 0, overlapAny: 0, energyGain: 0, maxJump: 0, maxSpeed: 0, cleared: false, clearFrames: null, restOffset: 0, spacingMin: null, spacingMax: null, maxResting: 0, cap: s.heads(s.to).cap ?? NaN, keGain: 0, spinStill: 0, seat: null, lone: s.throws.length === 1 && s.throws[0].how === "fly" };
  let flown: Disc | null = null, seatT = -1, side = 0, lastAir: { x: number; ang: number } | null = null, settledAt = -1;
  let probe: Disc | null = null, apex = Infinity, afterTop = Infinity, rest: number | null = null, landedAt = -1, touchdown = 0;

  for (let f = 0; f < s.frames; f++) {
    for (const i of at.get(f) ?? []) {
      const d = e.addDisc(world, ev(`d${i}`, from[i], s.to), s.heads(s.to), s.heads(from[i]), s.throws[i].how, rnd);
      track.set(d, { x: d.x, y: d.y, a: d.ang, age: 0, e: 0, contact: false, still: 0 });
      probe ??= s.up ? d : null;
      if (!flown && s.throws[i].how === "fly") flown = d;
    }
    const res = e.stepWorld(world) as { ke?: { before: number; after: number } };
    if (res.ke && res.ke.after - res.ke.before > 1e-9) m.keGain++;
    const live = world.discs.filter((d) => !d.dead);

    for (const d of live) {
      const t = track.get(d);
      if (!t) continue;
      const dx = d.x - t.x, dy = d.y - t.y, step = Math.hypot(dx, dy), h = d.head;
      t.age++;
      const energy = step * step / 2 - e.THROW_G * d.y;
      if (d.mode !== "still") {
        m.maxSpeed = Math.max(m.maxSpeed, step);
        if (t.age > 2 && d.mode !== "roll") m.maxJump = Math.max(m.maxJump, Math.abs(dy));
        // A disc with no contact this step or last, whose speed and height together rose, was given energy.
        if (t.age > 2 && !d.contact && !t.contact && energy - t.e > ENERGY_TOL) m.energyGain++;
        if (d.landed && d.mode === "air" && Math.abs(wrap(d.ang - t.a)) > TURN && Math.abs(dx) < MOVED) m.spinStill++;
        t.still = step < REST_SPEED ? t.still + 1 : 0;
        const lo = (h.xmin ?? -Infinity) + D / 2, hi = (h.xmax ?? Infinity) - D / 2;
        if (d.x < lo - 1e-9 || d.x > hi + 1e-9) m.railX++;
        if (d.y < flightCeil(h, D) - 1e-9) m.ceilFlight++;
        if (t.still >= REST_STEPS && d.mode !== "free" && d.y < restCeil(h, D) - 1e-9) m.ceilRest++;
      }
      t.x = d.x; t.y = d.y; t.a = d.ang; t.e = energy; t.contact = d.contact;
    }

    // Pairs: shortfall under MIN_PAIR, among those that meet on one head, and among any two in play.
    const air = (d: Disc) => d.mode === "air" || d.mode === "roll";
    const seen = new Set<string>();
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j];
      if (a.mode === "free" || b.mode === "free") continue;
      const gap = Math.hypot(a.x - b.x, a.y - b.y), sf = MIN_PAIR - gap;
      if (sf <= 0) continue;
      m.overlapAny = Math.max(m.overlapAny, sf);
      const [lo, hi] = a.seq < b.seq ? [a, b] : [b, a];
      const under = Math.abs(lo.x - hi.x) < D * 0.9 && lo.y - e.COLUMN_GAP >= hi.py - 2;
      if (a.to === b.to && air(a) && air(b) && ((a.landed && b.landed) || under)) {
        m.overlapHead = Math.max(m.overlapHead, sf);
        const key = `${lo.id}|${hi.id}`, n = (short.get(key) ?? 0) + 1;
        seen.add(key); short.set(key, n);
        if (n > SETTLE) m.overlapSettled = Math.max(m.overlapSettled, sf);
      }
    }
    for (const key of short.keys()) if (!seen.has(key)) short.delete(key);

    // Column state, model-specific.
    const rest0 = live.filter((d) => d.asleep && d.landed && d.mode === "air");
    const by = new Map<string, Disc[]>();
    for (const d of rest0) { m.restOffset = Math.max(m.restOffset, Math.abs(d.x - d.head.cx)); by.set(d.to, [...(by.get(d.to) ?? []), d]); }
    for (const [to, col] of by) {
      m.maxResting = Math.max(m.maxResting, col.length);
      const sorted = e.columnOf(world, to).filter((d) => d.asleep && d.landed);
      for (let i = 1; i < sorted.length; i++) {
        const g = Math.hypot(sorted[i].x - sorted[i - 1].x, sorted[i].y - sorted[i - 1].y);
        m.spacingMin = Math.min(m.spacingMin ?? Infinity, g); m.spacingMax = Math.max(m.spacingMax ?? -Infinity, g);
      }
    }

    // The first flown disc's seat: crossings of the head's center after touchdown, the farthest it strays, and where it stands HOLD_STEPS after.
    if (flown && flown.landed && seatT < 0) { seatT = f; side = 0; m.seat = { arrival: flown.hit && Math.abs(flown.hit.vx) > 1e-9 ? flown.hit.speed / Math.abs(flown.hit.vx) : null, vn: flown.hit?.speed ?? NaN, vt: Math.abs(flown.hit?.vx ?? NaN), cross: 0, peak: 0, finalX: NaN, finalAng: NaN, settleFrames: -1 }; }
    if (flown && m.seat && seatT >= 0 && f - seatT <= HOLD_STEPS) {
      if (!flown.dead && flown.mode === "air") {
        const off = flown.x - flown.head.cx, sg = Math.sign(off);
        if (sg !== 0) { if (side !== 0 && sg !== side) m.seat.cross++; side = sg; }
        m.seat.peak = Math.max(m.seat.peak, Math.abs(off));
        lastAir = { x: off, ang: wrap(flown.ang) };
        const home = Math.abs(off) <= 3 && Math.abs(wrap(flown.ang)) <= 3;
        if (!home) settledAt = -1; else if (settledAt < 0) settledAt = f - seatT;
      }
      if (f - seatT === HOLD_STEPS && lastAir) { m.seat.finalX = Math.abs(lastAir.x); m.seat.finalAng = Math.abs(lastAir.ang); m.seat.settleFrames = settledAt; }
    }

    // #1409: the lone disc's apex before it lands, and how far it rises again from first contact to rest.
    if (probe) {
      if (!probe.landed) apex = Math.min(apex, probe.y);
      else {
        if (landedAt < 0) { landedAt = f; touchdown = probe.hit?.speed ?? Math.abs(probe.y - probe.py); afterTop = probe.y; }
        if (rest === null) { afterTop = Math.min(afterTop, probe.y); if (probe.asleep || f - landedAt > 40) rest = probe.y; }
      }
    }

    if (!m.cleared && f >= lastTick && world.discs.length === 0) { m.cleared = true; m.clearFrames = f + 1; if (!s.up) break; }
  }
  if (probe) {
    const floor = rest ?? e.restY(s.heads(s.to), 0);
    m.up = { apex: floor - apex, rebound: floor - afterTop, touchdown, frames: landedAt };
  }
  return m;
}

/** Mean and p99 wall time of stepWorld across a 12-disc burst, a few repeats, after one warm-up. */
export function measureCost(e: SweepEngine, s: Scenario, reps = 5): Cost {
  const times: number[] = [];
  for (let r = -1; r < reps; r++) {
    const world = e.createWorld(), rnd = mulberry(s.seed), at = new Map<number, number[]>();
    s.throws.forEach((t, i) => at.set(t.tick, [...(at.get(t.tick) ?? []), i]));
    for (let f = 0; f < s.frames; f++) {
      for (const i of at.get(f) ?? []) e.addDisc(world, ev(`d${i}`, s.throws[i].from, s.to), s.heads(s.to), s.heads(s.throws[i].from), s.throws[i].how, rnd);
      if (world.discs.length === 0 && f > Math.max(...s.throws.map((t) => t.tick))) break;
      const t0 = performance.now();
      e.stepWorld(world);
      const dt = performance.now() - t0;
      if (r >= 0) times.push(dt);
    }
  }
  const sorted = [...times].sort((a, b) => a - b);
  return { scenario: s.id, steps: times.length, meanMs: times.reduce((a, b) => a + b, 0) / times.length, p99Ms: sorted[Math.max(0, Math.ceil(sorted.length * 0.99) - 1)], maxMs: sorted[sorted.length - 1] };
}

/**
 * The engine-independent invariants every candidate must meet; empty when all hold. Pair overlap is
 * checked only against a limit the caller passes: the current engine lets leaving discs overlap by
 * up to ~20px, so it is a number to compare, not a pass mark, until the decision sets one.
 */
export type Limits = { overlapSettled?: number; /** Hold the seat checks: no turning in place, one crossing at most, home within 3px and 3 degrees. */ seat?: boolean };
export function breaches(m: ScenarioMetrics, limits: Limits = {}): string[] {
  const out: string[] = [];
  if (m.railX) out.push(`${m.id}: ${m.railX} steps outside the side rails`);
  if (m.ceilFlight) out.push(`${m.id}: ${m.ceilFlight} steps above the flight ceiling`);
  if (m.ceilRest) out.push(`${m.id}: ${m.ceilRest} steps at rest above the top clip`);
  if (limits.overlapSettled !== undefined && m.overlapSettled > limits.overlapSettled + 1e-6) out.push(`${m.id}: pair still ${m.overlapSettled.toFixed(3)}px short of ${MIN_PAIR} after ${SETTLE} steps`);
  if (m.energyGain) out.push(`${m.id}: ${m.energyGain} energy gains with no contact`);
  if (m.maxJump >= JUMP) out.push(`${m.id}: one-step vertical jump ${m.maxJump.toFixed(1)}px`);
  if (!m.cleared) out.push(`${m.id}: discs still in play at the end of the run`);
  if (limits.seat) {
    if (m.spinStill) out.push(`${m.id}: ${m.spinStill} steps turning more than ${TURN} degrees without moving ${MOVED}px`);
    // Only a lone disc has a seat of its own to come home to.
    if (m.lone && m.seat) {
      if (m.seat.cross > 1) out.push(`${m.id}: crossed the head's center ${m.seat.cross} times`);
      if (!(m.seat.finalX <= 3)) out.push(`${m.id}: ${m.seat.finalX}px off center when the hold ends`);
      if (!(m.seat.finalAng <= 3)) out.push(`${m.id}: ${m.seat.finalAng} degrees tilted when the hold ends`);
    }
  }
  return out;
}

export function summarize(ms: ScenarioMetrics[]): Record<string, GroupSummary> {
  const g: Record<string, GroupSummary> = {};
  for (const m of ms) {
    const s = (g[m.group] ??= { n: 0, railX: 0, ceilFlight: 0, ceilRest: 0, overlapHead: 0, overlapSettled: 0, overlapAny: 0, energyGain: 0, maxJump: 0, maxSpeed: 0, uncleared: 0, maxClearFrames: 0, keGain: 0, spinStill: 0, maxCross: 0, maxPeak: 0, maxFinalX: 0, maxFinalAng: 0, maxSettle: 0, minArrival: null });
    s.n++; s.railX += m.railX; s.ceilFlight += m.ceilFlight; s.ceilRest += m.ceilRest; s.energyGain += m.energyGain; s.keGain += m.keGain;
    s.overlapHead = Math.max(s.overlapHead, m.overlapHead); s.overlapAny = Math.max(s.overlapAny, m.overlapAny); s.overlapSettled = Math.max(s.overlapSettled, m.overlapSettled);
    s.maxJump = Math.max(s.maxJump, m.maxJump); s.maxSpeed = Math.max(s.maxSpeed, m.maxSpeed);
    s.spinStill += m.spinStill;
    if (m.seat) {
      s.maxCross = Math.max(s.maxCross, m.seat.cross); s.maxPeak = Math.max(s.maxPeak, m.seat.peak);
      s.maxFinalX = Math.max(s.maxFinalX, m.seat.finalX || 0); s.maxFinalAng = Math.max(s.maxFinalAng, m.seat.finalAng || 0); s.maxSettle = Math.max(s.maxSettle, m.seat.settleFrames);
      if (m.seat.arrival !== null) s.minArrival = Math.min(s.minArrival ?? Infinity, m.seat.arrival);
    }
    if (!m.cleared) s.uncleared++;
    s.maxClearFrames = Math.max(s.maxClearFrames, m.clearFrames ?? 0);
  }
  return g;
}

export function sweep(name: string, e: SweepEngine, list: Scenario[], costs: Scenario[], limits?: Limits): SweepReport {
  const scenarios = list.map((s) => runScenario(e, s));
  return { engine: name, scenarios, groups: summarize(scenarios), cost: costs.map((s) => measureCost(e, s)), breaches: scenarios.flatMap((m) => breaches(m, limits)) };
}

/** A compact table of a report, for the console. */
export function table(r: SweepReport): string {
  const f = (n: number) => n.toFixed(2);
  const rows = Object.entries(r.groups).map(([k, g]) => `${k.padEnd(22)} n=${String(g.n).padStart(4)} rail=${g.railX} ceil=${g.ceilFlight}/${g.ceilRest} pair=${f(g.overlapHead)}/${f(g.overlapSettled)}settled any=${f(g.overlapAny)} gain=${g.energyGain} jump=${f(g.maxJump)} uncleared=${g.uncleared} clear<=${g.maxClearFrames}f spin=${g.spinStill} cross<=${g.maxCross} peak=${f(g.maxPeak)} final=${f(g.maxFinalX)}px/${f(g.maxFinalAng)}deg settle<=${g.maxSettle}f arrival>=${g.minArrival === null ? "-" : f(g.minArrival)}`);
  const ups = r.scenarios.filter((m) => m.up).map((m) => `${m.id.padEnd(22)} apex=${f(m.up!.apex)} rebound=${f(m.up!.rebound)} touchdown=${f(m.up!.touchdown)}`);
  const seats = r.scenarios.filter((m) => m.seat && (m.lone || m.group === "390-named")).map((m) => `${m.id.padEnd(22)} arrival=${m.seat!.arrival === null ? "-" : f(m.seat!.arrival)} vn=${f(m.seat!.vn)} vt=${f(m.seat!.vt)} cross=${m.seat!.cross} peak=${f(m.seat!.peak)} final=${f(m.seat!.finalX)}px/${f(m.seat!.finalAng)}deg settle=${m.seat!.settleFrames}f spin=${m.spinStill}`);
  const cost = r.cost.map((c) => `${c.scenario.padEnd(22)} steps=${c.steps} mean=${c.meanMs.toFixed(4)}ms p99=${c.p99Ms.toFixed(4)}ms max=${c.maxMs.toFixed(3)}ms`);
  return [`engine: ${r.engine}`, ...rows, ...ups, ...seats, ...cost, `breaches: ${r.breaches.length}`].join("\n");
}
