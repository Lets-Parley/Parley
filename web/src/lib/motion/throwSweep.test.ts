import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as engine from "./throw";
import { cost, lone1440, lone390, scenarios } from "./throwFixtures";
import { sweep, table } from "./throwSweep";

/** `SWEEP_DEEP=1` runs 60 seeds a seated sweep instead of 12 (about 1,300 scenarios), as the old suite's fuzz did. */
const SEEDS = process.env.SWEEP_DEEP === "1" ? 60 : 12;
const report = (name: string, r: ReturnType<typeof sweep>) => {
  if (process.env.SWEEP_REPORT !== "1") return;
  writeFileSync(path.resolve(__dirname, `../../../throw-sweep.${name}.json`), JSON.stringify(r, null, 1));
  process.stdout.write(`${table(r)}\n${r.breaches.join("\n")}\n`);
};

describe("throw sweep", () => {
  it("holds the engine-independent invariants on every scenario", () => {
    const r = sweep("throw", engine, scenarios(SEEDS), cost());
    report("throw", r);
    expect(r.breaches).toEqual([]);
  }, 600_000);

  it("every lone throw comes to rest in its target's cup at 390 and 1440 (restedOnTarget, #1526)", () => {
    const r = sweep("lone1440", engine, lone1440(SEEDS === 60 ? 12 : 3), []);
    report("lone1440", r);
    expect(r.scenarios).toHaveLength(SEEDS === 60 ? 672 : 168);
    expect(r.breaches).toEqual([]);
    // The flat-shelf heads (TL, TR, topC: their rest is over the clip, no cup) are held too: 7 throwers x 3 seeds each.
    for (const to of ["TL", "TR", "topC"]) {
      const at = r.scenarios.filter((m) => m.id.endsWith(`>${to}`));
      expect(at, to).toHaveLength(SEEDS === 60 ? 84 : 21);
      expect(at.every((m) => m.rested === 1), to).toBe(true);
    }
  }, 600_000);

  it("bursts pile, spill both ways in varied manners, and clear in time (#1530)", () => {
    if (SEEDS !== 12) return;
    const r = sweep("throw", engine, scenarios(SEEDS), []);
    // Burst discs pile and spill rather than settle in the cup: rest-on-target is retired for bursts, and the pile's
    // first touch replaces it. At least 88% of flown discs first land on the target's pile (measured 89.6% at worst).
    // Exits leave by both sides (390-named's right rail blocks that side), and no side-and-manner pair takes over half.
    // A pile holds, then spills: a burst clears in at most these frames, measured plus about 10%.
    const clear: Record<string, number> = { "390-sweep": 380, "390-named": 250, pinned: 320, "390-arrivals": 300, "390-arrivals-staggered": 590, "1440-burst": 430 };
    for (const [g, n] of Object.entries(clear)) {
      const s = r.groups[g], out = Object.entries(s.exits), all = out.reduce((a, [, k]) => a + k, 0);
      expect(s.pile / s.landedN, g).toBeGreaterThanOrEqual(0.88);
      expect(s.maxClearFrames, g).toBeLessThanOrEqual(n);
      if (g === "390-named") continue; // 11 discs, all off the left: Derek's right rail leaves no edge on that side.
      for (const side of ["L-", "R-"]) expect(out.some(([k]) => k.startsWith(side)), `${g} ${side}`).toBe(true);
      expect(Math.max(...out.map(([, k]) => k)) / all, g).toBeLessThanOrEqual(0.5);
    }
  }, 600_000);

  it("measures the #1409 upward throw at 390x844 and a scenario list that includes the named seeds", () => {
    const r = sweep("throw", engine, scenarios().filter((s) => s.up || s.group === "390-named"), []);
    expect(r.scenarios.filter((m) => m.up)).toHaveLength(10);
    for (const m of r.scenarios.filter((x) => x.up)) expect(m.up!.apex).toBeGreaterThan(0);
    expect(r.scenarios.filter((m) => m.group === "390-named").map((m) => m.id)).toContain("390-named:5719@derek");
  });

  it("rights a lone disc: 95% upright by 1.0s and settled inside the hold, none upside down, none turning on the spot (#1505)", () => {
    const r = sweep("lone", engine, lone390(), []);
    report("lone", r);
    const w = r.weighted;
    expect(r.breaches).toEqual([]);
    expect(w.n).toBe(150);
    expect(w.uprightPct).toBeGreaterThanOrEqual(95);
    // Settled (under 5 degrees for good) within THROW_HOLD_MS, the least a disc rests before it tips off: 66 steps.
    expect(r.scenarios.filter((m) => m.tilt && m.tilt.settle >= 0 && m.tilt.settle < 66).length).toBeGreaterThanOrEqual(0.95 * 150);
    expect(w.upside).toBe(0);
    expect(w.spinNoTravel).toBe(0);
  }, 120_000);
});
