import { describe, expect, it, vi } from "vitest";
import * as engine from "./throw";
import { SEATS1440, at1440, ev, mulberry, pinned, seat, seat1440 } from "./throwFixtures";
import { addDisc, advance, createWorld, paintAt, stepWorld, type Disc, type Head } from "./throw";
import { breaches, runScenario } from "./throwSweep";

// Head radius 24: a disc's center rests 24 + 19 + 2 = 45px above the head's
// center, so slot 0 rests at y 155, slot 1 at 133.
const meghan: Head = { cx: 300, cy: 200, r: 24, w: 800, fall: 330 };
const kyle: Head = { cx: 120, cy: 210, r: 24, w: 800, fall: 330 };

/** One disc thrown at the 390 standup from `from` to `to`, stepped until it is gone (or `frames`). */
function fly(from: string, to: string, seed: number, frames = 500) {
  const w = createWorld(), hd = seat(to), d = addDisc(w, ev("d", from, to), hd, seat(from), "fly", mulberry(seed));
  const trail: { x: number; y: number; ang: number; landed: boolean; mode: string }[] = [];
  for (let f = 0; f < frames && !d.dead; f++) { stepWorld(w); trail.push({ x: d.x, y: d.y, ang: d.ang, landed: d.landed, mode: d.mode }); }
  return { d, hd, trail };
}

