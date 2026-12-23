import { renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useFanReflow } from "./fanMotion";

type Call = { el: Element; frames: Keyframe[] };
const calls: Call[] = [];
const protoAnimate = Element.prototype.animate;

function place(el: HTMLElement, left: number, width: number) {
  Object.defineProperty(el, "offsetLeft", { configurable: true, value: left });
  Object.defineProperty(el, "offsetTop", { configurable: true, value: 80 });
  Object.defineProperty(el, "offsetWidth", { configurable: true, value: width });
  Object.defineProperty(el, "offsetHeight", { configurable: true, value: width ? 140 : 0 });
}

function item(key: string, attributes: Record<string, string> = {}): HTMLElement {
  const li = document.createElement("li");
  li.dataset.fanItem = key;
  for (const [name, value] of Object.entries(attributes)) li.setAttribute(name, value);
  return li;
}

afterEach(() => {
  Element.prototype.animate = protoAnimate;
  delete (Element.prototype as Partial<Element>).getAnimations;
  calls.length = 0;
  document.body.innerHTML = "";
});

it("deals in a blank slip that was hidden, and sets the story that takes its place with ink, never a slide from the corner", async () => {
  Element.prototype.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null) {
    calls.push({ el: this, frames: (frames ?? []) as Keyframe[] });
    return { id: "", cancel() {}, finished: Promise.resolve() } as unknown as Animation;
  };
  Element.prototype.getAnimations = () => [];
  const scope = document.createElement("ol");
  document.body.append(scope);
  const ghost = item("ghost:0", { "data-fan-ghost": "" });
  place(ghost, 0, 0);
  const kept = item("K");
  place(kept, 0, 180);
  scope.append(kept, ghost);
  const { result } = renderHook(() => useFanReflow({ current: scope }, () => false));
  await Promise.resolve();

  place(ghost, 300, 180);
  result.current();
  await Promise.resolve();
  const ghostMoves = calls.filter((call) => call.el === ghost);
  expect(ghostMoves.some((call) => String(call.frames[0]?.transform ?? "").startsWith("translate(-300px"))).toBe(false);

  ghost.remove();
  const story = item("S", { "data-fan-heir": "ghost:0" });
  place(story, 300, 180);
  scope.append(story);
  result.current();
  await Promise.resolve();
  const inked = calls.filter((call) => call.el === story && call.frames[0]?.scale !== undefined);
  expect(inked.length).toBe(1);
  expect(inked[0].frames[0].scale).toBe("1.045");
  // A story that was already on the stage only slides; it is never inked again.
  expect(calls.filter((call) => call.el === kept && call.frames[0]?.scale !== undefined)).toEqual([]);
});
