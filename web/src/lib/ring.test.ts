import { describe, expect, it } from "vitest";
import { ringHeight, seatAt, RING_GAP } from "./ring";

// A ring seat at lg: avatar column, 12px gap, 63x92 card; name and state under the avatar.
const SEAT = { w: 172, h: 118 };
// Table's angles: you at 90deg (the bottom), the rest evenly round.
const seats = (n: number) => Array.from({ length: n }, (_, i) => ({ deg: 90 + (360 * i) / n, ...SEAT }));

describe("ringHeight", () => {
  for (const n of [4, 5, 8, 12])
    for (const width of [960, 1095, 1376, 1856, 2496])
      it(`clears every seat: ${n} seats, ${width}px felt`, () => {
        const box = { w: Math.min(width * 0.54, width - 480, 1100), h: 300 };
        const h = Math.max(ringHeight(width, seats(n), box), 360);
        const cx = width / 2, cy = h / 2;
        for (const s of seats(n)) {
          const p = seatAt(s.deg, width, h);
          const apart =
            Math.abs(p.x - cx) - s.w / 2 - box.w / 2 >= RING_GAP - 0.01 ||
            Math.abs(p.y - cy) - s.h / 2 - box.h / 2 >= RING_GAP - 0.01;
          expect(apart, `seat at ${s.deg}deg`).toBe(true);
        }
      });
});
