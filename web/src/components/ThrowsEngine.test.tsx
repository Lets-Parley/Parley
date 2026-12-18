import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person } from "../lib/api";
import { REACTION_TTL_MS, type ReceivedReaction } from "../lib/useSession";

// The engine chunk, held until a case opens it (or fails it).
const gate = { requested: 0, fail: false, open: () => {}, wait: Promise.resolve() };

const PEOPLE: Person[] = ["carrie", "kyle", "derek"].map((userId, i) => ({ userId, name: userId, avatarHue: i * 60, spectator: false, acceptsThrows: true }));
const AT: Record<string, number> = { carrie: 100, kyle: 200, derek: 300 };

describe("the throw engine loads on its own", () => {
  let Throws: typeof import("./Throws");
  let Engine: typeof import("../lib/motion/engine");
  let frames: FrameRequestCallback[] = [];
  let now = 1000;
  const reducedQuery = (on: boolean) => {
    const base = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation((q) => ({ ...base(q), matches: q.includes("reduce") ? on : base(q).matches }));
  };
  beforeEach(async () => {
    gate.requested = 0;
    gate.fail = false;
    gate.wait = new Promise<void>((r) => (gate.open = r));
    vi.resetModules();
    vi.doMock("../lib/motion/throw", async (orig) => {
      gate.requested++;
      await gate.wait;
      if (gate.fail) throw new Error("chunk failed");
      return orig();
    });
    Throws = await import("./Throws");
    Engine = await import("../lib/motion/engine");
    frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { frames.push(cb); return frames.length; });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const x = AT[this.dataset.throwAnchor ?? ""];
      return (x ? { left: x - 24, top: 176, width: 48, height: 48, right: x + 24, bottom: 224, x: x - 24, y: 176 } : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 }) as DOMRect;
    });
  });
  afterEach(() => {
    gate.open();
    vi.restoreAllMocks();
  });
  const tick = () => act(() => { now += 16; const run = frames.splice(0); for (const cb of run) cb(now); });
  const settle = () => act(async () => { gate.open(); await Engine.loadThrowEngine(); });
  function Room({ reactions, throwsOn = true }: { reactions: ReceivedReaction[]; throwsOn?: boolean }) {
    return (
      <Throws.ThrowsProvider sessionId="s" meId="carrie" people={PEOPLE} reactions={reactions} live throwsOn={throwsOn}>
        {PEOPLE.map((p) => <span key={p.userId} data-throw-anchor={p.userId}><span data-face="" /></span>)}
      </Throws.ThrowsProvider>
    );
  }
  // Received past its lifetime: only the wait on the engine may keep it.
  const late = (id: string): ReceivedReaction => ({ id, from: "kyle", to: "derek", emote: "heart", at: Date.now() - REACTION_TTL_MS - 1000 });

  it("is fetched when the room mounts, and holds a throw past its lifetime until it arrives, then flies it", async () => {
    const { container, rerender } = render(<Room reactions={[]} />);
    await act(async () => {});
    expect(gate.requested).toBe(1);
    rerender(<Room reactions={[late("a")]} />);
    tick();
    tick();
    expect(container.querySelector("[data-reaction]")).toBeNull();
    await settle();
    tick();
    const disc = container.querySelector<HTMLElement>('[data-reaction="a"]');
    expect(disc).not.toBeNull();
    expect(disc!.dataset.still).toBeUndefined();
  });

  it("shows held throws still when the engine fails, and says so once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    gate.fail = true;
    const { container, rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[late("a")]} />);
    await settle();
    tick();
    // After the failure nothing waits: a fresh throw shows still at once.
    rerender(<Room reactions={[late("a"), { ...late("b"), at: Date.now() }]} />);
    tick();
    const discs = [...container.querySelectorAll<HTMLElement>("[data-reaction]")];
    expect(discs.map((d) => [d.dataset.reaction, d.dataset.still])).toEqual([["a", "true"], ["b", "true"]]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the engine arrives after the stage has gone", async () => {
    const { rerender, unmount } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[late("a")]} />);
    unmount();
    const raf = vi.mocked(window.requestAnimationFrame);
    raf.mockClear();
    await settle();
    expect(raf).not.toHaveBeenCalled();
  });

  it("never needs the engine under reduced motion", async () => {
    reducedQuery(true);
    const { container, rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[{ ...late("a"), at: Date.now() }]} />);
    await act(async () => {});
    expect(gate.requested).toBe(0);
    expect(container.querySelector<HTMLElement>('[data-reaction="a"]')?.dataset.still).toBe("true");
  });

  it("drops a held throw once throws are switched off, and keeps a held self reaction", async () => {
    const self: ReceivedReaction = { ...late("s"), from: "derek" };
    const { container, rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[late("a"), self]} />);
    rerender(<Room reactions={[late("a"), self]} throwsOn={false} />);
    tick();
    await settle();
    tick();
    expect([...container.querySelectorAll<HTMLElement>("[data-reaction]")].map((d) => d.dataset.reaction)).toEqual(["s"]);
  });

  it("ages a held throw from the engine's arrival, so one whose seat never mounts is dropped and the loop stops", async () => {
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[{ ...late("g"), to: "ghost" }]} />);
    await settle();
    tick();
    expect(frames.length).toBe(1);
    clock += REACTION_TTL_MS + 1;
    tick();
    tick();
    expect(frames.length).toBe(0);
  });

  it("retries the load on the next mount after a failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    gate.fail = true;
    const first = render(<Room reactions={[]} />);
    await settle();
    expect(Engine.throwEngine.failed).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    first.unmount();
    gate.fail = false;
    // Only the second mount may ask again: nothing below calls the loader itself.
    render(<Room reactions={[]} />);
    await act(() => vi.waitFor(() => expect(Engine.throwEngine.failed).toBe(false)));
    expect(gate.requested).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
