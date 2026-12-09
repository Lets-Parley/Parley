import { describe, expect, it } from "vitest";
import { simulateEmote } from "./emote";

describe("simulateEmote", () => {
  // Straight up: vy -9.2, floor -32. Frame 1: vy = -8.75, y = -8.75, sc = 0.4 + 1/9.
  // Frame 2: vy = -8.3, y = -17.05, sc = 0.4 + 2/9.
  it("pops off at 0.4 scale and rises under gravity", () => {
    const f = simulateEmote({ vx: 0, vy: -9.2, va: 0, floor: -32 });
    expect(f[0]).toEqual({ x: 0, y: 0, ang: 0, sc: 0.4 });
    expect(f[1].y).toBeCloseTo(-8.75, 6);
    expect(f[1].sc).toBeCloseTo(0.5111111, 6);
    expect(f[2].y).toBeCloseTo(-17.05, 6);
    expect(f[2].sc).toBeCloseTo(0.6222222, 6);
  });

  // Dropped from rest just above the floor: vy 0, floor 1.
  // Frame 1: vy .45, y .45. Frame 2: vy .9, y 1.35 >= 1 -> bounce, vy -0.378,
  // |vy| < 1.3 so it rests on the floor at full size.
  it("comes to rest on the floor, upright, at full size", () => {
    const f = simulateEmote({ vx: 0, vy: 0, va: 6, floor: 1 });
    expect(f).toHaveLength(3);
    expect(f[2]).toEqual({ x: 0, y: 1, ang: 0, sc: 1 });
  });

  // vy 3.55 + 0.45 = 4, so frame 1 lands exactly on floor 4 and rebounds at
  // -1.68, still >= 1.3: it leaves the floor again before resting.
  it("bounces while the rebound is large enough to see", () => {
    const f = simulateEmote({ vx: 0, vy: 3.55, va: 0, floor: 4 });
    expect(f[1].y).toBe(4);
    expect(f[2].y).toBeLessThan(4);
    expect(f.at(-1)).toEqual({ x: 0, y: 4, ang: 0, sc: 1 });
  });
});
