import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { springDurationMs, springEasing } from "../fanMotion";
import { flip, flipLayout } from "./flip";
import { squash, throwTo } from "./impact";

/*
 * jsdom has no WAAPI. The stub's animations finish on the next microtask
 * unless `hold` is set; `cancel()` rejects `finished` like a real one.
 */
type Fake = { el: Element; frames: Keyframe[]; opts: KeyframeAnimationOptions; state: "running" | "finished" | "cancelled"; cancel: () => void; finish: () => void };
let calls: Fake[] = [];
let hold = false;
const original = Element.prototype.animate;

beforeEach(() => {
  calls = [];
  hold = false;
  vi.spyOn(Math, "random").mockReturnValue(0.5); // prototype start spin (0.5*6-3) = 0deg
  Element.prototype.animate = function (this: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) {
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const finished = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)));
    const fake: Fake = {
      el: this, frames, opts: opts ?? {}, state: "running",
      cancel: () => {
        if (fake.state !== "running") return;
        fake.state = "cancelled";
        reject(new DOMException("aborted", "AbortError"));
      },
      finish: () => {
        if (fake.state !== "running") return;
        fake.state = "finished";
        resolve();
      },
    };
    calls.push(fake);
    if (!hold) queueMicrotask(fake.finish);
    return { finished, cancel: fake.cancel } as unknown as Animation;
  } as Element["animate"];
});

afterEach(() => {
  Element.prototype.animate = original;
  vi.restoreAllMocks();
});

function at(el: Element, left: number, top: number, size = 20) {
  el.getBoundingClientRect = () => ({ left, top, width: size, height: size }) as DOMRect;
}
const running = () => calls.filter((c) => c.state === "running");
const flush = () => new Promise((r) => setTimeout(r, 0));

