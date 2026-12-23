import { describe, expect, it } from "vitest";
import { DISC as STILL_DISC, addStill, createWorld, stepStill } from "./still";
import { DISC, addDisc, createWorld as engineWorld, stepWorld, type Head } from "./throw";

const seq = (vals: number[]) => { let i = 0; return () => vals[i++ % vals.length]; };
const ev = (id: string) => ({ id, from: "kyle", to: "derek", emote: "heart" });
const HEADS: Record<string, Head> = {
  open: { cx: 300, cy: 200, r: 24, w: 600, fall: 400 },
  // The felt's clip over the head: a flat shelf, a column of two.
  clipped: { cx: 120, cy: 90, r: 24, w: 600, fall: 400, top: 40 },
  capped: { cx: 300, cy: 200, r: 24, w: 600, fall: 400, cap: 2 },
  // The cupped band: headTop 200 - 45 = 155 is a cup when it clears the clip's ceiling (top + 19) + 3 by the rim's
  // 79 - sqrt(79^2 - 25^2) = 4.06px. At top 126 it clears by 7 (a cup; the old 38px cup needed 9.14), at 130 by 3 (a shelf).
  band: { cx: 300, cy: 200, r: 24, w: 600, fall: 400, top: 126 },
  shelf: { cx: 300, cy: 200, r: 24, w: 600, fall: 400, top: 130 },
};

describe("the planck-free still path", () => {
  it("stacks slots from the seat: 45px over the head's center, then 22px apart", () => {
    const w = createWorld();
    // rnd 0.5 centers the disc: seat = cy - (r + DISC/2 + 2) = 200 - 45 = 155.
    const ys = ["a", "b", "c"].map((id) => addStill(w, ev(id), { ...HEADS.open }, () => 0.5).y);
    expect(ys).toEqual([155, 133, 111]);
  });

  for (const [name, head] of Object.entries(HEADS)) {
    it(`places, ages and retires discs exactly as the engine's still path (${name})`, () => {
      const rnd = [0.1, 0.9, 0.3, 0.7, 0.5, 0.2, 0.8, 0.4];
      const a = createWorld(), b = engineWorld();
      const ra = seq(rnd), rb = seq(rnd);
      for (const id of ["a", "b", "c", "d"]) {
        const x = addStill(a, ev(id), { ...head }, ra), y = addDisc(b, ev(id), { ...head }, { ...head }, "still", rb);
        expect({ ...x, head: 0 }).toEqual({ ...y, head: 0 });
      }
      const life = (w: typeof a, step: (w: typeof a) => void) => {
        const out: string[] = [];
        for (let f = 0; f < 200 && w.discs.length; f++) { step(w); out.push(w.discs.map((d) => d.id).join("")); }
        return out;
      };
      expect(life(a, stepStill)).toEqual(life(b, stepWorld));
    });
  }

  it("shares the engine's disc size", () => expect(STILL_DISC).toBe(DISC));
});
