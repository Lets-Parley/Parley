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
