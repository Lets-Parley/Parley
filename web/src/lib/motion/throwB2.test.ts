import { describe, expect, it, vi } from "vitest";
import * as B from "./throwB2";
import { ev, mulberry, seat } from "./throwFixtures";

/** One disc thrown from `from` to `to`, stepped until it is gone (or `frames`). */
function run(from: string, to: string, seed: number, frames = 500) {
  const w = B.createWorld(), hd = seat(to), d = B.addDisc(w, ev("d", from, to), hd, seat(from), "fly", mulberry(seed));
  const trail: { x: number; y: number; ang: number; landed: boolean; mode: string }[] = [];
  for (let f = 0; f < frames && !d.dead; f++) { B.stepWorld(w); trail.push({ x: d.x, y: d.y, ang: d.ang, landed: d.landed, mode: d.mode }); }
  return { d, hd, trail, w };
}

describe("candidate B2: physics-first throws on Planck (#1502)", () => {
  it("is deterministic and never reads Math.random on the step path", () => {
    const rand = vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("Math.random on the step path"); });
    try {
      const a = run("derek", "carrie", 1162).trail, b = run("derek", "carrie", 1162).trail;
      expect(a.length).toBeGreaterThan(100);
      expect(b).toEqual(a);
    } finally { rand.mockRestore(); }
  });

  it("flies on exactly the parabola it was aimed on: pure gravity, no drag", () => {
    // Launched from Derek's head (323.3, 110.4) with the velocity the engine gave it: after n steps y = y0 + n vy + g n (n + 1) / 2.
    const w = B.createWorld(), d = B.addDisc(w, ev("d", "derek", "carrie"), seat("carrie"), seat("derek"), "fly", mulberry(1));
    const { x, y, vx, vy } = d;
    for (let n = 1; n <= 12; n++) {
      B.stepWorld(w);
      expect(d.y).toBeCloseTo(y + n * vy + (0.45 * n * (n + 1)) / 2, 4);
      expect(d.x).toBeCloseTo(x + n * vx, 4);
    }
  });

  it("lands in the cup, stays through the hold without turning in place, then goes", () => {
    for (const [from, to] of [["derek", "carrie"], ["meghan", "yolanda"], ["carrie", "kyle"]] as const) {
      const { d, hd, trail } = run(from, to, 7);
      const at = trail.findIndex((t) => t.landed);
      expect(at, `${from} to ${to}`).toBeGreaterThan(10);
      // THROW_HOLD_MS is 1100: held for at least 85% of it (60 steps) it is still on the head, inside the cup's 38px.
      const held = trail[at + 56];
      expect(held.mode).toBe("air");
      expect(Math.abs(held.x - hd.cx)).toBeLessThan(38);
      // Then a flick tips it off and it falls away: gone, not parked.
      expect(d.dead).toBe(true);
      expect(trail.some((t) => t.mode === "free")).toBe(true);
    }
  });

  it("rests at the height the head gives it, in the cup's floor, before its hold ends", () => {
    const { trail, hd } = run("carrie", "kyle", 3), at = trail.findIndex((t) => t.landed);
    const rest = trail.slice(at + 20, at + 56).map((t) => t.y);
    // The seat is 23 + 19 + 2 under the head's center (123); a disc rocking in the cup rises at most its 10px rim.
    const seatY = hd.cy - 44;
    expect(Math.min(...rest)).toBeGreaterThan(seatY - 12);
    expect(Math.max(...rest)).toBeLessThan(seatY + 1);
  });
});
