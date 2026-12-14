import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person } from "../lib/api";
import type { ReceivedReaction } from "../lib/useSession";
import { ThrowsProvider } from "./Throws";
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

describe("throws on the stage", () => {
  let frames: FrameRequestCallback[] = [];
  let now = 1000;
  beforeEach(() => {
    frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { frames.push(cb); return frames.length; });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const x = AT[this.dataset.throwAnchor ?? ""];
      return (x ? { left: x - 24, top: 176, width: 48, height: 48, right: x + 24, bottom: 224, x: x - 24, y: 176 } : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 }) as DOMRect;
    });
  });
  afterEach(() => vi.restoreAllMocks());
  const tick = () => act(() => { now += 16; const run = frames.splice(0); for (const cb of run) cb(now); });
  const ev = (id: string, from: string): ReceivedReaction => ({ id, from, to: "derek", emote: "heart", at: 0 });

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

  it("reads each head once a frame, and every read before any write", () => {
    const { rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[ev("a", "kyle"), ev("b", "ann"), ev("c", "levi"), ev("d", "carrie")]} />);
    tick();
    const log: string[] = [];
    const rect = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!;
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      log.push(`read ${this.dataset.throwAnchor}`);
      return rect.call(this);
    });
    const proto = Object.getPrototypeOf(document.body.style);
    const style = Object.getOwnPropertyDescriptor(proto, "transform")!;
    Object.defineProperty(proto, "transform", { ...style, set(v: string) { log.push("write"); style.set!.call(this, v); } });
    try {
      tick();
    } finally {
      Object.defineProperty(proto, "transform", style);
    }
    const reads = log.filter((l) => l.startsWith("read"));
    expect(reads.filter((l) => l === "read derek")).toHaveLength(1);
    expect(log.lastIndexOf(reads.at(-1)!)).toBeLessThan(log.indexOf("write"));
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
