import { describe, expect, it } from "vitest";
import { GRAVITY, VOTE_BARS_GRAVITY, WORLD_G, CLOSED_FORM_PX_PER_M, THROWS_PX_PER_M, VOTE_BARS_PX_PER_M, TUMBLEWEED_PX_PER_M_PER_R, cardThrowScale } from "./world";
import { THROW_G } from "./throw";
import { THROW_ARC_PX, THROW_MS } from "./impact";
import { makeWeed } from "./tumbleweed";

describe("one gravity, a scale per world", () => {
  it("keeps every world's gravity at the value it shipped with", () => {
    expect(GRAVITY).toBe(2600);
    expect(WORLD_G * CLOSED_FORM_PX_PER_M).toBe(2600);
    expect(WORLD_G * THROWS_PX_PER_M).toBe(1620);
    expect(THROW_G).toBe(0.45);
    expect(WORLD_G * VOTE_BARS_PX_PER_M).toBe(4200);
    expect(VOTE_BARS_GRAVITY).toBe(4200);
    expect(WORLD_G * TUMBLEWEED_PX_PER_M_PER_R).toBe(33);
    // 8 * 120 px / (0.62 s)^2 = 960 / 0.3844 px/s^2
    expect(WORLD_G * cardThrowScale(THROW_ARC_PX, THROW_MS)).toBe(2497.398543184183);
  });

  it("gives a tumbleweed of radius 20 a gravity of 660", () => {
    expect(makeWeed(20).g).toBe(660);
  });
});
