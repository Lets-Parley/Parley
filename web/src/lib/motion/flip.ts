import { springDurationMs, springEasing, type SpringTuning } from "./spring";
import { cancelMotion, motionReduced, squash, track, type MotionOptions, type MotionStatus } from "./impact";

const FLIP_SPRING: SpringTuning = { stiffness: 320, damping: 32 };

/**
 * FLIP: the row re-lays-out first, then the seats that moved are animated
 * from where they used to be to where they now are.
 *
 * `flipDeltas` is the whole of it that can be reasoned about — the DOM half
 * only writes two custom properties and an animation shorthand. jsdom returns
 * all-zero rects, so the deltas are what the tests exercise; a FLIP asserted
 * against rendered layout would pass without testing anything.
 */

/** Only the corner matters: a seat is a fixed size, so nothing scales. */
export type Box = { left: number; top: number };

/** Below this a "move" is subpixel rounding, and animating it only flickers. */
const EPSILON = 0.5;

/**
 * How far each seat has to be pushed back to appear not to have moved yet.
 *
 * Seats that are new or gone are absent from the result: a joiner has no
 * previous position to come from, and its own drop is the animation it gets.
 */
export function flipDeltas(
  first: Map<string, Box>,
  last: Map<string, Box>,
): Map<string, { dx: number; dy: number }> {
  const out = new Map<string, { dx: number; dy: number }>();
  for (const [id, to] of last) {
    const from = first.get(id);
    if (!from) continue;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (Math.abs(dx) < EPSILON && Math.abs(dy) < EPSILON) continue;
    out.set(id, { dx, dy });
  }
  return out;
}

/**
 * Hand the deltas to the seats and let CSS close the gap.
 *
 * The animation shorthand is identical every time, so it is cleared and a
 * style recalculation forced before it is re-applied — otherwise a second
 * reflow inside one round writes the same declaration and the browser, seeing
 * no change, never restarts it. `offsetWidth` is read for that flush alone and
 * its value is discarded; it is not a geometry read, which is why this does
 * not belong in measure.ts.
 */
export function releaseFlip(
  container: HTMLElement,
  deltas: Map<string, { dx: number; dy: number }>,
  durationMs: number,
): void {
  for (const [id, { dx, dy }] of deltas) {
    const el = container.querySelector<HTMLElement>(`[data-seat-user="${CSS.escape(id)}"]`);
    if (!el) continue;
    el.style.animation = "";
    void el.offsetWidth;
    el.style.setProperty("--flip-dx", `${dx.toFixed(2)}px`);
    el.style.setProperty("--flip-dy", `${dy.toFixed(2)}px`);
    el.style.animation = `seat-flip-release ${Math.round(durationMs)}ms var(--ease-settle) both`;
  }
}

/**
 * FLIP one element through a layout change: measure, run `mutate`, measure
 * again, then spring it from where it was to where it now is. A call during a
 * running move starts from the element's current on-screen position. Leaves
 * no animation behind. Under `reduced` it lands in place with a 1ms animation.
 */
export async function flipLayout(
  el: HTMLElement,
  mutate: () => void,
  { reduced = motionReduced(), spring = FLIP_SPRING }: MotionOptions & { spring?: SpringTuning } = {},
): Promise<MotionStatus> {
  const first = el.getBoundingClientRect(); // on screen, mid-move included
  cancelMotion(el, "layout");
  mutate();
  const last = el.getBoundingClientRect(); // layout, no helper transform left
  const dx = first.left - last.left;
  const dy = first.top - last.top;
  const run = reduced
    ? track(el, "layout", [{ transform: "none" }], { duration: 1 })
    : track(el, "layout", [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
        duration: springDurationMs(spring),
        easing: springEasing(spring),
        composite: "add", // on top of the element's own transform
      });
  return run ? run.status : "finished";
}

const CARD_IN = "perspective(500px) rotateY(0) translateZ(0)";
const CARD_EDGE = "perspective(500px) rotateY(90deg) translateZ(14px)";
const CARD_EDGE_BACK = "perspective(500px) rotateY(-90deg) translateZ(14px)";

/**
 * Card flip (face-down to face-up) in perspective, lifting off the felt: 170ms
 * in, `swap` the face edge-on, 300ms out (`ms` rescales both), then a small landing squash
 * (proto.js `TT.flip`). Resolves when settled. Cancelled before edge-on, it
 * does not swap; the call that cancelled it owns the face. Keep `swap`
 * idempotent: a flip cancelled after edge-on has already swapped. Under
 * `reduced`, swaps behind a 1ms animation. `settle: false` skips the landing
 * squash, for a card that turns in the air and lands somewhere else.
 */
// Exact parabolas in time, not tuned eases: the card is flicked up and slows to
// its balance point (1-(1-t)^2), then falls flat from it gaining speed (t^2).
const RISE_TO_EDGE = "cubic-bezier(0.3333, 0.6667, 0.6667, 1)";
const FALL_FROM_EDGE = "cubic-bezier(0.3333, 0, 0.6667, 0.3333)";

export async function flip(
  el: Element,
  { swap, delay = 0, reduced = motionReduced(), settle = true, ms = 470 }: MotionOptions & { swap: () => void; delay?: number; settle?: boolean; ms?: number },
): Promise<MotionStatus> {
  cancelMotion(el, "flip");
  if (reduced) {
    const run = track(el, "flip", [{ transform: "none" }], { duration: 1, delay });
    const status = run ? await run.status : "finished";
    if (status === "finished") swap();
    return status;
  }
  // composite "add": the turn rides on top of the card's own transform.
  const turnIn = track(el, "flip", [{ transform: CARD_IN }, { transform: CARD_EDGE }], {
    duration: Math.round((ms * 170) / 470), delay, easing: RISE_TO_EDGE, fill: "forwards", composite: "add",
  });
  if (!turnIn) {
    swap();
    return "finished";
  }
  if ((await turnIn.status) === "cancelled") return "cancelled";
  swap();
  const turnOut = track(el, "flip", [{ transform: CARD_EDGE_BACK }, { transform: CARD_IN }], {
    duration: ms - Math.round((ms * 170) / 470), easing: FALL_FROM_EDGE, composite: "add",
  });
  turnIn.anim.cancel(); // the turn-out now holds the card; nothing stays filled
  if ((await turnOut!.status) === "cancelled") return "cancelled";
  // The turn is done; a later squash superseding this landing does not undo it.
  if (settle) await squash(el, { amount: 0.06, reduced });
  return "finished";
}
