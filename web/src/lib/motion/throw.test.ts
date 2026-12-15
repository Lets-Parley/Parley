import { describe, expect, it } from "vitest";
import { MAX_PUSH, addDisc, advance, columnOf, createWorld, paintAt, stepWorld, type Disc, type Head, type World } from "./throw";

function mulberry(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Head radius 24: a disc's center rests 24 + 19 + 2 = 45px above the head's
// center, so slot 0 rests at y 155, slot 1 at 133, slot 2 at 111.
const meghan: Head = { cx: 300, cy: 200, r: 24, w: 800, fall: 330 };
const kyle: Head = { cx: 120, cy: 210, r: 24, w: 800, fall: 330 };
const ev = (id: string, from: string, to: string) => ({ id, from, to, emote: "heart" });

type Row = { f: number; id: string; x: number; y: number; ang: number; contact: boolean; op: number; mode: Disc["mode"]; px: number; py: number; vx: number; vy: number; rest: boolean; landed: boolean; seq: number; rail?: number; ax: number; ay: number; fx: number; fy: number; gain: number };

/** Steps the world, logging every disc each frame, plus the minimum center distance between landed discs on one head. */
function run(world: World, frames: number, at: Record<number, () => void> = {}) {
  const rows: Row[] = [];
  let minPair = Infinity;
  for (let f = 0; f < frames; f++) {
    at[f]?.();
    const { rails, at: was, ke, from } = stepWorld(world);
    const landed = world.discs.filter((d) => (d.landed || d.mode === "still") && d.mode !== "free");
    for (let i = 0; i < landed.length; i++) for (let j = i + 1; j < landed.length; j++) {
      if (landed[i].to === landed[j].to) minPair = Math.min(minPair, Math.hypot(landed[i].x - landed[j].x, landed[i].y - landed[j].y));
    }
    for (const d of world.discs) rows.push({ f, id: d.id, x: d.x, y: d.y, ang: d.ang, contact: d.contact, op: d.op, mode: d.mode, px: d.px, py: d.py, vx: d.vx, vy: d.vy, rest: d.asleep || d.slide, landed: d.landed, seq: d.seq, rail: rails.find(([b]) => b === d)?.[1], ax: was.get(d)?.x ?? d.x, ay: was.get(d)?.y ?? d.y, fx: from.get(d)?.x ?? d.x, fy: from.get(d)?.y ?? d.y, gain: ke.after - ke.before });
  }
  return { rows, minPair };
}

/**
 * The mock's jump detector: a position jump, or a velocity or rotation change
 * without a contact. A bounce is clamped to the floor on its contact frame and
 * rebounds on the next, so a rebound faster than that clamped step is not a
 * jump: the frame after a contact is exempt from the position check too.
 */
function flags(rows: Row[]) {
  const by: Record<string, Row[]> = {};
  for (const r of rows) (by[r.id] ??= []).push(r);
  const out: string[] = [];
  for (const id in by) {
    const a = by[id];
    for (let i = 3; i < a.length; i++) {
      if (a[i].mode === "still") continue;
      const vx0 = a[i - 1].x - a[i - 2].x, vy0 = a[i - 1].y - a[i - 2].y, vx1 = a[i].x - a[i - 1].x, vy1 = a[i].y - a[i - 1].y;
      const sp0 = Math.hypot(vx0, vy0), sp1 = Math.hypot(vx1, vy1), dv = Math.hypot(vx1 - vx0, vy1 - vy0);
      const bounce = a[i].contact || a[i - 1].contact;
      if (!a[i - 1].contact && sp1 > sp0 + 1) out.push(`${id}@${a[i].f} jump`);
      if (!bounce && dv > 1.5) out.push(`${id}@${a[i].f} velocity`);
      if (!bounce && Math.abs(a[i].ang - a[i - 1].ang - (a[i - 1].ang - a[i - 2].ang)) > 3) out.push(`${id}@${a[i].f} rotation`);
    }
  }
  return out;
}

describe("throw engine", () => {
  it("lands where it hits and rests centered on the head, without sliding off", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "fly", mulberry(1142));
    const { rows } = run(world, 60);
    expect(d.landed).toBe(true);
    expect(d.asleep).toBe(true);
    expect(Math.abs(d.x - 300)).toBeLessThan(1.5);
    expect(d.y).toBeCloseTo(155, 1);
    expect(flags(rows)).toEqual([]);
  });

  it("stacks a column of three centered on the head", () => {
    const world = createWorld();
    const rnd = mulberry(7);
    const [a, b, c] = [0, 1, 2].map((i) => addDisc(world, ev(`s${i}`, "kyle", "meghan"), meghan, kyle, "fly", rnd));
    // Thrown in the same frame: each lands on the one below, even one still in the air.
    expect(run(world, 80).minPair).toBeGreaterThanOrEqual(21);
    expect(columnOf(world, "meghan").map((d) => d.id)).toEqual(["s0", "s1", "s2"]);
    for (const [d, y] of [[a, 155], [b, 133], [c, 111]] as const) {
      expect(Math.abs(d.x - 300)).toBeLessThan(3);
      expect(Math.abs(d.y - y)).toBeLessThan(0.1);
    }
  });

  it("a fourth arrival makes the oldest tip off; the others ride down and never overlap", () => {
    const world = createWorld();
    const rnd = mulberry(1142);
    const throwAt = (i: number) => () => { addDisc(world, ev(`d${i}`, i === 1 ? "meghan" : "kyle", "meghan"), meghan, i === 1 ? meghan : kyle, "fly", rnd); };
    // One every 500ms (30 frames), as the mock's "four reach Meghan".
    const { rows, minPair } = run(world, 420, { 0: throwAt(0), 30: throwAt(1), 60: throwAt(2), 90: throwAt(3) });
    // The designed spacing is 22px; the mock's verified trace measured 22.0.
    expect(minPair).toBeGreaterThanOrEqual(21);
    expect(flags(rows)).toEqual([]);
    // The oldest left by rolling and falling, never by fading.
    const d0 = rows.filter((r) => r.id === "d0");
    expect(d0.some((r) => r.mode === "roll")).toBe(true);
    expect(d0.every((r) => r.op === 1)).toBe(true);
    // At no frame do more than three rest on the head.
    const perFrame: Record<number, number> = {};
    for (const r of rows) if (r.mode === "air" && Math.abs(r.x - 300) < 3 && r.y <= 156) perFrame[r.f] = (perFrame[r.f] ?? 0) + 1;
    expect(Math.max(...Object.values(perFrame))).toBeLessThanOrEqual(3);
  });

  it("the tip nudge moves about 0.9px on its first roll frame", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "fly", mulberry(3));
    for (let f = 0; f < 300 && d.mode !== "roll"; f++) stepWorld(world);
    expect(d.mode).toBe("roll");
    const before = { x: d.x, y: d.y };
    stepWorld(world);
    // th0 ~ 0 on a centered disc, w = 0.9 / 45 = 0.02 rad, so the first step is 45 * sin(0.02) ~ 0.9px.
    expect(Math.hypot(d.x - before.x, d.y - before.y)).toBeGreaterThan(0.85);
    expect(Math.hypot(d.x - before.x, d.y - before.y)).toBeLessThan(1.0);
  });

  it("falls behind the rail and is removed only once every paint it owes is past the clip", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "fly", mulberry(5));
    let lastPy = 0;
    for (let f = 0; f < 600 && !d.dead; f++) { lastPy = d.py; stepWorld(world); }
    expect(d.dead).toBe(true);
    // fall 330 plus half a disc: 349. Paints run from py to y, so the disc goes
    // only when py, its highest paint, has cleared it; the step before, it had not.
    expect(d.py).toBeGreaterThan(349);
    expect(lastPy).toBeLessThanOrEqual(349);
    expect(world.discs).toHaveLength(0);
  });

  it("reduced motion: whole in its slot at once, no travel, gone outright after 1.8s", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "still", () => 0.5);
    expect([d.x, d.y, d.op]).toEqual([300, 155, 1]);
    const { rows } = run(world, 120);
    expect(new Set(rows.map((r) => `${r.x},${r.y},${r.op}`))).toEqual(new Set(["300,155,1"]));
    // 1800ms is 108 frames of 16.67ms: shown on 107 steps, gone on the 108th.
    expect(rows.length).toBe(107);
    expect(d.dead).toBe(true);
  });

  it("three thrown in one frame at a narrow head stack, none beside another", () => {
    const world = createWorld();
    const rnd = mulberry(1159);
    // The retro strip's shape: a small head, a two-disc cap, flight clipped close above.
    const small: Head = { cx: 780, cy: 108, r: 20, w: 1440, fall: 200, top: 26, cap: 2 };
    const from: Head = { cx: 520, cy: 108, r: 20, w: 1440, fall: 200, top: 26, cap: 2 };
    for (const i of [0, 1, 2]) addDisc(world, ev(`n${i}`, "kyle", "meghan"), small, from, "fly", rnd);
    const { rows } = run(world, 80);
    // Two fit; the third finds the column full and falls away behind the seats, never faded.
    expect(rows.some((r) => r.mode === "free")).toBe(true);
    expect(rows.every((r) => r.op === 1)).toBe(true);
    // They may touch on arrival; once settled, the ones resting are a column apart.
    const rest = world.discs.filter((d) => d.landed && d.mode === "air");
    for (const p of rest) for (const q of rest) if (p !== q) expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThanOrEqual(21);
  });

  it("at the table's edge: it rests inside the side rail and tips toward the middle", () => {
    const world = createWorld();
    // Meghan's seat 30px from the felt's right clip (390), the middle at 200.
    const edge: Head = { cx: 360, cy: 200, r: 24, w: 400, fall: 330, xmin: 10, xmax: 390 };
    const from: Head = { ...kyle, cx: 60, w: 400, xmin: 10, xmax: 390 };
    const rnd = mulberry(1142);
    for (const i of [0, 1, 2]) addDisc(world, ev(`e${i}`, "kyle", "meghan"), edge, from, "fly", rnd);
    const { rows } = run(world, 400);
    // Center at most 390 - 19 = 371 while it rests; every disc leaves moving left.
    for (const r of rows) if (r.mode === "air") expect(r.x).toBeLessThanOrEqual(371);
    for (const id of ["e0", "e1", "e2"]) {
      const fall = rows.filter((r) => r.id === id && r.mode === "free");
      expect(fall.length).toBeGreaterThan(1);
      expect(fall[1].x).toBeLessThan(fall[0].x);
    }
  });

  it("paints between steps: at 16ms or 8ms frames, a flying disc moves on every frame", () => {
    for (const dt of [16, 8]) {
      const world = createWorld();
      const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "fly", mulberry(1142));
      const clock = { last: 0, acc: 0 };
      // 16ms against a 16.67ms step leaves a frame with no step about every 25 frames; 8ms every other frame.
      let t = 1000, prev = paintAt(d, advance(world, clock, t));
      for (let f = 0; f < 50 && !d.landed; f++) {
        const at = paintAt(d, advance(world, clock, (t += dt)));
        expect(Math.hypot(at.x - prev.x, at.y - prev.y)).toBeGreaterThan(0.5);
        prev = at;
      }
    }
  });

  it("Calm or past the flight cap: placed asleep in its slot, held, rolled off, never faded", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "place", () => 0.5);
    expect([d.x, d.y, d.op]).toEqual([300, 155, 1]);
    const rows: Disc["mode"][] = [];
    for (let f = 0; f < 600 && !d.dead; f++) {
      stepWorld(world);
      expect(d.op).toBe(1);
      rows.push(d.mode);
    }
    // Rnd 0.5 holds exactly 1100ms: it tips on its 66th frame (index 65).
    expect(rows.indexOf("roll")).toBe(65);
    expect(rows).toContain("free");
    expect(d.dead).toBe(true);
  });

  it("a mixed column of flown and placed discs keeps 21px between centers", () => {
    const world = createWorld();
    const rnd = mulberry(29);
    const at = (i: number, how: "fly" | "place") => () => { addDisc(world, ev(`m${i}`, "kyle", "meghan"), meghan, kyle, how, rnd); };
    const { rows, minPair } = run(world, 420, { 0: at(0, "fly"), 20: at(1, "place"), 40: at(2, "fly"), 60: at(3, "place") });
    expect(minPair).toBeGreaterThanOrEqual(21);
    expect(rows.every((r) => r.op === 1)).toBe(true);
    expect(flags(rows)).toEqual([]);
  });

  it("the hold is 1100ms give or take 15%", () => {
    const world = createWorld();
    expect(addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "place", () => 0).hold).toBeCloseTo(935, 6);
    expect(addDisc(world, ev("b", "kyle", "meghan"), meghan, kyle, "place", () => 1).hold).toBeCloseTo(1265, 6);
  });

  it("keeps the arc's apex under the flight clip", () => {
    const apex = (top?: number) => {
      const world = createWorld();
      const d = addDisc(world, ev("a", "kyle", "meghan"), { ...meghan, top }, { ...kyle, top }, "fly", mulberry(1142));
      let min = d.y;
      while (!d.landed) { stepWorld(world); min = Math.min(min, d.y); }
      return min;
    };
    // A clip at y 100: the center stays 19 + 6 below it, at 125 or lower.
    expect(apex()).toBeLessThan(125);
    expect(apex(100)).toBeGreaterThanOrEqual(125);
  });

  // The poker table at 1440x900, six seats round the ellipse: the felt's clip at y 236 (rail
  // included), x 26..1414; heads of radius 23. Chrome sits over the felt (the room's top bar, the
  // story strip): its lowest edge, `sky`, is 30px above the felt, at 196. You sit at the bottom
  // center; Meghan's resting spot (y 240) is over the felt's clip, so a disc rests on her at the
  // clip's ceiling, 236 + 19 = 255. Yolanda rests at 345 - 44 = 301. No center may go above 196 + 19 = 215.
  const TABLE: Record<string, [number, number]> = { you: [683, 527], meghan: [683, 284], yolanda: [135, 345] };
  const at1440 = (id: string): Head => ({ cx: TABLE[id][0], cy: TABLE[id][1], r: 23, w: 1440, fall: 605, top: 236, xmin: 26, xmax: 1414, sky: 196 });
  const upTo = (to: string, seed: number) => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "you", to), at1440(to), at1440("you"), "fly", mulberry(seed));
    let apex = d.y, n = 0;
    for (; !d.landed && n < 400; n++) {
      stepWorld(world);
      apex = Math.min(apex, d.y);
      expect(d.y, `seed ${seed}@${n} under the chrome`).toBeGreaterThanOrEqual(215 - 1e-9);
    }
    return { world, d, apex, n };
  };

  it("a throw up to yolanda rises over the rail and drops onto her", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { d, apex, n } = upTo("yolanda", seed);
      // The solver aims 2px under the chrome: 301 - 215 - 2 = 84px over the rest; at least 80 of it.
      expect(301 - apex, `seed ${seed} apex`).toBeGreaterThanOrEqual(80);
      // A fall of 80px lands at about sqrt(2 * 0.45 * 80) = 8.5px a frame; no faster than a level throw's 14.
      expect(d.hit!.speed, `seed ${seed} touchdown`).toBeGreaterThanOrEqual(8);
      expect(d.hit!.speed, `seed ${seed} touchdown`).toBeLessThanOrEqual(14);
      // Not the 22-frame fallback: an 80px climb and drop take 2 * sqrt(2 * 80 / 0.45) = 38 frames.
      expect(n, `seed ${seed} frames`).toBeGreaterThan(36);
      expect(Math.abs(d.y - 301)).toBeLessThan(1);
    }
  });

  it("a throw up to meghan uses all the room under the chrome, lands and rebounds", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { world, d, apex } = upTo("meghan", seed);
      // The most there is: 255 - 215 = 40px. The solver aims 38; at least 34 of it.
      expect(255 - apex, `seed ${seed} apex`).toBeGreaterThanOrEqual(34);
      // A fall of 34 to 40px lands at sqrt(0.9 * 34) = 5.5 to sqrt(0.9 * 40) = 6.0px a frame, plus half a step of g.
      expect(d.hit!.speed, `seed ${seed} touchdown`).toBeGreaterThanOrEqual(5.5);
      expect(d.hit!.speed, `seed ${seed} touchdown`).toBeLessThanOrEqual(6.3);
      expect(Math.abs(d.y - 255)).toBeLessThan(1);
      let top = d.y;
      for (let i = 0; i < 30 && !d.asleep; i++) { stepWorld(world); top = Math.min(top, d.y); }
      // Back at E2 of at least 5.5: 1.65, then 1.2 + 0.75 + 0.3 = 2.25px up.
      expect(255 - top, `seed ${seed} rebound`).toBeGreaterThanOrEqual(2.25 - 1e-9);
    }
  });

  it("a disc resting on meghan under the top rail leaves on a curve, never rising past the rail", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { world, d } = upTo("meghan", seed);
      let rested = false, x0 = 0, n = 0;
      for (; !d.dead && n < 1200; n++) {
        stepWorld(world);
        if (!rested && d.asleep) { rested = true; x0 = d.x; }
        if (!rested) continue;
        // Its center stays a radius under the clip (236 + 19), and from rest it only ever goes down.
        expect(d.y, `seed ${seed}@${n} y`).toBeGreaterThanOrEqual(255 - 1e-9);
        expect(d.py - d.y, `seed ${seed}@${n} rise`).toBeLessThanOrEqual(1e-9);
        // It curves from the start: 10px across a 44px roll radius is 44 - sqrt(44^2 - 10^2) = 1.15px down.
        if (d.mode === "roll" && Math.abs(d.x - x0) >= 10) expect(d.y - 255, `seed ${seed}@${n} curve`).toBeGreaterThanOrEqual(1.1);
      }
      expect(rested && d.dead, `seed ${seed} rested and left`).toBe(true);
    }
  });

  it("a seat whose rest is over the clip holds one disc: a second arrival tips the first off", () => {
    const world = createWorld(), rnd = mulberry(1);
    const first = addDisc(world, ev("a", "you", "meghan"), at1440("meghan"), at1440("you"), "fly", rnd);
    for (let n = 0; n < 200 && !first.asleep; n++) stepWorld(world);
    expect(first.asleep).toBe(true);
    addDisc(world, ev("b", "you", "meghan"), at1440("meghan"), at1440("you"), "fly", rnd);
    // Room under the clip: 1 + floor((240 - 255) / 22), never under 1: one disc. So the first is told to leave at once.
    expect(first.wantLeave).toBe(true);
  });

  /** One-frame moves at 1440 with the shipped sky: four discs at `to`, as the 390 sweeps throw them. */
  const SEATS1440: Record<string, [number, number]> = { you: [683, 527], topC: [683, 284], TL: [400, 292], TR: [966, 292], L: [135, 345], R: [1305, 345], BL: [300, 500], BR: [1066, 500] };
  const seat1440 = (id: string): Head => ({ cx: SEATS1440[id][0], cy: SEATS1440[id][1], r: 23, w: 1440, fall: 605, top: 236, xmin: 26, xmax: 1414, sky: 196 });
  function jump1440(seed: number, to: string, from: string[], ticks: number[], how: ("fly" | "place")[]) {
    const world = createWorld(), rnd = mulberry(seed), at: Record<number, () => void> = {};
    from.forEach((f, i) => { const prev = at[ticks[i]]; at[ticks[i]] = () => { prev?.(); addDisc(world, ev(`d${i}`, f, to), seat1440(to), seat1440(f), how[i], rnd); }; });
    let worst = 0, over = 0;
    for (let f = 0; f < 1200; f++) {
      at[f]?.();
      stepWorld(world);
      for (const d of world.discs) {
        if (d.mode !== "roll" && d.n > 1) worst = Math.max(worst, Math.abs(d.y - d.py));
        // Over the felt's clip (ceiling 255) only in a flight over the rail, never at rest there.
        if (d.y < 255 - 1e-9 && (d.asleep || d.slide)) over++;
      }
    }
    return { worst, over };
  }

  it("seed 16 at top center: a second disc never rests over the rail nor drops onto the seat in one frame", () => {
    const { worst, over } = jump1440(16, "topC", ["L", "you", "you", "you"], [2, 3, 3, 6], ["place", "fly", "fly", "place"]);
    // The fastest step in these flights is a launch, under 22px a frame; a squeeze off the stack was 28.
    expect(worst).toBeLessThan(22);
    expect(over).toBe(0);
  });

  it("800 seeded bursts at 1440 with the chrome's sky: no one-frame jump, nothing resting over the rail", () => {
    const ids = Object.keys(SEATS1440), bad: string[] = [];
    for (let seed = 1; seed <= 100; seed++) {
      for (const to of ids) {
        const pick = mulberry(seed * 7919);
        const from = Array.from({ length: 4 }, () => ids[Math.floor(pick() * ids.length)]);
        let t = 0;
        const ticks = from.map(() => (t += Math.floor(pick() * 4)));
        const how = from.map(() => (pick() < 0.25 ? "place" : "fly") as "fly" | "place");
        const { worst, over } = jump1440(seed, to, from, ticks, how);
        if (worst >= 22 || over) bad.push(`${seed} ${to} ${from} ${ticks} ${how} jump ${worst.toFixed(1)} over ${over}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("the column rides down without slowing when the disc below rolls off", () => {
    const world = createWorld();
    const [a, b] = ["a", "b", "c"].map((id) => addDisc(world, ev(id, "kyle", "meghan"), meghan, kyle, "place", () => 0.5));
    const log: { a: number; b: number; contact: boolean; free: boolean }[] = [];
    for (let f = 0; f < 90; f++) { stepWorld(world); log.push({ a: a.y - a.py, b: b.y - b.py, contact: b.contact, free: a.mode === "free" }); }
    // a tips on frame 65 and rolls. Each tick its fall grows by less than g
    // (0.45px; the largest step, frames 86 to 87, is 2.359 to 2.789, +0.430),
    // so b stays on it, falling exactly as far: the old engine read the
    // receding support as a floor it hit, and b's 1.66px fall became 0.45px.
    for (let f = 66; f <= 87; f++) {
      expect(log[f].contact, `f${f}`).toBe(true);
      expect(Math.abs(log[f].b - log[f].a), `f${f}`).toBeLessThan(0.01);
      expect(log[f].b, `f${f}`).toBeGreaterThanOrEqual(log[f - 1].b);
    }
    // Frame 88: a leaves the head (its contact force reaches zero). Free fall
    // would take b 2.787 + 0.45 = 3.24px, but the head's dish is nearer: b lands
    // on it, at the dish height for where it is, 155 - dx^2 / 120.
    expect([log[87].free, log[88].free]).toEqual([false, true]);
    expect(log[88].contact).toBe(true);
    expect(log[88].b).toBeLessThan(3.24);
    expect(b.y).toBeCloseTo(155 - (b.x - 300) ** 2 / 120, 1);
    expect(log[89].b).toBeLessThan(0.1);
  });

  it("a disc on a rolling one is carried the same way, then settles back to the middle", () => {
    const world = createWorld();
    addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "place", () => 0.5);
    const b = addDisc(world, ev("b", "kyle", "meghan"), meghan, kyle, "place", () => 0.5);
    const xs: number[] = [];
    for (let f = 0; f < 300 && b.mode !== "roll"; f++) { stepWorld(world); xs.push(b.x); }
    // The bottom disc tips right (toward the middle at x 400). Friction drags the
    // rider at least 5px after it before the dish brings it home; the old engine
    // held it at exactly 300 while its support slid out from under it.
    expect(Math.max(...xs)).toBeGreaterThan(305);
    // Back in the middle (within the 1.5px a disc may tip from) before it tips itself.
    expect(b.mode).toBe("roll");
    expect(Math.abs(b.x - 300)).toBeLessThan(2);
  });

  // The 390 standup, measured in the browser: felt 16..374 x 16..324, rail 6,
  // heads of radius 23, a two-disc cap. Clips: x 22..368, top 22.
  const SEATS: Record<string, [number, number]> = { carrie: [66.8, 123], kyle: [152.3, 123], yolanda: [237.8, 123], derek: [323.3, 123], meghan: [66.8, 223] };
  // Under 760px the stage gives no head a `sky`: flights stay under the felt's clip.
  const seat = (id: string): Head => ({ cx: SEATS[id][0], cy: SEATS[id][1], r: 23, w: 390, fall: 318, top: 22, cap: 2, xmin: 22, xmax: 368 });

  /** Every tick, every disc painted inside the rails, and nothing lifted faster than a bounce once it has touched down. */
  function inBounds(rows: Row[], label: string) {
    const by: Record<string, Row[]> = {};
    for (const r of rows) (by[r.id] ??= []).push(r);
    for (const id in by) {
      let touched = false;
      for (const [i, r] of by[id].entries()) {
        // A 19px disc center keeps 19px inside each clip: x 41..349, y from 41.
        expect(r.x, `${label} ${id}@${r.f} x`).toBeGreaterThanOrEqual(41 - 1e-9);
        expect(r.x, `${label} ${id}@${r.f} x`).toBeLessThanOrEqual(349 + 1e-9);
        expect(r.y, `${label} ${id}@${r.f} y`).toBeGreaterThanOrEqual(41 - 1e-9);
        const rise = i > 0 ? by[id][i - 1].y - r.y : 0, fell = i > 1 ? by[id][i - 1].y - by[id][i - 2].y : 0;
        // On a contact tick, a position correction plus at most a bounce (3px): the correction stops a
        // fall (at most last fall + g), slides up a dish (steepest slope 38 / 60 = 0.633 of the ground
        // covered), or is the side-by-side push (2px a tick). Never a lift from nowhere.
        const slid = i > 0 ? 0.634 * Math.abs(r.x - by[id][i - 1].x) : 0;
        if (r.contact) expect(rise, `${label} ${id}@${r.f} correction`).toBeLessThanOrEqual(Math.max(Math.max(0, fell) + 0.45, slid, 2) + 3 + 1e-9);
        // Otherwise, once it has touched down, the fastest rise is a bounce: E2 (0.3) of an impact of at most 10px a tick, 3px.
        else if (touched) expect(rise, `${label} ${id}@${r.f} rise`).toBeLessThanOrEqual(3);
        touched ||= r.contact;
      }
    }
  }

  it("bursts at every 390 seat, over a sweep of seeds, stay inside the rails", () => {
    const ids = Object.keys(SEATS);
    for (const seed of [1, 7, 1162, 1434, 1795]) {
      for (const to of ids) {
        // A self emote, then three throws from the other seats on the next three ticks.
        const world = createWorld(), rnd = mulberry(seed), others = ids.filter((i) => i !== to);
        const throwAt = (from: string, i: string) => () => {
          const d = addDisc(world, ev(i, from, to), seat(to), seat(from), "fly", rnd);
          // Thrown on receipt and painted whole at once: no throw waits.
          expect([d.mode, d.op]).toEqual(["air", 1]);
        };
        const at: Record<number, () => void> = { 0: throwAt(to, "s") };
        for (const k of [1, 2, 3]) at[k] = throwAt(others[Math.floor(rnd() * others.length)], `t${k}`);
        const { rows } = run(world, 900, at);
        expect(world.discs, `seed ${seed} at ${to}`).toHaveLength(0);
        inBounds(rows, `seed ${seed} at ${to}`);
      }
      // Across the table, edge to edge.
      const world = createWorld();
      addDisc(world, ev("x", "derek", "carrie"), seat("carrie"), seat("derek"), "fly", mulberry(seed));
      inBounds(run(world, 600).rows, `seed ${seed} derek to carrie`);
    }
  });

  /**
   * Four discs at `to` from `from`, the i-th on tick `ticks[i]` (a sender equal to `to` is a self
   * emote; "?" is another seat drawn from the seed's stream up front, as the sweep above does).
   */
  function burst(seed: number, to: string, from: string[], ticks: number[], how: ("fly" | "place")[] = ["fly", "fly", "fly", "fly"]) {
    const world = createWorld(), rnd = mulberry(seed), at: Record<number, () => void> = {};
    const others = Object.keys(SEATS).filter((o) => o !== to);
    from.map((f) => (f === "?" ? others[Math.floor(rnd() * others.length)] : f)).forEach((f, i) => {
      const prev = at[ticks[i]];
      at[ticks[i]] = () => { prev?.(); addDisc(world, ev(`d${i}`, f, to), seat(to), seat(f), how[i], rnd); };
    });
    const { rows } = run(world, 900, at);
    expect(world.discs, `seed ${seed} at ${to}`).toHaveLength(0);
    return rows;
  }

  /**
   * The painted path, cheaply: a paint runs from a step's start (px, py; on the first
   * step, where the disc was received) to its end, so both ends inside the clip keep every
   * paint inside it. And nothing is pinned to the top rail: a disc on the ceiling line with
   * no speed for more than two ticks is held there (a repro may widen "on" and "no speed"), not bounced off it. A flight moving
   * sideways never holds its painted x, and nothing but a contact, the dish or a roll
   * changes horizontal speed, so a correction never adds any.
   */
  function clipped(rows: Row[], near = 1e-6, still = 0.05) {
    const pinned: Record<string, number> = {}, last: Record<string, Row> = {};
    for (const r of rows) {
      const p = last[r.id];
      last[r.id] = r;
      if (r.mode === "air" && !r.rest && Math.abs(r.vx) > 0.01 && r.x === r.px) return `${r.id}@${r.f} holds its x`;
      if (p && !r.contact && !r.rest && !p.rest && r.mode !== "roll" && p.mode !== "roll" && Math.abs(r.vx) > Math.abs(p.vx) + 1e-9) return `${r.id}@${r.f} gains vx ${p.vx.toFixed(3)} to ${r.vx.toFixed(3)}`;
      for (const [x, y] of [[r.px, r.py], [r.x, r.y]]) if (x < 41 - 1e-9 || x > 349 + 1e-9 || y < 41 - 1e-9) return `${r.id}@${r.f} ${x.toFixed(2)},${y.toFixed(2)}`;
      pinned[r.id] = r.y < 41 + near && Math.abs(r.vy) < still ? (pinned[r.id] ?? 0) + 1 : 0;
      if (pinned[r.id] > 2) return `${r.id}@${r.f} pinned to the top rail`;
    }
    return null;
  }

  it("Calm overflow: a disc placed on a full column is received inside the clip", () => {
    expect(clipped(burst(1, "kyle", ["carrie", "carrie", "carrie"], [0, 1, 2], ["place", "place", "place"]))).toBeNull();
  });

  it("an overlap correction never pins a disc to the top rail", () => {
    expect(clipped(burst(2998, "kyle", ["meghan", "carrie", "meghan", "carrie"], [3, 3, 3, 4]))).toBeNull();
  });

  it("a rider whose support rolls away under the top rail falls, never pinned to it", () => {
    expect(clipped(burst(1813068973, "carrie", ["yolanda", "kyle", "carrie", "meghan", "kyle"], [82, 107, 122, 165, 244], ["fly", "place", "place", "fly", "place"]), 1, 0.3)).toBeNull();
  });

  it.each([
    [609, "yolanda", ["kyle", "carrie", "kyle", "carrie"], [2, 5, 5, 7], ["fly", "fly", "fly", "fly"]],
    // Pushed up off an older disc with no room left under the rail.
    arrivals(1002, "carrie", true),
  ] as const)("seed %i at %s: nothing rides a flight up onto the top rail", (seed, to, from, ticks, how) => {
    expect(clipped(burst(seed, to, [...from], [...ticks], [...how]), 1, 0.3)).toBeNull();
  });

  it("a glance off a moving disc's side leaves the pair parting, in their own frame", () => {
    const world = createWorld(), h = seat("kyle");
    const u = addDisc(world, ev("u", "kyle", "kyle"), h, h, "place", () => 0.5);
    const b = addDisc(world, ev("b", "derek", "kyle"), h, seat("derek"), "fly", () => 0.5);
    // u slides right at 6px a tick; b comes in from the right, just under u's lip, at 3px a tick.
    u.px = u.x - 6;
    Object.assign(b, { x: u.x + 30, y: 55, px: u.x + 30, py: 55, vx: -3, vy: 1 });
    world.discs = [b, u];
    stepWorld(world);
    // Closing at 9 before, it parts at 0.3 of that: an absolute speed cap would leave it still closing.
    expect(b.contact).toBe(true);
    expect(b.vx - 6).toBeCloseTo(9 * 0.3);
  });

  it("a rail bounce at any speed ends between the rails", () => {
    const world = createWorld(), h = seat("kyle");
    const b = addDisc(world, ev("b", "kyle", "kyle"), h, h, "place", () => 0.5);
    Object.assign(b, { mode: "free", vx: 2000, vy: 0 });
    stepWorld(world);
    expect(b.x).toBeGreaterThanOrEqual(41);
    expect(b.x).toBeLessThanOrEqual(349);
  });

  it("a side glance separates the pair and never holds the painted x", () => {
    expect(clipped(burst(4254291597, "kyle", ["derek", "yolanda", "carrie"], [1, 5, 9]))).toBeNull();
  });

  it.each([
    // Kyle's disc rode rising supports through the top rail.
    [1022, "kyle", ["meghan", "yolanda", "derek", "kyle"], [0, 3, 6, 9]],
    // The last disc jumped up when its rolling support went away.
    [114, "yolanda", ["yolanda", "?", "?", "?"], [0, 1, 2, 3]],
    // A side glance undid the rail bounce in the same tick.
    [226, "meghan", ["meghan", "yolanda", "yolanda", "carrie"], [0, 1, 2, 3]],
  ] as const)("seed %i at %s stays under the top rail and inside the side rails", (seed, to, from, ticks) => {
    inBounds(burst(seed, to, [...from], [...ticks]), `seed ${seed}`);
  });

  /** Seeded arrivals at `to`: four within 3 ticks of each other (tight), or 3 to 7 up to 90 ticks apart (staggered); one in four placed. */
  function arrivals(seed: number, to: string, staggered: boolean) {
    const ids = Object.keys(SEATS), pick = mulberry(seed * 7919 + (staggered ? 1 : 0));
    const n = staggered ? 3 + Math.floor(pick() * 5) : 4;
    const from = Array.from({ length: n }, () => ids[Math.floor(pick() * ids.length)]);
    let t = 0;
    const ticks = from.map(() => (t += Math.floor(pick() * (staggered ? 91 : 4))));
    const how = from.map(() => (pick() < 0.25 ? "place" : "fly") as "fly" | "place");
    return [seed, to, from, ticks, how] as const;
  }

  it.each([false, true])("5,000 seeded bursts at 390 (staggered: %s), flown and placed, paint nothing outside the top or side clip", (staggered) => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 1000; seed++) {
      for (const to of Object.keys(SEATS)) {
        const [, , from, ticks, how] = arrivals(seed, to, staggered);
        const err = clipped(burst(seed, to, [...from], [...ticks], [...how]), 1, 0.3);
        if (err) bad.push(`${seed} ${to} ${from} ${ticks} ${how} ${err}`);
      }
    }
    expect(bad).toEqual([]);
  }, 30_000);

  /**
   * What a side-rail bounce and the contacts it re-resolves may not do, between discs the engine
   * collides (one seat, in the air or rolling, and both landed or one under the other as belowOf
   * has it, from the upper one's previous y; a flight passes any other disc, and a free disc
   * falls behind the seats through everything):
   * - leave a pair under 21px that the same tick, before re-resolution and with each bouncer on
   *   its rail line, left 21px or more apart (created), or closer than that (deepened);
   * - move any disc more than MAX_PUSH (4px) in one tick, side-by-side push and re-resolution together;
   * - leave a pair touching a bouncer under 21px for more than 6 ticks (unless it stops touching);
   * - leave a moved disc closer to any disc than before re-resolution, where that was under 21px
   *   (or under 21px, where it was clear): a primary pair, or a third disc after it;
   * - let a pushed pair, until it is 21px apart or stops touching, close below the farthest it has
   *   been since (up to 21px), unless one of them has moved its most that tick; or, once 21px
   *   apart, close under 21px again within 3 ticks;
   * - add kinetic energy, as the next tick integrates it.
   */
  function railCheck(rows: Row[]) {
    const by: Row[][] = [];
    for (const r of rows) (by[r.f] ??= []).push(r);
    const air = (r: Row) => r.mode === "air" || r.mode === "roll";
    const under = (a: Row, b: Row) => b.seq < a.seq && Math.abs(b.x - a.x) < 38 * 0.9 && b.y - 22 >= a.py - 2;
    const meet = (a: Row, b: Row) => air(a) && air(b) && ((a.landed && b.landed) || under(a, b) || under(b, a));
    const gap = (a: Row, b: Row) => Math.hypot(a.x - b.x, a.y - b.y);
    const was = (a: Row, b: Row) => Math.hypot(a.ax - b.ax, a.ay - b.ay);
    const find = (f: number, id: string) => by[f]?.find((r) => r.id === id);
    for (const [f, now] of by.entries()) {
      if (!now) continue;
      for (const r of now) {
        if (r.gain > 1e-9) return `${r.id}@${f} adds energy ${r.gain}`;
        const moved = Math.hypot(r.x - r.ax, r.y - r.ay), total = Math.hypot(r.x - r.fx, r.y - r.fy);
        if (total > MAX_PUSH + 1e-9) return `${r.id}@${f} moved ${total.toFixed(3)}px in one tick`;
        for (const o of now) {
          if (o === r || !meet(r, o)) continue;
          const d = gap(r, o);
          if (moved > 1e-9 && d < Math.min(21, was(r, o)) - 1e-6) return `${r.id}@${f} pushed into ${o.id} ${was(r, o).toFixed(3)} to ${d.toFixed(3)}px`;
          if (r.rail === undefined || d >= 21 - 1e-9) continue;
          for (let g = f + 1; ; g++) {
            const r1 = find(g, r.id), o1 = find(g, o.id);
            if (!r1 || !o1 || !meet(r1, o1) || gap(r1, o1) >= 21 - 1e-9) break;
            if (g > f + 6) return `${r.id}@${f} still ${gap(r1, o1).toFixed(3)}px from ${o.id} at ${g}`;
          }
          const line = Math.hypot(r.rail - (o.rail ?? o.ax), r.ay - o.ay);
          if (line >= 21) return `${r.id}@${f} created ${d.toFixed(3)}px from ${o.id}`;
          if (d < line - 1e-6) return `${r.id}@${f} deepened ${line.toFixed(3)} to ${d.toFixed(3)}px from ${o.id}`;
          // Pushed apart: followed through until it is 21px apart or stops touching.
          if (was(r, o) >= Math.min(21, line) - 1e-6) continue;
          for (let g = f + 1, far = d; ; g++) {
            const r1 = find(g, r.id), o1 = find(g, o.id);
            if (!r1 || !o1 || !meet(r1, o1)) break;
            if (gap(r1, o1) >= 21 - 1e-9) {
              for (let h = g + 1; h <= g + 3; h++) {
                const r2 = find(h, r.id), o2 = find(h, o.id);
                if (r2 && o2 && meet(r2, o2) && gap(r2, o2) < 21 - 1e-6) return `${r.id}@${h} recloses to ${gap(r2, o2).toFixed(3)}px on ${o.id}`;
              }
              break;
            }
            // Unless one of them already moved its most for the tick (MAX_PUSH from where its own step left it): the cap wins over the hold.
            const spent = [r1, o1].some((q) => Math.hypot(q.x - q.fx, q.y - q.fy) >= MAX_PUSH - 1e-6);
            if (!spent && gap(r1, o1) < Math.min(21, far) - 1e-6) return `${r.id}@${g} closes ${far.toFixed(3)} to ${gap(r1, o1).toFixed(3)}px on ${o.id}`;
            far = Math.max(far, gap(r1, o1));
          }
        }
      }
    }
    return null;
  }

  it("seed 3846 at carrie: a rail bounce never closes a pair under 21px", () => {
    expect(railCheck(burst(3846, "carrie", ["meghan", "meghan", "derek", "kyle"], [1, 4, 6, 8], ["fly", "place", "fly", "fly"]))).toBeNull();
  });

  it.each([
    // A push off a roller drove a pair a rail bounce had just parted back under 21px.
    [7043, "derek", ["yolanda", "yolanda", "meghan", "meghan"], [0, 3, 3, 3], ["fly", "fly", "place", "fly"]],
    // A rail bounce met a landed pair 6.6px apart; it took 8 ticks to part.
    [11255, "carrie", ["kyle", "yolanda", "yolanda", "yolanda"], [34, 62, 65, 86], ["fly", "fly", "fly", "fly"]],
    // Parted by a bounce, then closed again on later ticks unless the pair is held.
    arrivals(128, "derek", false),
    // A push off the bouncer drove a third disc toward a roller, from 21.703 to 19.999px.
    [5719, "derek", ["yolanda", "meghan", "kyle", "carrie"], [1, 3, 4, 5], ["fly", "fly", "place", "fly"]],
    arrivals(6643, "derek", false),
  ] as const)("seed %i at %s: a rail bounce's contacts part, and stay parted", (seed, to, from, ticks, how) => {
    expect(railCheck(burst(seed, to, [...from], [...ticks], [...how]))).toBeNull();
  });

  it("seed 9556 at derek: a correction adds to the side-by-side push no more than a bounce's rise", () => {
    const [, , from, ticks, how] = arrivals(9556, "derek", false);
    inBounds(burst(9556, "derek", [...from], [...ticks], [...how]), "seed 9556");
  });

  it("seed 128 at derek: a pair re-pushed every tick never holds a flight's painted x (2px a tick would)", () => {
    const [, , from, ticks, how] = arrivals(128, "derek", false);
    expect(clipped(burst(128, "derek", [...from], [...ticks], [...how]), 1, 0.3)).toBeNull();
  });

  it.each([false, true])("5,000 seeded bursts at 390 (staggered: %s): no rail bounce closes a pair under 21px", (staggered) => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 1000; seed++) {
      for (const to of Object.keys(SEATS)) {
        const [, , from, ticks, how] = arrivals(seed, to, staggered);
        const err = railCheck(burst(seed, to, [...from], [...ticks], [...how]));
        if (err) bad.push(`${seed} ${to} ${err}`);
      }
    }
    expect(bad).toEqual([]);
  }, 30_000);

  /** Two discs on Derek's 390 seat, set by hand: `a` older than `b`, both stepped in `order`. */
  function pair(order: "ab" | "ba") {
    const world = createWorld(), h = seat("derek");
    const a = addDisc(world, ev("a", "kyle", "derek"), h, h, "place", () => 0.5), b = addDisc(world, ev("b", "kyle", "derek"), h, h, "place", () => 0.5);
    for (const d of [a, b]) Object.assign(d, { asleep: false, slide: false, landed: true, vx: 0, vy: -0.45 });
    world.discs = order === "ab" ? [a, b] : [b, a];
    return { world, a, b, gap: () => Math.hypot(a.x - b.x, a.y - b.y) };
  }

  it("a disc pushed off one rolling round its head: the roller keeps its spin, and no energy is added as the next tick integrates it", () => {
    const { world, a, b } = pair("ab");
    // a rolls back up its head at 2.1px a tick; b hangs still just up the slope it rolls toward, 15px off.
    Object.assign(a, { mode: "roll", th: 0.2, w: -0.048, x: 323.3 + 44 * Math.sin(0.2), y: 123 - 44 * Math.cos(0.2) });
    const th = 0.2 + -0.048 + (0.45 / 44) * Math.sin(0.2);
    Object.assign(b, { x: 323.3 + 44 * Math.sin(th) - 15 * Math.cos(th), y: 123 - 44 * Math.cos(th) - 15 * Math.sin(th) });
    world.held = new Map([["a b", [a, b, 21]]]);
    const w = a.w + (0.45 / 44) * Math.sin(0.2);
    const { ke } = stepWorld(world);
    expect(a.w).toBe(w);
    expect(ke.before).toBeGreaterThan(0);
    expect(ke.after).toBeLessThanOrEqual(ke.before + 1e-12);
  });

  it("one sat exactly on a still roller is pushed straight up, at most MAX_PUSH a tick, until 21px apart", () => {
    const { world, a, b } = pair("ab");
    // a balanced on top of its head, b at its very center.
    Object.assign(a, { mode: "roll", th: 0, w: 0 });
    Object.assign(b, { x: 323.3, y: 79 });
    world.held = new Map([["a b", [a, b, 21]]]);
    let last = 0;
    for (let f = 0; f < 40 && Math.hypot(a.x - b.x, a.y - b.y) < 21; f++) {
      const { at } = stepWorld(world), d = Math.hypot(a.x - b.x, a.y - b.y);
      expect(b.x).toBe(323.3);
      expect(Math.hypot(b.x - (at.get(b)?.x ?? b.x), b.y - (at.get(b)?.y ?? b.y))).toBeLessThanOrEqual(MAX_PUSH + 1e-9);
      expect(d).toBeGreaterThan(last);
      last = d;
    }
    expect(last).toBeGreaterThanOrEqual(21 - 1e-9);
  });

  it("a disc dropping onto a still roller bounces off it at E2", () => {
    const { world, a, b } = pair("ab");
    Object.assign(a, { mode: "roll", th: 0, w: 0, x: 323.3, y: 79 });
    // Falling at 2px a tick (after this tick's gravity) onto the top of the roller, 13px under it.
    Object.assign(b, { x: 323.3, y: 64, vy: 1.55 });
    world.held = new Map([["a b", [a, b, 21]]]);
    stepWorld(world);
    expect(a.w).toBe(0);
    expect(b.vx).toBe(0);
    expect(b.vy).toBeCloseTo(-0.3 * 2, 12);
  });

  it("a push a side rail clips to one axis is paid for by the distance moved", () => {
    const { world, a, b } = pair("ba");
    // a holds still on its curve at x 338.9; b sits 10px right of it and 10px up, against the right rail.
    const th = Math.asin((338.9 - 323.3) / 44), x = 323.3 + 44 * Math.sin(th), y = 123 - 44 * Math.cos(th);
    Object.assign(a, { mode: "roll", th, w: -(0.45 / 44) * Math.sin(th), x, y });
    Object.assign(b, { x: x + 10, y: y - 10 });
    world.held = new Map([["a b", [a, b, 21]]]);
    const { at } = stepWorld(world);
    expect(Math.hypot(b.x - at.get(b)!.x, b.y - at.get(b)!.y)).toBeLessThanOrEqual(MAX_PUSH + 1e-9);
  });

  it("a push the top rail stops is taken by the other disc: 20.1px opens to 21, not 20.55", () => {
    const { world, a, b } = pair("ba");
    // b hangs just under the top rail; a, under it, rises into it.
    Object.assign(b, { landed: false, x: 200, y: 42.4 });
    Object.assign(a, { x: 200, y: 63.5, vy: -1.45 });
    world.held = new Map([["a b", [a, b, 21]]]);
    stepWorld(world);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeCloseTo(21, 9);
  });

  it("a flight dropping onto a bouncer is met from where it stood before its step, as the integrator does", () => {
    const { world, a, b } = pair("ba");
    const line = 349, x = line + (line - 351) * 0.3;
    // b (not yet down) falls 1.5px, stepped first; a bounces off the right rail and rises to 19px under it.
    Object.assign(b, { landed: false, x, y: 45, vy: 1.05 });
    Object.assign(a, { x: 347, vx: 4, y: 70, vy: -4.95 });
    stepWorld(world);
    expect(b.contact).toBe(true);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(Math.hypot(line - x, 65.5 - 46.5) - 1e-9);
  });

  it("a floor dropping away faster than gravity lets go: it falls 0.45px, not the floor's 1.2px", () => {
    const head = { ...meghan }, world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), head, kyle, "place", () => 0.5);
    for (let f = 0; f < 5; f++) stepWorld(world);
    head.cy += 1.2;
    stepWorld(world);
    // From rest, one tick of free fall is g = 0.45px; the old engine snapped it the full 1.2px and called it contact.
    expect(d.y - 155).toBeCloseTo(0.45, 6);
    expect([d.contact, d.asleep, d.slide]).toEqual([false, false, false]);
  });

  it("told to leave with nothing under it, a rider falls to the head before it tips", () => {
    const world = createWorld();
    addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "place", () => 0.5);
    const b = addDisc(world, ev("b", "kyle", "meghan"), meghan, kyle, "place", () => 0.5);
    // The disc below is gone (rolled off), the rider sliding in the middle at slot 1 (133).
    world.discs = [b];
    Object.assign(b, { asleep: false, slide: true, wantLeave: true });
    stepWorld(world);
    // One tick of fall from rest (0.45px), not a jump to the head 22px down.
    expect(b.y - 133).toBeCloseTo(0.45, 6);
    expect(b.mode).toBe("air");
  });

  it("reduced motion takes the slot above a resting disc", () => {
    const world = createWorld();
    addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "still", () => 0.5);
    const b = addDisc(world, ev("b", "kyle", "meghan"), meghan, kyle, "still", () => 0.5);
    expect(b.y).toBe(133);
  });
});
