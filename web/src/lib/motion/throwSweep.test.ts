import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as engine from "./throw";
import { cost, lone1440, lone390, scenarios } from "./throwFixtures";
import { breaches, restOffsetOf, runScenario, sweep, table } from "./throwSweep";

/** `SWEEP_DEEP=1` runs 60 seeds a seated sweep instead of 12 (about 1,300 scenarios), as the old suite's fuzz did. */
const SEEDS = process.env.SWEEP_DEEP === "1" ? 60 : 12;
const CLEAR_DEEP: Record<string, number> = { "390-sweep": 380, "390-named": 245, pinned: 320, "390-arrivals": 295, "390-arrivals-staggered": 695, "1440-burst": 430 };
/** Deep (seeds 1-60) bounds for the pile test: measured plus about 10% (#1530). */
const SPIN_DEEP: Record<string, number> = { "390-sweep": 96, "390-named": 8, pinned: 22, "390-arrivals": 700, "390-arrivals-staggered": 400, "1440-burst": 128 };
const report = (name: string, r: ReturnType<typeof sweep>) => {
  if (process.env.SWEEP_REPORT !== "1") return;
  writeFileSync(path.resolve(__dirname, `../../../throw-sweep.${name}.json`), JSON.stringify(r, null, 1));
  process.stdout.write(`${table(r)}\n${r.breaches.join("\n")}\n`);
};

describe("restOffsetOf (#1530)", () => {
  const at = (off: number, n: number) => Array.from({ length: n }, () => ({ off, leans: false }));
  // A clean lone throw's metrics, renamed "t", as the base each check changes one field of.
  const lone = { ...runScenario(engine, lone390()[0]), id: "t" };
  it("does not count a 4-frame balance on the rim's tip, 58px out, then gone", () => {
    expect(restOffsetOf([null, ...at(58, 4), null], false).lone).toBe(0);
    expect(breaches({ ...lone, restOffset: restOffsetOf([null, ...at(58, 4), null], false).lone })).toEqual([]);
  });
  it("counts a 30-frame sleep 58px out, which breaches the cup's half width (55)", () => {
    expect(restOffsetOf([null, ...at(58, 30), null], false).lone).toBe(58);
    expect(breaches({ ...lone, restOffset: 58 })).toEqual(["t: a disc at rest 58.0px from its head, past the cup"]);
  });
  it("counts a short sleep still running when the scenario ends", () => {
    expect(restOffsetOf([null, ...at(58, 4)], true).lone).toBe(58);
  });
});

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
    const r = sweep("throw", engine, scenarios(SEEDS), []);
    // Burst discs pile and spill rather than settle in the cup: rest-on-target is retired for bursts, and the pile's
    // first touch replaces it. At least 88% of flown discs first land on the target's pile (measured 89.6% at worst).
    // Exits leave by both sides (390-named's right rail blocks that side), and no side-and-manner pair takes over half.
    // A pile holds, then spills: a burst clears in at most these frames, and turns in place (spinStill) at most these
    // steps; both measured plus about 10%, per seed set (seeds 1-12, or the deep 1-60), so neither can silently grow.
    const deep = SEEDS === 60;
    const clear: Record<string, number> = deep ? CLEAR_DEEP : { "390-sweep": 380, "390-named": 250, pinned: 320, "390-arrivals": 300, "390-arrivals-staggered": 590, "1440-burst": 430 };
    const spin: Record<string, number> = deep ? SPIN_DEEP : { "390-sweep": 96, "390-named": 8, pinned: 22, "390-arrivals": 139, "390-arrivals-staggered": 72, "1440-burst": 21 };
    for (const [g, n] of Object.entries(clear)) {
      expect(r.groups[g].spinStill, `${g} spinStill`).toBeLessThanOrEqual(spin[g]);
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