function pair(tx = 100, ty = 0) {
  const el = document.createElement("div");
  const target = document.createElement("div");
  at(el, 0, 0);
  at(target, tx, ty);
  document.body.append(el, target);
  return { el, target };
}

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
  it("flies the prototype arc: 120px over the chord at the midpoint, 620ms, then squashes the target", async () => {
    const { el, target } = pair();
    expect(await throwTo(el, target, { reduced: false })).toBe("finished");
    const [flight, landing] = calls;
    expect(flight.opts.duration).toBe(620);
    // u=.5: y = 0*.5 - 4*120*.25 = -120; rotate = 0 + 36*.5
    expect(flight.frames[15]).toMatchObject({ translate: "50px -120px", rotate: "18deg" });
    expect(flight.frames[30]).toMatchObject({ translate: "100px 0px", rotate: "36deg" });
    expect(landing.el).toBe(target);
  });

  it("lands still turning and spins down on the felt to the same final angle", async () => {
    const { el, target } = pair();
    Object.defineProperty(el, "offsetWidth", { value: 60 });
    await throwTo(el, target, { reduced: false });
    // THROW_G = 8 * 120 / 620² = 0.0024974 px/ms²; half 30: alpha = 4 * .4 * g / 90 rad = 0.0025438 deg/ms².
    // w = alpha * (-620 + √(620² + 72 / alpha)) = 0.05706 deg/ms; it spins out over w / alpha = 22.43ms.
    const slide = calls.find((c) => c.el === el && c !== calls[0])!;
    expect(slide.opts.duration).toBeCloseTo(22.43, 1);
    expect(slide.frames[slide.frames.length - 1]).toMatchObject({ rotate: "36deg" });
    expect(el.style.rotate).toBe("36deg");
  });

  it("lands at the given angle with one spin, and without a landing squash when land is off", async () => {
    const { el, target } = pair();
    await throwTo(el, target, { reduced: false, endRotate: -4, land: false });
    const [flight, ...rest] = calls;
    // rot0 = 0 (computed rotate "none"); spin = -4 - 0; u=.5 -> -2deg
    expect(flight.frames[15]).toMatchObject({ rotate: "-2deg" });
    expect(flight.frames[30]).toMatchObject({ rotate: "-4deg" });
    expect(rest).toHaveLength(0);
    expect(el.style.rotate).toBe("-4deg");
  });

  it("leaves the landing in el.style, no animation running, z-order restored", async () => {
    const { el, target } = pair(100, 40);
    el.style.transform = "translateX(30px)";
    await throwTo(el, target, { reduced: false });
    expect([el.style.translate, el.style.rotate, el.style.zIndex, el.style.position]).toEqual(["100px 40px", "36deg", "", ""]);
    expect(el.style.transform).toBe("translateX(30px)");
    expect(running()).toHaveLength(0);
  });

  it("raises the thrown element above the target during the flight", async () => {
    hold = true;
    const { el, target } = pair();
    void throwTo(el, target, { reduced: false });
    expect([el.style.position, el.style.zIndex]).toEqual(["relative", "10"]);
    calls[0].finish();
    await flush();
    calls[1].finish();
    await flush();
    expect(el.style.zIndex).toBe("");
  });

  it("under reduced, ends in the same state as the full throw, rotation included", async () => {
    const { el, target } = pair(100, 40);
    expect(await throwTo(el, target, { reduced: true })).toBe("finished");
    expect(calls).toHaveLength(1);
    expect(calls[0].opts.duration).toBe(1);
    expect([el.style.translate, el.style.rotate]).toEqual(["100px 40px", "36deg"]);
  });

  it("cancelled mid-flight: resolves cancelled, no squash, no committed landing", async () => {
    hold = true;
    const { el, target } = pair();
    const result = throwTo(el, target, { reduced: false });
    calls[0].cancel();
    expect(await result).toBe("cancelled");
    expect(calls.some((c) => c.el === target)).toBe(false);
    expect([el.style.translate, el.style.zIndex]).toEqual(["", ""]);
  });

  it("a second throw cancels the first, and only the second lands", async () => {
    hold = true;
    const { el, target } = pair();
    const first = throwTo(el, target, { reduced: false });
    void throwTo(el, target, { reduced: false });
    expect(await first).toBe("cancelled");
    expect(calls[0].state).toBe("cancelled");
    expect(calls[1].state).toBe("running");
  });

  it("overlapping throws keep the lift through the second flight and restore the original after it", async () => {
    hold = true;
    const { el, target } = pair();
    const first = throwTo(el, target, { reduced: false });
    const second = throwTo(el, target, { reduced: false });
    expect(await first).toBe("cancelled");
    await flush();
    expect([el.style.position, el.style.zIndex]).toEqual(["relative", "10"]);
    calls[1].finish();
    await flush();
    calls[2].finish();
    expect(await second).toBe("finished");
    expect([el.style.position, el.style.zIndex]).toEqual(["", ""]);
  });

  it("a retarget during the landing squash still ends with the original z-order", async () => {
    hold = true;
    const { el, target } = pair();
    const first = throwTo(el, target, { reduced: false });
    calls[0].finish();
    await flush(); // first is now in its squash phase
    const second = throwTo(el, target, { reduced: false });
    calls[1].finish();
    expect(await first).toBe("finished");
    expect(el.style.zIndex).toBe("10");
    calls[2].finish();
    await flush();
    calls[3].finish();
    expect(await second).toBe("finished");
    expect([el.style.position, el.style.zIndex]).toEqual(["", ""]);
  });

  it("landing on a target does not cancel the target's own layout move", async () => {
    hold = true;
    const { el, target } = pair();
    void flipLayout(target, () => {}, { reduced: false });
    void throwTo(el, target, { reduced: false });
    calls[1].finish();
    await flush();
    expect(calls[2].el).toBe(target); // the squash started
    expect(calls[0].state).toBe("running");
  });

  it("a retarget starts from the on-screen angle instead of a new random spin", async () => {
    const { el, target } = pair();
    el.style.rotate = "20deg";
    await throwTo(el, target, { reduced: false });
    expect(calls[0].frames[0]).toMatchObject({ rotate: "20deg" });
  });

  // Gravity g = 8*120/620² = 0.0024974 px/ms². A retarget solves dy' = vy*T' + g*T'²/2 for T'
  // (clamped to 200ms) and sets arc' = (dy' - vy*T') / 4.
  function retarget(el: HTMLElement, left: number, top: number, t: number) {
    const to = document.createElement("div");
    at(to, left, top);
    vi.mocked(performance.now).mockReturnValue(t);
    void throwTo(el, to, { reduced: false });
  }

  it("a retarget at u = 0.4 continues the old vertical velocity at normal gravity", async () => {
    hold = true;
    const { el, target } = pair(); // dy = 0, arc 120, 620ms
    vi.spyOn(performance, "now").mockReturnValue(1000);
    void throwTo(el, target, { reduced: false });
    // vy = (0 - 480 * (1 - 0.8)) / 620 = -0.15484; dy' = 100: T' = (0.15484 + sqrt(0.023975 + 0.49948)) / g = 351.70ms,
    // arc' = (100 + 0.15484 * 351.70) / 4 = 38.61; u = 1/30: y = 3.33 - 4 * 38.61 * 29/900 = -1.64px
    retarget(el, -100, 100, 1248);
    expect(calls[1].opts.duration).toBeCloseTo(351.70, 1);
    expect(calls[1].frames[1]).toMatchObject({ translate: "-3.33px -1.64px" });
    expect(Math.abs(-1.64 / (351.70 / 30) - -96 / 620)).toBeLessThan(0.02);
  });

  it("the brief's case: vy = -0.102 px/ms and dy' = 112.6 fly for 343.90ms", async () => {
    hold = true;
    const { el, target } = pair();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    void throwTo(el, target, { reduced: false });
    // u = (1 - 0.102 * 620 / 480) / 2 = 0.434125, at 269.1575ms. T' = (0.102 + sqrt(0.010404 + 0.562414)) / g = 343.90ms,
    // arc' = (112.6 + 0.102 * 343.90) / 4 = 36.92; u = 1/30: y = 3.7533 - 4 * 36.92 * 29/900 = -1.01px
    retarget(el, 100, 112.6, 1269.1575);
    expect(calls[1].opts.duration).toBeCloseTo(343.9, 1);
    expect(calls[1].frames[1]).toMatchObject({ translate: "3.33px -1.01px" });
  });

  it("clamps a retarget's flight to 200ms", async () => {
    hold = true;
    const { el, target } = pair();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    void throwTo(el, target, { reduced: false });
    // dy' = 0: T' = 2 * 0.15484 / g = 124.0ms, clamped to 200; arc' = 0.15484 * 200 / 4 = 7.74; y(1/30) = -1px
    retarget(el, -100, 0, 1248);
    expect(calls[1].opts.duration).toBe(200);
    expect(calls[1].frames[1]).toMatchObject({ translate: "-3.33px -1px" });
  });

  it("a chained retarget A to B to C continues B's flight, not a fresh throw", async () => {
    hold = true;
    const { el, target } = pair();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    void throwTo(el, target, { reduced: false });
    retarget(el, -100, 100, 1248); // B: T' 351.70, arc' 38.61
    await flush(); // A's cancellation settles
    // 100ms into B: u = 0.28433, vy = (100 - 154.457 * 0.43134) / 351.70 = 0.09490 down; dy' = 50:
    // T' = (-0.0949 + sqrt(0.009006 + 0.24974)) / g = 165.7ms, clamped to 200; arc' = (50 - 18.98) / 4 = 7.75;
    // y(1/30) = 1.6667 - 4 * 7.75 * 29/900 = 0.67px
    retarget(el, 0, 50, 1348);
    expect(calls[2].opts.duration).toBe(200);
    expect(calls[2].frames[1]).toMatchObject({ translate: "0px 0.67px" });
  });

  it("a fresh throw after landing keeps the full 120px arc over 620ms", async () => {
    const { el, target } = pair();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    await throwTo(el, target, { reduced: false });
    vi.mocked(performance.now).mockReturnValue(5000);
    await throwTo(el, target, { reduced: false });
    const second = calls.filter((c) => c.el === el)[1];
    expect(second.opts.duration).toBe(620);
    expect(second.frames[15]).toMatchObject({ translate: "50px -120px" });
  });

  it("without WAAPI, jumps to the landing and resolves", async () => {
    const { el, target } = pair(100, 40);
    Object.defineProperty(el, "animate", { value: undefined });
    expect(await throwTo(el, target, { reduced: false })).toBe("finished");
    expect(el.style.translate).toBe("100px 40px");
  });
});

