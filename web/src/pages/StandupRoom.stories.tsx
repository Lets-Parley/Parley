import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, waitFor } from "storybook/test";
import { StandupRoom, type StandupEntry } from "./StandupRoom";
import { ToastProvider } from "../lib/ui";
import type { Envelope, Person } from "../lib/api";

const people: Person[] = [
  { userId: "carrie", name: "Carrie Lawson", avatarHue: 30, avatarIcon: "ada", spectator: false },
  { userId: "kyle", name: "Kyle Brennan", avatarHue: 200, avatarIcon: "bo", spectator: false },
  { userId: "yolanda", name: "Yolanda Pierce", avatarHue: 120, avatarIcon: "kit", spectator: false },
  { userId: "derek", name: "Derek Holt", avatarHue: 280, avatarIcon: "otto", spectator: false },
  { userId: "meghan", name: "Meghan Fischer", avatarHue: 340, avatarIcon: "mira", spectator: false },
];
const updates: [string, string, string][] = [
  ["Closed the flaky login test.", "Pairing with Derek on the export.", ""],
  ["Reviewed the billing PR.", "Shipping the invoice fix.", "Waiting on the staging database."],
  ["Wrote the onboarding copy.", "Usability session at two.", ""],
  ["Profiled the search page.", "Cutting the slow query.", ""],
  ["", "Catching up after leave.", ""],
];
const now = new Date().toISOString();

function env(phase: "lobby" | "speaking" | "done", n = people.length, ready = (i: number) => i < 3): Envelope {
  const entries: StandupEntry[] = people.slice(0, n).map((p, i) => ({
    userId: p.userId, yesterday: updates[i][0], today: updates[i][1], blockers: updates[i][2],
    position: i + 1, skipped: i === 4, ready: phase !== "lobby" || ready(i), postedAt: now,
  }));
  return {
    id: "sess-1", kind: "standup", title: "Daily standup", phase, revealed: false, version: 1,
    facilitatorId: "carrie", facilitatorConnected: true, endedAt: null,
    presence: people.map((p) => p.userId), orgSlug: "acme", spaceSlug: "platform",
    participants: people.slice(0, Math.max(n, 1)), serverTime: now,
    state: { entries, currentSpeakerId: phase === "speaking" && n > 1 ? "kyle" : null, speakerStartedAt: now, secondsPerPerson: 90, kudos: [], changes: [] } as unknown as Envelope["state"],
  };
}

