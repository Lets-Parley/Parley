import { springDurationMs, springEasing, type SpringTuning } from "../fanMotion";
import { motionReduced, squash, type MotionOptions } from "./impact";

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
 * again, then spring it from where it was to where it now is. Resolves when it
 * settles. Under `reduced` it lands in place with a 1ms animation.
 */
export async function flipLayout(
  el: HTMLElement,
  mutate: () => void,
  { reduced = motionReduced(), spring = FLIP_SPRING }: MotionOptions & { spring?: SpringTuning } = {},
): Promise<void> {
  const first = el.getBoundingClientRect();
  mutate();
  const last = el.getBoundingClientRect();
  const dx = first.left - last.left;
  const dy = first.top - last.top;
  const anim = reduced
    ? el.animate([{ transform: "none" }], { duration: 1 })
    : el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
        duration: springDurationMs(spring),
        easing: springEasing(spring),
      });
  try {
    await anim.finished;
  } catch {
    // Cancelled by a newer layout change.
  }
}

const CARD_IN = "perspective(500px) rotateY(0) translateZ(0)";
const CARD_EDGE = "perspective(500px) rotateY(90deg) translateZ(14px)";
const CARD_EDGE_BACK = "perspective(500px) rotateY(-90deg) translateZ(14px)";

/**
 * Card flip (face-down to face-up) in perspective, lifting off the felt: 170ms
 * in, `swap` the face edge-on, 300ms out, then a small landing squash.
 * Resolves when settled. Under `reduced`, swaps behind a 1ms animation.
 */
export async function flip(
  el: Element,
  { swap, delay = 0, reduced = motionReduced() }: MotionOptions & { swap: () => void; delay?: number },
): Promise<void> {
  try {
    if (reduced) {
      await el.animate([{ transform: "none" }], { duration: 1, delay }).finished;
      swap();
      return;
    }
    await el.animate([{ transform: CARD_IN }, { transform: CARD_EDGE }], {
      duration: 170, delay, easing: "cubic-bezier(.55,0,1,.45)", fill: "forwards",
    }).finished;
    swap();
    await el.animate([{ transform: CARD_EDGE_BACK }, { transform: CARD_IN }], {
      duration: 300, easing: "cubic-bezier(.16,1,.3,1)", fill: "forwards",
    }).finished;
    await squash(el, { amount: 0.06, reduced });
  } catch {
    // Cancelled by a newer flip.
  }
}
