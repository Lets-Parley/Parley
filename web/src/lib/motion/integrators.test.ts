import { describe, expect, it } from "vitest";
import { eulerStep, sampleSpring } from "./spring";
import { fallFrames, riseFrames } from "./baton";
import { estimateFallFrames } from "../fanMotion";
import { KUDOS_FRICTION } from "./world";
// Recorded from origin/main aa202231, before these paths moved onto eulerStep and sampleSpring (#1546).
import pinned from "./integrators.fixtures.json";

const close = (got: number[], want: number[]) => {
  expect(got).toHaveLength(want.length);
  got.forEach((x, i) => expect(Math.abs(x - want[i])).toBeLessThan(1e-9));
};

describe("eulerStep", () => {
  it("steps velocity first, then position on the new velocity", () => {
    // v = 2 + 10 * 0.5 = 7; x = 1 + 7 * 0.5 = 4.5.
    expect(eulerStep(1, 2, 10, 0.5)).toEqual([4.5, 7]);
  });
});

describe("sampleSpring maxVelocity", () => {
  it("clamps the speed toward rest", () => {
    // From -100 at k=100, dt=1: v = min(5, 10000) = 5, x = -95.
    expect(sampleSpring({ stiffness: 100, damping: 0, from: -100, velocity: 0, dt: 1, substeps: 1, eps: { x: 0, v: 0 }, cap: 1, keepSettled: false, maxVelocity: 5 })).toEqual([-100, -95, 0]);
  });
});

describe("unchanged motion", () => {
  it("rises at the 520 px/s cap: 8.667 px a frame on a 120 px bar", () => {
    const s = riseFrames(120);
    // 520 / 60 / 120 = 0.072222, then 0.144444.
    expect(s[1]).toBeCloseTo(0.072222, 6);
    expect(s[2]).toBeCloseTo(0.144444, 6);
    close(s, pinned.rise120);
    close(riseFrames(7), pinned.rise7);
  });

  it("falls under 4200 px/s² from 100 px: -98.8333 then -96.5", () => {
    const ys = fallFrames(100);
    // v = 70 px/s, y = -100 + 70/60; v = 140, y += 140/60.
    expect(ys[1]).toBeCloseTo(-98.833333, 6);
    expect(ys[2]).toBeCloseTo(-96.5, 6);
    close(ys, pinned.fall100);
    close(fallFrames(120), pinned.fall120);
  });

  it("slaps the estimate flat on the same frames and at the same speed", () => {
    for (const [w, want] of [[120, pinned.stamp120], [300, pinned.stamp300]] as const) {
      const got = estimateFallFrames(w);
      expect(got.frames).toEqual(want.frames);
      expect(Math.abs(got.slapSpeed - want.slapSpeed)).toBeLessThan(1e-9);
    }
  });

  it("slides kudos under 2400 px/s² of friction", () => {
    expect(KUDOS_FRICTION).toBe(2400);
  });
});
