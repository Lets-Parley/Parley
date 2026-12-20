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
import { WORLD_G, cardThrowScale } from "./world";
import { prefersReducedMotion } from "../fanMotion";
import { springDurationMs, springSamples, type SpringTuning } from "./spring";

export const SQUASH_SPRING: SpringTuning = { stiffness: 700, damping: 18 };
/** Prototype throw: 120px arc above the chord, 620ms, 36deg of spin over the flight. */
export const THROW_ARC_PX = 120;
export const THROW_MS = 620;
/** A normal throw's gravity, px/ms²; a retarget keeps it. */
const THROW_G = (WORLD_G * cardThrowScale(THROW_ARC_PX, THROW_MS)) / 1e6;
const RETARGET_MIN_MS = 200;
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

export type MotionKind = "throw" | "squash" | "flip" | "layout";
const running = new WeakMap<Element, Map<MotionKind, Set<Animation>>>();

/** Cancel helper animations on `el` (of one kind, or all); their helpers resolve "cancelled". */
export function cancelMotion(el: Element, kind?: MotionKind): void {
  for (const [k, set] of running.get(el) ?? []) if (!kind || k === kind) for (const a of [...set]) a.cancel();
}

/** Start a tracked animation of one kind; `null` where WAAPI is missing. */
export function track(el: Element, kind: MotionKind, frames: Keyframe[], opts: KeyframeAnimationOptions): { anim: Animation; status: Promise<MotionStatus> } | null {
  if (typeof el.animate !== "function") return null;
  const anim = el.animate(frames, opts);
  let kinds = running.get(el);
  if (!kinds) running.set(el, (kinds = new Map()));
  let set = kinds.get(kind);
  if (!set) kinds.set(kind, (set = new Set()));
  set.add(anim);
  const status = anim.finished.then(
    () => "finished" as const,
    () => "cancelled" as const,
  );
  void status.then(() => set.delete(anim));
  return { anim, status };
}

/** The z-lift during a throw: the original is saved by the first owner, restored only by the latest. */
const lifts = new WeakMap<HTMLElement, { position: string; zIndex: string; token: number }>();

function raise(el: HTMLElement): () => void {
  let lift = lifts.get(el);
  if (!lift) {
    lift = { position: el.style.position, zIndex: el.style.zIndex, token: 0 };
    lifts.set(el, lift);
    if (getComputedStyle(el).position === "static") el.style.position = "relative";
    el.style.zIndex = THROW_Z;
  }
  const token = ++lift.token;
  return () => {
    const now = lifts.get(el);
    if (now?.token !== token) return;
    el.style.position = now.position;
    el.style.zIndex = now.zIndex;
    lifts.delete(el);
  };
}

/** The live flight per element, so a retarget can continue its vertical motion. */
const flights = new WeakMap<HTMLElement, { t0: number; dy: number; arc: number; ms: number }>();

/** Compress along the hit axis, then rebound on a damped spring to rest. */
export async function squash(el: Element, { amount = 0.14, reduced = motionReduced() }: MotionOptions & { amount?: number } = {}): Promise<MotionStatus> {
  cancelMotion(el, "squash");
  // springSamples runs 0 -> 1, so 1 - x is the displacement from rest.
  const frames = reduced
    ? [{ transform: "none" }]
    : springSamples(SQUASH_SPRING).map((p) => {
        const x = 1 - p;
        return { transform: `scale(${1 + amount * 0.6 * x}, ${1 - amount * x})`, transformOrigin: "50% 100%" };
      });
  const run = track(el, "squash", frames, reduced ? { duration: 1 } : { duration: springDurationMs(SQUASH_SPRING), easing: "linear", composite: "add" });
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
 * Ownership: throwTo owns `el.style.translate` and `el.style.rotate`. It
 * starts from where the element is on screen (position and angle), and on
 * landing leaves the offset and angle there; they compose with, never
 * replace, the element's own `transform`. Clear them to send it home. A throw
 * started mid-flight retargets from where the element is.
 */
export async function throwTo(
  el: HTMLElement,
  target: Element,
  {
    arc = THROW_ARC_PX,
    reduced = motionReduced(),
    land = true,
    endRotate,
  }: MotionOptions & { arc?: number; land?: boolean; /** Land at this angle (deg) instead of one fixed spin. */ endRotate?: number } = {},
): Promise<MotionStatus> {
  const from = center(el.getBoundingClientRect());
  const angle = parseFloat(getComputedStyle(el).rotate);
  const prev = flights.get(el);
  cancelMotion(el, "throw");
  el.style.translate = "";
  el.style.rotate = "";
  const home = center(el.getBoundingClientRect());
  const to = center(target.getBoundingClientRect());
  const sx = from.x - home.x;
  const sy = from.y - home.y;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dir = dx < 0 ? -1 : 1;
  const rot0 = Number.isFinite(angle) ? angle : (Math.random() * 6 - 3) * dir;
  const spin = endRotate === undefined ? THROW_SPIN_DEG * dir : endRotate - rot0;
  let ms = THROW_MS;
  if (prev && !reduced) {
    // Start at the old flight's vertical velocity, vy = (dy - 4*arc*(1 - 2u)) / T, so a retarget never hops,
    // and fall at the same gravity: dy = vy*T + g*T²/2. A target above the reachable apex keeps 620ms.
    const u = Math.min(1, Math.max(0, (performance.now() - prev.t0) / prev.ms));
    const vy = (prev.dy - 4 * prev.arc * (1 - 2 * u)) / prev.ms;
    const disc = vy * vy + 2 * THROW_G * dy;
    if (disc >= 0) ms = Math.max(RETARGET_MIN_MS, (-vy + Math.sqrt(disc)) / THROW_G);
    arc = Math.max(0, (dy - vy * ms) / 4);
  }
  const at = (u: number) => ({
    translate: `${+(sx + dx * u).toFixed(2)}px ${+(sy + dy * u - 4 * arc * u * (1 - u)).toFixed(2)}px`,
    rotate: `${+(rot0 + spin * u).toFixed(2)}deg`,
  });
  const end = at(1);
  const restore = raise(el);

  const frames = reduced ? [end] : Array.from({ length: THROW_SAMPLES + 1 }, (_, i) => ({ ...at(i / THROW_SAMPLES), offset: i / THROW_SAMPLES }));
  const run = track(el, "throw", frames, { duration: reduced ? 1 : ms, easing: "linear", fill: "forwards" });
  const flight = { t0: performance.now(), dy, arc, ms };
  if (run) flights.set(el, flight);
  const status = run ? await run.status : "finished";
  if (flights.get(el) === flight) flights.delete(el);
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
