import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { StandupCircle, type CircleSeat } from "./StandupCircle";
import { springKick } from "../lib/motion";

const seats: CircleSeat[] = ["a", "b", "c"].map((id) => ({ id, name: id.toUpperCase(), hue: 0, state: "waiting", label: "Waiting" }));
// Anchors in the ring's coordinates (the ring's own rect is at 0, 0).
const anchors: Record<string, [number, number]> = { a: [0, 20], b: [40, 20], c: [140, 80] };
let calls: { el: Element; frames: Keyframe[] }[] = [];
let now = 1000;

beforeEach(() => {
  calls = [];
  vi.useFakeTimers();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const id = (this as HTMLElement).dataset?.anchor;
    const [x, y] = id ? anchors[id] : [parseFloat((this as HTMLElement).style?.left) || 0, parseFloat((this as HTMLElement).style?.top) || 0];
    return { left: x, top: y, right: x, bottom: y, width: 0, height: 0, x, y, toJSON() {} } as DOMRect;
  });
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value(this: Element, frames: Keyframe[]) {
      calls.push({ el: this, frames });
      return { finished: new Promise(() => {}), cancel() {} } as unknown as Animation;
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

it("dips the catcher by catchDip of the landing speed, and a retarget carries the vertical velocity under 5850 px/s²", () => {
  const onThrow = vi.fn();
  const { rerender } = render(<StandupCircle seats={seats} holder="a" onThrow={onThrow} />);
  rerender(<StandupCircle seats={seats} holder="b" onThrow={onThrow} />);
  // a (0, 20) to b (40, 20): rise = max(40, min(20 + 20, 70)) = 40, g = 2600 * 2.25 = 5850.
  // vy = -√(2·5850·40) = -684.105 px/s, T = 2·684.105/5850 = 0.233882 s, vx = 40 / T = 171.03 px/s.
  expect(onThrow).toHaveBeenLastCalledWith(expect.closeTo(233.88, 1));
  vi.advanceTimersByTime(234);
  // Lands at √(171.03² + 684.105²) = 705.16 px/s = 11.753 px a frame: squashFor 0.14104, flinch 0.28207, dip 14.10px.
  const av = document.querySelector('[data-spot="b"] [data-seat-av]');
  const dip = calls.find((c) => c.el === av)!;
  expect(dip.frames).toEqual(springKick().map((v) => ({ transform: `translateY(${(14.1035 * v).toFixed(2)}px)` })));

  // Thrown back from b to a (level, so it leaves at the same vy = -684.105), then retargeted to c 0.1 s in.
  rerender(<StandupCircle seats={seats} holder="a" onThrow={onThrow} />);
  now += 100;
  rerender(<StandupCircle seats={seats} holder="c" onThrow={onThrow} />);
  // From a (0, 20), 60px down to c. Carried vy = -684.105 + 5850·0.1 = -99.105 px/s:
  // T = (99.105 + √(99.105² + 2·5850·60)) / 5850 = (99.105 + 843.70) / 5850 = 0.161163 s.
  expect(onThrow).toHaveBeenLastCalledWith(expect.closeTo(161.16, 1));
});
