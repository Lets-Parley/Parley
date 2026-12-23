/**
 * The part of the throw stage that needs no physics: the world, the fixed-step clock, painting, and the
 * reduced-motion "still" disc. It stays out of the Planck chunk so reduced motion, and a failed engine load,
 * still show every reaction. The seat geometry is seat.ts's, shared with throw.ts.
 */
import { capOf, ceiling, restY } from "./seat";
import type { Disc, Head, ThrowEvent, World } from "./throw";

export { DISC } from "./seat";
export const THROW_DT = 1000 / 60;
const THROW_HOLD_MS = 1100, STILL_HOLD_MS = 1800;

export const createWorld = (): World => ({ discs: [], seq: 0 });

/** Where to paint a disc `a` of the way from its last step to the next. */
export const paintAt = (d: Disc, a: number) => ({ x: d.px + (d.x - d.px) * a, y: d.py + (d.y - d.py) * a, ang: d.pa + (d.ang - d.pa) * a });

/** Reduced motion: shown whole in its slot, held, then gone. A full column nudges its oldest disc off. */
export function addStill(world: World, ev: ThrowEvent, head: Head, rnd: () => number = Math.random): Disc {
  const col = world.discs.filter((b) => b.to === ev.to && !b.dead && b.mode !== "free" && !b.wantLeave).sort((a, b) => a.seq - b.seq);
  if (col.length >= capOf(head)) col[0].wantLeave = true;
  const x = head.cx + (rnd() - 0.5) * 3, y = Math.max(ceiling(head), restY(head, col.length, x));
  const b: Disc = {
    ...ev, seq: ++world.seq, head, mode: "still", x, y, vx: 0, vy: 0, ang: 0, va: 0, sc: 1, op: 1, n: 0,
    landed: false, asleep: false, slide: false, sleepN: 0, wantLeave: false, contact: false, dead: false, hit: null,
    th: 0, w: 0, stillAge: 0, hold: THROW_HOLD_MS * (0.85 + rnd() * 0.3), side: 1, px: x, py: y, pa: 0,
  };
  world.discs.push(b);
  return b;
}

/** One 60Hz step for still discs only: what the world holds before the engine has loaded. */
export function stepStill(world: World) {
  for (const b of world.discs) {
    if (b.mode !== "still" || b.dead) continue;
    b.px = b.x; b.py = b.y; b.pa = b.ang;
    if (b.wantLeave || (b.stillAge += THROW_DT) >= STILL_HOLD_MS) b.dead = true;
  }
  world.discs = world.discs.filter((b) => !b.dead);
}

/**
 * Runs the fixed 60Hz steps a frame owes (a stalled tab catches up at most 3) and returns how far the clock
 * sits into the next step, 0 to 1. `step` is the engine's once it has loaded.
 */
export function advance(world: World, clock: { last: number; acc: number }, now: number, step: (w: World) => void = stepStill) {
  clock.acc = Math.min(clock.acc + (clock.last ? now - clock.last : THROW_DT), THROW_DT * 3);
  clock.last = now;
  for (; clock.acc >= THROW_DT; clock.acc -= THROW_DT) step(world);
  return clock.acc / THROW_DT;
}
