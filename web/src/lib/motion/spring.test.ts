import { describe, expect, it } from "vitest";
import { springSamples } from "../fanMotion";
import { springKick, springSettle } from "./baton";
import { sampleSpring } from "./spring";

// Literals come from the three samplers this one replaced (kick and settle
// first frames also check by hand: v = 1 - 16/60, x = v/60; x = 1 - 260/60/60).
const picks = (a: number[], at: number[]) => at.map((i) => a[i < 0 ? a.length + i : i]);
const close = (got: number[], want: number[]) => got.forEach((g, i) => expect(Math.abs(g - want[i])).toBeLessThan(1e-9));

describe("one spring sampler behind the three wrappers", () => {
  it("springKick keeps its frames", () => {
    const k = springKick();
    expect(k).toHaveLength(32);
    close(picks(k, [0, 1, 2, 5, 10, -3, -2, -1]), [0, 0.0122222222222, 0.0197592592593, 0.0197852890089, -0.00202756830196, -0.000157191160448, -0.000255756628562, 0]);
  });

  it("springSettle keeps its frames", () => {
    const s = springSettle();
    expect(s).toHaveLength(46);
    close(picks(s, [0, 1, 2, 5, 10, -3, -2, -1]), [1, 0.927777777778, 0.810216049383, 0.381920665925, -0.0456676554623, -0.000539313691425, -0.000428525778679, 0]);
  });

  it("springSamples keeps its frames, including the 1 - x form", () => {
    const f = springSamples({ stiffness: 230, damping: 19 });
    expect(f).toHaveLength(41);
    close(picks(f, [0, 1, 2, 5, 10, -3, -2, -1]), [0, 0.0366686453447, 0.117365788767, 0.470391380333, 0.938217088406, 0.997990669193, 0.99855380383, 1]);
    const hard = springSamples({ stiffness: 520, damping: 20 });
    expect(hard).toHaveLength(36);
    close(picks(hard, [1, 10]), [0.081925120803, 1.1914874138]);
  });

  it("stops at the cap and honors minFrames and keepSettled", () => {
    const base = { stiffness: 100, damping: 0, from: 1, velocity: 0, dt: 0.01, substeps: 1, eps: { x: 2, v: 2 }, cap: 5, keepSettled: true };
    // Undamped, one 0.01 s step: v = -100*1*0.01 = -1, x = 1 - 0.01 = 0.99. Always "settled" under eps 2.
    close(sampleSpring(base), [1, 0.99, 0]);
    expect(sampleSpring({ ...base, keepSettled: false })).toEqual([1, 0]);
    expect(sampleSpring({ ...base, minFrames: 1 })).toHaveLength(4);
    expect(sampleSpring({ ...base, minFrames: 99 })).toHaveLength(7);
  });
});