const providers: Decorator = (Story, { globals }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["standup-trend", "acme", "platform"], { weeks: [
    ...["09-07", "09-14", "09-21", "09-28", "10-05", "10-12"].map((d) => ({ weekStart: `2026-${d}`, suppressed: true })),
    { weekStart: "2026-10-19", ratio: 0.8 }, { weekStart: "2026-10-26", ratio: 0.8 }, { weekStart: "2026-11-02", ratio: 0.7 },
    { weekStart: "2026-11-09", suppressed: true }, { weekStart: "2026-11-16", ratio: 0.9 }, { weekStart: "2026-11-23", ratio: 1 },
  ] });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ToastProvider>
          <div data-world="tabletop" style={{ minHeight: "100vh", background: "var(--tt-ground)" }}>
            <Story />
          </div>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: StandupRoom,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    viewport: {
      options: {
        phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        wide1440: { name: "Desktop 1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
        wide: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
      },
    },
  },
  args: { env: env("speaking"), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 30 } },
} satisfies Meta<typeof StandupRoom>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Round: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("p[role=status]")?.textContent).toBe("Kyle Brennan is speaking now, 2 of 5.");
  },
};
export const RoundDark: Story = { globals: { theme: "dark" } };
/** Activating the turn bar from the keyboard keeps a focus ring while the button is locked or held. */
const turnBarFocus = (state: "aria-disabled" | "data-pressed"): Story["play"] => async ({ canvasElement }) => {
  const bar = await waitFor(() => {
    const b = canvasElement.querySelector<HTMLElement>('[data-turn-bar="shown"]');
    if (!b) throw new Error("turn bar not shown");
    return b;
  }, { timeout: 4000 });
  const btn = bar.querySelector<HTMLButtonElement>("button:last-of-type")!;
  await new Promise((r) => setTimeout(r, 800));
  btn.focus({ focusVisible: true } as FocusOptions);
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(btn.hasAttribute(state)).toBe(true));
  await expect(btn.matches(":focus-visible")).toBe(true);
  btn.getAnimations().forEach((x) => x instanceof CSSTransition && x.finish());
  await expect(getComputedStyle(btn).boxShadow).toContain("0px 0px 0px 4px");
};
export const NextPendingFocus: Story = { play: turnBarFocus("aria-disabled") };
export const DonePressedFocus: Story = { args: { me: { id: "kyle", name: "Kyle Brennan", avatarHue: 200 } }, play: turnBarFocus("data-pressed") };
/** Nothing on the page may push it wider than the window. */
const noSidewaysScroll: Story["play"] = async () => {
  await new Promise((r) => setTimeout(r, 300));
  await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth);
};
/** The chart's 100% bar is the full 120px plot, the 90% bar 108px, and the newest date stays inside the chart. */
const endedChart: Story["play"] = async (ctx) => {
  await noSidewaysScroll(ctx);
  const bars = [...document.querySelectorAll<HTMLElement>(".tt-trend [data-bar]")];
  await expect(bars.at(-1)!.offsetHeight).toBe(120);
  await expect(bars.at(-2)!.offsetHeight).toBe(108);
  const chart = document.querySelector(".tt-trend")!.getBoundingClientRect();
  const date = document.querySelector(".tt-trend-x span:last-child")!;
  const range = document.createRange();
  range.selectNodeContents(date);
  await expect(range.getBoundingClientRect().right).toBeLessThanOrEqual(chart.right);
};
// The rendered piece edge (a 2px hard underside), read off the computed style:
// exactly one control per view wears it (#1151).
const oneEdge = (label: RegExp): Story["play"] => async ({ canvasElement }) => {
  await waitFor(async () => {
    const edged = [...canvasElement.querySelectorAll<HTMLElement>("button, a")].filter((b) => / 0px 2px 0px 0px/.test(getComputedStyle(b).boxShadow));
    await expect(edged.map((b) => b.textContent)).toHaveLength(1);
    await expect(edged[0].textContent).toMatch(label);
  });
};
export const Gathering: Story = { args: { env: env("lobby") }, play: async (ctx) => { await noSidewaysScroll!(ctx); await oneEdge(/^Start round/)!(ctx); } };
export const GatheringNobodyReady: Story = { args: { env: env("lobby", people.length, () => false) }, play: oneEdge(/I'm ready/) };
export const GatheringOthersReady: Story = { args: { env: env("lobby", people.length, (i) => i === 1 || i === 2) }, play: oneEdge(/I'm ready/) };
export const Ended: Story = { args: { env: env("done") }, play: endedChart };
// The speaking and round-complete states, both themes, 390 and 1440 (#1225).
const wide = { viewport: { value: "wide1440", isRotated: false } };
const phone = { viewport: { value: "phone", isRotated: false } };
const turnLead = (label: RegExp): Story["play"] => async (ctx) => {
  await waitFor(() => expect(ctx.canvasElement.querySelector('[data-turn-bar="shown"]')).not.toBeNull(), { timeout: 4000 });
  await oneEdge(label)!(ctx);
};
const kyle = { id: "kyle", name: "Kyle Brennan", avatarHue: 200 };
export const LeadNext: Story = { globals: wide, play: turnLead(/^Next|^Finish/) };
export const LeadNextDark: Story = { globals: { ...wide, theme: "dark" }, play: turnLead(/^Next|^Finish/) };
export const LeadNextPhone: Story = { globals: phone, play: turnLead(/^Next|^Finish/) };
export const LeadNextPhoneDark: Story = { globals: { ...phone, theme: "dark" }, play: turnLead(/^Next|^Finish/) };
export const LeadDone: Story = { globals: wide, args: { me: kyle }, play: turnLead(/^Done/) };
export const LeadDoneDark: Story = { globals: { ...wide, theme: "dark" }, args: { me: kyle }, play: turnLead(/^Done/) };
export const LeadDonePhone: Story = { globals: phone, args: { me: kyle }, play: turnLead(/^Done/) };
export const LeadDonePhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { me: kyle }, play: turnLead(/^Done/) };
export const LeadEnd: Story = { globals: wide, args: { env: env("done") }, play: oneEdge(/End standup/) };
export const LeadEndDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: env("done") }, play: oneEdge(/End standup/) };
export const LeadEndPhone: Story = { globals: phone, args: { env: env("done") }, play: oneEdge(/End standup/) };
export const LeadEndPhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: env("done") }, play: oneEdge(/End standup/) };
export const Wide: Story = { globals: { viewport: { value: "wide", isRotated: false } } };
export const Phone: Story = { globals: { viewport: { value: "phone", isRotated: false } } };
export const PhoneEnded: Story = { ...Phone, args: { env: env("done") }, play: endedChart };
export const PhoneGathering: Story = { ...Phone, args: { env: env("lobby") }, play: noSidewaysScroll };
export const Empty: Story = { args: { env: env("lobby", 0) }, play: noSidewaysScroll };
