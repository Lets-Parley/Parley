import { describe, expect, it } from "vitest";
import * as A from "./throwA";
import { ev, mulberry, seat } from "./throwFixtures";

/** One placed disc standing `off` px from the middle of Carrie's seat, sliding, as the sweep's rest metrics see it. */
function slide(off: number, vx = 0) {
  const w = A.createWorld(), hd = seat("carrie");
  const d = A.addDisc(w, ev("d", "carrie", "carrie"), hd, hd, "place", () => 0.5);
  d.x = hd.cx + off; d.y = A.restY(hd, 0, d.x); d.vx = vx; d.asleep = false; d.slide = true;
  // Turned the way the dish tilts there, as a slide that began on it would be.
  d.ang = (Math.atan(off / 60) * 180) / Math.PI; d.pa = d.ang;
  return { w, d, hd };
}

describe("candidate A: seat and landing physics (#1502)", () => {
  it("goes home without passing the middle, from rest or sent past it, and tilts with where it stands", () => {
    for (const [off, vx] of [[8, 0], [34, 0], [-12, 0], [0, 3], [0, -5]] as const) {
      const { w, d, hd } = slide(off, vx);
      let side = Math.sign(off), crossed = 0, home = -1;
      for (let f = 0; f < 120 && !d.asleep; f++) {
        A.stepWorld(w);
        const o = d.x - hd.cx, s = Math.sign(o);
        if (s && side && s !== side) crossed++;
        if (s) side = s;
        if (home < 0 && Math.abs(o) <= 3) home = f;
      }
      // A disc sent through the middle (vx) crosses at most once on its way out; one that starts off it never does.
      expect(crossed, `off ${off} vx ${vx}`).toBeLessThanOrEqual(vx ? 1 : 0);
      expect(d.asleep, `off ${off} vx ${vx}`).toBe(true);
      // Hand-computed: friction holds a disc whose pull is under mu g, so it stops within 0.03 * 60 = 1.8px, and the surface there tilts atan(1.8 / 60) = 1.72 degrees at most (2.86 at the 3px sleep limit).
      expect(Math.abs(d.x - hd.cx)).toBeLessThanOrEqual(3);
      expect(Math.abs(d.ang)).toBeLessThanOrEqual(2.87);
      expect(home).toBeGreaterThanOrEqual(0);
    }
  });

  it("turns only as it moves: a disc standing still does not rotate", () => {
    const { w, d } = slide(8);
    let prevA = d.ang, prevX = d.x, still = 0;
    for (let f = 0; f < 80; f++) {
      A.stepWorld(w);
      if (Math.abs(d.x - prevX) < 0.1 && Math.abs(d.ang - prevA) > 0.5) still++;
      prevA = d.ang; prevX = d.x;
    }
    expect(still).toBe(0);
    // At 30px off the middle the dish is tilted atan(30 / 60) = 26.565 degrees.
    const far = slide(30);
    expect(far.d.ang).toBeCloseTo(26.565, 2);
  });

  it("lands upright and with its sideways speed taken by the impact, on a throw across the table and up", () => {
    // Derek to Carrie: 256px across and 50px up, the throw that struck the head, shot past and came back.
    for (const seed of [1, 7, 1162, 1434, 1795]) {
      const w = A.createWorld(), rnd = mulberry(seed), hd = seat("carrie");
      const d = A.addDisc(w, ev("d", "derek", "carrie"), hd, seat("derek"), "fly", rnd);
      let landed = -1, angAtLanding = NaN;
      for (let f = 0; f < 200 && !d.asleep; f++) {
        A.stepWorld(w);
        if (landed < 0 && d.landed) { landed = f; angAtLanding = d.pa; }
      }
      // It comes down within 1.5px of the middle, where the dish tilts atan(1.5 / 60) = 1.43 degrees at most, so the angle it had when the landing step began is that, not the spin it flew with.
      expect(Math.abs(angAtLanding), `seed ${seed}`).toBeLessThanOrEqual(2);
      // Normal speed over sideways speed at first contact: the drag steepens the arc so the impact's friction (0.9 * 1.3 of the normal speed) takes all the sideways speed.
      expect(d.hit!.speed / Math.abs(d.hit!.vx), `seed ${seed}`).toBeGreaterThanOrEqual(0.85);
      expect(d.asleep).toBe(true);
    }
  });
});
