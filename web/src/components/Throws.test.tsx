import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person } from "../lib/api";
import type { ReceivedReaction } from "../lib/useSession";
import { ThrowsProvider } from "./Throws";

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
});
