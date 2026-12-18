import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as current from "./throw";
import { cost, scenarios } from "./throwFixtures";
import { sweep, table, type Limits, type SweepEngine } from "./throwSweep";

/** Engines the sweep can drive. A candidate registers with one line: `solver: () => import("./throwSolver")`. */
const ENGINES: Record<string, () => Promise<SweepEngine>> = {
  throw: async () => current,
  a: () => import("./throwA"),
  b2: () => import("./throwB2"),
};

/**
 * Pair overlap is a ratchet, not a goal: the current engine measures 20.68px on 1440-burst:6@BL (a leaving
 * disc and the one behind it share a seat for ~20 steps), so the baseline may not get worse. Candidates are
 * compared on this number and set their own limit.
 */
/** A's pair overlap is held to its previous settled worst (3.56px, 1440-burst:1@you); its seat checks (no turning in place, home within 3px and 3 degrees) are asserted, C's are only reported. */
/** B2 (Planck, physics-first): pair overlap, spinStill and the seat checks (centering, crossings, spacing) are reported, not asserted: the owner relaxed choreography for physics. */
const LIMITS: Record<string, Limits> = { throw: { overlapSettled: 20.7 }, a: { overlapSettled: 3.56, seat: true }, b2: {} };

const name = process.env.SWEEP_ENGINE ?? "throw";

describe(`throw sweep: ${name}`, () => {
  it("holds the engine-independent invariants on every scenario", async () => {
    const load = ENGINES[name];
    if (!load) throw new Error(`unknown SWEEP_ENGINE ${name}; registered: ${Object.keys(ENGINES).join(", ")}`);
    const report = sweep(name, await load(), scenarios(), cost(), LIMITS[name]);
    if (process.env.SWEEP_REPORT === "1") {
      writeFileSync(path.resolve(__dirname, `../../../throw-sweep.${name}.json`), JSON.stringify(report, null, 1));
      process.stdout.write(`${table(report)}\n`);
    }
    expect(report.breaches).toEqual([]);
    // Model-specific, throw.ts only: its own energy report never rises (throw.test.ts's 1e-9 bound).
    if (name === "throw") expect(report.scenarios.reduce((n, m) => n + m.keGain, 0)).toBe(0);
  }, 120_000);

  it("measures the #1409 upward throw at 390x844 and a scenario list that includes the named seeds", async () => {
    const report = sweep(name, await ENGINES[name](), scenarios().filter((s) => s.up || s.group === "390-named"), [], LIMITS[name]);
    expect(report.scenarios.filter((m) => m.up)).toHaveLength(10);
    for (const m of report.scenarios.filter((x) => x.up)) expect(m.up!.apex).toBeGreaterThan(0);
    expect(report.scenarios.filter((m) => m.group === "390-named").map((m) => m.id)).toContain("390-named:5719@derek");
  });
});
