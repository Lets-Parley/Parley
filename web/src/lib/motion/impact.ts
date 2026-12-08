/**
 * Tabletop impact helpers: squash on landing and a thrown projectile.
 *
 * Not hooks, so each takes `{ reduced }`. Pass `useMotionPreference().reduced`;
 * when omitted, `motionReduced()` reads the same signals (the media query and
 * `html.reduce`). None is a celebration, so none gates on `calm`.
 *
 * Contract shared with flip.ts:
 * - Each resolves to "finished" or "cancelled". On cancel, side effects (the
 *   landing squash, a face swap, committing the end state) are skipped.
 * - A new helper call on an element cancels the helper animations already
 *   running on it, so the latest intent wins.
 * - After "finished" no helper animation is left on the element, and the end
 *   state is the same on the reduced path, the normal path, and where WAAPI is
 *   missing. Reduced plays a 1ms animation so the promise and `finish` fire.
 */
import { prefersReducedMotion, springDurationMs, springSamples, type SpringTuning } from "../fanMotion";

export const SQUASH_SPRING: SpringTuning = { stiffness: 700, damping: 18 };
/** Prototype throw: 120px arc above the chord, 620ms, 36deg of spin over the flight. */
export const THROW_ARC_PX = 120;
export const THROW_MS = 620;
const THROW_SPIN_DEG = 36;
const THROW_SAMPLES = 30;
/** Above the seats and cards it lands on; restored after landing. */
const THROW_Z = "10";

export type MotionOptions = { reduced?: boolean };
export type MotionStatus = "finished" | "cancelled";

export function motionReduced(): boolean {
  const html = typeof document === "undefined" ? null : document.documentElement;
  return !!html?.classList.contains("reduce") || prefersReducedMotion();
}

const running = new WeakMap<Element, Set<Animation>>();

/** Cancel the helper animations running on `el`; their helpers resolve "cancelled". */
export function cancelMotion(el: Element): void {
  for (const a of [...(running.get(el) ?? [])]) a.cancel();
}

/** Start a tracked animation; `null` where WAAPI is missing. */
export function track(el: Element, frames: Keyframe[], opts: KeyframeAnimationOptions): { anim: Animation; status: Promise<MotionStatus> } | null {
  if (typeof el.animate !== "function") return null;
  const anim = el.animate(frames, opts);
  let set = running.get(el);
  if (!set) running.set(el, (set = new Set()));
  set.add(anim);
  const status = anim.finished.then(
    () => "finished" as const,
    () => "cancelled" as const,
  );
  void status.then(() => set.delete(anim));
  return { anim, status };
}

/** Compress along the hit axis, then rebound on a damped spring to rest. */
export async function squash(el: Element, { amount = 0.14, reduced = motionReduced() }: MotionOptions & { amount?: number } = {}): Promise<MotionStatus> {
  cancelMotion(el);
  // springSamples runs 0 -> 1, so 1 - x is the displacement from rest.
  const frames = reduced
    ? [{ transform: "none" }]
    : springSamples(SQUASH_SPRING).map((p) => {
        const x = 1 - p;
        return { transform: `scale(${1 + amount * 0.6 * x}, ${1 - amount * x})`, transformOrigin: "50% 100%" };
      });
  const run = track(el, frames, reduced ? { duration: 1 } : { duration: springDurationMs(SQUASH_SPRING), easing: "linear", composite: "add" });
  return run ? run.status : "finished";
}

function center(r: DOMRect) {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/**
 * Fly `el` to `target` on the prototype's projectile: linear time, so
 * y(u) = dy*u - 4*arc*u*(1-u) has a constant second derivative (gravity), with
 * one angular velocity. The target squashes on landing.
 *
 * End state: `el.style.translate` / `el.style.rotate` hold the landing offset,
 * which composes with (never replaces) the element's own `transform`. A throw
 * started mid-flight retargets from where the element is.
 */
export async function throwTo(
  el: HTMLElement,
  target: Element,
  { arc = THROW_ARC_PX, reduced = motionReduced(), land = true }: MotionOptions & { arc?: number; land?: boolean } = {},
): Promise<MotionStatus> {
  const from = center(el.getBoundingClientRect());
  cancelMotion(el);
  el.style.translate = "";
  el.style.rotate = "";
  const home = center(el.getBoundingClientRect());
  const to = center(target.getBoundingClientRect());
  const sx = from.x - home.x;
  const sy = from.y - home.y;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dir = dx < 0 ? -1 : 1;
  const rot0 = (Math.random() * 6 - 3) * dir;
  const spin = THROW_SPIN_DEG * dir;
  const at = (u: number) => ({
    translate: `${+(sx + dx * u).toFixed(2)}px ${+(sy + dy * u - 4 * arc * u * (1 - u)).toFixed(2)}px`,
    rotate: `${+(rot0 + spin * u).toFixed(2)}deg`,
  });
  const end = at(1);
  const lift = { position: el.style.position, zIndex: el.style.zIndex };
  if (getComputedStyle(el).position === "static") el.style.position = "relative";
  el.style.zIndex = THROW_Z;
  const restore = () => Object.assign(el.style, lift);

  const frames = reduced ? [end] : Array.from({ length: THROW_SAMPLES + 1 }, (_, i) => ({ ...at(i / THROW_SAMPLES), offset: i / THROW_SAMPLES }));
  const run = track(el, frames, { duration: reduced ? 1 : THROW_MS, easing: "linear", fill: "forwards" });
  const status = run ? await run.status : "finished";
  if (status === "cancelled") {
    restore();
    return status;
  }
  Object.assign(el.style, end);
  run?.anim.cancel();
  const landed = land && !reduced ? await squash(target, { reduced }) : "finished";
  restore();
  return landed;
}
