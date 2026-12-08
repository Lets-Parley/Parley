/**
 * Tabletop impact helpers: squash on landing and a thrown projectile.
 *
 * Not hooks, so each takes `{ reduced }`. Pass `useMotionPreference().reduced`;
 * when omitted, `motionReduced()` reads the same signals (the media query and
 * `html.reduce`). Neither is a celebration, so neither gates on `calm`.
 * Under `reduced` the element goes straight to its end state with a 1ms
 * animation, so the promise still resolves and `finish` still fires.
 */
import { prefersReducedMotion, springDurationMs, springSamples, type SpringTuning } from "../fanMotion";
import { projectileAt, solveThrow } from "./physics";

export const SQUASH_SPRING: SpringTuning = { stiffness: 700, damping: 18 };
/** Default apex height above the start, px (DESIGN.md: 120px arc). */
export const THROW_RISE_PX = 120;
const THROW_SPIN_DEG = 36;
const THROW_SAMPLES = 30;

export type MotionOptions = { reduced?: boolean };

export function motionReduced(): boolean {
  return document.documentElement.classList.contains("reduce") || prefersReducedMotion();
}

async function done(anim: Animation): Promise<void> {
  try {
    await anim.finished;
  } catch {
    // Cancelled by a retarget; the caller's next animation owns the element.
  }
}

/** Compress along the hit axis, then rebound on a damped spring to rest. */
export function squash(el: Element, { amount = 0.14, reduced = motionReduced() }: MotionOptions & { amount?: number } = {}): Promise<void> {
  if (reduced) return done(el.animate([{ transform: "none" }], { duration: 1 }));
  // springSamples runs 0 -> 1, so 1 - x is the displacement from rest.
  const frames = springSamples(SQUASH_SPRING).map((p) => {
    const x = 1 - p;
    return { transform: `scale(${1 + amount * 0.6 * x}, ${1 - amount * x})`, transformOrigin: "50% 100%" };
  });
  return done(el.animate(frames, { duration: springDurationMs(SQUASH_SPRING), easing: "linear", composite: "add" }));
}

function center(r: DOMRect) {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/**
 * Fly `el` to `target` on a true projectile: constant gravity, linear time, one
 * angular velocity. The flight time comes from the apex height, not a tuned
 * duration. Resolves after the target's landing squash settles.
 */
export async function throwTo(
  el: Element,
  target: Element,
  { rise = THROW_RISE_PX, reduced = motionReduced(), land = true }: MotionOptions & { rise?: number; land?: boolean } = {},
): Promise<void> {
  const a = center(el.getBoundingClientRect());
  const b = center(target.getBoundingClientRect());
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (reduced) {
    await done(el.animate([{ transform: `translate(${dx}px, ${dy}px)` }], { duration: 1, fill: "forwards" }));
    return;
  }
  const { vx, vy, T } = solveThrow({ x: 0, y: 0 }, { x: dx, y: dy }, rise);
  const spin = dx < 0 ? -THROW_SPIN_DEG : THROW_SPIN_DEG;
  const frames: Keyframe[] = [];
  for (let i = 0; i <= THROW_SAMPLES; i++) {
    const u = i / THROW_SAMPLES;
    const p = projectileAt({ x: 0, y: 0 }, { x: vx, y: vy }, u * T);
    frames.push({ offset: u, transform: `translate(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px) rotate(${(spin * u).toFixed(2)}deg)` });
  }
  await done(el.animate(frames, { duration: T * 1000, easing: "linear", fill: "forwards" }));
  if (land) await squash(target, { reduced });
}
