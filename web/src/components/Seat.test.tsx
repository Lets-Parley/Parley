import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ sendEmote: vi.fn(), setThrowPref: vi.fn(), setThrowsEnabled: vi.fn() }));
vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), sendEmote: api.sendEmote, setThrowPref: api.setThrowPref, setThrowsEnabled: api.setThrowsEnabled }));
const pref = vi.hoisted(() => ({ calm: false, reduced: false }));
vi.mock("../lib/motionPreference", () => ({ useMotionPreference: () => ({ reduced: pref.reduced, calm: pref.calm || pref.reduced, setCalm: () => {} }) }));

import { ApiError, type Person } from "../lib/api";
import type { ReceivedReaction } from "../lib/useSession";
import { Seat } from "./Seat";
import { ThrowsProvider } from "./Throws";

const person = (userId: string, name: string, acceptsThrows = true): Person => ({ userId, name, avatarHue: 200, spectator: false, acceptsThrows });
const PEOPLE = [person("carrie", "Carrie Nakamura"), person("kyle", "Kyle Brennan"), person("rafael", "Rafael Delgado", false)];

function Room({ reactions = [], people = PEOPLE, children }: { reactions?: ReceivedReaction[]; people?: Person[]; children?: ReactNode }) {
  return (
    <ThrowsProvider sessionId="s1" meId="carrie" people={people} reactions={reactions} live>
      {children ?? (
        <>
          <Seat userId="carrie" name="Carrie" hue={1} me state="Voted" />
          <Seat userId="kyle" name="Kyle" hue={2} state="Voted" />
          <Seat userId="rafael" name="Rafael" hue={3} state="Choosing" />
        </>
      )}
    </ThrowsProvider>
  );
}
const r = (id: string, from: string, to: string, emote: ReceivedReaction["emote"] = "heart"): ReceivedReaction => ({ id, from, to, emote, at: Date.now() });
const discs = () => document.querySelectorAll("[data-reaction]");

