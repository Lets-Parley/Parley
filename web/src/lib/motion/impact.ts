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
import { SNAPPY_FLINCH, SNAPPY_G_SCALE, SNAPPY_IMPACT_SQUASH, SNAPPY_STRETCH, WORLD_G, cardThrowScale } from "./world";
import { springDurationMs, springSamples, type SpringTuning } from "./spring";

export const SQUASH_SPRING: SpringTuning = { stiffness: 700, damping: 18 };
/** Prototype throw: 120px arc above the chord, 620ms, 36deg of spin over the flight; snappy, the same arc
 *  under SNAPPY_G_SCALE times the gravity, so 620 / 1.5 ms. */
export const THROW_ARC_PX = 120;
export const THROW_MS = 620 / Math.sqrt(SNAPPY_G_SCALE);
/** A normal throw's gravity, px/ms²; a retarget keeps it. */
const THROW_G = (WORLD_G * cardThrowScale(THROW_ARC_PX, THROW_MS)) / 1e6;
const RETARGET_MIN_MS = 200;
const THROW_SPIN_DEG = 36;
const DEG = 180 / Math.PI;
/** Snappy: a thrown card holds its landing flatten this long, one 60Hz frame. */
const LAND_HOLD_MS = 1000 / 60;
/** Card on felt, Coulomb coefficient: what stops a landed card's spin. */
const FELT_MU = 0.4;
const THROW_SAMPLES = 30;
/** Above the seats and cards it lands on; restored after landing. */
const THROW_Z = "10";

export type MotionOptions = { reduced?: boolean };
export type MotionStatus = "finished" | "cancelled";

/** The OS reduced-motion setting alone. */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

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

/** Each thrown element's last landing speed, px/s, for a caller that squashes the target itself (land: false). */
export const landingSpeed = new WeakMap<Element, number>();

/** The live flight per element, so a retarget can continue its vertical motion. */
const flights = new WeakMap<HTMLElement, { t0: number; dy: number; arc: number; ms: number }>();

/** Squash on first contact: amount from the impact speed, px per 60Hz frame. The emote throws' model, shared. */
export const squashFor = (speed: number) => Math.max(0.06, Math.min(0.17, speed * 0.012));
/**
 * Volume-kept deformation along a direction (deg, screen): stretched by k along it, 1/k across. Placed outside
 * the spin, so it follows the motion rather than the glyph. Empty at k = 1.
 */
export const deformAlong = (deg: number, k: number) =>
  k === 1 ? "" : ` rotate(${deg.toFixed(1)}deg) scale(${k.toFixed(3)}, ${(1 / k).toFixed(3)}) rotate(${(-deg).toFixed(1)}deg)`;
/** The cartoon stretch along a velocity (px/s): 1 + min(max, perPxS * speed). */
export const stretchAlong = (v: { x: number; y: number }, stretch: { perPxS: number; max: number } = SNAPPY_STRETCH) =>
  deformAlong(Math.atan2(v.y, v.x) * DEG, 1 + Math.min(stretch.max, stretch.perPxS * Math.hypot(v.x, v.y)));

/** Snappy: what is struck at a closing speed (px/s) gives SNAPPY_FLINCH times `squashFor`, 0.12 to 0.34. */
export const flinchFor = (speed: number) => SNAPPY_FLINCH * squashFor(speed / 60);

/**
 * Compress along the hit axis, then rebound on a damped spring to rest.
 * `speed` (px/s, the closing speed) sets the amount through `squashFor`; `amount` is for UI feedback with no impact.
 */
