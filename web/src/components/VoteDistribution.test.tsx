import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VoteDistribution, columnStarts, meanLag } from "./VoteDistribution";

const FIB = ["1", "2", "3", "5", "8", "13", "?", "coffee"];
const person = (id: string) => ({ name: id, hue: 0 });

function strip(votes: Record<string, string>, deck = FIB) {
  const { container } = render(
    <div data-world="tabletop">
      <VoteDistribution votes={votes} voterIds={Object.keys(votes)} deck={deck} person={person} still />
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
  it("hides the drawing from a screen reader, which hears the one sentence", () => {
    const { root } = strip({ a: "3", b: "5", c: "5" });
    expect(root.querySelector("[data-vd-body]")?.getAttribute("aria-hidden")).toBe("true");
    expect(root.querySelector("[data-vd-sr]")?.textContent).toBe("Most 5, 2 of 3 votes. Median 5, mean 4.33, min 3, max 5.");
  });

  it("labels no Min or Max when every card is the same", () => {
    const { root } = strip({ a: "5", b: "5" });
    expect(root.querySelectorAll("[data-vd-axis] small").length).toBe(0);
  });

  it("pins the Median on the lane", () => {
    const { root } = strip({ a: "3", b: "8" });
    // Deck faces 1 2 3 5 8 13; median 5.5 is a sixth of the way from 5 (step 3) to 8 (step 4): (3 + 1/6 + 0.5) / 6 = 61.11%.
    expect(root.querySelector<HTMLElement>("[data-vd-pin]")?.style.left).toMatch(/^61\.111/);
  });

  it("draws no Median or Mean on a deck that is not numbers", () => {
    const { root, cols } = strip({ a: "M", b: "L", c: "M" }, ["S", "M", "L", "?"]);
    expect(root.querySelector("[data-vd-pin]")).toBeNull();
    expect(root.querySelector("[data-vd-marks]")).toBeNull();
    expect(cols).toEqual([0, 2, 1]);
    expect(root.querySelector("[data-vd-sr]")?.textContent).toBe("Most M, 2 of 3 votes.");
    // A deck with ∞ on it has no number line to place a Median on, though the votes are numbers.
    const inf = strip({ a: "1", b: "3" }, ["1", "3", "∞"]).root;
    expect(inf.querySelector("[data-vd-sr]")?.textContent).toBe("No repeats. Median 2, mean 2, min 1, max 3.");
    expect(inf.querySelector("[data-vd-pin]")).toBeNull();
    expect(inf.querySelector("[data-vd-marks]")).toBeNull();
  });

  it("puts a card played off the deck at the end of the axis, voter and lane included", () => {
    const { root, cols, axis } = strip({ a: "2", b: "40" }, ["1", "2", "3"]);
    expect(axis).toEqual(["1", "2Min", "3", "40Max"]);
    expect(cols).toEqual([0, 1, 0, 1]);
    // Lane from step 1 to step 3 of 4: left 25%, width 3/4 of the axis.
    expect(root.querySelector<HTMLElement>("[data-vd-lane]")?.style.width).toBe("calc(75% - 4px)");
  });

  it("labels Min and Max by number, as the stats do, not by place on the axis", () => {
    // 0 is off the 1..8 deck, so it sits last on the axis, yet it is the Min (0) and 5 the Max.
    const off = strip({ a: "5", b: "0" }, ["1", "2", "3", "5", "8"]);
    expect(off.axis).toEqual(["1", "2", "3", "5Max", "8", "0Min"]);
    expect(off.root.querySelector("[data-vd-sr]")?.textContent).toBe("No repeats. Median 2.5, mean 2.5, min 0, max 5.");
    // ∞ is no number: the stats' min and max are both 1, so both labels sit under 1.
    const inf = strip({ a: "1", b: "1", c: "∞" }, ["1", "2", "∞"]);
    expect(inf.axis).toEqual(["1MinMax", "2", "∞"]);
    expect(inf.root.querySelector("[data-vd-sr]")?.textContent).toBe("Most 1, 2 of 3 votes. Median 1, mean 1, min 1, max 1.");
  });

  it("says Everyone voted for a unanimous T-shirt round, as for numbers", () => {
    const { root } = strip({ a: "M", b: "M" }, ["S", "M", "L", "?"]);
    expect(root.querySelector("[data-vd-hero-lab] b")?.textContent).toBe("Everyone voted M");
    expect(root.querySelector("[data-vd-sr]")?.textContent).toBe("Everyone voted M.");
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
