import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Swap = { swap: () => void };
const reduced = vi.hoisted(() => ({ on: false }));
const flips = vi.hoisted(() => [] as { swap: () => void; resolve: (s: "finished" | "cancelled") => void }[]);
vi.mock("../lib/motion", () => ({
  flip: vi.fn((_el: Element, { swap }: Swap) => new Promise((resolve) => flips.push({ swap, resolve }))),
  motionReduced: () => reduced.on,
}));

import { flip } from "../lib/motion";
import { PlayingCard } from "./PlayingCard";

const flipMock = flip as unknown as ReturnType<typeof vi.fn>;
const card = () => document.querySelector("[data-pcard]")!;

beforeEach(() => {
  flipMock.mockClear();
  flips.length = 0;
});

describe("PlayingCard", () => {
  it("does not flip on mount, and flips once on back to face", () => {
    const { rerender } = render(<PlayingCard state="face" value="5" />);
    expect(flipMock).not.toHaveBeenCalled();
    rerender(<PlayingCard state="back" value="5" />);
    expect(flipMock).not.toHaveBeenCalled();
    rerender(<PlayingCard state="face" value="5" />);
    expect(flipMock).toHaveBeenCalledTimes(1);
    expect(card().getAttribute("data-pcard")).toBe("back");
    act(() => flips[0].swap());
    expect(card().getAttribute("data-pcard")).toBe("face");
    expect(card().textContent).toBe("5");
  });

  it("swaps to the latest state, not the one that started the turn", () => {
    const { rerender } = render(<PlayingCard state="back" />);
    rerender(<PlayingCard state="face" value="8" />);
    rerender(<PlayingCard state="slot" />);
    act(() => flips[0].swap());
    expect(card().getAttribute("data-pcard")).toBe("slot");
  });

  it("settles on the current state when the flip is cancelled", async () => {
    const { rerender } = render(<PlayingCard state="back" />);
    rerender(<PlayingCard state="face" value="3" />);
    await act(async () => flips[0].resolve("cancelled"));
    expect(card().getAttribute("data-pcard")).toBe("face");
  });

  it("turns at the pace it was given, and a new pace mid-turn neither restarts nor swaps it", () => {
    const { rerender } = render(<PlayingCard state="back" value="5" flipMs={345} />);
    rerender(<PlayingCard state="face" value="5" flipMs={345} />);
    expect(flipMock).toHaveBeenCalledTimes(1);
    expect(flipMock.mock.calls[0][1]).toMatchObject({ ms: 345 });
    rerender(<PlayingCard state="face" value="5" flipMs={255} />);
    expect(flipMock).toHaveBeenCalledTimes(1);
    expect(card().getAttribute("data-pcard")).toBe("back");
  });

  it("shows the face in the same render under reduced motion, without waiting on the turn", () => {
    reduced.on = true;
    try {
      const { rerender } = render(<PlayingCard state="back" value="8" />);
      rerender(<PlayingCard state="face" value="8" />);
      expect(card().getAttribute("data-pcard")).toBe("face");
      expect(card().textContent).toBe("8");
    } finally {
      reduced.on = false;
    }
  });

  it("draws the coffee card and keeps its name", () => {
    render(<PlayingCard state="face" value="coffee" />);
    expect(screen.getByRole("img", { name: "card Coffee break" }).querySelector("svg")).not.toBeNull();
  });
});
