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
  it("flies the prototype arc, snappy: 120px over the chord at the midpoint in 620 / 1.5 ms, then squashes the target", async () => {
    const { el, target } = pair();
    expect(await throwTo(el, target, { reduced: false })).toBe("finished");
    const [flight, landing] = calls;
    // 413.33ms of flight plus one 16.67ms frame holding the landing flatten.
    expect(flight.opts.duration).toBeCloseTo(430, 2);
    // u=.5: y = 0*.5 - 4*120*.25 = -120; rotate = 0 + 36*.5
    expect(flight.frames[15]).toMatchObject({ translate: "50px -120px", rotate: "18deg" });
    expect(flight.frames[30]).toMatchObject({ translate: "100px 0px", rotate: "36deg" });
    expect(landing.el).toBe(target);
  });

  it("snappy: stretches along its velocity in flight and flattens along it on the landing frame, added on", async () => {
    const { el, target } = pair();
    await throwTo(el, target, { reduced: false });
    const [flight] = calls;
    // u = 0: v = (100, -480) / 413.33 ms = (241.9, -1161.3) px/s, 1186 px/s: 1.297 along, 0.771 across, at -78.2deg.
    expect(flight.frames[0]).toMatchObject({ transform: "rotate(-78.2deg) scale(1.297, 0.771) rotate(78.2deg)", composite: "add" });
    // u = .5: v = (241.9, 0): 1.060 along, 0.943 across, at 0deg less the 18deg it has spun.
    expect(flight.frames[15]).toMatchObject({ transform: "rotate(-18.0deg) scale(1.060, 0.943) rotate(18.0deg)" });
    // u = 1: v = (241.9, 1161.3), at 78.2deg less 36: squashed to 0.6 along it.
    expect(flight.frames[30]).toMatchObject({ transform: "rotate(42.2deg) scale(0.600, 1.667) rotate(-42.2deg)" });
    // And holds it a whole frame: landing at offset 413.33 / 430 = 0.9612, the same pose again at 1.
    expect(flight.frames[30].offset).toBeCloseTo(0.9612, 4);
    expect(flight.frames[31]).toMatchObject({ offset: 1, transform: "rotate(42.2deg) scale(0.600, 1.667) rotate(-42.2deg)", translate: "100px 0px" });
  });

  it("lands still turning and spins down on the felt to the same final angle", async () => {
    const { el, target } = pair();
    Object.defineProperty(el, "offsetWidth", { value: 60 });
    await throwTo(el, target, { reduced: false });
    // THROW_G = 8 * 120 / 413.33² = 0.0056191 px/ms²; half 30: alpha = 4 * .4 * g / 90 rad = 0.0057236 deg/ms².
    // w = alpha * (-413.33 + √(413.33² + 72 / alpha)) = 0.08555 deg/ms; it spins out over w / alpha = 14.95ms.
    const slide = calls.find((c) => c.el === el && c !== calls[0])!;
    expect(slide.opts.duration).toBeCloseTo(14.95, 1);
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
    const { el, target } = pair(); // dy = 0, arc 120, 413.33ms
    vi.spyOn(performance, "now").mockReturnValue(1000);
    void throwTo(el, target, { reduced: false });
    // At 165.33ms, u = 0.4. vy = (0 - 480 * (1 - 0.8)) / 413.33 = -0.23226; g = 0.0056191; dy' = 100:
    // T' = (0.23226 + sqrt(0.053944 + 1.12383)) / g = 234.47ms, arc' = (100 + 0.23226 * 234.47) / 4 = 38.61;
    // u = 1/30: y = 3.33 - 4 * 38.61 * 29/900 = -1.64px
    retarget(el, -100, 100, 1165.3333);
    expect(calls[1].opts.duration).toBeCloseTo(234.47 + 16.67, 1);
    expect(calls[1].frames[1]).toMatchObject({ translate: "-3.33px -1.64px" });
    // The first frame's mean slope trails the release slope by g * (T'/30) / 2 = 0.0056191 * 7.82 / 2 = 0.022.
    expect(Math.abs(-1.64 / (234.47 / 30) - -96 / 413.33)).toBeLessThan(0.025);
  });

  it("the brief's case: vy = -0.102 px/ms and dy' = 112.6 fly for 219.17ms", async () => {
    hold = true;
    const { el, target } = pair();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    void throwTo(el, target, { reduced: false });
    // u = (1 - 0.102 * 413.33 / 480) / 2 = 0.456083, at 188.5144ms. T' = (0.102 + sqrt(0.010404 + 1.26544)) / g = 219.17ms,
    // arc' = (112.6 + 0.102 * 219.17) / 4 = 33.74; u = 1/30: y = 3.7533 - 4 * 33.74 * 29/900 = -0.60px
    retarget(el, 100, 112.6, 1188.5144);
    expect(calls[1].opts.duration).toBeCloseTo(219.17 + 16.67, 1);
    expect(calls[1].frames[1]).toMatchObject({ translate: "3.33px -0.6px" });
  });

  it("clamps a retarget's flight to 200ms", async () => {
    hold = true;
    const { el, target } = pair();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    void throwTo(el, target, { reduced: false });
    // u = 0.4, vy = -0.23226; dy' = 0: T' = 2 * 0.23226 / g = 82.67ms, clamped to 200; arc' = 0.23226 * 200 / 4 = 11.61;
    // y(1/30) = -4 * 11.61 * 29/900 = -1.5px
    retarget(el, -100, 0, 1165.3333);
    expect(calls[1].opts.duration).toBeCloseTo(216.67, 1);
    expect(calls[1].frames[1]).toMatchObject({ translate: "-3.33px -1.5px" });
  });

  it("a chained retarget A to B to C continues B's flight, not a fresh throw", async () => {
    hold = true;
    const { el, target } = pair();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    void throwTo(el, target, { reduced: false });
    retarget(el, -100, 100, 1165.3333); // B: T' 234.47, arc' 38.61
    await flush(); // A's cancellation settles
    // 100ms into B: u = 0.42650, vy = (100 - 154.457 * 0.14700) / 234.47 = 0.32966 down; dy' = 50:
    // T' = (-0.32966 + sqrt(0.10867 + 0.56191)) / g = 87.07ms, clamped to 200; arc' = max(0, (50 - 65.93) / 4) = 0;
    // y(1/30) = 50 / 30 = 1.67px
    retarget(el, 0, 50, 1265.3333);
    expect(calls[2].opts.duration).toBeCloseTo(216.67, 1);
    expect(calls[2].frames[1]).toMatchObject({ translate: "0px 1.67px" });
  });

  it("a fresh throw after landing keeps the full 120px arc over 413.33ms", async () => {
    const { el, target } = pair();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    await throwTo(el, target, { reduced: false });
    vi.mocked(performance.now).mockReturnValue(5000);
    await throwTo(el, target, { reduced: false });
    const second = calls.filter((c) => c.el === el)[1];
    expect(second.opts.duration).toBeCloseTo(430, 2);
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
  it("flinches harder the faster the hit, twice squashFor", async () => {
    // px/s over 60 = px per frame: 5 -> floor 0.06; 10 -> 0.12; 20 -> cap 0.17, each doubled (SNAPPY_FLINCH):
    // 0.12, 0.24, 0.34. First frame is full displacement, scale(1 + 0.6a, 1 - a).
    const amp = [];
    for (const speed of [300, 600, 1200]) {
      calls = [];
      const el = document.createElement("div");
      await squash(el, { speed, reduced: false });
      amp.push(calls[0].frames[0].transform);
    }
    expect(amp).toEqual(["scale(1.072, 0.88)", "scale(1.144, 0.76)", "scale(1.204, 0.66)"]);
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
