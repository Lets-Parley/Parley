import { describe, expect, it } from "vitest";
import { GRAVITY, TABLE_RESTITUTION, VOTE_BARS_GRAVITY, WORLD_G, CLOSED_FORM_PX_PER_M, THROWS_PX_PER_M, VOTE_BARS_PX_PER_M, TUMBLEWEED_PX_PER_M_PER_R, CONFETTI_GRAVITY, cardThrowScale } from "./world";
import { THROW_G } from "./throw";
import { THROW_ARC_PX, THROW_MS } from "./impact";
import { makeWeed } from "./tumbleweed";
import { DROP_RESTITUTION } from "./physics";
import { fallFrames } from "./baton";

describe("one gravity, a scale per world", () => {
  it("keeps every world's gravity at the value it shipped with", () => {
    expect(GRAVITY).toBe(2600);
    expect(WORLD_G * CLOSED_FORM_PX_PER_M).toBe(2600);
    expect(WORLD_G * THROWS_PX_PER_M).toBe(1620);
    expect(THROW_G).toBe(0.45);
    expect(WORLD_G * VOTE_BARS_PX_PER_M).toBe(4200);
    expect(VOTE_BARS_GRAVITY).toBe(4200);
    // 8 * 106.25: the high-five confetti.
    expect(CONFETTI_GRAVITY).toBe(850);
    expect(WORLD_G * TUMBLEWEED_PX_PER_M_PER_R).toBe(33);
    // Snappy: 8 * 120 px / (0.62 / 1.5 s)^2 = 960 / 0.170844 px/s^2, 2.25 times the 2497.40 it shipped with.
    expect(WORLD_G * cardThrowScale(THROW_ARC_PX, THROW_MS)).toBeCloseTo(5619.15, 2);
  });

  it("gives a tumbleweed of radius 20 a gravity of 660", () => {
    expect(makeWeed(20).g).toBe(660);
  });
});

describe("one restitution for everything that lands on the table", () => {
  it("is 0.35 for seat drops, fallFrames and the vote bars", () => {
    expect(TABLE_RESTITUTION).toBe(0.35);
    expect(DROP_RESTITUTION).toBe(0.35);
    // From 100 px at 4200 px/s² the first bounce leaves at 0.35 of the impact speed;
    // the default must match an explicit 0.35, or the three sites have drifted apart.
    expect(fallFrames(100)).toEqual(fallFrames(100, 4200, 0.35));
  });

});
