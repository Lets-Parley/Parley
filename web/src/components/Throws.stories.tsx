import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { Person } from "../lib/api";
import type { ReceivedReaction } from "../lib/useSession";
import { Felt } from "./Felt";
import { PlayingCard } from "./PlayingCard";
import { Seat } from "./Seat";
import { ThrowsProvider } from "./Throws";
import { loadThrowEngine } from "../lib/motion/engine";

const CAST: Person[] = [
  { userId: "carrie", name: "Carrie Lawson", avatarHue: 200, spectator: false, acceptsThrows: true },
  { userId: "kyle", name: "Kyle Brennan", avatarHue: 20, spectator: false, acceptsThrows: true },
  { userId: "derek", name: "Derek Holt", avatarHue: 140, spectator: false, acceptsThrows: true },
  { userId: "rafael", name: "Rafael Ortiz", avatarHue: 50, spectator: false, acceptsThrows: false },
];
const STATE: Record<string, string> = { carrie: "Voted", kyle: "Voted", derek: "Choosing", rafael: "Voted" };

/** A felt of four seats with throws, fed `script` reactions after mount at their offsets (ms). */
function Room({ script = [], children }: { script?: [number, Omit<ReceivedReaction, "at">][]; children?: ReactNode }) {
  const [reactions, setReactions] = useState<ReceivedReaction[]>([]);
  useEffect(() => {
    const timers = script.map(([ms, r]) => setTimeout(() => setReactions((list) => [...list, { ...r, at: Date.now() }]), ms));
    return () => timers.forEach(clearTimeout);
  }, [script]);
  return (
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
      <ThrowsProvider sessionId="story" meId="carrie" people={CAST} reactions={reactions} live>
        <Felt style={{ padding: "150px 24px 48px", display: "flex", flexWrap: "wrap", gap: 40, justifyContent: "center" }}>
          {CAST.map((p) => (
            <Seat key={p.userId} userId={p.userId} name={p.name.split(" ")[0]} hue={p.avatarHue} me={p.userId === "carrie"} state={STATE[p.userId]}>
              <PlayingCard state="back" />
            </Seat>
          ))}
        </Felt>
        {children}
      </ThrowsProvider>
    </div>
  );
}

/** The in-page reduce switch. A passive effect, so it lands after the stage's own motion-preference mirror. */
function Reduced({ children }: { children: ReactNode }) {
  useEffect(() => {
    document.documentElement.classList.add("reduce");
    return () => document.documentElement.classList.remove("reduce");
  }, []);
  return <>{children}</>;
}

const meta = {
  // The engine is its own chunk: a story starts with it loaded, as a settled room has it.
  loaders: [loadThrowEngine],
  component: Room,
  parameters: {
    layout: "fullscreen",
    // The seat button holds the face, whose initials are an aria-hidden mark;
    // the button is named for the person in full ("Kyle Brennan, Voted"), so
    // axe's label-in-name heuristic reads the initials as a visible label.
    a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } },
  },
} satisfies Meta<typeof Room>;
export default meta;
type Story = StoryObj<typeof meta>;

const THROW: [number, Omit<ReceivedReaction, "at">][] = [[300, { id: "t1", from: "kyle", to: "derek", emote: "heart" }]];

/** Kyle throws a heart at Derek: one arc, a landing, a rest, a roll off the head and a fall behind the rail. */
export const ThrowLayer: Story = {
  args: { script: THROW },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.ownerDocument.querySelector('[data-reaction="t1"]')).toBeTruthy());
  },
};
export const ThrowLayerDark: Story = { ...ThrowLayer, globals: { theme: "dark" } };

/** Four reach Derek: a column of three, and the oldest lets go for the fourth. */
export const Stack: Story = {
  args: {
    script: [
      [200, { id: "s1", from: "kyle", to: "derek", emote: "heart" }],
      [700, { id: "s2", from: "derek", to: "derek", emote: "party" }],
      [1200, { id: "s3", from: "carrie", to: "derek", emote: "laugh" }],
      [1700, { id: "s4", from: "rafael", to: "derek", emote: "thumbs-up" }],
    ],
  },
};

