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
  /** Speed limit toward rest: velocity is clamped to at most this after each step. */
  maxVelocity?: number;
};

/**
 * The one physics integrator: a semi-implicit Euler step of x'' = `accel`
 * over `dt` seconds. Velocity first, then position on the new velocity.
 */
export function eulerStep(x: number, v: number, accel: number, dt: number): [number, number] {
  const nv = v + accel * dt;
  return [x + nv * dt, nv];
}

export function sampleSpring(s: SpringSpec): number[] {
  const step = s.dt / s.substeps;
  const out = [s.from];
  let x = s.from;
  let v = s.velocity;
  for (let frame = 1; frame <= s.cap; frame += 1) {
    for (let k = 0; k < s.substeps; k += 1) {
      v = Math.min(s.maxVelocity ?? Infinity, v + (-s.stiffness * x - s.damping * v) * step);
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

/** Stiffness and damping of a spring sampled at 60 fps from 0 to 1. */
export type SpringTuning = { stiffness: number; damping: number };

export const SPRING_FRAME_MS = 1000 / 60;
const SPRING_MAX_FRAMES = 84;
const SPRING_SUBSTEPS = 4;

const sampledSprings = new Map<string, number[]>();

export function springSamples(tuning: SpringTuning): number[] {
  const cacheKey = `${tuning.stiffness}/${tuning.damping}`;
  const cached = sampledSprings.get(cacheKey);
  if (cached) return cached;
  const samples = sampleSpring({
    ...tuning,
    from: 1,
    velocity: 0,
    dt: SPRING_FRAME_MS / 1000,
    substeps: SPRING_SUBSTEPS,
    eps: { x: 0.002, v: 0.03 },
    cap: SPRING_MAX_FRAMES,
    keepSettled: false,
  }).map((d) => 1 - d);
  sampledSprings.set(cacheKey, samples);
  return samples;
}

/** The spring as a CSS `linear()` easing over `springDurationMs(tuning)`; it overshoots 1 and settles. */
export function springEasing(tuning: SpringTuning): string {
  return `linear(${springSamples(tuning).map((x) => +x.toFixed(4)).join(", ")})`;
}

/** How long the sampled spring takes to settle, one frame per sample. */
export function springDurationMs(tuning: SpringTuning): number {
  return (springSamples(tuning).length - 1) * SPRING_FRAME_MS;
}
