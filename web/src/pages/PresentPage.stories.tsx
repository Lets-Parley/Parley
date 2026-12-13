import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { expect, waitFor } from "storybook/test";
import { edgedControls, oneEdge, probe } from "../test/oneEdge";
import { PresentView } from "./PresentPage";
import type { Envelope, Person } from "../lib/api";
import type { ReceivedReaction } from "../lib/useSession";

const people: Person[] = [
  { userId: "carrie", name: "Carrie Lawson", avatarHue: 30, avatarIcon: "ada", spectator: false },
  { userId: "kyle", name: "Kyle Brennan", avatarHue: 200, avatarIcon: "bo", spectator: false },
  { userId: "yolanda", name: "Yolanda Pierce", avatarHue: 120, avatarIcon: "kit", spectator: false },
  { userId: "derek", name: "Derek Holt", avatarHue: 280, avatarIcon: "otto", spectator: false },
  { userId: "meghan", name: "Meghan Fischer", avatarHue: 340, avatarIcon: "mira", spectator: false },
  { userId: "rafael", name: "Rafael Ortiz", avatarHue: 160, spectator: false },
  { userId: "levi", name: "Levi Hartmann", avatarHue: 60, spectator: false },
];
const now = new Date().toISOString();
const room = {
  id: "sess-1", version: 1, facilitatorId: "carrie", facilitatorConnected: true, endedAt: null,
  presence: people.filter((p) => p.userId !== "rafael").map((p) => p.userId), orgSlug: "acme", spaceSlug: "platform-team",
  participants: people, serverTime: now,
};

function poker(revealed: boolean, votes: Record<string, string>, dealt = true): Envelope {
  return {
    ...room, kind: "poker", title: "Sprint 34 planning", phase: "voting", revealed,
    state: {
      deck: { name: "fibonacci", values: ["1", "2", "3", "5", "8", "13", "21", "?", "coffee"], ordinal: false },
      autoReveal: false, openVoting: false, currentStoryId: dealt ? "s1" : null,
      stories: [{
        id: "s1", ref: "PLAT-412", title: "Rotate ingest credentials", notes: "", position: 1, estimate: null, status: "voting",
        votedUserIds: Object.keys(votes), votes: revealed ? Object.entries(votes).map(([userId, value]) => ({ userId, value })) : [],
      }],
    },
  } as unknown as Envelope;
}

function standup(phase: "lobby" | "speaking" | "done", speaker = "yolanda"): Envelope {
  const order = ["kyle", "yolanda", "carrie", "derek", "meghan", "rafael"];
  return {
    ...room, kind: "standup", title: "Daily standup", phase, revealed: false,
    state: {
      entries: order.map((userId, i) => ({ userId, position: i + 1, ready: phase !== "lobby" || i < 2, skipped: phase === "done" && i >= 4, today: phase === "done" ? "x" : "", blockers: phase === "done" && i === 1 ? "x" : "" })),
      currentSpeakerId: phase === "speaking" ? speaker : null, speakerStartedAt: now, secondsPerPerson: 90,
    },
  } as unknown as Envelope;
}

const providers: Decorator = (Story, { globals }) => {
  document.documentElement.setAttribute("data-theme", globals.theme === "dark" ? "dark" : "light");
  return (
    <MemoryRouter>
      <Story />
    </MemoryRouter>
  );
};

const meta = {
  component: PresentView,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    viewport: {
      options: {
        phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        laptop: { name: "Laptop 1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
        wide: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
        projector: { name: "Projector 2560", styles: { width: "2560px", height: "1440px" }, type: "desktop" },
      },
    },
  },
  args: { env: poker(false, { carrie: "5", kyle: "5", derek: "3" }), status: "live", roomUrl: "/session/sess-1" },
} satisfies Meta<typeof PresentView>;
export default meta;
type Story = StoryObj<typeof meta>;

const split = { carrie: "5", kyle: "5", yolanda: "5", derek: "3", meghan: "8" };
const noSidewaysScroll: Story["play"] = async () => {
  await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth);
};

