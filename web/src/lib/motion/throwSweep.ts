/**
 * Contact sweep: runs scenarios against the throw engine and reports its
 * numbers. Engine-independent metrics use only what a painted disc shows
 * (positions, per-step displacement, the heads' clips) and are asserted;
 * model-specific metrics read the engine's state (asleep, landed, hit) and
 * are reported. Definitions are in SWEEP.md.
 *
 * DOM-free and Node-only: timing uses performance.now, so frame cost under a
 * throttled browser is measured separately in the demo.
 */
import type { Disc, World } from "./throw";
import { ev, mulberry, type Scenario } from "./throwFixtures";
import { CUP } from "./seat";

/** What a candidate engine must export: the API throw.ts has, restricted to what the sweep drives. */
export type SweepEngine = Pick<typeof import("./throw"), "createWorld" | "addDisc" | "stepWorld" | "columnOf" | "restY" | "centerOf" | "DISC" | "COLUMN_GAP" | "THROW_G">;

/** Center distance a pair of discs on one head keeps (COLUMN_GAP less 1px of slop), as throw.test.ts holds them. */
export const MIN_PAIR = 21;
/**
 * A vertical step this far or more is a jump (throw.test.ts's 1440 sweep; a flight's sideways speed, up to ~54px a step
 * across a table, is not one). Nor is a free disc's, off its head and falling behind the seats: one knocked off a 1440 seat
 * by a 42px-a-step flight falls past 22px a step, down the rail or clear of it (#1507); energyGain holds its contact-free steps.
 */
export const JUMP = 22;
/** A flight's mass moves less than this a step: two discs, and half Planck's maxTranslation (100px at 50px a meter). */
export const MAX_FLIGHT_STEP = 76;
const segDist = (ax: number, ay: number, bx: number, by: number, px: number, py: number) => {
  const vx = bx - ax, vy = by - ay, l = vx * vx + vy * vy, k = l ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l)) : 0;
  return Math.hypot(ax + k * vx - px, ay + k * vy - py);
};
/** A landed free disc's mass moves less than this a step: a disc's width (#1507). */
export const FREE_STEP = 38;
/** Steps a pair may stay under MIN_PAIR before it counts as unresolved (throw.test.ts holds a rail bounce's pair to 6). */
export const SETTLE = 6;
/** The deepest a pair may stay short of MIN_PAIR after SETTLE steps, px (#1507). */
export const OVERLAP_SETTLED = 2;
/** The cup's half width, px: a disc at rest on a head is within it (there is no surface past it to rest on). */
export const CUP_HALF = 55;
/** Frames a disc must stay asleep before its place counts as a rest (#1530): a disc balancing a few frames on the rim's
 * tip, then tipping off, is not resting there. One still asleep when the scenario ends counts however short its sleep. */
export const REST_SLEEP = 30;

/** One disc's sleep, frame by frame: its offset from its head and whether it leans on a pile neighbor, or null awake. */
export type SleepSample = { off: number; leans: boolean } | null;

/** The largest offset a disc rests at, alone and against a pile: only over sleeps of REST_SLEEP frames or more, or the
 * sleep still running when the trace ends (`ended`, the scenario's end). */
export function restOffsetOf(trace: SleepSample[], ended: boolean) {
  const out = { lone: 0, pile: 0 };
  let run: Exclude<SleepSample, null>[] = [];
  const close = (last: boolean) => {
    if (run.length >= REST_SLEEP || (last && ended && run.length > 0))
      for (const x of run) if (x.leans) out.pile = Math.max(out.pile, x.off); else out.lone = Math.max(out.lone, x.off);
    run = [];
  };
  for (const x of trace) if (x) run.push(x); else close(false);
  close(true);
  return out;
}
/** How far past the cup a disc leaning on a pile neighbor can rest (#1530): half a disc, the neighbor holding it. */
export const PILE_REACH = 19;
/** The cup's flat, px either side of its middle (CUP.flat in seat.ts): a disc at rest on its target sits on it. */
export const CUP_FLAT = 30;
/** A rise in a disc's mechanical energy per step, in px^2 per frame^2, that is not integrator noise. */
export const ENERGY_TOL = 1e-6;
/** A turn this many degrees a step, in a disc that has moved under MOVED px sideways, is rotation without motion. */
export const TURN = 0.5, MOVED = 0.1;
/** Where the final seat is read: this many steps after touchdown (THROW_HOLD_MS, the least a disc is held, before it tips off). */
const HOLD_STEPS = 66;
/** A disc's tilt, in degrees, counts as upright under this, 1.0s (60 steps) after touchdown; over UPSIDE it rests upside down. */
export const UPRIGHT_DEG = 5, UPRIGHT_STEPS = 60, UPSIDE_DEG = 150;
/**
 * A turning step (over TURN degrees) of a landed disc in contact, from LAND_GRACE steps after touchdown (a landing's spin
 * is the grip taking hold), is rocking while translating when the center moves at least ROLL_SHARE of a roll's R dtheta,
 * and rotation without translation when it moves less: the disc is turning on the spot.
 */