describe("throw engine", () => {
  it("is deterministic and never reads Math.random on the step path", () => {
    const rand = vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("Math.random on the step path"); });
    try {
      const a = fly("derek", "carrie", 1162).trail, b = fly("derek", "carrie", 1162).trail;
      expect(a.length).toBeGreaterThan(100);
      expect(b).toEqual(a);
    } finally { rand.mockRestore(); }
  });

  it("flies on exactly the parabola it was aimed on: pure gravity, no drag", () => {
    // After n steps y = y0 + n vy + g n (n + 1) / 2, as the solver integrates (v += g, then x += v).
    const w = createWorld(), d = addDisc(w, ev("d", "derek", "carrie"), seat("carrie"), seat("derek"), "fly", mulberry(1));
    const { x, y, vx, vy } = d;
    for (let n = 1; n <= 12; n++) {
      stepWorld(w);
      expect(d.y).toBeCloseTo(y + n * vy + (0.45 * n * (n + 1)) / 2, 4);
      expect(d.x).toBeCloseTo(x + n * vx, 4);
    }
  });

  it("lands in the cup, stays through the hold, then goes", () => {
    for (const [from, to] of [["derek", "carrie"], ["meghan", "yolanda"], ["carrie", "kyle"]] as const) {
      const { d, hd, trail } = fly(from, to, 7);
      const at = trail.findIndex((t) => t.landed);
      expect(at, `${from} to ${to}`).toBeGreaterThan(10);
      // THROW_HOLD_MS is 1100: held for at least 85% of it (56 steps) it is still on the head, inside the cup's 38px.
      const held = trail[at + 56];
      expect(held.mode).toBe("air");
      expect(Math.abs(held.x - hd.cx)).toBeLessThan(38);
      // Then a flick tips it off and it falls away: gone, not parked.
      expect(d.dead).toBe(true);
      expect(trail.some((t) => t.mode === "free")).toBe(true);
    }
  });

  it("rests at the height the head gives it, in the cup's floor, before its hold ends", () => {
    const { trail, hd } = fly("carrie", "kyle", 3), at = trail.findIndex((t) => t.landed);
    const rest = trail.slice(at + 20, at + 56).map((t) => t.y);
    // The seat is 23 + 19 + 2 under the head's center (123); a disc rocking in the cup rises at most its 10px rim.
    const seatY = hd.cy - 44;
    expect(Math.min(...rest)).toBeGreaterThan(seatY - 12);
    expect(Math.max(...rest)).toBeLessThan(seatY + 1);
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
    const seen = new Set<string>();
    let shown = 0;
    for (let f = 0; f < 120; f++) {
      stepWorld(world);
      for (const x of world.discs) { seen.add(`${x.x},${x.y},${x.op}`); shown++; }
    }
    expect(seen).toEqual(new Set(["300,155,1"]));
    // 1800ms is 108 frames of 16.67ms: shown on 107 steps, gone on the 108th.
    expect(shown).toBe(107);
    expect(d.dead).toBe(true);
  });

  it("reduced motion takes the slot above a resting disc", () => {
    const world = createWorld();
    addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "still", () => 0.5);
    const b = addDisc(world, ev("b", "kyle", "meghan"), meghan, kyle, "still", () => 0.5);
    expect(b.y).toBe(133);
  });

  it("at the table's edge: it rests inside the side rail and tips toward the middle", () => {
    const world = createWorld();
    // Meghan's seat 30px from the felt's right clip (390), the middle at 200.
    const edge: Head = { cx: 360, cy: 200, r: 24, w: 400, fall: 330, xmin: 10, xmax: 390 };
    const from: Head = { ...kyle, cx: 60, w: 400, xmin: 10, xmax: 390 };
    const rnd = mulberry(1142);
    const discs = [0, 1, 2].map((i) => addDisc(world, ev(`e${i}`, "kyle", "meghan"), edge, from, "fly", rnd));
    const falls = new Map<Disc, number[]>(discs.map((d) => [d, []]));
    for (let f = 0; f < 400; f++) {
      stepWorld(world);
      for (const d of discs) {
        if (d.dead) continue;
        // Center at most 390 - 19 = 371 while it is on the head or flying to it.
        if (d.mode === "air") expect(d.x).toBeLessThanOrEqual(371);
        if (d.mode === "free") falls.get(d)!.push(d.x);
      }
    }
    for (const xs of falls.values()) {
      expect(xs.length).toBeGreaterThan(1);
      expect(xs[1]).toBeLessThan(xs[0]);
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

  it("Calm or past the flight cap: placed in its slot, held, tipped off, never faded", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, "place", () => 0.5);
    expect([d.x, d.y, d.op]).toEqual([300, 155, 1]);
    const trail: { x: number; mode: Disc["mode"] }[] = [];
    for (let f = 0; f < 600 && !d.dead; f++) {
      stepWorld(world);
      expect(d.op).toBe(1);
      trail.push({ x: d.x, mode: d.mode });
    }
    // Rnd 0.5 holds exactly 1100ms, 66 steps: still in its slot for the first 65, then flicked toward the middle (x 400).
    for (const t of trail.slice(0, 65)) expect(Math.abs(t.x - 300)).toBeLessThan(1);
    expect(trail[67].x - 300).toBeGreaterThan(1);
    expect(trail.map((t) => t.mode)).toContain("free");
    expect(d.dead).toBe(true);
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
      for (let n = 0; !d.landed && n < 400; n++) { stepWorld(world); min = Math.min(min, d.y); }
      return min;
    };
    // A clip at y 100: the center stays 19 + 6 below it, at 125 or lower.
    expect(apex()).toBeLessThan(125);
    expect(apex(100)).toBeGreaterThanOrEqual(125);
  });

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
      // The launch aims 2px under the chrome: 301 - 215 - 2 = 84px over the rest; at least 80 of it.
      expect(301 - apex, `seed ${seed} apex`).toBeGreaterThanOrEqual(80);
      // A fall of 80px lands at about sqrt(2 * 0.45 * 80) = 8.5px a frame; no faster than a level throw's 14.
      expect(d.hit!.speed, `seed ${seed} touchdown`).toBeGreaterThanOrEqual(8);
      expect(d.hit!.speed, `seed ${seed} touchdown`).toBeLessThanOrEqual(14);
      // Not the 22-frame fallback: an 80px climb and drop take 2 * sqrt(2 * 80 / 0.45) = 38 frames.
      expect(n, `seed ${seed} frames`).toBeGreaterThan(36);
      // Contact is found in the step that closes it: at most that step's fall short of the seat, never through it.
      expect(d.y, `seed ${seed} landing`).toBeGreaterThan(301 - d.hit!.speed - 1);
      expect(d.y, `seed ${seed} landing`).toBeLessThan(301 + 1);
    }
  });

  // Meghan's head top (240) is over the felt's clip (236 + 19 = 255): her seat is a flat shelf 3px under it, at 258.
  it("a throw up to meghan uses the room under the chrome, lands and rebounds", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { world, d, apex } = upTo("meghan", seed);
      // The most there is: 258 - 215 = 43px. The launch aims 41; at least 34 of it.
      expect(258 - apex, `seed ${seed} apex`).toBeGreaterThanOrEqual(34);
      // A fall of 34 to 43px lands at sqrt(0.9 * 34) = 5.5 to sqrt(0.9 * 43) = 6.2px a frame, plus half a step of g.
      expect(d.hit!.speed, `seed ${seed} touchdown`).toBeGreaterThanOrEqual(5.5);
      expect(d.hit!.speed, `seed ${seed} touchdown`).toBeLessThanOrEqual(6.5);
      expect(Math.abs(d.y - 258)).toBeLessThan(1);
      let top = d.y;
      for (let i = 0; i < 30; i++) { stepWorld(world); top = Math.min(top, d.y); }
      // Back at restitution 0.25 of at least 5.5: 1.375px a frame, then 0.925 + 0.475 + 0.025 = 1.4px up.
      expect(258 - top, `seed ${seed} rebound`).toBeGreaterThanOrEqual(1);
    }
  });

  it("a disc resting on meghan under the top rail leaves without rising past the rail", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { world, d } = upTo("meghan", seed);
      // Past the rebound (30 steps), its center stays a radius under the clip (236 + 19) and only ever goes down.
      for (let i = 0; i < 30; i++) stepWorld(world);
      let n = 0;
      for (; !d.dead && n < 1200; n++) {
        stepWorld(world);
        expect(d.y, `seed ${seed}@${n} y`).toBeGreaterThanOrEqual(255 - 1e-9);
        expect(d.py - d.y, `seed ${seed}@${n} rise`).toBeLessThanOrEqual(0.05);
      }
      expect(d.dead, `seed ${seed} left`).toBe(true);
    }
  });

  it("a seat whose rest is over the clip holds one disc: a second arrival tips the first off", () => {
    const world = createWorld(), rnd = mulberry(1);
    const first = addDisc(world, ev("a", "you", "meghan"), at1440("meghan"), at1440("you"), "fly", rnd);
    for (let n = 0; n < 200 && !first.landed; n++) stepWorld(world);
    expect(first.landed).toBe(true);
    addDisc(world, ev("b", "you", "meghan"), at1440("meghan"), at1440("you"), "fly", rnd);
    // Room under the clip: 1 + floor((240 - 255) / 22), never under 1: one disc. So the first is told to leave at once.
    expect(first.wantLeave).toBe(true);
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
        const world = createWorld(), rnd = mulberry(seed);
        let worst = 0, over = 0;
        for (let f = 0; f < 1200; f++) {
          from.forEach((fr, i) => { if (ticks[i] === f) addDisc(world, ev(`d${i}`, fr, to), seat1440(to), seat1440(fr), how[i], rnd); });
          stepWorld(world);
          for (const d of world.discs) {
            if (d.n > 1) worst = Math.max(worst, Math.abs(d.y - d.py));
            // Over the felt's clip (ceiling 255) only in a flight over the rail, never at rest there.
            if (d.y < 255 - 1e-9 && d.asleep) over++;
          }
        }
        // The fastest vertical step is a launch, under 22px a frame.
        if (worst >= 22 || over) bad.push(`${seed} ${to} ${from} ${ticks} ${how} jump ${worst.toFixed(1)} over ${over}`);
      }
    }
    expect(bad).toEqual([]);
  }, 120_000);

  // Seeds the old engine pinned as regressions. Their trajectories were that engine's, so each is held
  // to the sweep's invariants: inside the side rails and under the ceilings, no energy from nowhere,
  // no vertical step of 22px or more, and every disc gone by the end of the run.
  it.each(pinned().map((s) => [s.id, s] as const))("%s holds the sweep's invariants", (_, s) => {
    const m = runScenario(engine, s);
    expect(breaches(m)).toEqual([]);
    expect(m.maxJump).toBeLessThan(22);
    expect(m.cleared).toBe(true);
  });
});