export const Voting: Story = {};
export const Revealed: Story = {
  args: { env: poker(true, split) },
  play: async ({ canvasElement }) => {
    const stats = [...canvasElement.querySelectorAll(".tt-p-stats dt")].map((d) => d.textContent);
    await expect(stats).toEqual(["Most", "Median", "Mean", "Min", "Max"]);
  },
};
export const Consensus: Story = { args: { env: poker(true, { carrie: "5", kyle: "5", yolanda: "5", derek: "5", meghan: "5" }) } };
export const NothingDealt: Story = { args: { env: poker(false, {}, false) } };
export const PokerEnded: Story = { args: { env: { ...poker(true, split), endedAt: now } } };
export const StandupGathering: Story = { args: { env: standup("lobby") } };
export const StandupSpeaking: Story = { args: { env: standup("speaking") } };
export const StandupDone: Story = { args: { env: standup("done") } };
export const StandupEnded: Story = { args: { env: { ...standup("done"), endedAt: now } } };
export const ConnectionLost: Story = { args: { env: poker(true, split), status: "stale" } };
export const CannotBeShown: Story = { args: { env: undefined } };
export const MeetStage: Story = {
  args: { roomUrl: null },
  parameters: { focusCheck: "no-controls" },
  // No control, so nothing carries an edge (#1307).
  play: async ({ canvasElement }) => {
    await expect(edgedControls(canvasElement)).toHaveLength(0);
  },
};
export const RevealedDark: Story = { args: { env: poker(true, split) }, globals: { theme: "dark" } };
export const Wide: Story = { args: { env: poker(true, split) }, globals: { viewport: { value: "wide", isRotated: false } } };
export const Projector: Story = { args: { env: standup("speaking") }, globals: { viewport: { value: "projector", isRotated: false } } };
export const Phone: Story = { args: { env: poker(true, split) }, globals: { viewport: { value: "phone", isRotated: false } }, play: noSidewaysScroll };
export const PhoneStandup: Story = { args: { env: standup("speaking") }, globals: { viewport: { value: "phone", isRotated: false } }, play: noSidewaysScroll };
export const Tie: Story = { args: { env: poker(true, { carrie: "3", kyle: "3", yolanda: "8", derek: "8", meghan: "5" }) } };

/** Plays `then` over `first` after a beat, so the transition itself can be watched and recorded. */
function After({ first, then, ms = 1500 }: { first: Envelope; then: Envelope; ms?: number }) {
  const [env, setEnv] = useState(first);
  useEffect(() => {
    const t = setTimeout(() => setEnv(then), ms);
    return () => clearTimeout(t);
  }, [then, ms]);
  return <PresentView env={env} status="live" roomUrl="/session/sess-1" />;
}
export const RevealPlays: Story = { render: () => <After first={poker(false, split)} then={poker(true, split)} /> };
export const TurnPlays: Story = { render: () => <After first={standup("speaking", "kyle")} then={{ ...standup("speaking", "yolanda"), state: { ...standup("speaking", "yolanda").state, speakerStartedAt: new Date(Date.now() + 1500).toISOString() } } as Envelope} /> };

/** Every seat on the arc ends above the hero and the deck strip, at its viewport, however its name wraps. */
const seatsClear = (width: number): Story["play"] => async ({ canvasElement }) => {
  await expect(window.innerWidth).toBe(width);
  await document.fonts.ready;
  const center = canvasElement.querySelector(".tt-p-center")!.getBoundingClientRect();
  const seats = [...canvasElement.querySelectorAll(".tt-p-arc .tt-p-seat")];
  await expect(seats.length).toBe(5);
  for (const s of seats) await expect(s.getBoundingClientRect().bottom).toBeLessThanOrEqual(center.top);
};
const longNames = people.map((p) => ({ ...p, name: { carrie: "Carrie Lawson-Montgomery", yolanda: "Yolanda Pierce-Whitaker", meghan: "Meghan Fischer-Abernathy" }[p.userId] ?? p.name }));
const cast = (names: Person[]): Envelope => {
  const env = poker(true, split);
  return { ...env, participants: names.filter((p) => p.userId !== "rafael" && p.userId !== "levi") };
};
const clear = (names: Person[], value: string, w: number): Story => ({ args: { env: cast(names) }, globals: { viewport: { value, isRotated: false } }, play: seatsClear(w) });
export const LongNames1440 = clear(longNames, "laptop", 1440);
export const LongNames1920 = clear(longNames, "wide", 1920);
export const LongNames2560 = clear(longNames, "projector", 2560);
export const ShortNames1440 = clear(people, "laptop", 1440);
export const ShortNames1920 = clear(people, "wide", 1920);
export const ShortNames2560 = clear(people, "projector", 2560);

