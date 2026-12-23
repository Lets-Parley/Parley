import { describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { ResultsPanel, heroOf } from "./ResultsPanel";
import type { Results } from "../lib/api";

const results = (over: Partial<Results> = {}): Results => ({
  histogram: [],
  consensus: false,
  ...over,
});

const fib = ["1", "2", "3", "5", "8", "13", "21", "34", "?", "coffee"];
const modifiedFib = ["0", "½", "1", "2", "3", "5", "8", "13", "20", "40", "100", "?", "coffee"];

describe("heroOf", () => {
  it("leads with the agreed number on consensus", () => {
    const h = heroOf(results({ consensus: true, histogram: [{ value: "5", count: 4 }] }), fib);
    expect(h).toMatchObject({ value: "5", save: "5", label: "consensus" });
    expect(h.sub).toBe("4 of 4 picked 5");
  });

  it("shows the coffee glyph but saves nothing from it", () => {
    // A room that only played specials has a hero to show and no estimate
    // worth writing onto the story.
    const h = heroOf(results({ consensus: true, histogram: [{ value: "coffee", count: 3 }] }), fib);
    expect(h.value).toBe("☕");
    expect(h.save).toBeUndefined();
  });

  it("saves nothing from a unanimous question mark either", () => {
    const h = heroOf(results({ consensus: true, histogram: [{ value: "?", count: 2 }] }), fib);
    expect(h.value).toBe("?");
    expect(h.save).toBeUndefined();
  });

  it("leads with the median on a split numeric round", () => {
    const h = heroOf(
      results({
        histogram: [
          { value: "3", count: 1 },
          { value: "5", count: 2 },
        ],
        median: 5,
        average: 4.333,
        mode: "5",
      }),
      fib,
    );
    expect(h).toMatchObject({ value: "5", save: "5", label: "median" });
    expect(h.sub).toBe("average 4.3 · mode 5 · 3 votes");
  });

  it("offers no save when the median falls between two cards", () => {
    // Votes of 3 and 5 on a Fibonacci deck put the median at 4, which is not a
    // card — the backend rejects it, so the room must not be offered the save.
    const h = heroOf(
      results({
        histogram: [
          { value: "3", count: 1 },
          { value: "5", count: 1 },
        ],
        median: 4,
        average: 4,
      }),
      fib,
    );
    expect(h).toMatchObject({ value: "4", label: "median" });
    expect(h.save).toBeUndefined();
  });

  it("resolves a half-point median to the ½ card on modified-fibonacci", () => {
    // Votes of 0 and 1 put the median at 0.5. String(0.5) is "0.5", which is
    // not a card — the deck face is "½", and that is what the server accepts.
    const h = heroOf(
      results({
        histogram: [
          { value: "0", count: 1 },
          { value: "1", count: 1 },
        ],
        median: 0.5,
        average: 0.5,
      }),
      modifiedFib,
    );
    expect(h).toMatchObject({ value: "½", save: "½", label: "median" });
  });

  it("never invents an average for an ordinal deck", () => {
    // "average 4.5" over S/M/L is a correctness bug visible to the whole room.
    const h = heroOf(
      results({
        histogram: [
          { value: "S", count: 1 },
          { value: "M", count: 3 },
        ],
        mode: "M",
        range: "S–M",
      }),
      ["S", "M", "L"],
    );
    expect(h).toMatchObject({ value: "M", save: "M", label: "mode" });
    expect(h.sub).not.toContain("ordinal deck");
    expect(h.sub).not.toContain("average 4");
    expect(h.sub).toBe("S to M · 4 votes · sizes have no average");
  });

  it("leaves the range out when every size is the same", () => {
    const h = heroOf(results({ histogram: [{ value: "M", count: 1 }], mode: "M", range: "M–M" }), ["S", "M", "L"]);
    expect(h.sub).toBe("1 vote · sizes have no average");
    expect(h.sub).not.toContain("range");
  });

  it("calls an all-? round on a numeric deck 'no estimate', never 'ordinal'", () => {
    // After #363, all-specials no longer report consensus; without a dedicated
    // branch the hero falls through to the ordinal-deck copy on Fibonacci.
    const h = heroOf(results({ histogram: [{ value: "?", count: 3 }], consensus: false }), fib);
    expect(h).toMatchObject({ value: "?", label: "no estimate", save: undefined });
    expect(h.sub).toBe("3 of 3 picked ?");
    expect(h.sub).not.toContain("ordinal deck");
  });

  it("calls an all-coffee round on a numeric deck 'no estimate', never 'ordinal'", () => {
    const h = heroOf(
      results({ histogram: [{ value: "coffee", count: 2 }], consensus: false }),
      fib,
    );
    expect(h).toMatchObject({ value: "☕", label: "no estimate", save: undefined });
    expect(h.sub).toBe("2 of 2 picked ☕");
    expect(h.sub).not.toContain("ordinal deck");
  });

  it("does not claim unanimity when the room mixed ? and coffee", () => {
    // histogram[0] alone is not what everyone picked — the sub must not say
    // "N of N picked ?" (or coffee) for a mixed specials reveal.
    const h = heroOf(
      results({
        histogram: [
          { value: "?", count: 2 },
          { value: "coffee", count: 1 },
        ],
        consensus: false,
      }),
      fib,
    );
    expect(h).toMatchObject({ value: "—", label: "no estimate", save: undefined });
    expect(h.sub).toBe("3 votes · ? and ☕");
    expect(h.sub).not.toContain("ordinal deck");
  });

  it("says vote, singular, for a single voter", () => {
    const h = heroOf(results({ histogram: [{ value: "M", count: 1 }], mode: "M" }), ["M"]);
    expect(h.sub).toContain("1 vote ");
  });

  it("rounds the average to one place instead of printing float noise", () => {
    const h = heroOf(results({ histogram: [{ value: "1", count: 3 }], median: 2, average: 2.6666 }), ["1", "2", "3"]);
    expect(h.sub).toContain("average 2.7");
  });

  it("degrades to an em dash rather than undefined when there is nothing to show", () => {
    expect(heroOf(results({ consensus: true }), fib).value).toBe("—");
    expect(heroOf(results(), fib).value).toBe("—");
  });
});

describe("ResultsPanel arrival", () => {
  it("holds the vote strip hidden until the last face lands", () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <ResultsPanel
          results={results({ histogram: [{ value: "3", count: 1 }, { value: "8", count: 1 }] })}
          deck={fib}
          seats={6}
          vote={{ votes: { a: "3", b: "8" }, voterIds: ["a", "b"], person: (id) => ({ name: id, hue: 0 }) }}
        />,
      );
      const wrap = container.querySelector<HTMLElement>("[data-vote-distribution]")!.parentElement!;
      act(() => {
        vi.advanceTimersByTime(703);
      });
      expect(wrap.style.visibility).toBe("hidden");
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(wrap.style.visibility).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the vote strip as the faces come up under reduced motion, at full opacity with no fade", () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("reduced-motion") })) as typeof window.matchMedia;
    const animate = vi.fn();
    const realAnimate = Element.prototype.animate;
    Element.prototype.animate = animate as unknown as typeof realAnimate;
    try {
      const { container } = render(
        <ResultsPanel
          results={results({ histogram: [{ value: "3", count: 1 }, { value: "8", count: 1 }] })}
          deck={fib}
          seats={6}
          vote={{ votes: { a: "3", b: "8" }, voterIds: ["a", "b"], person: (id) => ({ name: id, hue: 0 }) }}
        />,
      );
      // Not after the full-motion 704ms clock: at once.
      const wrap = container.querySelector<HTMLElement>("[data-results-shown]")!;
      expect(wrap.style.visibility).toBe("");
      expect(animate).not.toHaveBeenCalled();
    } finally {
      window.matchMedia = real;
      Element.prototype.animate = realAnimate;
    }
  });

  it("shows at once when the reveal is already over", () => {
    const { container } = render(
      <ResultsPanel
        results={results({ histogram: [{ value: "3", count: 1 }] })}
        deck={fib}
        still
        vote={{ votes: { a: "3" }, voterIds: ["a"], person: (id) => ({ name: id, hue: 0 }) }}
      />,
    );
    expect(container.querySelector<HTMLElement>("[data-results-shown]")!.style.visibility).toBe("");
  });
});
