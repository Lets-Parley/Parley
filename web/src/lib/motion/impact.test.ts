import { afterEach, describe, expect, it, vi } from "vitest";
import { springDurationMs, springEasing } from "../fanMotion";
import { flip, flipLayout } from "./flip";
import { squash, throwTo } from "./impact";

// jsdom has no WAAPI: stub Element.animate with an animation that finishes at once.
type Call = { el: Element; frames: Keyframe[]; opts: KeyframeAnimationOptions };
function stubAnimate() {
  const calls: Call[] = [];
  const animate = vi.fn(function (this: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) {
    calls.push({ el: this, frames, opts });
    return { finished: Promise.resolve() } as unknown as Animation;
  });
  Element.prototype.animate = animate as unknown as Element["animate"];
  return calls;
}

function at(el: Element, left: number, top: number, size = 20) {
  el.getBoundingClientRect = () => ({ left, top, width: size, height: size }) as DOMRect;
}

const original = Element.prototype.animate;
afterEach(() => {
  Element.prototype.animate = original;
});

describe("springEasing", () => {
  it("samples the spring by hand: four 1/240s Euler substeps reach 0.0985 at the first frame", () => {
    // k=576, c=0: v=2.4,p=.01; v=4.776,p=.0299; v=7.10424,p=.059501; v=9.36144,p=.098507
    const easing = springEasing({ stiffness: 576, damping: 0 });
    expect(easing.startsWith("linear(0, 0.0985, ")).toBe(true);
    expect(easing.endsWith(", 1)")).toBe(true);
  });

  it("runs an undamped spring to the 84-frame cap: 85 frames of 1000/60ms", () => {
    expect(springDurationMs({ stiffness: 576, damping: 0 })).toBeCloseTo(1416.667, 2);
  });
});

describe("throwTo", () => {
  it("flies a true projectile: 120px apex at the midpoint, flight time from gravity, then squashes the target", async () => {
    const calls = stubAnimate();
    const el = document.createElement("div");
    const target = document.createElement("div");
    at(el, 0, 0);
    at(target, 100, 0);
    await throwTo(el, target, { reduced: false });
    const [flight, landing] = calls;
    // vy = -sqrt(2*2600*120) = -789.94 px/s; T = 2*789.94/2600 = 0.60765 s
    expect(flight.opts.duration).toBeCloseTo(607.65, 1);
    expect(flight.frames[15].transform).toBe("translate(50.00px, -120.00px) rotate(18.00deg)");
    expect(flight.frames[30].transform).toBe("translate(100.00px, 0.00px) rotate(36.00deg)");
    expect(landing.el).toBe(target);
  });

  it("under reduced, goes straight to the target in 1ms and still resolves", async () => {
    const calls = stubAnimate();
    const el = document.createElement("div");
    const target = document.createElement("div");
    at(el, 0, 0);
    at(target, 100, 40);
    await throwTo(el, target, { reduced: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].frames).toEqual([{ transform: "translate(100px, 40px)" }]);
    expect(calls[0].opts).toMatchObject({ duration: 1, fill: "forwards" });
  });
});

describe("squash", () => {
  it("starts at full compression and ends at rest", async () => {
    const calls = stubAnimate();
    await squash(document.createElement("div"), { reduced: false, amount: 0.1 });
    const { frames } = calls[0];
    expect(frames[0].transform).toBe("scale(1.06, 0.9)");
    expect(frames.at(-1)!.transform).toBe("scale(1, 1)");
  });

  it("under reduced, resolves through a 1ms animation", async () => {
    const calls = stubAnimate();
    await squash(document.createElement("div"), { reduced: true });
    expect(calls[0].opts).toEqual({ duration: 1 });
  });
});

describe("flipLayout", () => {
  it("inverts the layout change and springs back to none", async () => {
    const calls = stubAnimate();
    const el = document.createElement("div");
    at(el, 10, 10);
    await flipLayout(el, () => at(el, 110, 40), { reduced: false });
    expect(calls[0].frames).toEqual([{ transform: "translate(-100px, -30px)" }, { transform: "none" }]);
    expect(String(calls[0].opts.easing)).toMatch(/^linear\(0, /);
  });

  it("under reduced, still runs the mutation and resolves in 1ms", async () => {
    const calls = stubAnimate();
    const el = document.createElement("div");
    const mutate = vi.fn();
    at(el, 0, 0);
    await flipLayout(el, mutate, { reduced: true });
    expect(mutate).toHaveBeenCalledOnce();
    expect(calls[0].opts).toEqual({ duration: 1 });
  });
});

describe("flip (card)", () => {
  it("turns edge-on in 170ms, swaps the face, turns back in 300ms, then squashes 0.06", async () => {
    const calls = stubAnimate();
    const el = document.createElement("div");
    const order: string[] = [];
    const swap = vi.fn(() => order.push(`swap after ${calls.length}`));
    await flip(el, { swap, delay: 40, reduced: false });
    expect(calls[0].frames).toEqual([
      { transform: "perspective(500px) rotateY(0) translateZ(0)" },
      { transform: "perspective(500px) rotateY(90deg) translateZ(14px)" },
    ]);
    expect(calls[0].opts).toMatchObject({ duration: 170, delay: 40, easing: "cubic-bezier(.55,0,1,.45)" });
    expect(order).toEqual(["swap after 1"]);
    expect(calls[1].frames[0]).toEqual({ transform: "perspective(500px) rotateY(-90deg) translateZ(14px)" });
    expect(calls[1].opts).toMatchObject({ duration: 300, easing: "cubic-bezier(.16,1,.3,1)" });
    // squash 0.06: scale(1 + 0.06*0.6, 1 - 0.06) at full compression
    expect(calls[2].frames[0].transform).toBe("scale(1.036, 0.94)");
  });

  it("under reduced, swaps behind one 1ms animation and resolves", async () => {
    const calls = stubAnimate();
    const swap = vi.fn();
    await flip(document.createElement("div"), { swap, reduced: true });
    expect(swap).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(1);
    expect(calls[0].opts).toEqual({ duration: 1, delay: 0 });
  });
});
