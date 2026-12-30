import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  coveredHeight,
  estimateFallFrames,
  playEstimateStamp,
  playArrival,
  playSquaring,
  bringRoundIntoView,
  inheritedBox,
  previousBox,
  permittedScroll,
  roundScroll,
  scrollClearOfTray,
  scrollRoundBy,
  trayFreeArea,
  springSamples,
  type LayoutBox,
} from "./fanMotion";

const boxAt = (left: number): LayoutBox => ({ left, top: 80, width: 180, height: 140 });

function itemWith(attributes: Record<string, string>): HTMLElement {
  const element = document.createElement("li");
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

it("samples a spring that starts at rest, overshoots when lightly damped, and always ends on its target", () => {
  const lively = springSamples({ stiffness: 230, damping: 19 });
  expect(lively[0]).toBe(0);
  expect(lively[lively.length - 1]).toBe(1);
  expect(Math.max(...lively)).toBeGreaterThan(1.03);
  expect(Math.max(...lively)).toBeLessThan(1.2);
  const firm = springSamples({ stiffness: 320, damping: 36 });
  expect(Math.max(...firm)).toBeLessThan(1.01);
  expect(lively.length).toBeLessThanOrEqual(86);
});

it("drops an estimate card 34px onto its slot under snappy gravity at a constant tilt, stretched down, in 7 frames", () => {
  // g = 2600 * 2.25 = 5850. sqrt(2 * 34 / 5850) = 0.10781 s = 6.47 frames of 16.67 ms, so 7 frames and 8 keyframes in the air.
  const { frames } = estimateFallFrames();
  expect(frames[0].transform).toBe("translateY(-34px) rotate(-7deg)");
  // t = 1/60 s: 2925 * (1/60)^2 = 0.81 px down at 97.5 px/s, stretched 1 + 0.00025 * 97.5 = 1.024 along the fall.
  // Nothing turns it in the air.
  expect(frames[1].transform).toBe("translateY(-33.19px) rotate(90.0deg) scale(1.024, 0.976) rotate(-90.0deg) rotate(-7deg)");
  // t = 5/60: 2925 * 25/3600 = 20.31 down; 487.5 px/s, 1.122 along and 1/1.122 = 0.891 across.
  expect(frames[5].transform).toBe("translateY(-13.69px) rotate(90.0deg) scale(1.122, 0.891) rotate(-90.0deg) rotate(-7deg)");
  // Landing at 5850 * 0.10781 = 630.7 px/s: 1.158 along, 0.864 across.
  expect(frames[7].transform).toBe("translateY(0px) rotate(90.0deg) scale(1.158, 0.864) rotate(-90.0deg) rotate(-7deg)");
  expect(frames[7].transformOrigin).toBe("0% 100%");
});

it("slaps a landed estimate flat about its low corner, faster than it started turning", () => {
  // 120px card: v = 5850 * 0.10781 = 630.7 px/s; w0 = 3 * 630.7 * cos 7deg / 240 = 7.825 rad/s;
  // alpha about 72.6 rad/s², so 0.1222 rad closes in about 0.0148 s: inside one frame, ending flat.
  const { frames, slapSpeed } = estimateFallFrames(120);
  const slap = frames.slice(8);
  expect(slap).toHaveLength(1);
  expect(slap[0].transform).toBe("translateY(0px) rotate(0deg)");
  // The bottom edge's middle at the slap: w * 60, w = 7.825 + 72.6 * 0.0148 = 8.90 rad/s.
  expect(slapSpeed).toBeCloseTo(534, -1);
});

it("squashes a landed estimate as hard as it slapped flat", () => {
  // 120px card: slap speed about 534 px/s = 8.90 px a frame, so squashFor gives 0.1068, flinched twice to 0.2136:
  // the first rebound frame is scale(1 + 0.2136 * 0.6, 1 - 0.2136) = scale(1.128, 0.786).
  const card = document.createElement("div");
  Object.defineProperty(card, "offsetWidth", { value: 120 });
  let frames: Keyframe[] = [];
  card.animate = ((f: Keyframe[]) => ((frames = f), { finished: new Promise(() => {}) })) as unknown as typeof card.animate;
  playEstimateStamp(card);
  const first = frames.find((f) => String(f.transform).startsWith("scale"))!;
  const [x, y] = /scale\(([\d.]+), ([\d.]+)\)/.exec(String(first.transform))!.slice(1).map(Number);
  expect(x).toBeCloseTo(1.128, 2);
  expect(y).toBeCloseTo(0.786, 2);
});

it("hands the card being written to the story it becomes, once, and deals a fresh blank after it", () => {
  const before = new Map([
    ["API", boxAt(0)],
    ["ghost:1", boxAt(200)],
  ]);
  const presentKeys = new Set(["API", "UI", "ghost:2"]);
  const claimedKeys = new Set<string>();
  const story = itemWith({ "data-fan-item": "UI", "data-fan-heir": "ghost:1" });
  const nextBlank = itemWith({ "data-fan-item": "ghost:2", "data-fan-ghost": "" });
  expect(inheritedBox(story, before, presentKeys, claimedKeys)).toEqual(boxAt(200));
  expect(inheritedBox(nextBlank, before, presentKeys, claimedKeys)).toBeUndefined();
  expect(inheritedBox(itemWith({ "data-fan-item": "Late", "data-fan-heir": "ghost:1" }), before, presentKeys, claimedKeys)).toBeUndefined();
});

it("keeps the blank card where it was when a story is removed rather than dealing it again", () => {
  const before = new Map([["ghost:3", boxAt(600)]]);
  const blank = itemWith({ "data-fan-item": "ghost:2", "data-fan-ghost": "" });
  expect(inheritedBox(blank, before, new Set(["ghost:2"]), new Set())).toEqual(boxAt(600));
});

it("measures how much of the round's controls the hand tray covers, and nothing when they are clear", () => {
  expect(coveredHeight({ bottom: 880 }, { top: 800 })).toBe(80);
  expect(coveredHeight({ bottom: 640 }, { top: 800 })).toBe(0);
});

describe("moving the page for the round", () => {
  const area = { top: 0, bottom: 600 };

  it("never moves a control that must stay in view out of the area above the tray", () => {
    expect(permittedScroll(300, [{ top: 100, bottom: 144 }], area)).toBe(88);
    expect(permittedScroll(300, [{ top: 8, bottom: 52 }], area)).toBe(0);
    expect(permittedScroll(40, [{ top: 100, bottom: 144 }], area)).toBe(40);
    expect(permittedScroll(-300, [{ top: 400, bottom: 520 }], area)).toBe(-68);
    expect(permittedScroll(-300, [{ top: -200, bottom: -156 }], area)).toBe(-300);
    expect(permittedScroll(300, [{ top: 500, bottom: 544 }, { top: 60, bottom: 104 }], area)).toBe(48);
    expect(permittedScroll(300, [], area)).toBe(300);
  });

  it("lets the page come back up past something that is not wholly in view to begin with", () => {
    expect(permittedScroll(-100, [{ top: -40, bottom: 260 }], { top: 0, bottom: 182 })).toBe(-100);
    expect(permittedScroll(-100, [{ top: 620, bottom: 664 }], area)).toBe(-100);
    expect(permittedScroll(-100, [{ top: 500, bottom: 544 }], area)).toBe(-44);
  });

  it("works out how far to move for the round: its top when that is cut off, and the primary control before anything else", () => {
    expect(roundScroll(area, { top: 40, bottom: 84 }, { top: -30, bottom: 0 })).toBe(-42);
    expect(roundScroll(area, { top: 40, bottom: 84 }, { top: 10, bottom: 40 })).toBe(0);
    expect(roundScroll(area, { top: 640, bottom: 684 }, null)).toBe(96);
    expect(roundScroll(area, { top: -10, bottom: 34 }, null)).toBe(-22);
    expect(roundScroll({ top: 0, bottom: 182 }, { top: -10, bottom: 34 }, { top: -300, bottom: -240 })).toBe(-136);
  });

  describe("in the page", () => {
    let scrolled: ReturnType<typeof vi.fn>;
    const originalScrollBy = window.scrollBy;
    beforeEach(() => {
      scrolled = vi.fn();
      window.scrollBy = scrolled as unknown as typeof window.scrollBy;
    });
    afterEach(() => {
      window.scrollBy = originalScrollBy;
      document.body.innerHTML = "";
      vi.restoreAllMocks();
    });
    function place(element: HTMLElement, top: number, height: number) {
      element.getBoundingClientRect = () => ({ top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    }

    it("stops short of pushing the round's primary control out of view", () => {
      document.body.innerHTML = `<span data-round-verdict><button>Save</button></span><div id="results"></div><div data-poker-hand style="position:fixed"></div>`;
      place(document.querySelector("button")!, 120, 44);
      place(document.querySelector("[data-poker-hand]")!, 600, 200);
      scrollRoundBy(400);
      expect(scrolled).toHaveBeenCalledWith({ top: 108 });
    });

    it("keeps whatever has focus in view as well", () => {
      document.body.innerHTML = `<button id="focused">Hide the split</button><span data-round-verdict><button>Save</button></span>`;
      const focused = document.querySelector<HTMLElement>("#focused")!;
      place(focused, 40, 44);
      place(document.querySelector("[data-round-verdict] button")!, 300, 44);
      focused.focus();
      scrollRoundBy(400);
      expect(scrolled).toHaveBeenCalledWith({ top: 28 });
    });

    it("does not move the page at all while someone is typing or a dialog is open", () => {
      document.body.innerHTML = `<input id="field" /><dialog open><button id="inside">Cancel</button></dialog><span data-round-verdict><button>Save</button></span>`;
      place(document.querySelector("[data-round-verdict] button")!, 300, 44);
      place(document.querySelector("#field")!, 400, 44);
      place(document.querySelector("#inside")!, 400, 44);
      document.querySelector<HTMLElement>("#field")!.focus();
      scrollRoundBy(200);
      document.querySelector<HTMLElement>("#inside")!.focus();
      scrollRoundBy(200);
      expect(scrolled).not.toHaveBeenCalled();
    });

    it("reaches the round from far down the page when the sticky tray has itself scrolled out of view", () => {
      document.body.innerHTML = `<h2 id="title" tabindex="-1">Ticket</h2><span data-round-verdict><button>Reveal</button></span><div data-poker-hand style="position:sticky"></div>`;
      place(document.querySelector("#title")!, -817, 30);
      place(document.querySelector("[data-round-verdict] button")!, -725, 44);
      place(document.querySelector("[data-poker-hand]")!, -210, 170);
      expect(trayFreeArea()).toEqual({ top: 0, bottom: window.innerHeight - 170 });
      bringRoundIntoView(document.querySelector("#title"));
      expect(scrolled).toHaveBeenCalledWith({ top: -829 });
    });

    it("stops below what is stuck to the top of the page, and ignores it once it scrolls away", () => {
      document.body.innerHTML = `<div data-covers-top style="position:sticky"></div><h2 id="title" tabindex="-1">Ticket</h2><span data-round-verdict><button>Save</button></span><div data-poker-hand></div>`;
      const cover = document.querySelector<HTMLElement>("[data-covers-top]")!;
      place(cover, 0, 60);
      place(document.querySelector("[data-poker-hand]")!, 500, 200);
      expect(trayFreeArea()).toEqual({ top: 60, bottom: 500 });
      place(document.querySelector("#title")!, -40, 30);
      place(document.querySelector("[data-round-verdict] button")!, 0, 44);
      bringRoundIntoView(document.querySelector("#title"));
      expect(scrolled).toHaveBeenLastCalledWith({ top: -112 });
      cover.style.position = "static";
      bringRoundIntoView(document.querySelector("#title"));
      expect(scrolled).toHaveBeenLastCalledWith({ top: -52 });
    });

    it("is not held back after a deal by the control that has focus further down the page", () => {
      document.body.innerHTML = `<h2 id="title" tabindex="-1">Ticket</h2><span data-round-verdict><button>Reveal</button></span><button id="deal">Deal</button>`;
      place(document.querySelector("#title")!, -817, 30);
      place(document.querySelector("[data-round-verdict] button")!, -725, 44);
      const deal = document.querySelector<HTMLElement>("#deal")!;
      place(deal, 500, 44);
      deal.focus();
      bringRoundIntoView(document.querySelector("#title"));
      expect(scrolled).toHaveBeenCalledWith({ top: -829 });
    });

    it("brings a clipped primary control down into view although the focused region is taller than the free area", () => {
      document.body.innerHTML = `<section id="now" tabindex="-1"><span data-round-verdict><button>Reveal</button></span></section><div data-poker-hand style="position:fixed"></div>`;
      const region = document.querySelector<HTMLElement>("#now")!;
      place(region, -40, 300);
      place(document.querySelector("[data-round-verdict] button")!, -10, 44);
      place(document.querySelector("[data-poker-hand]")!, 182, 268);
      region.focus();
      bringRoundIntoView(null, region);
      expect(scrolled).toHaveBeenCalledWith({ top: -22 });
    });

    it("does not push a question's own heading off the top when the whole question fits", () => {
      document.body.innerHTML = `<section id="question"></section><div data-poker-hand></div>`;
      place(document.querySelector("#question")!, 40, 590);
      place(document.querySelector("[data-poker-hand]")!, 600, 200);
      scrollClearOfTray(document.querySelector("#question"));
      expect(scrolled).toHaveBeenCalledWith({ top: 28 });
    });

    it("brings a question clear of the tray only as far as the primary control allows", () => {
      document.body.innerHTML = `<span data-round-verdict><button>Next story</button></span><section id="question"></section><div data-poker-hand></div>`;
      place(document.querySelector("[data-round-verdict] button")!, 60, 44);
      place(document.querySelector("#question")!, 500, 200);
      place(document.querySelector("[data-poker-hand]")!, 600, 200);
      scrollClearOfTray(document.querySelector("#question"));
      expect(scrolled).toHaveBeenCalledWith({ top: 48 });
    });
  });
});

it("deals the blank card in fresh when it shows after being hidden, instead of flying it from the corner", () => {
  const blank = itemWith({ "data-fan-item": "ghost:0", "data-fan-ghost": "" });
  const hidden = new Map([["ghost:0", { left: 0, top: 0, width: 0, height: 0 }]]);
  expect(previousBox(blank, hidden, new Set(["ghost:0"]), new Set())).toBeUndefined();
  const shown = new Map([["ghost:0", boxAt(300)]]);
  expect(previousBox(blank, shown, new Set(["ghost:0"]), new Set())).toEqual(boxAt(300));
});

describe("the in-app reduce toggle", () => {
  it("stops the estimate stamp, the arrival and the squaring with the media query off", () => {
    const animate = vi.fn();
    const card = Object.assign(document.createElement("div"), { animate });
    const ord = Object.assign(document.createElement("i"), { animate });
    ord.setAttribute("data-ord", "");
    card.append(ord);
    document.documentElement.classList.add("reduce");
    try {
      playEstimateStamp(card);
      playArrival(card);
      playSquaring([card], true);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      document.documentElement.classList.remove("reduce");
    }
  });
});
