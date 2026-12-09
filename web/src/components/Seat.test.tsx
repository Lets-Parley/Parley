import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock("../lib/motion", () => ({
  EMOTE_HOLD_MS: 1100,
  EMOTE_SINK_MS: 220,
  EMOTE_REDUCED_MS: 1800,
  motionReduced: () => motion.reduced,
  simulateEmote: vi.fn(() => [
    { x: 0, y: 0, ang: 0, sc: 0.4 },
    { x: 0, y: -32, ang: 0, sc: 1 },
  ]),
}));

import { simulateEmote } from "../lib/motion";
import { Seat } from "./Seat";

const sim = simulateEmote as unknown as ReturnType<typeof vi.fn>;
const animate = vi.fn(() => ({ cancel: () => {}, finished: new Promise(() => {}) }));

beforeEach(() => {
  vi.useFakeTimers();
  sim.mockClear();
  animate.mockClear();
  motion.reduced = false;
  (Element.prototype as unknown as { animate: unknown }).animate = animate;
});
afterEach(() => {
  vi.useRealTimers();
  delete (Element.prototype as unknown as { animate?: unknown }).animate;
});

const seat = (emote: { emote: "party"; id: number } | null, state = "Voted") => (
  <Seat name="Priya" hue={200} state={state} emote={emote} />
);

describe("Seat emote", () => {
  it("runs one arrival per new emote id, not per re-render", () => {
    const { rerender } = render(seat(null));
    expect(sim).not.toHaveBeenCalled();
    rerender(seat({ emote: "party", id: 1 }));
    expect(sim).toHaveBeenCalledTimes(1);
    expect(animate).toHaveBeenCalledTimes(1);
    rerender(seat({ emote: "party", id: 1 }, "Choosing"));
    expect(sim).toHaveBeenCalledTimes(1);
    rerender(seat({ emote: "party", id: 2 }));
    expect(sim).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("img", { name: "Priya: party" })).toBeTruthy();
  });

  it("shows a reduced-motion emote in place, still, then removes it", () => {
    motion.reduced = true;
    render(seat({ emote: "party", id: 1 }));
    expect(sim).not.toHaveBeenCalled();
    expect(animate).not.toHaveBeenCalled();
    expect(screen.getByRole("img", { name: "Priya: party" }).style.transform).toBe("translate(0px, -32px) rotate(0deg) scale(1)");
    act(() => {
      vi.advanceTimersByTime(1799);
    });
    expect(screen.queryByRole("img", { name: "Priya: party" })).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole("img", { name: "Priya: party" })).toBeNull();
  });
});
