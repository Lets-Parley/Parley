import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VoteDistribution, columnStarts, fitFaces, isDense, meanLag } from "./VoteDistribution";
import { marksRow } from "../lib/marksRow";

const FIB = ["1", "2", "3", "5", "8", "13", "?", "coffee"];
const person = (id: string) => ({ name: id, hue: 0 });

function strip(votes: Record<string, string | null>, deck = FIB, extra: { ordinal?: boolean; me?: string } = {}) {
  const { container } = render(
    <div data-world="tabletop">
      <VoteDistribution votes={votes} voterIds={Object.keys(votes)} deck={deck} person={person} still {...extra} />
    </div>,
  );
  const root = container.querySelector<HTMLElement>("[data-vote-distribution]")!;
  return {
    root,
    cols: [...root.querySelectorAll("[data-vd-col]")].map((c) => c.querySelectorAll("[data-vd-dot]").length),
    axis: [...root.querySelectorAll("[data-vd-axis] > div")].map((d) => d.textContent),
  };
}

describe("VoteDistribution", () => {
  it("keeps the viewer's own empty slot with the others who sat out", () => {
    const { root } = strip({ a: "3", b: "5", carrie: null }, FIB, { me: "carrie" });
    const ghosts = [...root.querySelectorAll("[data-vd-aside] figure")].filter((f) => f.querySelector("[data-vd-ghost]"));
    expect(ghosts.map((f) => f.textContent)).toEqual(["carrie"]);
  });

  it("names who played each value, as a title for the mouse and a list for everyone else", () => {
    const { root } = strip({ ana: "3", ben: "3", cy: "8" });
    expect([...root.querySelectorAll("[data-vd-col] [data-vd-dot]")].map((d) => d.getAttribute("title"))).toEqual(["ana", "ben", "cy"]);
    expect([...root.querySelectorAll("[data-vd-names] li")].map((li) => li.textContent)).toEqual(["3: ana, ben", "8: cy"]);
    expect(root.querySelector("[data-vd-names]")!.closest("[aria-hidden]")).toBeNull();
  });

  it("rides the Mean on its marker at one decimal", () => {
    const { root } = strip({ ana: "3", ben: "3", cy: "8" });
    // 3, 3, 8: mean 14 / 3 = 4.666..., one decimal.
    expect([...root.querySelectorAll("[data-vd-mk]")].map((m) => m.textContent)).toContain("Mean 4.7");
  });

  it("hides the drawing from a screen reader, which hears the one sentence", () => {
    const { root } = strip({ a: "3", b: "5", c: "5" });
    expect(root.querySelector("[data-vd-body]")?.getAttribute("aria-hidden")).toBe("true");
    expect(root.querySelector("[data-vd-sr]")?.textContent).toBe("Most 5, 2 of 3 votes. Median 5, mean 4.3, min 3, max 5. 3: 1 vote, 5: 2 votes.");
    expect(root.querySelector("[data-vd-sr]")?.getAttribute("aria-live")).toBe("polite");
  });

  it("labels no Min or Max when every card is the same", () => {
    const { root } = strip({ a: "5", b: "5" });
    expect(root.querySelectorAll("[data-vd-axis] small").length).toBe(0);
  });

  it("pins the Median on the axis", () => {
    const { root } = strip({ a: "3", b: "8" });
    // Deck faces 1 2 3 5 8 13; median 5.5 is a sixth of the way from 5 (step 3) to 8 (step 4): (3 + 1/6 + 0.5) / 6 = 61.11%.
    expect(root.querySelector<HTMLElement>("[data-vd-tick]")?.style.left).toMatch(/^61\.111/);
    // Median and Mean are both 5.5: one shared tick, both labels, no diamond over it.
    expect(root.querySelectorAll("[data-vd-tick]").length).toBe(1);
    expect(root.querySelector("[data-vd-dia]")).toBeNull();
    expect([...root.querySelectorAll("[data-vd-mk]")].map((m) => m.textContent)).toEqual(["Median 5.5", "Mean 5.5"]);
  });

  it("keeps the Mean diamond when the two differ", () => {
    expect(strip({ a: "3", b: "3", c: "8" }).root.querySelector("[data-vd-dia]")).not.toBeNull();
  });

  it("places a marker by value between the faces that bracket it, past the deck too", () => {
    // Faces 1 2 3 40; median and mean 21 sit 18/37 of the way from 3 (step 2) to 40: (2.48649 + 0.5) / 4 = 74.66%.
    const { root } = strip({ a: "2", b: "40" }, ["1", "2", "3"]);
    expect(root.querySelector<HTMLElement>("[data-vd-tick]")?.style.left).toMatch(/^74\.66/);
  });

  it("centers the Median on a face it equals exactly", () => {
    // Median 3 is face 3, step 2 of 6: (2 + 0.5) / 6 = 41.67%.
    const { root } = strip({ a: "3", b: "3", c: "8" });
    expect(root.querySelector<HTMLElement>("[data-vd-tick]")?.style.left).toMatch(/^41\.66/);
  });

  it("keeps the Median and Mean values, labeled, when no marker can be drawn", () => {
    const vals = (r: HTMLElement) => [...r.querySelectorAll("[data-vd-vals] > span")].map((e) => e.textContent);
    // 8, 1, 5: median 5, mean 14 / 3 = 4.666..., shown to one decimal.
    expect(vals(strip({ a: "8", b: "1", c: "5" }, ["8", "1", "5"]).root)).toEqual(["Median 5", "Mean 4.7"]);
    // 5 and 0 off a 1..8 deck: median and mean 2.5.
    expect(vals(strip({ a: "5", b: "0" }, ["1", "2", "3", "5", "8"]).root)).toEqual(["Median 2.5", "Mean 2.5"]);
    // With markers on the axis the values ride the markers instead.
    expect(strip({ a: "3", b: "8" }).root.querySelector("[data-vd-vals]")).toBeNull();
  });

  it("draws a count chip per face when a column is narrower than an avatar", () => {
    // 294px strip at a 294px container: avatars are 38 * 0.72 = 27.36px wide.
    expect(isDense(294, 294, 15)).toBe(true); // 19.6px columns
    expect(isDense(294, 294, 8)).toBe(false); // 36.75px columns
    expect(isDense(0, 0, 15)).toBe(false);
    const RO = globalThis.ResizeObserver;
    const rect = Element.prototype.getBoundingClientRect;
    globalThis.ResizeObserver = class {
      cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        this.cb();
      }
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Element.prototype.getBoundingClientRect = () => ({ width: 294 }) as DOMRect;
    try {
      const faces = "ABCDEFGHIJKLMNO".split("");
      const votes = Object.fromEntries(faces.map((f, i) => [`v${i}`, f]));
      const { root } = strip(votes, faces, { me: "v4" });
      const chips = [...root.querySelectorAll("[data-vd-chip]")];
      expect(chips.map((c) => c.textContent)).toEqual(Array(15).fill("1"));
      expect(root.querySelectorAll("[data-avatar-disc]").length).toBe(0);
      expect(chips[4].hasAttribute("data-me")).toBe(true);
    } finally {
      globalThis.ResizeObserver = RO;
      Element.prototype.getBoundingClientRect = rect;
    }
  });

  it("draws no marker on a deck that does not rise, so none points at the wrong card", () => {
    // 8, 1, 5: median 5, mean 4.67. Placed from the first face, both would land over 8.
    const unsorted = strip({ a: "8", b: "1", c: "5" }, ["8", "1", "5"]).root;
    expect(unsorted.querySelector("[data-vd-tick]")).toBeNull();
    expect(unsorted.querySelector("[data-vd-marks]")).toBeNull();
    expect(unsorted.querySelector("[data-vd-sr]")?.textContent).toBe("No repeats. Median 5, mean 4.7, min 1, max 8. 8: 1 vote, 1: 1 vote, 5: 1 vote.");
    // 0 off a 1..8 deck sits last, after 8: median 2.5 has no place on that lane.
    const off = strip({ a: "5", b: "0" }, ["1", "2", "3", "5", "8"]).root;
    expect(off.querySelector("[data-vd-tick]")).toBeNull();
    expect(off.querySelector("[data-vd-marks]")).toBeNull();
  });

  it("lays labels and stacks on one shared track", () => {
    const { root } = strip({ a: "3", b: "8" });
    const slots = root.querySelector<HTMLElement>("[data-vd-slots]")!.style.gridTemplateColumns;
    expect(slots).toBe("repeat(6, minmax(0, 1fr))");
    expect(root.querySelector<HTMLElement>("[data-vd-axis]")!.style.gridTemplateColumns).toBe(slots);
  });

  it("keeps only the voted faces when the deck cannot fit the width", () => {
    const faces = "ABCDEFGHIJKLMNO".split("").map((c) => c.repeat(8));
    const counts = { [faces[2]]: 1, [faces[9]]: 2 };
    // 15 columns need 15 * 46 = 690px.
    expect(fitFaces(faces, counts, 330)).toEqual([faces[2], faces[9]]);
    expect(fitFaces(faces, counts, 690)).toBe(faces);
    expect(fitFaces(faces, counts, 0)).toBe(faces);
  });

  it("shows an ordinal deck's Most and range only, as the stats say", () => {
    const { root, axis } = strip({ a: "M", b: "L", c: "M" }, ["S", "M", "L", "XL"], { ordinal: true });
    expect(axis).toEqual(["S", "MMin", "LMax", "XL"]);
    expect(root.querySelector("[data-vd-sr]")?.textContent).toBe("Most M, 2 of 3 votes. Min M, max L. M: 2 votes, L: 1 vote.");
    // Numbers on an ordinal deck are an order too: no Median, no Mean.
    const nums = strip({ a: "1", b: "3" }, ["1", "2", "3"], { ordinal: true }).root;
    expect(nums.querySelector("[data-vd-marks]")).toBeNull();
    expect(nums.querySelector("[data-vd-sr]")?.textContent).toBe("No repeats. Min 1, max 3. 1: 1 vote, 3: 1 vote.");
  });

  it("draws no Median or Mean on a deck that is not numbers", () => {
    const { root, cols } = strip({ a: "M", b: "L", c: "M" }, ["S", "M", "L", "?"]);
    expect(root.querySelector("[data-vd-tick]")).toBeNull();
    expect(root.querySelector("[data-vd-marks]")).toBeNull();
    expect(cols).toEqual([0, 2, 1]);
    expect(root.querySelector("[data-vd-sr]")?.textContent).toBe("Most M, 2 of 3 votes. M: 2 votes, L: 1 vote.");
    // A deck with ∞ on it has no number line to place a Median on, though the votes are numbers.
    const inf = strip({ a: "1", b: "3" }, ["1", "3", "∞"]).root;
    expect(inf.querySelector("[data-vd-sr]")?.textContent).toBe("No repeats. Median 2, mean 2, min 1, max 3. 1: 1 vote, 3: 1 vote.");
    expect(inf.querySelector("[data-vd-tick]")).toBeNull();
    expect(inf.querySelector("[data-vd-marks]")).toBeNull();
  });

  it("puts a card played off the deck at the end of the axis, its voter included", () => {
    const { root, cols, axis } = strip({ a: "2", b: "40" }, ["1", "2", "3"]);
    expect(axis).toEqual(["1", "2Min", "3", "40Max"]);
    expect(cols).toEqual([0, 1, 0, 1]);
    expect(root.querySelectorAll("[data-vd-col]")[3]?.querySelectorAll("[data-vd-dot]").length).toBe(1);
  });

  it("labels Min and Max by number, as the stats do, not by place on the axis", () => {
    // 0 is off the 1..8 deck, so it sits last on the axis, yet it is the Min (0) and 5 the Max.
    const off = strip({ a: "5", b: "0" }, ["1", "2", "3", "5", "8"]);
    expect(off.axis).toEqual(["1", "2", "3", "5Max", "8", "0Min"]);
    expect(off.root.querySelector("[data-vd-sr]")?.textContent).toBe("No repeats. Median 2.5, mean 2.5, min 0, max 5. 5: 1 vote, 0: 1 vote.");
    // ∞ is no number: the one number played is 1, which is neither a Min nor a Max of anything.
    const inf = strip({ a: "1", b: "1", c: "∞" }, ["1", "3", "∞"]);
    expect(inf.axis).toEqual(["1", "3", "∞"]);
    expect(inf.root.querySelector("[data-vd-sr]")?.textContent).toBe("Most 1, 2 of 3 votes. Median 1, mean 1. 1: 2 votes, ∞: 1 vote.");
  });

  it("labels a unanimous round Most, T-shirt or numbers, with no sentence on the felt", () => {
    const { root } = strip({ a: "M", b: "M" }, ["S", "M", "L", "?"]);
    expect(root.querySelector("[data-vd-hero-lab] span")?.textContent).toBe("Most 2 of 2");
    expect(strip({ a: "5", b: "5", c: "5" }).root.querySelector("[data-vd-hero-lab] span")?.textContent).toBe("Most 3 of 3");
    expect(root.querySelector("[data-vd-sr]")?.textContent).toBe("Most M, 2 of 2 votes. M: 2 votes.");
  });

  it("draws a long face as the smaller numeral, so it never widens the strip", () => {
    const { root } = strip({ a: "SizeFFFF", b: "SizeFFFF", c: "SizeCCCC" }, ["SizeCCCC", "SizeFFFF"]);
    expect(root.querySelector("[data-vd-hero]")?.hasAttribute("data-vd-small")).toBe(true);
    expect(strip({ a: "13", b: "13", c: "8" }).root.querySelector("[data-vd-hero]")?.hasAttribute("data-vd-small")).toBe(false);
  });

  it("reads ½ as a half", () => {
    const { root } = strip({ a: "½", b: "½", c: "2" }, ["0", "½", "1", "2", "3", "?"]);
    expect(root.querySelector("[data-vd-hero]")?.textContent).toBe("½");
    expect([...root.querySelectorAll("[data-vd-mk]")].map((m) => m.textContent)).toEqual(["Median ½", "Mean 1"]);
  });

  it("caps a stack at six, the top disc counting the rest", () => {
    const votes = Object.fromEntries("abcdefgh".split("").map((id) => [id, "5"]));
    const { root, cols } = strip(votes);
    expect(cols).toEqual([0, 0, 0, 6, 0, 0]);
    expect(root.querySelector("[data-vd-more]")?.textContent).toBe("+3");
    // The viewer, last of eight, keeps their own disc above the +3.
    const mine = strip(votes, FIB, { me: "h" }).root;
    expect(mine.querySelector("[data-vd-dot][data-me]")).not.toBeNull();
  });

  it("lets the voted columns go mode first, gaps growing with distance from it", () => {
    // Columns 0, 2 and 5, mode on 2: 2 at 0; 0 is 2 away, 45 + 30 = 75; 5 is 3 away, 75 + 45 + 45 = 165.
    expect([...columnStarts([0, 2, 5], 2)]).toEqual([[2, 0], [0, 75], [5, 165]]);
    // 1 and 3 both 1 away from 2: lower first, 60 then 60 + 60 = 120.
    expect([...columnStarts([1, 2, 3], 2)]).toEqual([[2, 0], [1, 60], [3, 120]]);
  });

  it("lets the Mean go after the Median by how far apart they sit", () => {
    expect(meanLag(3, 3)).toBe(60);
    expect(meanLag(1, 2.5)).toBe(120);
  });

  it("stacks close Median and Mean, each label held inside the strip by its measured half-width", () => {
    vi.stubGlobal("ResizeObserver", class {
      cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe() { this.cb(); }
      disconnect() {}
      unobserve() {}
    });
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 390 } as DOMRect);
    const wide = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(120);
    try {
      // 13, 13, 8 on 390px, 6 faces: Median 13 at 357.5px, Mean 11.33 at 335.8px, 21.7px apart.
      const { root } = strip({ a: "13", b: "13", c: "8" });
      expect(root.querySelector("[data-vd-marks]")?.hasAttribute("data-vd-one-row")).toBe(false);
      // A 120px label is held 60px in, so it ends at 390, not at 406 as 44px in would.
      for (const mk of root.querySelectorAll<HTMLElement>("[data-vd-mk]")) {
        expect(mk.style.left).toMatch(/^clamp\(60px, .*100% - 60px\)+$/);
      }
    } finally {
      rect.mockRestore();
      wide.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("leaves a landed piece landed when Play follows Pause", () => {
    const landed = { playState: "finished", play: vi.fn(), pause: vi.fn() };
    const falling = { playState: "paused", play: vi.fn(), pause: vi.fn() };
    const real = Element.prototype.getAnimations;
    Element.prototype.getAnimations = (() => [landed, falling]) as unknown as typeof real;
    try {
      const props = { votes: { a: "3" }, voterIds: ["a"], deck: FIB, person, still: true };
      const view = render(<VoteDistribution {...props} paused />);
      view.rerender(<VoteDistribution {...props} paused={false} />);
      expect(falling.play).toHaveBeenCalledTimes(1);
      expect(landed.play).not.toHaveBeenCalled();
    } finally {
      Element.prototype.getAnimations = real;
    }
  });
});

describe("marksRow", () => {
  it("puts Median and Mean on one row, labels pointing away from each other", () => {
    // 6 faces on 476px: Median at step 2 sits at 198.3px, Mean at step 2.5 at 238px.
    // Median 70px wide to the left (120.3 to 190.3), Mean 76px to the right (246 to 322).
    expect(marksRow(2, 2.5, 6, 476, [70, 76])).toEqual({ med: true, mean: false });
    // Equal values: one mark over the other, labels either side.
    expect(marksRow(2, 2, 6, 476, [70, 76])).toEqual({ med: true, mean: false });
  });

  it("flips a label inward at a strip end, and stacks once it meets the other mark", () => {
    // Median at step 5 (436.3px) would run past 476 on the right; Mean at step 3 (277.7px) points left.
    expect(marksRow(5, 3, 6, 476, [70, 76])).toEqual({ med: true, mean: true });
    // Median at step 0 (39.7px) cannot point left; flipped right (47.7 to 117.7) it covers the Mean at 79.3px.
    expect(marksRow(0, 0.5, 6, 476, [70, 76])).toBeUndefined();
  });

  it("stacks two distinct marks closer than 24px, however the labels would fit", () => {
    // 6 faces on 390px: Median at step 3 sits at 227.5px, Mean at 3.33 at 249.2px, 21.7px apart.
    expect(marksRow(3, 10 / 3, 6, 390, [70, 76])).toBeUndefined();
    // At step 3.5 the Mean sits at 260px, 32.5px off: one row.
    expect(marksRow(3, 3.5, 6, 390, [70, 76])).toEqual({ med: true, mean: false });
  });

  it("stacks until the strip and labels are measured", () => {
    expect(marksRow(2, 3, 6, 0, [70, 76])).toBeUndefined();
    expect(marksRow(2, 3, 6, 476, [])).toBeUndefined();
  });
});