/** Your own seat: the emote pops off your avatar and lands on your head. */
export const SelfEmote: Story = { args: { script: [[300, { id: "e1", from: "carrie", to: "carrie", emote: "party" }]] } };
export const SelfEmoteDark: Story = { ...SelfEmote, globals: { theme: "dark" } };

/** Reduced motion: no flight; placed on the head with the thrower's face, held, faded out. */
export const ReducedMotion: Story = {
  render: (args) => <Reduced><Room {...args} /></Reduced>,
  args: { script: THROW },
  play: async ({ canvasElement }) => {
    const disc = () => canvasElement.ownerDocument.querySelector<HTMLElement>('[data-reaction="t1"][data-still]');
    await waitFor(() => expect(disc()?.querySelector("[data-reaction-from]")).toBeTruthy(), { timeout: 3000 });
    // Checked at rest, once its 140ms fade-in is done.
    await waitFor(() => expect(disc()?.style.opacity).toBe("1"));
  },
};

/** Keyboard targeting: Enter opens Kyle's menu, arrows and End move, Escape returns to the seat. */
export const SeatMenuKeyboard: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const kyle = page.getByRole("button", { name: "Kyle Brennan, Voted" });
    kyle.focus();
    await userEvent.keyboard("{Enter}");
    const menu = await page.findByRole("menu", { name: "Kyle Brennan, Voted" });
    await expect(kyle).toHaveAttribute("aria-expanded", "true");
    await expect(within(menu).getByRole("menuitem", { name: "Thumbs up at Kyle" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(within(menu).getByRole("menuitem", { name: "Party at Kyle" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect(within(menu).getByRole("menuitem", { name: "Mute Kyle's throws" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(page.queryByRole("menu")).toBeNull();
    await expect(kyle).toHaveFocus();
  },
};

/** The menu open on Kyle's seat, for the stills. */
export const SeatMenuOpen: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole("button", { name: "Kyle Brennan, Voted" }));
    const menu = await page.findByRole("menu");
    // It fades in over 150ms.
    await waitFor(() => expect(menu).toBeVisible());
  },
};
export const SeatMenuOpenDark: Story = { ...SeatMenuOpen, globals: { theme: "dark" } };

/** Your own menu: react, or stop taking throws. */
export const OwnSeatMenu: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole("button", { name: "Carrie Lawson, you, voted" }));
    const box = await page.findByRole("menuitemcheckbox", { name: /Don't allow throws at me/ });
    await waitFor(() => expect(box).toBeVisible());
  },
};

/** Rafael opted out: the seat shows the slash and the menu says so. */
export const OptedOut: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole("button", { name: "Rafael Ortiz, Voted" }));
    const say = await page.findByText("Rafael isn't taking throws.");
    await waitFor(() => expect(say).toBeVisible());
  },
};

/** A seat joins left of Derek while a disc rests on him: his seat FLIPs 200px right, and the disc rides with his head. */
function FlipRoom() {
  const [joined, setJoined] = useState(false);
  const [reactions, setReactions] = useState<ReceivedReaction[]>([]);
  useEffect(() => {
    const a = setTimeout(() => setReactions([{ id: "f1", from: "kyle", to: "derek", emote: "heart", at: Date.now() }]), 200);
    const b = setTimeout(() => setJoined(true), 1000);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, []);
  return (
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
      <ThrowsProvider sessionId="flip" meId="carrie" people={CAST} reactions={reactions} live>
        <Felt style={{ padding: "150px 24px 48px", display: "flex", gap: 40, justifyContent: "flex-start" }}>
          {CAST.map((p) => (
            <div key={p.userId} style={{ display: "flex", gap: 40 }}>
              {p.userId === "derek" && joined && <div data-joiner="" style={{ width: 160 }} />}
              <div style={p.userId === "derek" && joined ? ({ "--flip-dx": "-200px", animation: "seat-flip-release 260ms linear both" } as CSSProperties) : undefined}>
                <Seat userId={p.userId} name={p.name.split(" ")[0]} hue={p.avatarHue} me={p.userId === "carrie"} state={STATE[p.userId]}>
                  <PlayingCard state="back" />
                </Seat>
              </div>
            </div>
          ))}
        </Felt>
      </ThrowsProvider>
    </div>
  );
}

export const FlipCarriesDisc: Story = {
  render: () => <FlipRoom />,
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    const cx = (el: Element | null) => { const r = el!.getBoundingClientRect(); return r.left + r.width / 2; };
    await waitFor(() => expect(doc.querySelector("[data-joiner]")).toBeTruthy(), { timeout: 2000, interval: 5 });
    const head = () => doc.querySelector('[data-seat-av][data-throw-anchor="derek"]') ?? doc.querySelector('[data-throw-anchor="derek"]');
    const gap = () => Math.abs(cx(doc.querySelector('[data-reaction="f1"]')) - cx(head()));
    // Mid-slide (about 130ms of 260): the disc rides with the head, not where the slide began.
    await new Promise((r) => setTimeout(r, 130));
    await expect(gap()).toBeLessThan(40);
    // After the slide, it sits over Derek's head where it ended.
    await new Promise((r) => setTimeout(r, 220));
    await expect(gap()).toBeLessThan(30);
  },
};

