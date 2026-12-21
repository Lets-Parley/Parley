import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person } from "../lib/api";
import type { ReceivedReaction } from "../lib/useSession";
import { ThrowsProvider } from "./Throws";
import { loadThrowEngine } from "../lib/motion/engine";
import { useThrows } from "../lib/throws";

const sendEmote = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), sendEmote }));
import { Seat } from "./Seat";

const PEOPLE: Person[] = ["carrie", "kyle", "derek", "ann", "levi"].map((userId, i) => ({ userId, name: userId, avatarHue: i * 60, spectator: false, acceptsThrows: true }));
// Heads in a row, 100px apart, radius 24.
const AT: Record<string, number> = { carrie: 100, kyle: 200, derek: 300, ann: 400, levi: 500 };

function Room({ reactions }: { reactions: ReceivedReaction[] }) {
  return (
    <ThrowsProvider sessionId="s" meId="carrie" people={PEOPLE} reactions={reactions} live>
      {PEOPLE.map((p) => <span key={p.userId} data-throw-anchor={p.userId}><span data-face="" /></span>)}
    </ThrowsProvider>
  );
}

// The engine is its own chunk: start every case with it loaded, as a room that has settled has it.
beforeAll(() => loadThrowEngine());

describe("throws on the stage", () => {
  let frames: FrameRequestCallback[] = [];
  let now = 1000;
  // jsdom has no ResizeObserver: each one made is kept, to fire by hand.
  const observers: ResizeObserverCallback[] = [];
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { constructor(cb: ResizeObserverCallback) { observers.push(cb); } observe() {} disconnect() {} });
    frames = [];
    observers.length = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { frames.push(cb); return frames.length; });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const x = AT[this.dataset.throwAnchor ?? ""];
      return (x ? { left: x - 24, top: 176, width: 48, height: 48, right: x + 24, bottom: 224, x: x - 24, y: 176 } : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 }) as DOMRect;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const tick = () => act(() => { now += 16; const run = frames.splice(0); for (const cb of run) cb(now); });
  const ev = (id: string, from: string): ReceivedReaction => ({ id, from, to: "derek", emote: "heart", at: Date.now() });

  it("paints every throw at once, a fourth at a full column too, and kicks every sender", () => {
    const { container, rerender } = render(<Room reactions={[]} />);
    // Three fill Derek's column (it holds three); the fourth arrives while it is full.
    const all = [ev("a", "kyle"), ev("b", "ann"), ev("c", "levi"), ev("d", "carrie")];
    rerender(<Room reactions={all} />);
    // Painted whole on receipt: no throw waits, hidden, for room.
    const discs = [...container.querySelectorAll<HTMLElement>("[data-reaction]")];
    expect(discs.map((d) => [d.dataset.reaction, d.style.opacity])).toEqual([["a", "1"], ["b", "1"], ["c", "1"], ["d", "1"]]);
    tick();
    // Each sender's face springs back from the throw on the first frame.
    for (const id of ["kyle", "ann", "levi", "carrie"]) {
      const face = container.querySelector<HTMLElement>(`[data-throw-anchor="${id}"] [data-face]`)!;
      expect(face.style.transform, id).toMatch(/translateX\((?!0px)-?[\d.]+px\)/);
    }
    // And every disc has left its sender: on the next frame each has moved.
    const before = discs.map((d) => d.style.transform);
    tick();
    discs.forEach((d, i) => expect(d.style.transform, d.dataset.reaction).not.toBe(before[i]));
  });

  it("stops the loop once every disc sleeps, and wakes it for a throw, a scroll and the end of the hold", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { container, rerender } = render(<Room reactions={[]} />);
      const a = ev("a", "kyle");
      rerender(<Room reactions={[a]} />);
      let n = 0;
      while (frames.length && n < 300) { tick(); n++; }
      // At rest on Derek's head: no frame asked for, the disc still shown.
      expect(frames).toHaveLength(0);
      expect(container.querySelector('[data-reaction="a"]')).not.toBeNull();
      // A scroll wakes it, to carry discs with their heads; asleep and unmoved, it stops again.
      act(() => void window.dispatchEvent(new Event("scroll")));
      expect(frames).toHaveLength(1);
      tick();
      expect(frames).toHaveLength(0);
      // The hold's end wakes it: the disc is tipped off and the stage clears.
      now += 5000;
      act(() => void vi.advanceTimersByTime(5000));
      expect(frames).toHaveLength(1);
      n = 0;
      while ((frames.length || container.querySelector("[data-reaction]")) && n < 600) {
        if (!frames.length) { now += 1000; act(() => void vi.advanceTimersByTime(1000)); }
        tick();
        n++;
      }
      expect(container.querySelector("[data-reaction]")).toBeNull();
      expect(frames).toHaveLength(0);
      // A throw at a resting stage wakes it.
      const b = ev("b", "ann");
      rerender(<Room reactions={[a, b]} />);
      n = 0;
      while (frames.length && n < 300) { tick(); n++; }
      expect(frames).toHaveLength(0);
      expect(container.querySelector('[data-reaction="b"]')).not.toBeNull();
      rerender(<Room reactions={[a, b, ev("c", "levi")]} />);
      expect(frames).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["animationstart", "animationend", "animationcancel", "transitionrun", "transitionend", "transitioncancel"])("%s on the page drops the felt's kept style", (type) => {
    const css = window.getComputedStyle;
    let styles = 0;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => { styles++; return css(el, pseudo); });
    const Felt = ({ reactions }: { reactions: ReceivedReaction[] }) => (
      <ThrowsProvider sessionId="s" meId="carrie" people={PEOPLE} reactions={reactions} live>
        <div data-felt="">{PEOPLE.map((p) => <span key={p.userId} data-throw-anchor={p.userId}><span data-face="" /></span>)}</div>
      </ThrowsProvider>
    );
    const { rerender } = render(<Felt reactions={[]} />);
    rerender(<Felt reactions={[ev("a", "kyle")]} />);
    tick();
    styles = 0;
    tick();
    expect(styles).toBe(0);
    act(() => void document.body.dispatchEvent(new Event(type, { bubbles: false })));
    tick();
    expect(styles).toBe(1);
  });

  it("credits the steps skipped at rest: the hold's timer tips the disc off on its first frame awake", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const delays: number[] = [];
    const set = window.setTimeout;
    vi.spyOn(window, "setTimeout").mockImplementation(((cb: () => void, ms?: number) => { delays.push(ms ?? 0); return set(cb, ms); }) as typeof setTimeout);
    try {
      const { container, rerender } = render(<Room reactions={[]} />);
      rerender(<Room reactions={[ev("a", "kyle")]} />);
      let n = 0;
      while (frames.length && n < 300) { tick(); n++; }
      expect(frames).toHaveLength(0);
      const wait = delays.at(-1)!;
      // The timer is the rest of the hold: under the 1100ms hold (x1.15 at most), over nothing.
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThan(1265);
      const disc = container.querySelector<HTMLElement>('[data-reaction="a"]')!;
      const still = disc.style.transform;
      // The clock moves the hold's length; the timer fires; one 60Hz step later the disc has been flicked.
      now += wait;
      act(() => void vi.advanceTimersByTime(wait));
      expect(frames).toHaveLength(1);
      tick();
      tick();
      expect(disc.style.transform).not.toBe(still);
      expect(frames).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves no wake behind when the stage unmounts at rest", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { rerender, unmount } = render(<Room reactions={[]} />);
      rerender(<Room reactions={[ev("a", "kyle")]} />);
      let n = 0;
      while (frames.length && n < 300) { tick(); n++; }
      expect(vi.getTimerCount()).toBe(1);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads each head once a frame, keeps the felt's style until the layout changes, and reads before any write", async () => {
    const log: string[] = [];
    const base = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!;
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute("data-felt")) {
        log.push("read felt");
        return { left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400, x: 0, y: 0 } as DOMRect;
      }
      log.push(`read ${this.dataset.throwAnchor}`);
      return base.call(this);
    });
    const css = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => { log.push("read style"); return css(el, pseudo); });
    const proto = Object.getPrototypeOf(document.body.style);
    const saved = ["transform", "clipPath"].map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)!] as const);
    for (const [k, d] of saved) Object.defineProperty(proto, k, { ...d, set(v: string) { log.push(`write ${k}`); d.set!.call(this, v); } });
    const Felt = ({ reactions }: { reactions: ReceivedReaction[] }) => (
      <ThrowsProvider sessionId="s" meId="carrie" people={PEOPLE} reactions={reactions} live>
        <div data-felt="" style={{ ["--tt-rail" as string]: "8px" }}>
          {PEOPLE.map((p) => <span key={p.userId} data-throw-anchor={p.userId}><span data-face="" /></span>)}
        </div>
      </ThrowsProvider>
    );
    const check = () => {
      const reads = log.filter((l) => l.startsWith("read"));
      expect(reads.filter((l) => l === "read derek")).toHaveLength(1);
      expect(reads.filter((l) => l === "read kyle")).toHaveLength(1);
      const lastRead = log.findLastIndex((l) => l.startsWith("read"));
      const firstWrite = log.findIndex((l) => l.startsWith("write"));
      expect(firstWrite).toBeGreaterThan(-1);
      expect(lastRead).toBeLessThan(firstWrite);
    };
    try {
      const { rerender } = render(<Felt reactions={[]} />);
      // The spawn: four events at Derek share one measure of each head.
      log.length = 0;
      rerender(<Felt reactions={[ev("a", "kyle"), ev("b", "ann"), ev("c", "levi"), ev("d", "carrie")]} />);
      check();
      // The next frame reads every head and the felt again, but keeps the felt's computed style.
      log.length = 0;
      tick();
      check();
      expect(log).toContain("read felt");
      expect(log).not.toContain("read style");
      expect(log).toContain("write clipPath");
      // A scroll, a resize, a node added and a resize seen by the observer each drop it: the next frame reads it again.
      const ro = observers.at(-1)!;
      for (const change of [
        () => act(() => void window.dispatchEvent(new Event("scroll"))),
        () => act(() => void window.dispatchEvent(new Event("resize"))),
        () => act(async () => void document.body.append(document.createElement("i"))),
        () => act(() => ro([], {} as ResizeObserver)),
        () => act(() => void document.dispatchEvent(new Event("animationend"))),
      ]) {
        await change();
        log.length = 0;
        tick();
        check();
        expect(log.filter((l) => l === "read style")).toHaveLength(1);
      }
    } finally {
      for (const [k, d] of saved) Object.defineProperty(proto, k, d);
    }
  });

  // The top bar ends at 56, a strip over the table at 196, and the felt starts at 226 (rail 8). A flight arcs over the
  // page (#1526): while one is in the air the top of the clip is the window's, chrome or not, phone or not.
  it.each([
    ["with chrome over the table", true, 1024, "inset(0px "],
    ["with no chrome", false, 1024, "inset(0px "],
    ["on a phone", true, 390, "inset(0px "],
  ] as const)("the front stage lets flights arc over the page %s", (_, chrome, width, start) => {
    const was = Object.getOwnPropertyDescriptor(window, "innerWidth");
    Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
    const base = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!;
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      const box = (top: number, bottom: number) => ({ left: 0, top, width: 600, height: bottom - top, right: 600, bottom, x: 0, y: top }) as DOMRect;
      if (this.hasAttribute("data-top")) return box(0, 56);
      if (this.hasAttribute("data-strip")) return box(100, 196);
      if (this.hasAttribute("data-felt")) return box(226, 626);
      return base.call(this);
    });
    const Page = ({ reactions }: { reactions: ReceivedReaction[] }) => (
      <ThrowsProvider sessionId="s" meId="carrie" people={PEOPLE} reactions={reactions} live>
        {chrome && <div data-top="" />}
        {chrome && <header data-strip="" />}
        {/* Two boxes deep, as a page header sits over a table's own wrappers. */}
        <div>
          <div>
            <div data-felt="" style={{ ["--tt-rail" as string]: "8px" }}>
              {PEOPLE.map((p) => <span key={p.userId} data-throw-anchor={p.userId}><span data-face="" /></span>)}
            </div>
          </div>
        </div>
      </ThrowsProvider>
    );
    try {
      const { rerender } = render(<Page reactions={[]} />);
      rerender(<Page reactions={[ev("a", "kyle")]} />);
      tick();
      const front = document.querySelector<HTMLElement>('[data-reaction-stage="front"]')!;
      expect(front.style.clipPath.startsWith(start), front.style.clipPath).toBe(true);
    } finally {
      if (was) Object.defineProperty(window, "innerWidth", was);
    }
  });

  it("the front stage clips at the felt's rail once nothing is in flight, and lifts for a flight (the standup)", () => {
    // Measured in the standup at 1024: the heading ends at 106, its line at 126, the button at 119; an empty live region (75..76) sits right before the felt at 142.
    const base = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!;
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      const box = (top: number, bottom: number) => ({ left: 0, top, width: 600, height: bottom - top, right: 600, bottom, x: 0, y: top }) as DOMRect;
      const at: Record<string, [number, number]> = { top: [0, 56], h: [76, 106], line: [108, 126], go: [83, 119], live: [75, 76], felt: [142, 772] };
      const k = this.dataset.k ?? (this.hasAttribute("data-top") ? "top" : this.hasAttribute("data-felt") ? "felt" : "");
      return at[k] ? box(...at[k]) : base.call(this);
    });
    const Page = ({ reactions }: { reactions: ReceivedReaction[] }) => (
      <ThrowsProvider sessionId="s" meId="carrie" people={PEOPLE} reactions={reactions} live>
        <div data-top="" />
        <div>
          <h2 data-k="h">Gathering</h2>
          <p data-k="line">Updates are written before the round</p>
          <button type="button" data-k="go">Start round</button>
          <p data-k="live" aria-live="polite" />
          <div data-felt="" style={{ ["--tt-rail" as string]: "8px" }}>
            {PEOPLE.map((p) => <span key={p.userId} data-throw-anchor={p.userId}><span data-face="" /></span>)}
          </div>
        </div>
      </ThrowsProvider>
    );
    const { rerender } = render(<Page reactions={[]} />);
    rerender(<Page reactions={[ev("a", "kyle")]} />);
    tick();
    const front = document.querySelector<HTMLElement>('[data-reaction-stage="front"]')!;
    // In flight: the window's top.
    expect(front.style.clipPath.startsWith("inset(0px "), front.style.clipPath).toBe(true);
    // Landed over the felt (its seat is at the window's top): the clip closes only to the disc's top, above the felt's
    // top plus rail (142 + 8), so the disc does not pop out.
    for (let i = 0; i < 200 && front.style.clipPath.startsWith("inset(0px "); i++) tick();
    const top = parseFloat(front.style.clipPath.slice(6));
    const disc = document.querySelector<HTMLElement>("[data-reaction]")!;
    const discTop = parseFloat(disc.style.transform.split(",")[1]);
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(150);
    expect(discTop).toBeGreaterThanOrEqual(top);
  });

  it("waits for a seat that commits after its emote, then flies (a catch-up roster)", () => {
    const { rerender, container } = render(<Some ids={["carrie"]} reactions={[]} />);
    // The emote lands before the roster that seats both people commits.
    rerender(<Some ids={["carrie"]} reactions={[ev("a", "kyle")]} />);
    expect(container.querySelector("[data-reaction=a]")).toBeNull();
    rerender(<Some ids={["carrie", "kyle", "derek"]} reactions={[ev("a", "kyle")]} />);
    tick();
    const disc = container.querySelector<HTMLElement>("[data-reaction=a]");
    expect(disc).not.toBeNull();
    expect(disc!.hasAttribute("data-placed")).toBe(false);
    const at = disc!.style.transform;
    tick();
    expect(disc!.style.transform).not.toBe(at);
  });

  const Some = ({ ids, reactions, room = "s", gen = 0 }: { ids: string[]; reactions: ReceivedReaction[]; room?: string; gen?: number }) => (
    <ThrowsProvider sessionId={room} meId="carrie" people={PEOPLE} reactions={reactions} live>
      {ids.map((id) => <span key={`${id}:${gen}`} data-throw-anchor={id}><span data-face="" /></span>)}
    </ThrowsProvider>
  );

  it("drops an event whose target appears only after its lifetime", () => {
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { rerender, container } = render(<Some ids={["kyle"]} reactions={[]} />);
    const late = { ...ev("a", "kyle"), at: clock };
    rerender(<Some ids={["kyle"]} reactions={[late]} />);
    clock += 3001;
    rerender(<Some ids={["kyle", "derek"]} reactions={[late]} />);
    tick();
    tick();
    expect(container.querySelector("[data-reaction=a]")).toBeNull();
  });

  it("a room switch discards the old room's waiting events", () => {
    const { rerender, container } = render(<Some ids={["kyle"]} reactions={[]} />);
    rerender(<Some ids={["kyle"]} reactions={[ev("a", "kyle")]} />);
    rerender(<Some room="t" ids={["kyle", "derek"]} reactions={[]} />);
    tick();
    tick();
    expect(container.querySelector("[data-reaction=a]")).toBeNull();
  });

  it("a room switch mid-spring leaves no spring on a reused avatar", () => {
    const { rerender, container } = render(<Some ids={["kyle", "derek"]} reactions={[]} />);
    rerender(<Some ids={["kyle", "derek"]} reactions={[ev("a", "kyle")]} />);
    tick();
    const face = container.querySelector<HTMLElement>('[data-throw-anchor="kyle"] [data-face]')!;
    expect(face.style.transform).not.toBe("");
    rerender(<Some room="t" ids={["kyle", "derek"]} reactions={[]} />);
    expect(container.querySelector('[data-throw-anchor="kyle"] [data-face]')).toBe(face);
    expect(face.style.transform).toBe("");
    expect(face.style.outline).toBe("");
  });

  const kyleFace = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-throw-anchor="kyle"] [data-face]')!;
  const settle = () => { for (let i = 0; i < 120; i++) tick(); };

  it("lets go of a face once its spring ends", () => {
    const { rerender, container } = render(<Some ids={["kyle", "derek"]} reactions={[]} />);
    rerender(<Some ids={["kyle", "derek"]} reactions={[ev("a", "kyle")]} />);
    tick();
    const face = kyleFace(container);
    settle();
    expect(face.style.transform).toBe("");
    // Written by someone else after the spring: leaving the room must not touch it.
    face.style.transform = "rotate(1deg)";
    rerender(<Some room="t" ids={["kyle", "derek"]} reactions={[]} />);
    expect(face.style.transform).toBe("rotate(1deg)");
  });

  it("a reconnect that replaces an avatar mid-spring releases the old node and leaves the new one unstyled", () => {
    const { rerender, container } = render(<Some ids={["kyle", "derek"]} reactions={[]} />);
    const list = [ev("a", "kyle")];
    rerender(<Some ids={["kyle", "derek"]} reactions={list} />);
    tick();
    const old = kyleFace(container);
    expect(old.style.transform).not.toBe("");
    rerender(<Some ids={["kyle", "derek"]} reactions={list} gen={1} />);
    const fresh = kyleFace(container);
    expect(fresh).not.toBe(old);
    tick();
    expect(old.style.transform).toBe("");
    settle();
    expect(fresh.style.transform).toBe("");
    expect(fresh.style.outline).toBe("");
  });

  it("takes reactions from a feed without re-rendering the seats", () => {
    let list: ReceivedReaction[] = [];
    const subs = new Set<() => void>();
    const feed = { get: () => list, subscribe: (on: () => void) => (subs.add(on), () => void subs.delete(on)) };
    const rendered = vi.fn();
    function Seats() {
      rendered();
      useThrows();
      return <>{PEOPLE.map((p) => <span key={p.userId} data-throw-anchor={p.userId}><span data-face="" /></span>)}</>;
    }
    const seats = <Seats />;
    const { container } = render(<ThrowsProvider sessionId="s" meId="carrie" people={PEOPLE} reactions={feed} live>{seats}</ThrowsProvider>);
    const before = rendered.mock.calls.length;
    act(() => { list = [ev("a", "kyle")]; subs.forEach((on) => on()); });
    expect(container.querySelector("[data-reaction=a]")).not.toBeNull();
    expect(rendered).toHaveBeenCalledTimes(before);
  });
});

