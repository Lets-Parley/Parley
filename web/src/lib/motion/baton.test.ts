import { describe, expect, it } from "vitest";
import { batonFlight, fallFrames, launchOff, riseFrames, slideIn, slideMs, slideOff, springKick, springSettle } from "./baton";

const xy = (k: Keyframe) => {
  const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) rotate\((-?[\d.]+)deg\)/.exec(String(k.transform))!;
  return { x: Number(m[1]), y: Number(m[2]), r: Number(m[3]) };
};

describe("baton motion", () => {
  it("throws from the old seat to the new one on a real arc that peaks at the rise", () => {
    // 100px to the right, rising 100px: vy = -√(2·2600·100) = -721.1, T = 2·721.1/2600 = 0.5547s.
    const { frames, ms } = batonFlight({ x: 0, y: 0 }, { x: 100, y: 0 }, 100);
    expect(ms).toBeCloseTo(554.7, 0);
    expect(xy(frames[0])).toEqual({ x: -100, y: 0, r: 0 });
    const end = xy(frames[frames.length - 1]);
    expect(Math.abs(end.x)).toBeLessThan(0.1);
    expect(Math.abs(end.y)).toBeLessThan(0.1);
    expect(end.r).toBe(360);
    expect(Math.min(...frames.map((f) => xy(f).y))).toBeCloseTo(-100, 0);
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

describe("launchOff", () => {
  it("starts from rest and crosses d at the exit speed: 900px, μ 2400, exit 600, a 6000", () => {
    // v0² (1 + 2400/6000) = 600² + 2·2400·900  →  v0² = 4,680,000 / 1.4 = 3,342,857, v0 = 1828.3
    // push: t1 = 1828.3/6000 = 0.30472s; slide: (1828.3 − 600)/2400 = 0.51179s; T = 816.5ms
    const { xs, ms } = launchOff(900, 2400, 600, 6000);
    expect(ms).toBeCloseTo(816.5, 0);
    expect(xs[0]).toBe(0);
    // From rest: the first frame moves ½·6000·(T/n)² with n = 49 frames, about 0.83px, not a full-speed step.
    expect(xs[1]).toBeCloseTo(0.833, 2);
    expect(xs[xs.length - 1]).toBeCloseTo(900, 3);
  });
});
