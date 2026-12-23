/**
 * A seat's geometry, shared by the engine (throw.ts) and the planck-free still path (still.ts) so the two cannot
 * drift: where a disc rests on a head, the cup's shape, and how many discs a column holds. No Planck here.
 */
import type { Head } from "./throw";

export const DISC = 38;
/** Center spacing of a column of discs on one head. */
export const COLUMN_GAP = 22;
export const MAX_COLUMN = 3;
export const R = DISC / 2;
const ABOVE = 2;
/**
 * The cup (#1505): a flat floor of half width `flat`, then a rim, a circle of radius `r`, to a half width `w`. A weighted
 * disc rolling without slipping on a slope rests tilted by asin(sin(slope) R / d), so it is upright only on a flat floor.
 */
export const CUP = { r: 79, w: 55, flat: 30 };

export const headTop = (h: Head) => h.cy - (h.r + R + ABOVE);
export const ceiling = (h: Head) => (h.top ?? -Infinity) + R;
/** The y of a disc's center resting at the middle of the cup: on the head, or under the felt's clip where the head is over it. */
export const seatY = (h: Head) => Math.max(headTop(h), ceiling(h) + 3);
/** Height of the cup's surface above its lowest point, `dx` from the middle. */
export const sag = (dx: number, h?: Head): number => {
  if (h && !cupped(h)) return 0;
  const x = Math.min(Math.abs(dx), CUP.w) - CUP.flat;
  return x <= 0 ? 0 : CUP.r - Math.sqrt(CUP.r ** 2 - x * x);
};
/** Kept (#1507): a cup needs the room under the felt's clip to rise; where the head is over it, the seat is a flat shelf and a disc rolls off sideways. */
export const cupped = (h: Head) => headTop(h) >= ceiling(h) + 3 + sag(CUP.w);
export const capOf = (h: Head) => Math.min(h.cap ?? MAX_COLUMN, 1 + Math.max(0, Math.floor((headTop(h) - ceiling(h)) / COLUMN_GAP)));
/** The rest y of slot `n` (0 is on the head) for a disc at `x`; only the still path stacks by slot. */
export const restY = (head: Head, n: number, x = head.cx) => seatY(head) - sag(x - head.cx, head) - COLUMN_GAP * n;