export const ROLL_SHARE = 0.25, LAND_GRACE = 12;
/** Steps at (almost) no speed before a disc counts as at rest. */
const REST_STEPS = 3, REST_SPEED = 0.05, REST_TURN = 0.1;

export type ScenarioMetrics = {
  id: string;
  group: string;
  /** Engine-independent. */
  railX: number; // steps a disc's center was outside xmin+r..xmax-r
  overlapHead: number; // deepest transient shortfall under MIN_PAIR between discs that meet on one head (landed pair, or one under the other)
  overlapSettled: number; // the same, counting only pairs still short after SETTLE steps
  overlapAny: number; // the same shortfall between any two discs in play, flights passing each other included
  energyGain: number; // steps a disc with no contact gained energy
  maxJump: number; // largest one-step vertical move of the mass after a disc's second step, while on its way to or on its head (not free)
  maxSpeed: number; // largest one-step displacement of any disc, for context
  maxFreeStep: number; // largest one-step move of a landed free disc's mass
  maxFlightStep: number; tunnel: number; // largest one-step move of a flight's mass, and flight steps through a resting disc (#1526)
  flown: number; rested: number; // flown discs, and those at rest upright in their target's cup before their hold ran out (#1526)
  /** #1530: flown discs landing and those whose first touch is on the
   * target's pile (inside the cup's width plus a radius of its middle); each exit off the head by side and manner. */
  landedN: number; pile: number; exits: Record<string, number>;
  cleared: boolean;
  clearFrames: number | null;
  /** Model-specific (throw.ts's state). */
  restOffset: number; // largest |x - head.cx| of a disc asleep on a head with no other disc touching it
  restOffsetPile: number; // the same for a disc asleep against a pile neighbor (#1530): the pile spans CUP_HALF + DISC/2
  spacingMin: number | null; // closest and farthest center distance between neighbors of one column, both asleep
  spacingMax: number | null;
  maxResting: number; // most discs asleep on one head at once
  cap: number; // the head's declared cap, or null in the stage's default
  /** #1409 (scenarios with `up`). */
  /** One flown disc and nothing else: it has a seat to itself. */
  lone: boolean;
  up?: { apex: number; rebound: number; touchdown: number; frames: number };
  /** Rotation without motion (any disc): steps after first contact with the disc in a seat (mode air) turning more than TURN degrees while its middle moves under MOVED px in all (#1530: travel is the whole step, so a disc rolling down a neighbor's side is not spinning in place). */
  spinStill: number;
  /** The first flown disc's seat, from touchdown to rest. `arrival` is vn/vt at first contact (engine state `hit`; null if it never landed). */
  /** Weighted-disc metrics: the first flown disc's tilt, and turning steps split by whether the center travels (any disc). */
  tilt: Tilt | null;
  rockTravel: number;
  spinNoTravel: number;
  seat: { arrival: number | null; vn: number; vt: number; cross: number; peak: number; finalX: number; finalAng: number; settleFrames: number } | null;
};

/**
 * How the first flown disc of a scenario stands (#1505), degrees from upright (0) read off its painted angle: after
 * UPRIGHT_STEPS (1.0s) and HOLD_STEPS from touchdown (a disc flicked off before then is read at its last step before the flick),
 * and the steps from touchdown until it is inside UPRIGHT_DEG and stays so to the end of the hold (-1: never).
 */
export type Tilt = { at1s: number; atHold: number; settle: number };

export type Cost = { scenario: string; steps: number; meanMs: number; p99Ms: number; maxMs: number };

export type SweepReport = {
  engine: string;
  scenarios: ScenarioMetrics[];
  groups: Record<string, GroupSummary>;
  cost: Cost[];
  breaches: string[];
  weighted: WeightedSummary;
};