export async function squash(el: Element, { amount = 0.14, speed, reduced = motionReduced() }: MotionOptions & { amount?: number; speed?: number } = {}): Promise<MotionStatus> {
  cancelMotion(el, "squash");
  if (speed !== undefined) amount = flinchFor(speed);
  // springSamples runs 0 -> 1, so 1 - x is the displacement from rest.
  const frames = reduced
    ? [{ transform: "none" }]
    : springSamples(SQUASH_SPRING).map((p) => {
        const x = 1 - p;
        return { transform: `scale(${+(1 + amount * 0.6 * x).toFixed(4)}, ${+(1 - amount * x).toFixed(4)})`, transformOrigin: "50% 100%" };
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
  const turn = endRotate === undefined ? THROW_SPIN_DEG * dir : endRotate - rot0;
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
  // Landed flat, the card's spin is stopped by felt friction alone: uniform pressure under a plate of
  // half-size a gives a torque of mu*m*g*(2a/3) on I = m*a²/2, so alpha = 4*mu*g/(3a). The flight's
  // angular velocity w is chosen so flight plus slide-out turns exactly `turn`: w*T + w²/(2 alpha).
  // An element with no layout (no width) has nothing to slide on: it lands at its angle.
  const half = (el.offsetWidth || 0) / 2;
  const alpha = half > 0 ? ((4 * FELT_MU * THROW_G) / (3 * half)) * (180 / Math.PI) : Infinity; // deg/ms²
  const w = half > 0 ? Math.sign(turn) * alpha * (-ms + Math.sqrt(ms * ms + (2 * Math.abs(turn)) / alpha)) : turn / ms; // deg/ms
  const settleMs = Math.abs(w) / alpha;
  const spin = w * ms;
  const at = (u: number) => ({
    translate: `${+(sx + dx * u).toFixed(2)}px ${+(sy + dy * u - 4 * arc * u * (1 - u)).toFixed(2)}px`,
    rotate: `${+(rot0 + spin * u).toFixed(2)}deg`,
  });
  const end = { ...at(1), rotate: `${+(rot0 + turn).toFixed(2)}deg` };
  const restore = raise(el);

  // Snappy: stretched along its velocity in flight and flattened along it on the landing frame. Added onto the
  // element's own transform (translate and rotate were cleared above, so adding them is setting them). The
  // transform applies inside `rotate`, so the screen direction is taken relative to the spin.
  const deform = (u: number) => {
    const v = { x: (dx / ms) * 1000, y: ((dy - 4 * arc * (1 - 2 * u)) / ms) * 1000 };
    const rel = Math.atan2(v.y, v.x) - ((rot0 + spin * u) * Math.PI) / 180;
    const speed = Math.hypot(v.x, v.y);
    return (u < 1 ? stretchAlong({ x: speed * Math.cos(rel), y: speed * Math.sin(rel) }) : deformAlong(rel * DEG, 1 - SNAPPY_IMPACT_SQUASH)).trim() || "none";
  };
  const frames = reduced
    ? [end]
    : Array.from({ length: THROW_SAMPLES + 2 }, (_, i) => {
        // The last keyframe repeats the landing, so the flatten holds for LAND_HOLD_MS rather than flashing.
        const u = Math.min(1, i / THROW_SAMPLES);
        return { ...at(u), transform: deform(u), composite: "add" as const, offset: i > THROW_SAMPLES ? 1 : (u * ms) / (ms + LAND_HOLD_MS) };
      });
  const run = track(el, "throw", frames, { duration: reduced ? 1 : ms + LAND_HOLD_MS, easing: "linear", fill: "forwards" });
  const flight = { t0: performance.now(), dy, arc, ms };
  if (run) flights.set(el, flight);
  const status = run ? await run.status : "finished";
  if (flights.get(el) === flight) flights.delete(el);
  if (status === "cancelled") {
    restore();
    return status;
  }
  run?.anim.cancel();
  // Spin-out on the felt: constant angular deceleration from w to rest, in contact only.
  const n = Math.max(2, Math.ceil(settleMs / 16));
  const slide = reduced || settleMs < 1 ? null : track(el, "throw", Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * settleMs;
    return { rotate: `${+(rot0 + spin + w * t - (Math.sign(w) * alpha * t * t) / 2).toFixed(2)}deg`, offset: i / n };
  }), { duration: settleMs, easing: "linear", fill: "forwards" });
  Object.assign(el.style, { translate: end.translate, rotate: slide ? at(1).rotate : end.rotate });
  // The landing speed, (dy + 4*arc)/T px/ms, is what the target feels.
  const hitSpeed = Math.abs((dy + 4 * arc) / ms) * 1000;
  landingSpeed.set(el, hitSpeed);
  const [landed, slid] = await Promise.all([land && !reduced ? squash(target, { reduced, speed: hitSpeed }) : Promise.resolve("finished" as const), slide ? slide.status : Promise.resolve("finished" as const)]);
  if (slid === "cancelled") {
    restore();
    return slid;
  }
  el.style.rotate = end.rotate;
  slide?.anim.cancel();
  restore();
  return landed;
}