describe("announcing other people's throws", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const x = AT[this.dataset.throwAnchor ?? ""];
      return (x ? { left: x - 24, top: 176, width: 48, height: 48, right: x + 24, bottom: 224, x: x - 24, y: 176 } : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 }) as DOMRect;
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const NAMED: Person[] = [["carrie", "Carrie Lawson"], ["kyle", "Kyle Brennan"], ["derek", "Derek Holt"]].map(([userId, name]) => ({ userId, name, avatarHue: 200, spectator: false, acceptsThrows: true }));
  function Named({ reactions, announce, onAnnounce }: { reactions: ReceivedReaction[]; announce?: boolean; onAnnounce?: (on: boolean) => void }) {
    return (
      <ThrowsProvider sessionId="s" meId="carrie" people={NAMED} reactions={reactions} live announceOthers={announce} setAnnounceOthers={onAnnounce}>
        {NAMED.map((p) => <Seat key={p.userId} userId={p.userId} name={p.name} hue={200} me={p.userId === "carrie"} />)}
      </ThrowsProvider>
    );
  }
  const kyleAtDerek: ReceivedReaction = { id: "x1", from: "kyle", to: "derek", emote: "heart", at: 0 };
  const said = (reactions: ReceivedReaction[], announce: boolean) => {
    const { rerender } = render(<Named reactions={[]} announce={announce} />);
    rerender(<Named reactions={reactions} announce={announce} />);
    act(() => void vi.advanceTimersByTime(1500));
    return screen.getByTestId("throw-announcer").textContent;
  };

  it("says a throw between two other people when the setting is on", () => {
    expect(said([kyleAtDerek], true)).toBe("Kyle Brennan threw a heart at Derek Holt.");
  });

  it("says someone else's reaction on their own seat", () => {
    expect(said([{ id: "x2", from: "derek", to: "derek", emote: "party", at: 0 }], true)).toBe("Derek Holt reacted with a party popper.");
  });

  it("stays quiet about others' throws when the setting is off", () => {
    expect(said([kyleAtDerek], false)).toBe("");
  });

  it("drops queued throws between others once the setting is turned off before they are said", () => {
    const { rerender } = render(<Named reactions={[]} announce />);
    rerender(<Named reactions={[kyleAtDerek]} announce />);
    rerender(<Named reactions={[kyleAtDerek]} announce={false} />);
    act(() => void vi.advanceTimersByTime(1500));
    expect(screen.getByTestId("throw-announcer").textContent).toBe("");
  });

  it("says the same sentence again for a repeat, clearing the region first", () => {
    const region = () => screen.getByTestId("throw-announcer").textContent;
    const again = { ...kyleAtDerek, id: "x9" };
    const { rerender } = render(<Named reactions={[]} announce />);
    rerender(<Named reactions={[kyleAtDerek]} announce />);
    act(() => void vi.advanceTimersByTime(1500));
    expect(region()).toBe("Kyle Brennan threw a heart at Derek Holt.");
    rerender(<Named reactions={[kyleAtDerek, again]} announce />);
    // The throttle holds the repeat until 3s after the last sentence; then the region empties and refills.
    act(() => void vi.advanceTimersByTime(2700));
    expect(region()).toBe("");
    act(() => void vi.advanceTimersByTime(100));
    expect(region()).toBe("Kyle Brennan threw a heart at Derek Holt.");
  });

  it("says nothing when the setting goes off between emptying the region and filling it", () => {
    const { rerender } = render(<Named reactions={[]} announce />);
    rerender(<Named reactions={[kyleAtDerek]} announce />);
    // The batch is flushed at 1200ms; the region empties and refills 50ms later.
    act(() => void vi.advanceTimersByTime(1210));
    rerender(<Named reactions={[kyleAtDerek]} announce={false} />);
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.getByTestId("throw-announcer").textContent).toBe("");
  });

  /** Every sentence the region is filled with over `ms`, in order, sampled every 5ms. */
  const spoken = (ms: number) => {
    const out: string[] = [];
    let last = "";
    for (let i = 0; i < ms / 5; i++) {
      act(() => void vi.advanceTimersByTime(5));
      const now = screen.getByTestId("throw-announcer").textContent ?? "";
      if (now && now !== last) out.push(now);
      last = now;
    }
    return out;
  };
  const atMe: ReceivedReaction = { id: "y1", from: "derek", to: "carrie", emote: "laugh", at: 0 };
  const throwAtKyle = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Kyle Brennan/ }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Heart at Kyle" })));
  };

  it("says both your confirmation and an incoming batch that lands just after it", async () => {
    const { rerender } = render(<Named reactions={[]} />);
    rerender(<Named reactions={[atMe]} />);
    act(() => void vi.advanceTimersByTime(1180));
    await throwAtKyle();
    expect(spoken(1500)).toEqual(["You threw a heart at Kyle Brennan.", "Derek Holt threw a laugh at you."]);
  });

  it("says both an incoming batch and your confirmation that lands just after it", async () => {
    const { rerender } = render(<Named reactions={[]} />);
    rerender(<Named reactions={[atMe]} />);
    act(() => void vi.advanceTimersByTime(1220));
    await throwAtKyle();
    expect(spoken(1500)).toEqual(["Derek Holt threw a laugh at you.", "You threw a heart at Kyle Brennan."]);
  });

  /** Sends straight from the room's throws, as many at once as a test needs. */
  function Sender({ go }: { go: (send: (to: string) => Promise<unknown>) => void }) {
    const t = useThrows()!;
    return <button type="button" onClick={() => go((to) => t.send(to, "heart"))}>go</button>;
  }
  const sending = (go: (send: (to: string) => Promise<unknown>) => void) =>
    render(
      <ThrowsProvider sessionId="s" meId="carrie" people={NAMED} reactions={[]} live>
        {NAMED.map((p) => <Seat key={p.userId} userId={p.userId} name={p.name} hue={200} me={p.userId === "carrie"} />)}
        <Sender go={go} />
      </ThrowsProvider>,
    );

  it("says both of two sends that settle in the same batch, in order", async () => {
    sending((send) => void Promise.all([send("kyle"), send("derek")]));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "go" })));
    expect(spoken(1500)).toEqual(["You threw a heart at Kyle Brennan.", "You threw a heart at Derek Holt."]);
  });

  it("keeps only the newest waiting confirmation, so a burst stays short", async () => {
    sending((send) => {
      for (const to of ["kyle", "derek", "derek", "derek", "derek", "derek", "derek", "derek", "derek", "kyle"]) void send(to);
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "go" })));
    // The first is already being said; of the nine that queued behind it, only the newest is,
    // so keeping the oldest waiter would say Derek here.
    expect(spoken(3000)).toEqual(["You threw a heart at Kyle Brennan.", "You threw a heart at Kyle Brennan."]);
  });

  it("drops a sentence that has waited over 3s", async () => {
    sending((send) => void Promise.all([send("kyle"), send("derek")]));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "go" })));
    expect(spoken(100)).toEqual(["You threw a heart at Kyle Brennan."]);
    // The clock jumps while the first is held: the second is stale by its turn.
    vi.setSystemTime(Date.now() + 3100);
    expect(spoken(1500)).not.toContain("You threw a heart at Derek Holt.");
  });

  it("says nothing stale when a suspended tab's write timer resumes", () => {
    const { rerender } = render(<Named reactions={[]} announce />);
    rerender(<Named reactions={[kyleAtDerek]} announce />);
    // Flushed at 1200ms; the region refills 50ms later, but the tab sleeps past 3s first.
    act(() => void vi.advanceTimersByTime(1210));
    vi.setSystemTime(Date.now() + 3100);
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.getByTestId("throw-announcer").textContent).toBe("");
  });

  it("is a checkbox in your own seat menu that saves the choice", () => {
    const onAnnounce = vi.fn();
    render(<Named reactions={[]} announce={false} onAnnounce={onAnnounce} />);
    fireEvent.click(screen.getByRole("button", { name: /Carrie Lawson, you/ }));
    const item = screen.getByRole("menuitemcheckbox", { name: /Announce others' throws/ });
    expect(item.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(item);
    expect(onAnnounce).toHaveBeenCalledWith(true);
  });
});
