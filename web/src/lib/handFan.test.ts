import { describe, expect, it } from "vitest";
import { fanLayout } from "./handFan";

describe("fanLayout", () => {
  // 13 cards need 58 * 12 + 64 + 28 = 788px for the full spread.
  it("has no fan for a single card", () => {
    expect(fanLayout(1000, 1)).toBeNull();
  });

  it("falls back to the wrap below the full spread", () => {
    expect(fanLayout(787, 13)).toBeNull();
    expect(fanLayout(720, 13)).toBeNull();
    expect(fanLayout(788, 13)).not.toBeNull();
  });

  // 3 cards at 58px: maxRot = 58 / 4.4 = 13.18 -> capped 13; arc = 58 / 2.9 = 20.
  // fb = 20 + 10 + 32 * sin(13deg) = 30 + 7.198 = 37.198; height = ceil(89.04 + 37.198 + 24) = 151.
  it("spreads, tilts and arcs the cards like the prototype", () => {
    const f = fanLayout(1000, 3)!;
    expect(f.cw).toBe(64);
    expect(f.fb).toBeCloseTo(37.198, 3);
    expect(f.height).toBe(151);
    expect(f.cards).toEqual([
      { x: -58, rot: -13, dy: 20 },
      { x: 0, rot: 0, dy: 0 },
      { x: 58, rot: 13, dy: 20 },
    ]);
  });
});
