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
type Anim = { cancel: ReturnType<typeof vi.fn>; finish: () => void; finished: Promise<void> };
const anims: Anim[] = [];
const animate = vi.fn(() => {
  let finish = () => {};
  const finished = new Promise<void>((r) => (finish = r));
  const a = { cancel: vi.fn(), finish, finished };
  anims.push(a);
  return a;
});

beforeEach(() => {
  vi.useFakeTimers();
  sim.mockClear();
  animate.mockClear();
  anims.length = 0;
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

  it("shows a reduced-motion emote in place, still, fading it on and off", async () => {
    motion.reduced = true;
    render(seat({ emote: "party", id: 1 }));
    expect(sim).not.toHaveBeenCalled();
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0]).toEqual([[{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: "ease-out" }]);
    expect(screen.getByRole("img", { name: "Priya: party" }).style.transform).toBe("translate(0px, -40px) rotate(0deg) scale(1)");
    act(() => {
      vi.advanceTimersByTime(1709);
    });
    expect(animate).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect((animate.mock.calls[1] as unknown[])[0]).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(screen.queryByRole("img", { name: "Priya: party" })).not.toBeNull();
    await act(async () => anims[1].finish());
    expect(screen.queryByRole("img", { name: "Priya: party" })).toBeNull();
  });

  // Two frames: the arrival lasts 2 * 16.7 = 33.4ms, then a 1100ms hold: the sink starts at 1133.4ms.
  it("holds, sinks, then removes the badge", async () => {
    render(seat({ emote: "party", id: 1 }));
    act(() => {
      vi.advanceTimersByTime(1132);
    });
    expect(animate).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(2);
    });
    expect(animate).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("img", { name: "Priya: party" })).not.toBeNull();
    await act(async () => anims[1].finish());
    expect(screen.queryByRole("img", { name: "Priya: party" })).toBeNull();
  });

  it("cancels its animations on unmount and never sinks", () => {
    const { unmount } = render(seat({ emote: "party", id: 1 }));
    unmount();
    expect(anims[0].cancel).toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(animate).toHaveBeenCalledTimes(1);
  });
});

describe("Seat react control", () => {
  it("sends one emote by click and closes back to the button", () => {
    const onReact = vi.fn();
    render(<Seat name="Carrie" hue={10} me onReact={onReact} />);
    const button = screen.getByRole("button", { name: "React" });
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    act(() => screen.getByRole("button", { name: "Party" }).click());
    expect(onReact).toHaveBeenCalledWith("party");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.queryByRole("group", { name: "Reactions" })).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("closes on Escape back to the button, and on an outside click", () => {
    render(<Seat name="Carrie" hue={10} me onReact={vi.fn()} />);
    const button = screen.getByRole("button", { name: "React" });
    act(() => button.click());
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    act(() => { vi.advanceTimersByTime(100); });
    expect(screen.queryByRole("group", { name: "Reactions" })).toBeNull();
    expect(document.activeElement).toBe(button);
    act(() => button.click());
    expect(screen.getByRole("group", { name: "Reactions" })).toBeTruthy();
    act(() => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(100); });
    expect(screen.queryByRole("group", { name: "Reactions" })).toBeNull();
  });

  it("has no React button on someone else's seat", () => {
    render(<Seat name="Kyle" hue={10} />);
    expect(screen.queryByRole("button", { name: "React" })).toBeNull();
  });
});