/** The pass bar of #1505 over the first flown disc of every scenario that has one. */
export type WeightedSummary = { n: number; upright1s: number; uprightPct: number; upside: number; median1s: number; p901s: number; medianHold: number; p90Hold: number; medianSettle: number; p90Settle: number; neverSettled: number; spinNoTravel: number; rockTravel: number };

export type GroupSummary = { n: number; railX: number; overlapHead: number; overlapSettled: number; overlapAny: number; energyGain: number; maxJump: number; maxSpeed: number; maxFreeStep: number; maxFlightStep: number; tunnel: number; flown: number; rested: number; landedN: number; pile: number; exits: Record<string, number>; uncleared: number; maxClearFrames: number; spinStill: number; maxCross: number; maxPeak: number; maxFinalX: number; maxFinalAng: number; maxSettle: number; minArrival: number | null };

type Track = { cx: number; cy: number; x: number; y: number; a: number; age: number; e: number; contact: boolean; still: number; land: number; fly: boolean; rested: boolean; out: boolean };
/** An angle difference taken the short way round, in degrees. */
const wrap = (a: number) => a - 360 * Math.round(a / 360);


export function runScenario(e: SweepEngine, s: Scenario): ScenarioMetrics {
  const world: World = e.createWorld(), rnd = mulberry(s.seed), D = e.DISC;
  const others = s.seats.filter((o) => o !== s.to);
  // "?" seats are drawn up front, before any launch, as throw.test.ts's burst does.
  const from = s.throws.map((t) => (t.from === "?" ? others[Math.floor(rnd() * others.length)] : t.from));
  const at = new Map<number, number[]>();
  s.throws.forEach((t, i) => at.set(t.tick, [...(at.get(t.tick) ?? []), i]));
  const lastTick = Math.max(...s.throws.map((t) => t.tick));
  const track = new Map<Disc, Track>(), short = new Map<string, number>();
  const m: ScenarioMetrics = { id: s.id, group: s.group, railX: 0, overlapHead: 0, overlapSettled: 0, overlapAny: 0, energyGain: 0, maxJump: 0, maxSpeed: 0, maxFreeStep: 0, maxFlightStep: 0, tunnel: 0, flown: 0, rested: 0, landedN: 0, pile: 0, exits: {}, cleared: false, clearFrames: null, restOffset: 0, restOffsetPile: 0, spacingMin: null, spacingMax: null, maxResting: 0, cap: s.heads(s.to).cap ?? NaN, spinStill: 0, tilt: null, rockTravel: 0, spinNoTravel: 0, seat: null, lone: s.throws.length === 1 && s.throws[0].how === "fly" };
  let flown: Disc | null = null, seatT = -1, side = 0, lastAir: { x: number; ang: number } | null = null, settledAt = -1;
  const tilts: number[] = [];
  let flicked = false, hold0 = NaN;
  let probe: Disc | null = null, apex = Infinity, afterTop = Infinity, rest: number | null = null, landedAt = -1, touchdown = 0;

  const sleeps = new Map<Disc, SleepSample[]>();
  for (let f = 0; f < s.frames; f++) {
    for (const i of at.get(f) ?? []) {
      const d = e.addDisc(world, ev(`d${i}`, from[i], s.to), s.heads(s.to), s.heads(from[i]), s.throws[i].how, rnd);
      track.set(d, { cx: e.centerOf(d).x, cy: e.centerOf(d).y, x: d.x, y: d.y, a: d.ang, age: 0, e: 0, contact: false, still: 0, land: -1, fly: s.throws[i].how === "fly", rested: false, out: false });
      if (s.throws[i].how === "fly") m.flown++;
      probe ??= s.up ? d : null;
      if (!flown && s.throws[i].how === "fly") { flown = d; hold0 = d.hold; }
    }
    e.stepWorld(world);
    const live = world.discs.filter((d) => !d.dead);

    for (const d of live) {
      const t = track.get(d);
      if (!t) continue;
      const dx = d.x - t.x, dy = d.y - t.y, step = Math.hypot(dx, dy), h = d.head;
      t.age++;
      const c = e.centerOf(d), cstep = Math.hypot(c.x - t.cx, c.y - t.cy), energy = cstep * cstep / 2 - e.THROW_G * c.y;
      if (d.mode !== "still") {
        m.maxSpeed = Math.max(m.maxSpeed, step);
        // A free disc that has landed (no longer a bullet) is still bounded: its mass moves less than a disc's width a step,
        // so it cannot pass through one. A flight that never landed keeps its launch speed, up to 42px, and continuous collision.
        if (t.age > 2 && d.mode === "free" && d.landed) m.maxFreeStep = Math.max(m.maxFreeStep, cstep);
        if (!d.landed) {
          m.maxFlightStep = Math.max(m.maxFlightStep, cstep);
          // Tunneling: a flight step whose segment passes through the middle half of a disc resting on the same head
          // (from its second step: a release point another disc covers is the spawn policy's, not tunneling).
          if (t.age > 1) for (const o of live) if (o !== d && o.landed && o.mode === "air" && o.to === d.to && segDist(t.x, t.y, d.x, d.y, o.x, o.y) < D / 2) m.tunnel++;
        }
        // A flight falls as fast as its arc makes it (#1526: up to ~30px a step on a long 1440 throw); maxFlightStep bounds it.
        // A landed disc glancing off a column keeps its fall; the jump bar holds a disc that has slowed to a seat's pace (#1526).
        if (t.age > 2 && d.mode !== "roll" && d.mode !== "free") m.maxJump = Math.max(m.maxJump, Math.abs(e.centerOf(d).y - t.cy));
        // A disc with no contact this step or last, whose speed and height together rose, was given energy.
        if (t.age > 2 && !d.contact && !t.contact && energy - t.e > ENERGY_TOL) m.energyGain++;
        if (d.landed && t.land < 0) {
          t.land = t.age;
          if (t.fly) { m.landedN++; if (Math.abs(d.x - h.cx) <= CUP.w + D / 2) m.pile++; }
        }
        // It leaves the head: the side it goes, and how, by its spin against its sideways speed at that step.
        if (t.fly && t.land >= 0 && !t.out && d.mode === "free") {
          t.out = true;
          const spin = (Math.abs(d.va) * Math.PI / 180) * (D / 2), v = Math.abs(d.vx);
          const how = spin < 0.3 * Math.max(v, 0.5) ? "slide" : spin < 1.5 * v ? "roll" : "tumble";
          const k = `${d.x < h.cx ? "L" : "R"}-${how}`;
          m.exits[k] = (m.exits[k] ?? 0) + 1;
        }
        const turn = Math.abs(wrap(d.ang - t.a));
        if (d.landed && d.mode === "air" && turn > TURN && step < MOVED) m.spinStill++;
        if (d.landed && d.mode === "air" && d.contact && turn > TURN && t.age - t.land > LAND_GRACE) {
          if (Math.abs(dx) < ROLL_SHARE * (D / 2) * turn * (Math.PI / 180)) m.spinNoTravel++; else m.rockTravel++;
        }
        t.still = step < REST_SPEED && turn < REST_TURN ? t.still + 1 : 0;
        // At rest on its target (#1526), before its release flick: in its seat (its place in the column, within 1px of that
        // rest), on the cup's flat (CUP.flat, 30px), at a standstill and upright.
        const n = e.columnOf(world, d.to).indexOf(d);
        const seated = d.landed && d.mode === "air" && !d.wantLeave && n >= 0 && Math.abs(d.x - h.cx) <= CUP_FLAT && Math.abs(d.y - e.restY(h, n, d.x)) <= 1;
        if (t.fly && !t.rested && seated && t.still >= REST_STEPS && Math.abs(wrap(d.ang)) < UPRIGHT_DEG) { t.rested = true; m.rested++; }
        const lo = (h.xmin ?? -Infinity) + D / 2, hi = (h.xmax ?? Infinity) - D / 2;
        if (d.x < lo - 1e-9 || d.x > hi + 1e-9) m.railX++;
      }
      t.cx = c.x; t.cy = c.y; t.x = d.x; t.y = d.y; t.a = d.ang; t.e = energy; t.contact = d.contact;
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
    for (const d of live) {
      const asleep = rest0.includes(d);
      const off = Math.abs(d.x - d.head.cx), leans = asleep && live.some((o) => o !== d && o.to === d.to && o.landed && o.mode !== "free" && Math.hypot(o.x - d.x, o.y - d.y) < D + 1);
      sleeps.set(d, [...(sleeps.get(d) ?? []), asleep ? { off, leans } : null]);
      if (asleep) by.set(d.to, [...(by.get(d.to) ?? []), d]);
    }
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
        // The disc is read until it is flicked off (its hold is reset, or a newer arrival wants its place).
        if (flown.wantLeave || flown.hold !== hold0) flicked = true;
        if (!flicked) tilts.push(Math.abs(wrap(flown.ang)));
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
  for (const [d, trace] of sleeps) {
    // A disc still in play at the end ends its trace with the scenario; one gone (or awake since) ended it itself.
    const r = restOffsetOf(trace, !d.dead && world.discs.includes(d));
    m.restOffset = Math.max(m.restOffset, r.lone); m.restOffsetPile = Math.max(m.restOffsetPile, r.pile);
  }
  if (tilts.length) {
    const tiltAt = (i: number) => tilts[Math.min(i, tilts.length - 1)];
    let settle = tilts.length - 1;
    while (settle >= 0 && tilts[settle] < UPRIGHT_DEG) settle--;
    m.tilt = { at1s: tiltAt(UPRIGHT_STEPS), atHold: tiltAt(HOLD_STEPS), settle: settle === tilts.length - 1 ? -1 : settle + 1 };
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
 * The invariants; empty when all hold. A settled overlap over OVERLAP_SETTLED and a rest outside the cup are breaches
 * (#1507); transient overlap, centering, spacing and the seat checks are reported: the owner relaxed choreography for physics (#1502).
 */
export function breaches(m: ScenarioMetrics): string[] {
  const out: string[] = [];
  if (m.railX) out.push(`${m.id}: ${m.railX} steps outside the side rails`);
  if (m.energyGain) out.push(`${m.id}: ${m.energyGain} energy gains with no contact`);
  if (m.maxFreeStep >= FREE_STEP) out.push(`${m.id}: a free disc moved ${m.maxFreeStep.toFixed(1)}px in one step`);
  if (m.maxJump >= JUMP) out.push(`${m.id}: one-step vertical jump ${m.maxJump.toFixed(1)}px`);
  if (m.maxFlightStep >= MAX_FLIGHT_STEP) out.push(`${m.id}: a flight moved ${m.maxFlightStep.toFixed(1)}px in one step`);
  if (m.tunnel) out.push(`${m.id}: ${m.tunnel} flight steps through a resting disc`);
  if (m.lone && m.rested < m.flown) out.push(`${m.id}: a lone throw never came to rest in its target's cup (restedOnTarget)`);
  if (!m.cleared) out.push(`${m.id}: discs still in play at the end of the run`);
  if (m.overlapSettled > OVERLAP_SETTLED) out.push(`${m.id}: a pair still ${m.overlapSettled.toFixed(1)}px short after ${SETTLE} steps`);
  if (m.restOffset > CUP_HALF) out.push(`${m.id}: a disc at rest ${m.restOffset.toFixed(1)}px from its head, past the cup`);
  if (m.restOffsetPile > CUP_HALF + PILE_REACH) out.push(`${m.id}: a disc at rest on the pile ${m.restOffsetPile.toFixed(1)}px from its head, past the pile`);
  return out;
}

export function summarize(ms: ScenarioMetrics[]): Record<string, GroupSummary> {
  const g: Record<string, GroupSummary> = {};
  for (const m of ms) {
    const s = (g[m.group] ??= { n: 0, railX: 0, overlapHead: 0, overlapSettled: 0, overlapAny: 0, energyGain: 0, maxJump: 0, maxSpeed: 0, maxFreeStep: 0, maxFlightStep: 0, tunnel: 0, flown: 0, rested: 0, landedN: 0, pile: 0, exits: {}, uncleared: 0, maxClearFrames: 0, spinStill: 0, maxCross: 0, maxPeak: 0, maxFinalX: 0, maxFinalAng: 0, maxSettle: 0, minArrival: null });
    s.n++; s.railX += m.railX; s.energyGain += m.energyGain;
    s.overlapHead = Math.max(s.overlapHead, m.overlapHead); s.overlapAny = Math.max(s.overlapAny, m.overlapAny); s.overlapSettled = Math.max(s.overlapSettled, m.overlapSettled);
    s.maxJump = Math.max(s.maxJump, m.maxJump); s.maxFreeStep = Math.max(s.maxFreeStep, m.maxFreeStep); s.flown += m.flown; s.maxFlightStep = Math.max(s.maxFlightStep, m.maxFlightStep); s.tunnel += m.tunnel; s.rested += m.rested; s.maxSpeed = Math.max(s.maxSpeed, m.maxSpeed);
    s.spinStill += m.spinStill; s.landedN += m.landedN; s.pile += m.pile;
    for (const [k, n] of Object.entries(m.exits)) s.exits[k] = (s.exits[k] ?? 0) + n;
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

const pct = (xs: number[], q: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))] : NaN);

export function weightedSummary(ms: ScenarioMetrics[]): WeightedSummary {
  const t = ms.filter((m) => m.tilt), a1 = t.map((m) => m.tilt!.at1s), ah = t.map((m) => m.tilt!.atHold), st = t.filter((m) => m.tilt!.settle >= 0).map((m) => m.tilt!.settle);
  const up = a1.filter((x) => x < UPRIGHT_DEG).length;
  return {
    n: t.length, upright1s: up, uprightPct: t.length ? (100 * up) / t.length : NaN,
    upside: t.filter((m) => m.tilt!.at1s > UPSIDE_DEG || m.tilt!.atHold > UPSIDE_DEG).length,
    median1s: pct(a1, 0.5), p901s: pct(a1, 0.9), medianHold: pct(ah, 0.5), p90Hold: pct(ah, 0.9),
    medianSettle: pct(st, 0.5), p90Settle: pct(st, 0.9), neverSettled: t.length - st.length,
    spinNoTravel: ms.reduce((n, m) => n + m.spinNoTravel, 0), rockTravel: ms.reduce((n, m) => n + m.rockTravel, 0),
  };
}

export function sweep(name: string, e: SweepEngine, list: Scenario[], costs: Scenario[]): SweepReport {
  const scenarios = list.map((s) => runScenario(e, s));
  return { engine: name, scenarios, groups: summarize(scenarios), cost: costs.map((s) => measureCost(e, s)), breaches: scenarios.flatMap((m) => breaches(m)), weighted: weightedSummary(scenarios) };
}

/** A compact table of a report, for the console. */
export function table(r: SweepReport): string {
  const f = (n: number) => n.toFixed(2);
  const rows = Object.entries(r.groups).map(([k, g]) => `${k.padEnd(22)} n=${String(g.n).padStart(4)} rail=${g.railX} pair=${f(g.overlapHead)}/${f(g.overlapSettled)}settled any=${f(g.overlapAny)} gain=${g.energyGain} jump=${f(g.maxJump)} free=${f(g.maxFreeStep)} flight=${f(g.maxFlightStep)} tunnel=${g.tunnel} rested=${g.rested}/${g.flown} pile=${g.pile}/${g.landedN} exits=${Object.entries(g.exits).sort().map(([e, n]) => `${e}:${n}`).join(",")} uncleared=${g.uncleared} clear<=${g.maxClearFrames}f spin=${g.spinStill} cross<=${g.maxCross} peak=${f(g.maxPeak)} final=${f(g.maxFinalX)}px/${f(g.maxFinalAng)}deg settle<=${g.maxSettle}f arrival>=${g.minArrival === null ? "-" : f(g.minArrival)}`);
  const ups = r.scenarios.filter((m) => m.up).map((m) => `${m.id.padEnd(22)} apex=${f(m.up!.apex)} rebound=${f(m.up!.rebound)} touchdown=${f(m.up!.touchdown)}`);
  const seats = r.scenarios.filter((m) => m.seat && (m.lone || m.group === "390-named")).map((m) => `${m.id.padEnd(22)} arrival=${m.seat!.arrival === null ? "-" : f(m.seat!.arrival)} vn=${f(m.seat!.vn)} vt=${f(m.seat!.vt)} cross=${m.seat!.cross} peak=${f(m.seat!.peak)} final=${f(m.seat!.finalX)}px/${f(m.seat!.finalAng)}deg settle=${m.seat!.settleFrames}f spin=${m.spinStill}`);
  const cost = r.cost.map((c) => `${c.scenario.padEnd(22)} steps=${c.steps} mean=${c.meanMs.toFixed(4)}ms p99=${c.p99Ms.toFixed(4)}ms max=${c.maxMs.toFixed(3)}ms`);
  const w = r.weighted;
  const tiltLine = `tilt: n=${w.n} upright<${UPRIGHT_DEG}deg@1.0s=${w.upright1s} (${w.uprightPct.toFixed(1)}%) upside=${w.upside} tilt@1.0s median=${f(w.median1s)} p90=${f(w.p901s)} tilt@hold median=${f(w.medianHold)} p90=${f(w.p90Hold)} settle median=${f(w.medianSettle)}f p90=${f(w.p90Settle)}f never=${w.neverSettled} spinNoTravel=${w.spinNoTravel} rockTravel=${w.rockTravel}`;
  return [`engine: ${r.engine}`, ...rows, tiltLine, ...ups, ...seats, ...cost, `breaches: ${r.breaches.length}`].join("\n");
}
