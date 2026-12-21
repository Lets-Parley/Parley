import { describe, expect, it } from "vitest";
import { batonFlight, fallFrames, riseFrames, shortestTurn, slideIn, slideMs, slideOff, springKick, springSettle } from "./baton";

const xy = (k: Keyframe) => {
  const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) rotate\((-?[\d.]+)deg\)/.exec(String(k.transform))!;
  return { x: Number(m[1]), y: Number(m[2]), r: Number(m[3]) };
};

describe("baton motion", () => {
  it("throws from the old seat to the new one on a real arc that peaks at the rise", () => {
    // 100px to the right, rising 100px: vy = -√(2·2600·100) = -721.1, T = 2·721.1/2600 = 0.5547s.
    const { frames, landMs } = batonFlight({ x: 0, y: 0 }, { x: 100, y: 0 }, 100);
    expect(landMs).toBeCloseTo(554.7, 0);
    expect(xy(frames[0])).toEqual({ x: -100, y: 0, r: 0 });
    const end = xy(frames[frames.length - 1]);
    expect(Math.abs(end.x)).toBeLessThan(0.1);
    expect(Math.abs(end.y)).toBeLessThan(0.1);
    expect(end.r).toBe(360);
    expect(Math.min(...frames.map((f) => xy(f).y))).toBeCloseTo(-100, 0);
  });

  it("keeps the vertical velocity across a retarget, within 1%", () => {
    // Mid-flight at vy = -400 px/s, retargeted 60px lower: T = (400 + √(160000 + 2·2600·60)) / 2600 = (400 + 687.02) / 2600 = 0.4181s.
    const f = batonFlight({ x: 0, y: 0 }, { x: 80, y: 60 }, 90, { vy0: -400 });
    expect(Math.abs(f.vy - -400) / 400).toBeLessThan(0.01);
    expect(f.T).toBeCloseTo(0.4181, 3);
  });

  it("lands still spinning and is spun down on the seat, not stopped dead", () => {
    const { frames, ms, landMs } = batonFlight({ x: 0, y: 0 }, { x: 100, y: 0 }, 100);
    expect(ms).toBeGreaterThan(landMs);
    const r = frames.map((f) => xy(f).r);
    // Turning faster in the air than in the last frame on the seat: decelerated to rest.
    expect(r[1] - r[0]).toBeGreaterThan(r[r.length - 1] - r[r.length - 2]);
  });

  it("slides to rest in √(2d/μ)", () => {
    expect(slideMs(1800, 3600)).toBe(1000);
    expect(slideMs(0, 3600)).toBe(0);
  });

  it("slides off still moving at the rim: 400px at μ 1500 leaving at 520px/s", () => {
    // v0 = √(520² + 2·1500·400) = √1470400 = 1212.6; T = (1212.6 - 520)/1500 = 0.4617s.
    const { xs, ms } = slideOff(400);
    expect(ms).toBeCloseTo(461.7, 0);
    expect(xs[0]).toBe(0);
    expect(xs[xs.length - 1]).toBeCloseTo(400, 0);
  });

  it("kicks and settles back to rest", () => {
    const k = springKick();
    expect(k[0]).toBe(0);
    expect(k[k.length - 1]).toBe(0);
    expect(k.length).toBeLessThan(183);
  });

  it("falls from the given height, bounces, and rests at zero", () => {
    const ys = fallFrames(100);
    expect(ys[0]).toBe(-100);
    expect(ys[ys.length - 1]).toBe(0);
    expect(Math.max(...ys)).toBe(0);
  });

  it("rises to exactly full height", () => {
    const s = riseFrames(120);
    expect(s[0]).toBe(0);
    expect(s[s.length - 1]).toBe(1);
    expect(riseFrames(0)).toEqual([1]);
  });
});

describe("springSettle", () => {
  it("starts at the full displacement, overshoots, and rests at zero", () => {
    const s = springSettle();
    expect(s[0]).toBe(1);
    expect(s[s.length - 1]).toBe(0);
    expect(Math.min(...s)).toBeLessThan(0);
  });
});

describe("slideIn", () => {
  it("starts d away and stops at rest in √(2d/μ): 1800px at μ 3600 is 1s, 60 frames", () => {
    const xs = slideIn(1800, 3600);
    expect(xs).toHaveLength(61);
    expect(xs[0]).toBe(1800);
    expect(xs[60]).toBeCloseTo(0, 6);
    // Halfway in time, a friction slide has covered three quarters: 450px left.
    expect(xs[30]).toBeCloseTo(450, 6);
  });
});

describe("shortestTurn", () => {
  // Five seats, 72deg apart: the ring mark never goes the long way round.
  it("turns the short way round", () => {
    expect(shortestTurn(288, 0)).toBe(72);
    expect(shortestTurn(0, 288)).toBe(-72);
    expect(shortestTurn(72, 144)).toBe(72);
    expect(shortestTurn(144, 72)).toBe(-72);
    expect(shortestTurn(0, 180)).toBe(180);
  });
});
