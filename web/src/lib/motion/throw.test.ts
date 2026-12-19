import { World as PWorld } from "planck";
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

  it("a flick of { ang: 0, spd: 100 } flies exactly the throw with no flick (#1521)", () => {
    const run = (flick?: engine.Flick) => {
      const w = createWorld(), d = addDisc(w, ev("d", "meghan", "kyle"), seat("kyle"), seat("meghan"), "fly", mulberry(5719), flick);
      const out = [{ ...d, head: null }];
      for (let f = 0; f < 300 && !d.dead; f++) { stepWorld(w); out.push({ ...d, head: null }); }
      return out;
    };
    expect(run({ ang: 0, spd: 100 })).toEqual(run());
  });

  it("an unflicked throw releases where and as fast as main's nominal solve does (#1521)", () => {
    const d = addDisc(createWorld(), ev("d", "derek", "carrie"), seat("carrie"), seat("derek"), "fly", mulberry(7));
    expect(d.x).toBeCloseTo(327.9458229207, 9);
    expect(d.y).toBeCloseTo(118.6365149121, 9);
    expect(d.vx).toBeCloseTo(-10.3185954296, 9);
    expect(d.vy).toBeCloseTo(-7.104, 9);
  });

  it("a flick turns the release velocity by ang and scales it by spd, clamped to 15 degrees and 75..125% (#1521)", () => {
    const launch = (flick?: engine.Flick) => {
      const d = addDisc(createWorld(), ev("d", "derek", "carrie"), seat("carrie"), seat("derek"), "fly", mulberry(7), flick);
      return { speed: Math.hypot(d.vx, d.vy), dir: (Math.atan2(d.vy, d.vx) * 180) / Math.PI };
    };
    const base = launch();
    const turned = launch({ ang: 15, spd: 100 });
    expect(turned.speed / base.speed).toBeCloseTo(1, 9);
    expect(turned.dir - base.dir).toBeCloseTo(15, 9);
    const wild = launch({ ang: -40, spd: 200 });
    expect(wild.speed / base.speed).toBeCloseTo(1.25, 9);
    expect(wild.dir - base.dir).toBeCloseTo(-15, 9);
    expect(launch({ ang: 0, spd: 10 }).speed / base.speed).toBeCloseTo(0.75, 9);
  });

  it("flies on exactly the parabola it was aimed on: pure gravity, no drag", () => {
    // The mass, not the painted middle (which swings about it as the disc spins), flies the parabola: after n steps
    // y = y0 + n vy + g n (n + 1) / 2, as the solver integrates (v += g, then x += v).
    const w = createWorld(), d = addDisc(w, ev("d", "derek", "carrie"), seat("carrie"), seat("derek"), "fly", mulberry(1));
    const { x, y } = engine.centerOf(d), { vx, vy } = d;
    for (let n = 1; n <= 12; n++) {
      stepWorld(w);
      expect(engine.centerOf(d).y).toBeCloseTo(y + n * vy + (0.45 * n * (n + 1)) / 2, 4);
      expect(engine.centerOf(d).x).toBeCloseTo(x + n * vx, 4);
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
    // Thrown 20 steps apart, so all three share the seat inside one 66-step hold; thrown together they knock each other short of it.
    const discs: Disc[] = [];
    const falls = new Map<Disc, number[]>();
    for (let f = 0; f < 400; f++) {
      if (f % 20 === 0 && f < 60) { const d = addDisc(world, ev(`e${f}`, "kyle", "meghan"), edge, from, "fly", rnd); discs.push(d); falls.set(d, []); }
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

  it("scrolling carries the seat along without rebuilding it, and the disc stays seated", () => {
    const world = createWorld(), head = { ...meghan }, d = addDisc(world, ev("a", "kyle", "meghan"), head, kyle, "place", () => 0.5);
    for (let f = 0; f < 10; f++) stepWorld(world);
    const create = vi.spyOn(PWorld.prototype, "createBody");
    try {
      // As Throws does on scroll: the head and the felt's bottom (viewport ys) move 1px a frame, and the disc with them.
      for (let f = 0; f < 50; f++) { head.cy += 1; head.fall += 1; d.y += 1; d.py += 1; stepWorld(world); }
      expect(create).not.toHaveBeenCalled();
    } finally { create.mockRestore(); }
    // Placed at 155 (see above), carried 50px down: 205, give or take the cup's skin.
    expect(d.y).toBeCloseTo(205, 0);
    // A resize is a new shape: that rebuilds.
    head.r += 4;
    const again = vi.spyOn(PWorld.prototype, "createBody");
    try { stepWorld(world); expect(again).toHaveBeenCalledTimes(1); } finally { again.mockRestore(); }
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
      // The launch aims the mass 2px, plus the 9.5px the middle swings about it, under the chrome: 301 - 215 - 2 - 9.5 = 74.5px over the rest; at least 70 of it.
      expect(301 - apex, `seed ${seed} apex`).toBeGreaterThanOrEqual(70);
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
      // Back at restitution 0.1 of at least 5.5: 0.55px a frame, so 0.55 - 0.45 = 0.1px up in the first step.
      expect(258 - top, `seed ${seed} rebound`).toBeGreaterThanOrEqual(0.1 - 1e-6);
    }
  });

  it("a disc resting on meghan under the top rail leaves without rising past the rail", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { world, d } = upTo("meghan", seed);
      // Past the rebound (30 steps), its center stays a radius under the clip (236 + 19) and, while it is on the shelf,
      // never hops off it: no higher than the shelf's rest (258) less half a pixel. The flick presses it into the shelf
      // a little (contact softness), and it comes back up to its rest, not over it.
      for (let i = 0; i < 30; i++) stepWorld(world);
      let n = 0;
      for (; !d.dead && n < 1200; n++) {
        stepWorld(world);
        expect(d.y, `seed ${seed}@${n} y`).toBeGreaterThanOrEqual(255 - 1e-9);
        if (d.mode === "air") expect(d.y, `seed ${seed}@${n} on the shelf`).toBeGreaterThanOrEqual(258 - 0.5);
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
        const was = new Map<Disc, { x: number; y: number }>();
        let freeWorst = 0;
        for (let f = 0; f < 1200; f++) {
          from.forEach((fr, i) => { if (ticks[i] === f) addDisc(world, ev(`d${i}`, fr, to), seat1440(to), seat1440(fr), how[i], rnd); });
          stepWorld(world);
          for (const d of world.discs) {
            // The mass's step: the painted middle swings about it by up to 2 * 9.5px while the disc spins.
            // A free disc, off its head, is not held to it: a fast flight can knock one off downward (#1507).
            const c = engine.centerOf(d), cy = c.y, p = was.get(d);
            if (d.n > 1 && p !== undefined && d.mode !== "free") worst = Math.max(worst, Math.abs(cy - p.y));
            // Once landed (no longer a bullet) it is still bounded: its mass moves less than a disc's width, 38px, a step.
            if (d.n > 1 && p !== undefined && d.mode === "free" && d.landed) freeWorst = Math.max(freeWorst, Math.hypot(c.x - p.x, cy - p.y));
            was.set(d, { x: c.x, y: cy });
            // Over the felt's clip (ceiling 255) only in a flight over the rail, never at rest there.
            if (d.y < 255 - 1e-9 && d.asleep) over++;
          }
        }
        // The fastest vertical step of a disc not yet off its head is a launch, under 22px a frame.
        if (worst >= 22 || over || freeWorst >= 38) bad.push(`${seed} ${to} ${from} ${ticks} ${how} jump ${worst.toFixed(1)} free ${freeWorst.toFixed(1)} over ${over}`);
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