/**
 * A disc placed asleep on Derek while his seat glides 200px under a delayed Web Animation (no CSS event fires for
 * one): the stage keeps running while the felt animates, so the disc rides along instead of resting where it landed.
 */
export const FeltAnimationCarriesDisc: Story = {
  args: { script: [[300, { id: "g1", from: "ghost", to: "derek", emote: "heart" }]] },
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    const cx = (el: Element | null) => { const r = el!.getBoundingClientRect(); return r.left + r.width / 2; };
    await waitFor(() => expect(doc.querySelector('[data-reaction="g1"]')).toBeTruthy(), { timeout: 2000, interval: 5 });
    const head = () => doc.querySelector('[data-seat-av][data-throw-anchor="derek"]') ?? doc.querySelector('[data-throw-anchor="derek"]');
    const seat = head()!.closest("[data-felt] > *")!;
    await new Promise((r) => setTimeout(r, 100));
    // A delayed glide, as the reveal's row grow waits for the hand to leave: the disc is asleep before the seat moves,
    // and nothing but the running animation says the head is about to.
    seat.animate({ transform: ["translateX(0)", "translateX(200px)"] }, { duration: 300, delay: 500, fill: "both" });
    // 850ms after placement: two thirds into the glide, before the shortest hold (935ms) ends.
    await new Promise((r) => setTimeout(r, 750));
    await expect(Math.abs(cx(doc.querySelector('[data-reaction="g1"]')) - cx(head()))).toBeLessThan(30);
  },
};

/**
 * A throw from someone with no seat on screen is placed on Derek's head, asleep from the start: the stage asks for
 * no frames while it rests, then wakes for its hold's end and the roll off.
 */
export const RestStopsFrames: Story = {
  args: { script: [[300, { id: "p1", from: "ghost", to: "derek", emote: "heart" }]] },
  play: async ({ canvasElement }) => {
    const win = canvasElement.ownerDocument.defaultView!;
    const doc = canvasElement.ownerDocument;
    let calls = 0;
    const raf = win.requestAnimationFrame.bind(win);
    win.requestAnimationFrame = (cb) => { calls++; return raf(cb); };
    try {
      await waitFor(() => expect(doc.querySelector('[data-reaction="p1"]')).toBeTruthy(), { timeout: 2000 });
      const windows: number[] = [];
      for (let i = 0; i < 25; i++) {
        calls = 0;
        await new Promise((r) => setTimeout(r, 100));
        windows.push(doc.querySelector('[data-reaction="p1"]') ? calls : -1);
      }
      // At rest: some 300ms of the hold with the disc on the head and not one frame asked for.
      const rest = windows.findIndex((c, i) => c === 0 && windows[i + 1] === 0 && windows[i + 2] === 0);
      await expect(rest).toBeGreaterThan(-1);
    } finally {
      win.requestAnimationFrame = raf;
    }
  },
};
