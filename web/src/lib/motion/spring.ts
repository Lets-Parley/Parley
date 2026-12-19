/**
 * The one damped-spring sampler. Integrates x'' = -stiffness*x - damping*x' in
 * semi-implicit Euler from displacement `from` and `velocity`, and returns the
 * displacement at each frame of `dt` seconds (`substeps` integration steps
 * per frame), starting with `from` and ending exactly at rest (0).
 */
export type SpringSpec = {
  stiffness: number;
  damping: number;
  from: number;
  velocity: number;
  dt: number;
  substeps: number;
  /** Rest thresholds on displacement and velocity. */
  eps: { x: number; v: number };
  /** Frames to integrate at most. */
  cap: number;
  /** Rest is not checked until after this many frames. */
  minFrames?: number;
  /** Whether the frame that met the thresholds is kept before the final 0. */
  keepSettled: boolean;
};

export function sampleSpring(s: SpringSpec): number[] {
  const step = s.dt / s.substeps;
  const out = [s.from];
  let x = s.from;
  let v = s.velocity;
  for (let frame = 1; frame <= s.cap; frame += 1) {
    for (let k = 0; k < s.substeps; k += 1) {
      v += (-s.stiffness * x - s.damping * v) * step;
      x += v * step;
    }
    const settled = frame > (s.minFrames ?? 0) && Math.abs(x) < s.eps.x && Math.abs(v) < s.eps.v;
    if (settled && !s.keepSettled) break;
    out.push(x);
    if (settled) break;
  }
  out.push(0);
  return out;
}