beforeEach(() => {
  api.sendEmote.mockReset().mockResolvedValue(undefined);
  api.setThrowPref.mockReset().mockResolvedValue(undefined);
  api.setThrowsEnabled.mockReset().mockResolvedValue(undefined);
  pref.calm = false;
  pref.reduced = false;
  localStorage.clear();
  // jsdom lays nothing out: give every seat a 46px head, side by side.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const i = ["carrie", "kyle", "rafael"].indexOf(this.getAttribute("data-throw-anchor") ?? "");
    const x = i < 0 ? 0 : 100 + i * 120;
    return { left: x, top: 200, right: x + 46, bottom: 246, width: i < 0 ? 0 : 46, height: 46, x, y: 200, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

describe("seat menu", () => {
  it("is a button named Name, status that opens a menu with the emoji row and Mute", () => {
    render(<Room />);
    const kyle = screen.getByRole("button", { name: "Kyle Brennan, Voted" });
    expect(kyle.getAttribute("aria-haspopup")).toBe("menu");
    expect(kyle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(kyle);
    expect(kyle.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu", { name: "Kyle Brennan, Voted" });
    const items = [...menu.querySelectorAll("[role=menuitem]")].map((e) => e.getAttribute("aria-label") ?? e.textContent);
    expect(items).toEqual(["Thumbs up at Kyle", "Party at Kyle", "Laugh at Kyle", "Thinking at Kyle", "Heart at Kyle", "Mute Kyle's throws"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Thumbs up at Kyle");
  });

  it("moves with arrows, Home and End; Escape closes back to the seat; Tab closes", () => {
    render(<Room />);
    const kyle = screen.getByRole("button", { name: "Kyle Brennan, Voted" });
    fireEvent.click(kyle);
    const menu = screen.getByRole("menu");
    const focused = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
    fireEvent.keyDown(menu, { key: "ArrowRight" });
    expect(focused()).toBe("Party at Kyle");
    fireEvent.keyDown(menu, { key: "ArrowLeft" });
    fireEvent.keyDown(menu, { key: "ArrowLeft" });
    expect(focused()).toBe("Mute Kyle's throws");
    fireEvent.keyDown(menu, { key: "Home" });
    expect(focused()).toBe("Thumbs up at Kyle");
    fireEvent.keyDown(menu, { key: "End" });
    expect(focused()).toBe("Mute Kyle's throws");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(kyle);
    fireEvent.click(kyle);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Tab" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("throws, closes back to the seat, and reopens on the last emoji used", async () => {
    render(<Room />);
    const kyle = screen.getByRole("button", { name: "Kyle Brennan, Voted" });
    fireEvent.click(kyle);
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Heart at Kyle" })));
    expect(api.sendEmote).toHaveBeenCalledWith("s1", "heart", "kyle");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(kyle);
    await waitFor(() => expect(screen.getByTestId("throw-announcer").textContent).toBe("You threw a heart at Kyle Brennan."));
    fireEvent.click(kyle);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Heart at Kyle");
  });

  it("says a refusal inside the open menu", async () => {
    api.sendEmote.mockRejectedValue(new ApiError(429, "too many emotes", 4, undefined, { limit: "pair" }));
    render(<Room />);
    fireEvent.click(screen.getByRole("button", { name: "Kyle Brennan, Voted" }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Party at Kyle" })));
    expect(screen.getByRole("menu").closest("[data-seat-menu]")!.querySelector("[role=status]")?.textContent).toBe("That's plenty for Kyle. Again in 4s.");
  });

  it("says a seatless thrower must take a seat", async () => {
    api.sendEmote.mockRejectedValue(new ApiError(403, "take a seat to throw", undefined, undefined, { error: "take a seat to throw" }));
    render(<Room />);
    fireEvent.click(screen.getByRole("button", { name: "Kyle Brennan, Voted" }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Party at Kyle" })));
    expect(screen.getByRole("menu").closest("[data-seat-menu]")!.querySelector("[role=status]")?.textContent).toBe("Take a seat to throw.");
  });

  it("an opted-out person shows the slash, is described, and offers only Mute", () => {
    render(<Room />);
    const rafael = screen.getByRole("button", { name: "Rafael Delgado, Choosing" });
    expect(document.getElementById(rafael.getAttribute("aria-describedby")!)?.textContent).toBe("Not taking throws");
    fireEvent.click(rafael);
    const menu = screen.getByRole("menu");
    expect(menu.closest("[data-seat-menu]")!.querySelector("[role=status]")?.textContent).toBe("Rafael isn't taking throws.");
    expect([...menu.querySelectorAll("[role=menuitem]")].map((e) => e.textContent)).toEqual(["Mute Rafael's throws"]);
  });

  it("your own seat reacts and holds the opt-out", async () => {
    render(<Room />);
    fireEvent.click(screen.getByRole("button", { name: "Carrie Nakamura, you, voted" }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Party" })));
    expect(api.sendEmote).toHaveBeenCalledWith("s1", "party", undefined);
    fireEvent.click(screen.getByRole("button", { name: "Carrie Nakamura, you, voted" }));
    const box = screen.getByRole("menuitemcheckbox", { name: /Don't allow throws at me/ });
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(box);
    expect(api.setThrowPref).toHaveBeenCalledWith("s1", false);
    expect(localStorage.getItem("parley:throws:optout:carrie")).toBe("1");
  });

  it("a device opt-in never undoes this room's opt-out; a device opt-out starts a new room once", () => {
    const me = (accepts: boolean) => [person("carrie", "Carrie Nakamura", accepts), ...PEOPLE.slice(1)];
    localStorage.setItem("parley:throws:optout:carrie", "0");
    const { unmount } = render(<Room people={me(false)} />);
    expect(api.setThrowPref).not.toHaveBeenCalled();
    unmount();
    localStorage.clear();
    localStorage.setItem("parley:throws:optout:carrie", "1");
    render(<Room people={me(true)} />).unmount();
    expect(api.setThrowPref).toHaveBeenCalledWith("s1", false);
    // Seen in this room already: the server's value stands.
    api.setThrowPref.mockClear();
    render(<Room people={me(true)} />).unmount();
    expect(api.setThrowPref).not.toHaveBeenCalled();
    // Another person on this browser does not inherit it.
    localStorage.setItem("parley:throws:optout", "1");
    render(<ThrowsProvider sessionId="s2" meId="kyle" people={PEOPLE} reactions={[]} live><Seat userId="kyle" name="Kyle" hue={2} me /></ThrowsProvider>);
    expect(api.setThrowPref).not.toHaveBeenCalled();
  });

  it("says when the opt-out could not be saved", async () => {
    api.setThrowPref.mockRejectedValue(new Error("offline"));
    render(<Room />);
    fireEvent.click(screen.getByRole("button", { name: "Carrie Nakamura, you, voted" }));
    await act(async () => fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Don't allow throws at me/ })));
    await waitFor(() => expect(screen.getByTestId("throw-announcer").textContent).toBe("Couldn't change that. Try again."));
  });

  it("the facilitator holds the room switch; while off, nobody can be thrown at", () => {
    const seats = (on: boolean, canSwitch: boolean) => (
      <ThrowsProvider sessionId="s1" meId="carrie" people={PEOPLE} reactions={[]} live throwsOn={on} canSwitch={canSwitch}>
        <Seat userId="carrie" name="Carrie" hue={1} me state="Voted" />
        <Seat userId="kyle" name="Kyle" hue={2} state="Voted" />
      </ThrowsProvider>
    );
    const { rerender } = render(seats(true, false));
    fireEvent.click(screen.getByRole("button", { name: "Carrie Nakamura, you, voted" }));
    expect(screen.queryByRole("menuitemcheckbox", { name: /Allow throws in this room/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    rerender(seats(true, true));
    fireEvent.click(screen.getByRole("button", { name: "Carrie Nakamura, you, voted" }));
    const box = screen.getByRole("menuitemcheckbox", { name: /Allow throws in this room/ });
    expect(box.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(box);
    expect(api.setThrowsEnabled).toHaveBeenCalledWith("s1", false);
    rerender(seats(false, true));
    fireEvent.click(screen.getByRole("button", { name: "Kyle Brennan, Voted" }));
    const menu = screen.getByRole("menu");
    expect(menu.closest("[data-seat-menu]")!.querySelector("[role=status]")?.textContent).toBe("Throws are off in this room.");
    expect([...menu.querySelectorAll("[role=menuitem]")].map((e) => e.textContent)).toEqual(["Mute Kyle's throws"]);
  });

  it("is a plain avatar outside a room with throws", () => {
    render(<Seat userId="kyle" name="Kyle" hue={2} state="Voted" />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("reaction stage", () => {
  it("keeps the first disc when a second arrives 1.1s later (#1129 cut off)", () => {
    const first = r("a", "kyle", "kyle");
    const { rerender } = render(<Room reactions={[first]} />);
    // Mounted with it already received: not run again.
    expect(discs()).toHaveLength(0);
    rerender(<Room reactions={[first, r("b", "kyle", "kyle")]} />);
    rerender(<Room reactions={[first, r("b", "kyle", "kyle"), r("c", "kyle", "kyle", "party")]} />);
    expect([...discs()].map((d) => d.getAttribute("data-reaction"))).toEqual(["b", "c"]);
  });

  it("a seat remount neither replays nor cuts a live disc (#1129 replay)", () => {
    const { rerender } = render(<Room reactions={[]} />);
    const live = [r("a", "kyle", "carrie")];
    rerender(<Room reactions={live} />);
    const disc = discs()[0];
    expect(disc).toBeTruthy();
    rerender(<Room reactions={live}><Seat key="again" userId="carrie" name="Carrie" hue={1} me /><Seat key="k2" userId="kyle" name="Kyle" hue={2} /></Room>);
    expect(discs()).toHaveLength(1);
    expect(discs()[0]).toBe(disc);
  });

  it("a re-render never moves a live disc off its painted position", () => {
    const q: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => q.push(cb));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    let t = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => t);
    const a = r("a", "kyle", "rafael");
    const { rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[a]} />);
    // 16ms frames against 16.67ms steps: painted between two steps, never on one.
    for (let i = 0; i < 10; i++) { t += 16; act(() => q.splice(0).forEach((cb) => cb(t))); }
    const span = () => (document.querySelector('[data-reaction="a"]') as HTMLElement).style.transform;
    const painted = span();
    // A second disc arriving re-renders the stage; the first stays where it was painted.
    rerender(<Room reactions={[a, r("b", "carrie", "kyle")]} />);
    expect(span()).toBe(painted);
  });

  it("a landing rings once, even after the disc moves to the fall layer", () => {
    const q: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => q.push(cb));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    let t = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => t);
    const buzz = vi.fn();
    Object.defineProperty(navigator, "vibrate", { value: buzz, configurable: true });
    const { rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[r("a", "kyle", "carrie")]} />);
    let fell = false;
    for (let i = 0; i < 900 && q.length; i++) {
      t += 16; act(() => q.splice(0).forEach((cb) => cb(t)));
      fell ||= !!document.querySelector('[data-reaction-stage="back"] [data-reaction="a"]');
    }
    expect(fell).toBe(true);
    expect(buzz).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(navigator, "vibrate");
  });

  it("a throw from someone with no seat on screen is placed, not flown from the target", () => {
    const q: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => q.push(cb));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    let t = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => t);
    const { rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[r("g", "ghost", "kyle")]} />);
    // The thrower's seat may still be committing: it is waited for briefly, then placed.
    expect(document.querySelector('[data-reaction="g"]')).toBeNull();
    for (let i = 0; i < 20; i++) { t += 16; act(() => q.splice(0).forEach((cb) => cb(t))); }
    expect(document.querySelector('[data-reaction="g"]')!.hasAttribute("data-placed")).toBe(true);
  });

  it("draws one disc for a duplicate id", () => {
    const { rerender } = render(<Room reactions={[]} />);
    const a = r("a", "kyle", "carrie");
    rerender(<Room reactions={[a, { ...a }]} />);
    expect(discs()).toHaveLength(1);
  });

  it("drops a muted person's throws before drawing", () => {
    localStorage.setItem("parley:throws:muted", JSON.stringify(["kyle"]));
    const { rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[r("a", "kyle", "carrie")]} />);
    expect(discs()).toHaveLength(0);
  });

  it("Calm places a throw not involving you at rest, with no flight and no fade; yours still fly", () => {
    pref.calm = true;
    const { rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[r("a", "kyle", "rafael"), r("b", "kyle", "carrie")]} />);
    const [others, mine] = discs();
    expect(others.hasAttribute("data-placed")).toBe(true);
    expect(others.hasAttribute("data-still")).toBe(false);
    expect((others as HTMLElement).style.opacity).toBe("1");
    expect(mine.hasAttribute("data-placed")).toBe(false);
  });

  it("reduced motion places every disc at rest and shows who threw it", () => {
    pref.reduced = true;
    const { rerender } = render(<Room reactions={[]} />);
    rerender(<Room reactions={[r("a", "kyle", "carrie")]} />);
    expect(discs()[0].hasAttribute("data-still")).toBe(true);
    expect(discs()[0].querySelector("[data-reaction-from]")).toBeTruthy();
  });
});
