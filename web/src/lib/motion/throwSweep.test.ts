import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as engine from "./throw";
import { cost, scenarios } from "./throwFixtures";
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
});
