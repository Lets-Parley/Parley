/** How far in from the field's edge the seat ellipse runs, px (x, y). tabletop.css reads these as --ring-ix/--ring-iy. */
export const RING_INSET = { x: 72, y: 66 };
/** Clear felt kept between the result block and any seat, px: enough that the numeral never reads as a seat's card. */
export const RING_GAP = 32;

/** The x inset that keeps the widest seat's box inside the field, never under RING_INSET.x. */
export const ringInsetX = (seats: RingSeat[]) => Math.max(RING_INSET.x, ...seats.map((s) => Math.ceil(s.w / 2) + 8));

export type RingSeat = { deg: number; w: number; h: number };

/** Center of a seat on the ellipse of a `w` x `h` field, as tabletop.css places it. */
export const seatAt = (deg: number, w: number, h: number) => {
  const r = (deg * Math.PI) / 180;
  return { x: w / 2 + Math.cos(r) * (w / 2 - RING_INSET.x), y: h / 2 + Math.sin(r) * (h / 2 - RING_INSET.y) };
};

/**
 * The shortest field `width` wide whose centered `box` clears every seat box
 * on the ring. A seat that already sits beside the box costs nothing; one
 * above or below it pushes the ellipse's y radius out until it clears.
 */
/** A seat this close to level with the center cannot be cleared by height, only by width. */
const LEVEL = 0.2;

/**
 * The widest centered box, up to `want`, that clears the seats level with
 * it (3 and 9 o'clock), never under `floor` (the strip's narrowest fit).
 */
export function ringWidth(width: number, seats: RingSeat[], want: number, floor = 368, ix = RING_INSET.x): number {
  const ax = width / 2 - ix;
  let w = want;
  for (const s of seats) {
    const r = (s.deg * Math.PI) / 180;
    if (Math.abs(Math.sin(r)) < LEVEL) w = Math.min(w, 2 * (Math.abs(Math.cos(r)) * ax - s.w / 2 - RING_GAP));
  }
  return Math.max(floor, Math.floor(w));
}

export function ringHeight(width: number, seats: RingSeat[], box: { w: number; h: number }, ix = RING_INSET.x): number {
  const ax = width / 2 - ix;
  let h = 0;
  for (const s of seats) {
    const r = (s.deg * Math.PI) / 180;
    if (Math.abs(Math.cos(r)) * ax - s.w / 2 >= box.w / 2 + RING_GAP) continue;
    // A level seat has no clearing height: ringWidth narrows the box for it,
    // and past the strip's floor it is skipped, so the field stays bounded.
    const sin = Math.abs(Math.sin(r));
    if (sin < LEVEL) continue;
    h = Math.max(h, 2 * (RING_INSET.y + (box.h / 2 + s.h / 2 + RING_GAP) / sin));
  }
  return Math.ceil(h);
}

/**
 * The shortest field in which no two seat boxes meet: a pair too close
 * across (x) to clear side by side pushes the y radius out until they clear
 * one above the other. A level pair that meets has no such height: Infinity,
 * and the table leaves the ring for the wrapped ranks.
 */
export function ringSeatsHeight(width: number, seats: RingSeat[], ix = RING_INSET.x): number {
  const ax = width / 2 - ix;
  const rad = (s: RingSeat) => (s.deg * Math.PI) / 180;
  let h = 0;
  for (const [i, a] of seats.entries()) {
    for (const b of seats.slice(i + 1)) {
      if (Math.abs(Math.cos(rad(a)) - Math.cos(rad(b))) * ax >= (a.w + b.w) / 2) continue;
      const dsin = Math.abs(Math.sin(rad(a)) - Math.sin(rad(b)));
      if (dsin < 1e-6) return Infinity;
      h = Math.max(h, 2 * (RING_INSET.y + (a.h + b.h) / 2 / dsin));
    }
  }
  return Math.ceil(h);
}