describe("squash", () => {
  it("squashes harder the faster the hit, from squashFor", async () => {
    // px/s over 60 = px per frame: 5 -> floor 0.06; 10 -> 0.12; 20 -> cap 0.17. First frame is full displacement.
    const amp = [];
    for (const speed of [300, 600, 1200]) {
      calls = [];
      const el = document.createElement("div");
      await squash(el, { speed, reduced: false });
      amp.push(calls[0].frames[0].transform);
    }
    expect(amp).toEqual(["scale(1.036, 0.94)", "scale(1.072, 0.88)", "scale(1.102, 0.83)"]);
  });

  it("starts at full compression and ends at rest", async () => {
    await squash(document.createElement("div"), { reduced: false, amount: 0.1 });
    const { frames } = calls[0];
    expect(frames[0].transform).toBe("scale(1.06, 0.9)");
    expect(frames.at(-1)!.transform).toBe("scale(1, 1)");
    expect(calls[0].opts.fill).toBeUndefined();
  });

  it("under reduced, resolves through a 1ms animation", async () => {
    expect(await squash(document.createElement("div"), { reduced: true })).toBe("finished");
    expect(calls[0].opts).toEqual({ duration: 1 });
  });
});

describe("flipLayout", () => {
  it("inverts the layout change and springs back to none, leaving no fill", async () => {
    const el = document.createElement("div");
    at(el, 10, 10);
    expect(await flipLayout(el, () => at(el, 110, 40), { reduced: false })).toBe("finished");
    expect(calls[0].frames).toEqual([{ transform: "translate(-100px, -30px)" }, { transform: "none" }]);
    expect(String(calls[0].opts.easing)).toMatch(/^linear\(0, /);
    expect(calls[0].opts.fill).toBeUndefined();
    expect(calls[0].opts.composite).toBe("add");
  });

  it("a new move cancels the running one", async () => {
    hold = true;
    const el = document.createElement("div");
    at(el, 0, 0);
    const first = flipLayout(el, () => at(el, 50, 0), { reduced: false });
    void flipLayout(el, () => at(el, 0, 0), { reduced: false });
    expect(await first).toBe("cancelled");
  });

  it("under reduced, still runs the mutation and resolves in 1ms", async () => {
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
    const el = document.createElement("div");
    const order: string[] = [];
    const swap = vi.fn(() => order.push(`swap after ${calls.length}`));
    expect(await flip(el, { swap, delay: 40, reduced: false })).toBe("finished");
    expect(calls[0].frames).toEqual([
      { transform: "perspective(500px) rotateY(0) translateZ(0)" },
      { transform: "perspective(500px) rotateY(90deg) translateZ(14px)" },
    ]);
    // Exact parabolas: rising to the edge 1-(1-t)^2, falling from it t^2.
    expect(calls[0].opts).toMatchObject({ duration: 170, delay: 40, easing: "cubic-bezier(0.3333, 0.6667, 0.6667, 1)" });
    expect(order).toEqual(["swap after 1"]);
    expect(calls[1].frames[0]).toEqual({ transform: "perspective(500px) rotateY(-90deg) translateZ(14px)" });
    expect(calls[1].opts).toMatchObject({ duration: 300, easing: "cubic-bezier(0.3333, 0, 0.6667, 0.3333)", composite: "add" });
    expect(calls[0].opts.composite).toBe("add");
    // squash 0.06: scale(1 + 0.06*0.6, 1 - 0.06) at full compression
    expect(calls[2].frames[0].transform).toBe("scale(1.036, 0.94)");
  });

  it("skips the landing squash with settle off", async () => {
    expect(await flip(document.createElement("div"), { swap: () => {}, reduced: false, settle: false })).toBe("finished");
    expect(calls).toHaveLength(2);
  });

  it("leaves nothing filled after it settles", async () => {
    await flip(document.createElement("div"), { swap: () => {}, reduced: false });
    expect(calls[1].opts.fill).toBeUndefined();
    expect(running()).toHaveLength(0);
  });

  it("cancelled before edge-on: resolves cancelled without swapping", async () => {
    hold = true;
    const swap = vi.fn();
    const result = flip(document.createElement("div"), { swap, reduced: false });
    calls[0].cancel();
    expect(await result).toBe("cancelled");
    expect(swap).not.toHaveBeenCalled();
  });

  it("two flips on one card: the first is cancelled, the face swaps once", async () => {
    hold = true;
    const el = document.createElement("div");
    const swap = vi.fn();
    const first = flip(el, { swap, reduced: false });
    const second = flip(el, { swap, reduced: false });
    expect(await first).toBe("cancelled");
    calls[1].finish();
    await flush();
    calls[2].finish();
    await flush();
    calls[3].finish();
    expect(await second).toBe("finished");
    expect(swap).toHaveBeenCalledOnce();
  });

  it("a later squash superseding the landing squash still resolves the completed flip finished", async () => {
    hold = true;
    const el = document.createElement("div");
    const result = flip(el, { swap: () => {}, reduced: false });
    calls[0].finish();
    await flush();
    calls[1].finish();
    await flush(); // calls[2] is the trailing squash
    void squash(el, { reduced: false });
    expect(calls[2].state).toBe("cancelled");
    expect(await result).toBe("finished");
  });

  it("under reduced, swaps behind one 1ms animation and resolves", async () => {
    const swap = vi.fn();
    expect(await flip(document.createElement("div"), { swap, reduced: true })).toBe("finished");
    expect(swap).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(1);
    expect(calls[0].opts).toEqual({ duration: 1, delay: 0 });
  });
});