/** Throws arrive on the shared screen a beat apart: a column on Yolanda, Kyle's own reaction, one at Derek. */
function Throwing({ env }: { env: Envelope }) {
  const [reactions, setReactions] = useState<ReceivedReaction[]>([]);
  useEffect(() => {
    const script: [number, Omit<ReceivedReaction, "at">][] = [
      [300, { id: "t1", from: "kyle", to: "yolanda", emote: "heart" }],
      [600, { id: "t2", from: "derek", to: "yolanda", emote: "party" }],
      [900, { id: "t3", from: "kyle", to: "kyle", emote: "laugh" }],
      [1200, { id: "t4", from: "meghan", to: "derek", emote: "thumbs-up" }],
    ];
    const timers = script.map(([ms, r]) => setTimeout(() => setReactions((list) => [...list, { ...r, at: Date.now() }]), ms));
    return () => timers.forEach(clearTimeout);
  }, []);
  return <PresentView env={env} status="live" roomUrl="/session/sess-1" reactions={reactions} />;
}
/** The room's throws engine draws on the display, inside the page: nothing scrolls sideways or opens a menu. */
const throwsDrawn = (width: number): Story["play"] => async ({ canvasElement }) => {
  await expect(window.innerWidth).toBe(width);
  await waitFor(() => expect(canvasElement.querySelector('[data-reaction="t4"]')).not.toBeNull(), { timeout: 4000 });
  // In flight: it moves between two samples and stays on the screen, so a frozen or clipped disc fails.
  const disc = canvasElement.querySelector<HTMLElement>('[data-reaction="t4"]')!;
  const a = disc.getBoundingClientRect();
  await new Promise((r) => setTimeout(r, 120));
  await expect(disc.isConnected).toBe(true);
  await expect(getComputedStyle(disc).opacity).toBe("1");
  const b = disc.getBoundingClientRect();
  await expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeGreaterThan(1);
  // Not hidden by its layer's clip: the disc's center sits inside the stage's inset, if it has one.
  const clip = getComputedStyle(disc.parentElement!).clipPath;
  const inset = /^inset\(([^)]*)\)/.exec(clip)?.[1].split(/\s+/).map(parseFloat);
  if (inset) {
    const [top, right, bottom, left] = inset.length === 4 ? inset : [inset[0], inset[1] ?? inset[0], inset[2] ?? inset[0], inset[1] ?? inset[0]];
    const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
    await expect(cx > left && cx < window.innerWidth - right && cy > top && cy < window.innerHeight - bottom).toBe(true);
  } else {
    await expect(clip).toBe("none");
  }
  for (const r of [a, b]) {
    await expect(r.left).toBeGreaterThanOrEqual(0);
    await expect(r.right).toBeLessThanOrEqual(window.innerWidth);
    await expect(r.top).toBeGreaterThanOrEqual(0);
    await expect(r.bottom).toBeLessThanOrEqual(window.innerHeight);
  }
  await expect(canvasElement.querySelector("[aria-haspopup=menu]")).toBeNull();
  await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth);
};
const throwing = (value: string, w: number, env = poker(false, split)): Story => ({ render: () => <Throwing env={env} />, globals: { viewport: { value, isRotated: false } }, play: throwsDrawn(w) });
export const Throws390 = throwing("phone", 390);
export const Throws1440 = throwing("laptop", 1440);
export const ThrowsStandup1440 = throwing("laptop", 1440, standup("speaking"));

/** Exit is a shared screen's one control, so it is the lead and wears the view's one edge, reconnecting included: it can always act (#1307). */
const exitLeads = (globals: Story["globals"], status: "live" | "stale" = "live"): Story => ({
  args: { env: poker(true, split), status },
  globals,
  play: async ({ canvasElement }) => {
    const exit = await oneEdge(canvasElement, /Exit$/, false);
    // Focused, it keeps the edge under the felt's own ring.
    exit.focus({ focusVisible: true } as FocusOptions);
    const shadow = getComputedStyle(exit).boxShadow;
    await expect(shadow.startsWith(probe(canvasElement, "boxShadow", "var(--tt-edge-piece)"))).toBe(true);
    await expect(shadow.endsWith(probe(canvasElement, "boxShadow", "var(--tt-focus-ring-felt)"))).toBe(true);
  },
});
export const ExitLeads = exitLeads({});
export const ExitLeadsDark = exitLeads({ theme: "dark" });
export const ExitLeadsPhoneDark = exitLeads({ viewport: { value: "phone", isRotated: false }, theme: "dark" });
export const ExitLeadsConnectionLost = exitLeads({}, "stale");
