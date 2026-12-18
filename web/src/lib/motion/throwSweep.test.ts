import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as engine from "./throw";
import { cost, lone390, scenarios } from "./throwFixtures";
import { sweep, table } from "./throwSweep";

describe("throw sweep", () => {
  it("holds the engine-independent invariants on every scenario", () => {
    const report = sweep("throw", engine, scenarios(), cost());
    if (process.env.SWEEP_REPORT === "1") {
      writeFileSync(path.resolve(__dirname, "../../../throw-sweep.throw.json"), JSON.stringify(report, null, 1));
      process.stdout.write(`${table(report)}\n`);
    }
    expect(report.breaches).toEqual([]);
  }, 120_000);

  it("measures the #1409 upward throw at 390x844 and a scenario list that includes the named seeds", () => {
    const report = sweep("throw", engine, scenarios().filter((s) => s.up || s.group === "390-named"), []);
    expect(report.scenarios.filter((m) => m.up)).toHaveLength(10);
    for (const m of report.scenarios.filter((x) => x.up)) expect(m.up!.apex).toBeGreaterThan(0);
    expect(report.scenarios.filter((m) => m.group === "390-named").map((m) => m.id)).toContain("390-named:5719@derek");
  });

  it("rights a weighted disc: 95% of lone arrivals upright by 1.0s, none upside down, none turning on the spot (#1505)", () => {
    engine.tuning.weighted = true;
    try {
      const report = sweep("throw weighted", engine, lone390(), []);
      if (process.env.SWEEP_REPORT === "1") {
        process.stdout.write(`${table(report)}\n`);
        // The whole scenario list, bursts and long flights included, is reported with the flag on, not asserted.
        const all = sweep("throw weighted, all scenarios", engine, scenarios(), []);
        writeFileSync(path.resolve(__dirname, "../../../throw-sweep.weighted.json"), JSON.stringify(all, null, 1));
        process.stdout.write(`${table(all)}\nweighted breaches: ${all.breaches.join("; ")}\n`);
      }
      const w = report.weighted;
      expect(report.breaches).toEqual([]);
      expect(w.n).toBe(150);
      expect(w.uprightPct).toBeGreaterThanOrEqual(95);
      expect(w.upside).toBe(0);
      expect(w.spinNoTravel).toBe(0);
    } finally {
      engine.tuning.weighted = false;
    }
  }, 120_000);
});
