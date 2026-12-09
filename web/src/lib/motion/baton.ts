/**
 * The standup's talking piece and the pieces of furniture it bumps. Pure: every
 * curve is simulated to rest here and played back with `easing: "linear"`, so
 * a frame list is the whole motion and can be checked arithmetically.
 */
import { projectileAt, solveThrow, type Vec } from "./physics";

const DT = 1 / 60;

/** One baton flight: frames relative to the landing point, one turn of spin. */
export function batonFlight(from: Vec, to: Vec, rise: number): { frames: Keyframe[]; ms: number } {
  const { vx, vy, T } = solveThrow(from, to, rise);
  const frames: Keyframe[] = [];
  const steps = Math.max(2, Math.ceil(T / DT));
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * T;
    const p = projectileAt(from, { x: vx, y: vy }, t);
    // One full turn over the flight, so it lands the way up it left.
    frames.push({ transform: `translate(${(p.x - to.x).toFixed(1)}px, ${(p.y - to.y).toFixed(1)}px) rotate(${((360 * t) / T).toFixed(1)}deg)` });
  }
  return { frames, ms: T * 1000 };
}

/**
 * A velocity kick against a damped spring: starts and ends at rest, so the
 * thing it moves never teleports. Returns the unit displacement per frame.
 */
export function springKick(stiffness = 420, damping = 16): number[] {
  let x = 0;
  let v = 1;
  const out = [0];
  for (let i = 0; i < 180; i++) {
    v += (-stiffness * x - damping * v) * DT;
    x += v * DT;
    out.push(x);
    if (i > 10 && Math.abs(x) < 0.0003 && Math.abs(v) < 0.006) break;
  }
  out.push(0);
  return out;
}

/**
 * A card slid across the felt under constant friction `mu` (px/s²) from `d` px
 * away comes to rest after √(2d/mu) s. Constant deceleration is exactly the
 * quadratic ease-out, which is this bezier.
 */
export const FRICTION_EASE = "cubic-bezier(.3333,.6667,.6667,1)";
export function slideMs(d: number, mu: number): number {
  return d > 0 ? Math.sqrt((2 * d) / mu) * 1000 : 0;
}

/**
 * Slid off the table: the same friction, still moving at `exit` px/s when it
 * crosses `d`, where the felt's edge clips it. Frames are x offsets in px.
 */
export function slideOff(d: number, mu = 1500, exit = 520): { xs: number[]; ms: number } {
  const v0 = Math.sqrt(exit * exit + 2 * mu * d);
  const T = (v0 - exit) / mu;
  const n = Math.max(2, Math.ceil(T / DT));
  const xs: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * T;
    xs.push(v0 * t - 0.5 * mu * t * t);
  }
  return { xs, ms: T * 1000 };
}

/**
 * Dropped from `h` px above its rest, bouncing with restitution `e` until a
 * bounce is too small to see. Returns y offsets (negative is up) per frame.
 */
export function fallFrames(h: number, g = 4200, e = 0.34): number[] {
  const ys: number[] = [];
  let y = -h;
  let v = 0;
  for (let i = 0; i < 240; i++) {
    ys.push(y);
    v += g * DT;
    y += v * DT;
    if (y >= 0) {
      y = 0;
      v = -v * e;
      if (v > -60) break;
    }
  }
  ys.push(0);
  return ys;
}

/**
 * A bar rising toward `h` on a spring with a speed limit, so tall bars arrive
 * after short ones. Returns the scale per frame, ending at exactly 1.
 */
export function riseFrames(h: number): number[] {
  if (!(h > 0)) return [1];
  let x = 0;
  let v = 0;
  const out = [0];
  for (let i = 0; i < 180; i++) {
    v = Math.min(520, v + (260 * (h - x) - 26 * v) * DT);
    x += v * DT;
    out.push(x / h);
    if (Math.abs(h - x) < 0.3 && Math.abs(v) < 4) break;
  }
  out.push(1);
  return out;
}

export const FRAME_MS = DT * 1000;

/**
 * Released from a unit displacement against a damped spring: 1 at rest-start,
 * overshooting past 0 and settling there. Multiply by the distance to travel.
 */
export function springSettle(stiffness = 260, damping = 18): number[] {
  let x = 1;
  let v = 0;
  const out = [1];
  for (let i = 0; i < 240; i++) {
    v += (-stiffness * x - damping * v) * DT;
    x += v * DT;
    out.push(x);
    if (Math.abs(x) < 0.0005 && Math.abs(v) < 0.01) break;
  }
  out.push(0);
  return out;
}

/**
 * Slid in from `d` px away under constant friction `mu` (px/s²) and stopped
 * exactly at rest: x offsets per frame, from d down to 0.
 */
export function slideIn(d: number, mu: number): number[] {
  const T = slideMs(d, mu) / 1000;
  const v0 = mu * T;
  const n = Math.max(2, Math.ceil(T / DT));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * T;
    return d - (v0 * t - 0.5 * mu * t * t);
  });
}

/**
 * Pushed from rest with acceleration `a` (px/s²), let go, and slid on under
 * friction `mu` until it crosses `d` still moving at `exit` px/s. The release
 * speed v0 satisfies d = v0²/2a + (v0² − exit²)/2mu. Frames are x offsets.
 */
export function launchOff(d: number, mu: number, exit: number, a: number): { xs: number[]; ms: number } {
  const v0 = Math.sqrt((exit * exit + 2 * mu * d) / (1 + mu / a));
  const t1 = v0 / a;
  const T = t1 + (v0 - exit) / mu;
  const d1 = (v0 * v0) / (2 * a);
  const n = Math.max(2, Math.ceil(T / DT));
  const xs: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * T;
    xs.push(t <= t1 ? 0.5 * a * t * t : d1 + v0 * (t - t1) - 0.5 * mu * (t - t1) * (t - t1));
  }
  return { xs, ms: T * 1000 };
}
