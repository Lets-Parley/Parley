/**
 * The standup's talking piece and the pieces of furniture it bumps. Pure: every
 * curve is simulated to rest here and played back with `easing: "linear"`, so
 * a frame list is the whole motion and can be checked arithmetically.
 */
import { eulerStep, sampleSpring } from "./spring";
import { flinchFor } from "./impact";
import { SNAPPY_G_SCALE, SNAPPY_IMPACT_SQUASH, TABLE_RESTITUTION, VOTE_BARS_GRAVITY } from "./world";
import { GRAVITY, deformAlong, projectileAt, solveThrow, stretchAlong, type Vec } from "./physics";

const DT = 1 / 60;

/** The piece on the seat it lands on, Coulomb coefficient: friction is what stops its spin. */
const SEAT_MU = 0.4;
/** Snappy: the baton flies under the shared gravity times SNAPPY_G_SCALE. A retarget's vy0 is under this too. */
export const BATON_G = GRAVITY * SNAPPY_G_SCALE;
/** Snappy: the catcher's avatar dips this many px per unit of flinch, so 6 to 17 px as the catch hardens. */
export const CATCH_DIP_PX = 50;
/** How far the catcher dips for a baton landing at `landSpeed` px/s. */
export const catchDip = (landSpeed: number) => CATCH_DIP_PX * flinchFor(landSpeed);
/** A baton thrown at `vy` px/s is falling at this, `t` s later: the retarget carries it on. */
export const carriedVy = (vy: number, t: number) => vy + BATON_G * t;

export type BatonFlight = { frames: Keyframe[]; ms: number; landMs: number; vx: number; vy: number; T: number; landSpeed: number };

/**
 * One baton flight: frames relative to the landing point. It turns once in all, the way up it left: free in the
 * air at one angular velocity w, then spun down on the seat by friction alone. A flat piece of half-size `half`
 * under uniform pressure has alpha = 4*mu*g/(3*half), so w*T + w²/(2 alpha) = 360 deg fixes w.
 * `vy0` (px/s) starts a retarget at the old flight's vertical velocity, so it never hops.
 */
export function batonFlight(from: Vec, to: Vec, rise: number, { vy0, half = 12 }: { vy0?: number; half?: number } = {}): BatonFlight {
  const g = BATON_G;
  let { vx, vy, T } = solveThrow(from, to, rise, g);
  const dy = to.y - from.y;
  const disc = vy0 === undefined ? -1 : vy0 * vy0 + 2 * g * dy;
  if (vy0 !== undefined && disc >= 0) {
    const t = (-vy0 + Math.sqrt(disc)) / g;
    if (t > 0.1) ({ vx, vy, T } = { vx: (to.x - from.x) / t, vy: vy0, T: t });
  }
  const alpha = (4 * SEAT_MU * g) / (3 * half) * (180 / Math.PI); // deg/s²
  const w = alpha * (-T + Math.sqrt(T * T + (2 * 360) / alpha)); // deg/s
  const settle = w / alpha;
  const frames: Keyframe[] = [];
  const steps = Math.max(2, Math.ceil((T + settle) / DT));
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * (T + settle);
    const p = projectileAt(from, { x: vx, y: vy }, Math.min(t, T), g);
    const s = Math.max(0, t - T);
    const ang = w * Math.min(t, T) + w * s - (alpha * s * s) / 2;
    // Snappy: stretched along its velocity in the air, flattened along it on the first frame on the seat.
    const vt = { x: vx, y: vy + g * Math.min(t, T) };
    const deform = t < T ? stretchAlong(vt) : t - T < DT ? deformAlong(Math.atan2(vt.y, vt.x) * (180 / Math.PI), 1 - SNAPPY_IMPACT_SQUASH) : "";
    frames.push({ transform: `translate(${(p.x - to.x).toFixed(1)}px, ${(p.y - to.y).toFixed(1)}px)${deform} rotate(${ang.toFixed(1)}deg)`, offset: t / (T + settle) });
  }
  return { frames, ms: (T + settle) * 1000, landMs: T * 1000, vx, vy, T, landSpeed: Math.hypot(vx, vy + g * T) };
}

/**
 * A velocity kick against a damped spring: starts and ends at rest, so the
 * thing it moves never teleports. Returns the unit displacement per frame.
 */
export function springKick(stiffness = 420, damping = 16): number[] {
  return sampleSpring({ stiffness, damping, from: 0, velocity: 1, dt: DT, substeps: 1, eps: { x: 0.0003, v: 0.006 }, cap: 180, minFrames: 11, keepSettled: true });
}

/**
 * A card slid across the felt under constant friction `mu` (px/s²) from `d` px
 * away comes to rest after √(2d/mu) s. Constant deceleration is exactly the
 * quadratic ease-out, which is this bezier.
 */
export const FRICTION_EASE = "cubic-bezier(.3333,.6667,.6667,1)";
/** A push from rest under constant acceleration: position on t², the quadratic ease-in. */
export const PUSH_EASE = "cubic-bezier(.3333,0,.6667,.3333)";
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
export function fallFrames(h: number, g = VOTE_BARS_GRAVITY, e = TABLE_RESTITUTION): number[] {
  const ys: number[] = [];
  let y = -h;
  let v = 0;
  for (let i = 0; i < 240; i++) {
    ys.push(y);
    [y, v] = eulerStep(y, v, g, DT);
    if (y >= 0) {
      y = 0;
      v = -v * e;
      if (v > -60) break;
    }
  }
  ys.push(0);
  return ys;
}

/** The vote bars' rise: stiffness 260 /s², damping 26 /s. */
export const RISE_SPRING = { stiffness: 260, damping: 26 };
/** No bar rises faster than this, px/s, so tall bars arrive after short ones. */
export const RISE_MAX_SPEED = 520;

/**
 * A bar rising toward `h` on a spring with a speed limit, so tall bars arrive
 * after short ones. Returns the scale per frame, ending at exactly 1.
 */
export function riseFrames(h: number): number[] {
  if (!(h > 0)) return [1];
  const d = sampleSpring({ ...RISE_SPRING, from: -h, velocity: 0, dt: DT, substeps: 1, eps: { x: 0.3, v: 4 }, cap: 180, keepSettled: true, maxVelocity: RISE_MAX_SPEED });
  return d.map((x) => 1 + x / h);
}

export const FRAME_MS = DT * 1000;

/** The signed turn, deg, from `from` to `to` the short way round: in (-180, 180]. */
export function shortestTurn(from: number, to: number): number {
  const d = (((to - from) % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
}

/**
 * Released from a unit displacement against a damped spring: 1 at rest-start,
 * overshooting past 0 and settling there. Multiply by the distance to travel.
 */
export function springSettle(stiffness = 260, damping = 18): number[] {
  return sampleSpring({ stiffness, damping, from: 1, velocity: 0, dt: DT, substeps: 1, eps: { x: 0.0005, v: 0.01 }, cap: 240, keepSettled: true });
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
