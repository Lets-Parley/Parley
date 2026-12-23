import { describe, expect, it } from "vitest";
import { ringHeight, ringSeatsHeight, ringWidth, seatAt, RING_GAP } from "./ring";

// A ring seat at lg: avatar column, 12px gap, 63x92 card; name and state under the avatar.
const SEAT = { w: 172, h: 118 };
// Table's angles: you at 90deg (the bottom), the rest evenly round.
const seats = (n: number) => Array.from({ length: n }, (_, i) => ({ deg: 90 + (360 * i) / n, ...SEAT }));

describe("ringHeight", () => {
  for (const n of [4, 5, 8, 12])
    for (const width of [960, 1095, 1376, 1856, 2496])
      it(`clears every seat: ${n} seats, ${width}px felt`, () => {
        const box = { w: ringWidth(width, seats(n), Math.min(width * 0.54, width - 480, 1100)), h: 300 };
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

describe("ringWidth", () => {
  it("narrows the result between wide level seats, so the field stays bounded and nothing meets", () => {
    // 956px felt, four seats; a long name makes the 0deg and 180deg seats 360px wide.
    // Level seats sit 406px out (478 - 72): 2 * (406 - 180 - 32) = 388px of box, under the 476px asked.
    const width = 956;
    const ring = [90, 180, 270, 0].map((deg) => ({ deg, w: deg % 180 ? 172 : 360, h: 92 }));
    const w = ringWidth(width, ring, Math.min(width * 0.54, width - 480, 1100));
    expect(w).toBe(388);
    const box = { w, h: 301 };
    const h = ringHeight(width, ring, box);
    expect(h).toBeLessThan(1000);
    for (const s of ring) {
      const p = seatAt(s.deg, width, h);
      const apart = Math.abs(p.x - width / 2) - s.w / 2 - w / 2 >= RING_GAP - 0.01 || Math.abs(p.y - h / 2) - s.h / 2 - box.h / 2 >= RING_GAP - 0.01;
      expect(apart, `seat at ${s.deg}deg`).toBe(true);
    }
  });

  it("never narrows below the strip's floor, and the height stays bounded past it", () => {
    const ring = [180, 0].map((deg) => ({ deg, w: 700, h: 92 }));
    expect(ringWidth(956, ring, 476)).toBe(368);
    expect(ringHeight(956, ring, { w: 368, h: 301 })).toBe(0);
  });
});

describe("ringSeatsHeight", () => {
  it("stacks two close seats clear of each other", () => {
    // 1000px felt, ax = 500 - 72 = 428. Seats at 0 and 30deg sit 428 * (1 - 0.866) = 57px apart across,
    // under their 172px; their sines differ by 0.5, so 100px of seat needs a 200px y radius: 2 * (66 + 200).
    expect(ringSeatsHeight(1000, [0, 30].map((deg) => ({ deg, w: 172, h: 100 })))).toBe(532);
  });
  it("costs nothing when the seats clear side by side", () => {
    // Seats at 0 and 180deg sit 856px apart across, past their 172px.
    expect(ringSeatsHeight(1000, [0, 180].map((deg) => ({ deg, w: 172, h: 100 })))).toBe(0);
  });
  it("has no height for a level pair that meets", () => {
    // 580px felt, ax = 290 - 112 = 178. 207px seats at 60 and 120deg sit 178px apart across, under 207, at equal sines.
    expect(ringSeatsHeight(580, [60, 120].map((deg) => ({ deg, w: 207, h: 100 })), 112)).toBe(Infinity);
  });
});
