import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { StandupRoom, type StandupEntry } from "./StandupRoom";
import { ToastProvider } from "../lib/ui";
import type { Envelope, Person } from "../lib/api";
import { useEffect, useState } from "react";
import { edgedControls, edgesAfterDismiss, focusKeepsEdge, oneEdge as leadOne, probe } from "../test/oneEdge";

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
  // The async view's private asks and the space roster its picker offers.
  qc.setQueryData(["standup-mentions", "sess-1", "carrie"], { needsYou: ["kyle"], asked: ["derek"], revision: 1 });
  qc.setQueryData(["space", "acme", "platform"], { members: people });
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
/** A pressed Done keeps its own fill while the lock marks it aria-disabled, never the gray locked look. */
const pressedKeepsFill: Story["play"] = async ({ canvasElement }) => {
  const bar = await waitFor(() => {
    const b = canvasElement.querySelector<HTMLElement>('[data-turn-bar="shown"]');
    if (!b) throw new Error("turn bar not shown");
    return b;
  }, { timeout: 4000 });
  const btn = bar.querySelector<HTMLButtonElement>("button:last-of-type")!;
  await new Promise((r) => setTimeout(r, 800));
  const before = getComputedStyle(btn);
  const fill = [before.backgroundColor, before.color];
  // The Done request hangs, so the press and its lock hold while the fill is read.
  const realFetch = window.fetch;
  window.fetch = (input, init) => (String(input).includes("/actions/") ? new Promise<Response>(() => {}) : realFetch(input, init));
  try {
    btn.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect([btn.hasAttribute("data-pressed"), btn.getAttribute("aria-disabled")]).toEqual([true, "true"]));
    // Past any color transition, read while the lock still holds.
    void getComputedStyle(btn).backgroundColor;
    btn.getAnimations().forEach((x) => x.finish());
    const after = getComputedStyle(btn);
    await expect([btn.getAttribute("aria-disabled"), btn.hasAttribute("data-pressed"), after.backgroundColor, after.color]).toEqual(["true", true, ...fill]);
  } finally {
    window.fetch = realFetch;
  }
};
export const DonePressedKeepsFill: Story = { args: { me: { id: "kyle", name: "Kyle Brennan", avatarHue: 200 } }, play: pressedKeepsFill };
export const DonePressedKeepsFillDark: Story = { args: { me: { id: "kyle", name: "Kyle Brennan", avatarHue: 200 } }, globals: { theme: "dark" }, play: pressedKeepsFill };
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
// The facilitator's Start round leads from gathering, whoever is ready; their own I'm ready stays quiet (#1376).
export const GatheringNobodyReady: Story = { args: { env: env("lobby", people.length, () => false) }, play: oneEdge(/^Start round/) };
export const GatheringOthersReady: Story = { args: { env: env("lobby", people.length, (i) => i === 1 || i === 2) }, play: oneEdge(/^Start round/) };
export const Ended: Story = { args: { env: env("done") }, play: endedChart };
/** Async: what is addressed to you and the blockers come before your own form; the picker stays folded (#1379). */
const asyncEnv = (): Envelope => {
  const e = env("lobby");
  return { ...e, phase: "", state: { ...e.state, mode: "async", mentionsRevision: 1 } as unknown as Envelope["state"] };
};
export const Async: Story = {
  args: { env: asyncEnv() },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const [needs, form] = [page.getByRole("region", { name: "Needs you" }), page.getByLabelText("today")];
    await expect(needs.getBoundingClientRect().bottom).toBeLessThanOrEqual(form.getBoundingClientRect().top);
    await expect(page.getByRole("checkbox", { name: "Derek Holt" })).not.toBeVisible();
    await userEvent.click(page.getByText("Who do you need? · 1 asked"));
    await expect(page.getByRole("checkbox", { name: "Derek Holt" })).toBeChecked();
  },
};
export const AsyncPhone: Story = { ...Async, globals: { viewport: { value: "phone", isRotated: false } } };
// The speaking and round-complete states, both themes, 390 and 1440 (#1225).
const wide = { viewport: { value: "wide1440", isRotated: false } };
const phone = { viewport: { value: "phone", isRotated: false } };
const kyle = { id: "kyle", name: "Kyle Brennan", avatarHue: 200 };
const room = (over: Partial<Envelope> & { speaker?: string; turnEndsRound?: boolean; phase?: "speaking" | "done" } = {}): Envelope => {
  const { speaker, turnEndsRound, phase = "speaking", ...rest } = over;
  const e = { ...env(phase), ...rest };
  Object.assign(e.state as object, { turnEndsRound: turnEndsRound ?? false }, speaker ? { currentSpeakerId: speaker } : {});
  return e;
};
/** The marigold Done: the signal fill holds through the press as well. */
export const DonePressedKeepsSignal: Story = { args: { env: room(), me: { id: "kyle", name: "Kyle Brennan", avatarHue: 200 } }, play: pressedKeepsFill };
export const DonePressedKeepsSignalDark: Story = { args: { env: room(), me: { id: "kyle", name: "Kyle Brennan", avatarHue: 200 } }, globals: { theme: "dark" }, play: pressedKeepsFill };
const offline = { facilitatorConnected: false, facilitatorOfflineSince: new Date(Date.now() - 120_000).toISOString() };
/** The lead, alone in its view; the marigold Done resolves to the signal fill. */
const lead = (label: RegExp, signal = false): Story["play"] => async ({ canvasElement }) => {
  const btn = await leadOne(canvasElement, label);
  if (signal) await expect(getComputedStyle(btn).backgroundColor).toBe(probe(canvasElement, "backgroundColor", "var(--tt-signal)"));
  await focusKeepsEdge(canvasElement, btn);
};
const yolanda = { id: "yolanda", name: "Yolanda Pierce", avatarHue: 120 };
export const LeadNext: Story = { globals: wide, args: { env: room() }, play: lead(/^Next|^Finish Kyle/) };
/** An edge never transitions: box-shadow is off every button's transition list, so a handoff never overlaps two leads (#1270). */
export const NonLeadTransition: Story = {
  globals: wide,
  args: { env: room() },
  play: async ({ canvasElement }) => {
    await leadOne(canvasElement, /^Next|^Finish Kyle/, false);
    const skip = canvasElement.querySelector<HTMLElement>(".tt-btn:not([data-lead])")!;
    await expect(getComputedStyle(skip).transitionProperty.split(", ")).not.toContain("box-shadow");
  },
};
export const LeadNextDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: room() }, play: lead(/^Next|^Finish Kyle/) };
export const LeadNextPhone: Story = { globals: phone, args: { env: room() }, play: lead(/^Next|^Finish Kyle/) };
export const LeadNextPhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: room() }, play: lead(/^Next|^Finish Kyle/) };
export const LeadFinishRound: Story = { globals: wide, args: { env: room({ turnEndsRound: true }) }, play: lead(/^Finish round/) };
export const LeadFinishRoundDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: room({ turnEndsRound: true }) }, play: lead(/^Finish round/) };
export const LeadFinishRoundPhone: Story = { globals: phone, args: { env: room({ turnEndsRound: true }) }, play: lead(/^Finish round/) };
export const LeadFinishRoundPhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: room({ turnEndsRound: true }) }, play: lead(/^Finish round/) };
export const LeadDone: Story = { globals: wide, args: { env: room(), me: kyle }, play: lead(/^Done/, true) };
export const LeadDoneDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: room(), me: kyle }, play: lead(/^Done/, true) };
export const LeadDonePhone: Story = { globals: phone, args: { env: room(), me: kyle }, play: lead(/^Done/, true) };
export const LeadDonePhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: room(), me: kyle }, play: lead(/^Done/, true) };
export const LeadDoneFacilitator: Story = { globals: wide, args: { env: room({ speaker: "carrie" }) }, play: lead(/^Done/, true) };
export const LeadDoneFacilitatorDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: room({ speaker: "carrie" }) }, play: lead(/^Done/, true) };
export const LeadDoneFacilitatorPhone: Story = { globals: phone, args: { env: room({ speaker: "carrie" }) }, play: lead(/^Done/, true) };
export const LeadDoneFacilitatorPhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: room({ speaker: "carrie" }) }, play: lead(/^Done/, true) };
export const LeadDoneGuest: Story = { globals: wide, args: { env: room(), me: kyle, guest: true }, play: lead(/^Done/, true) };
export const LeadDoneGuestDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: room(), me: kyle, guest: true }, play: lead(/^Done/, true) };
export const LeadDoneGuestPhone: Story = { globals: phone, args: { env: room(), me: kyle, guest: true }, play: lead(/^Done/, true) };
export const LeadDoneGuestPhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: room(), me: kyle, guest: true }, play: lead(/^Done/, true) };
export const LeadClaim: Story = { globals: wide, args: { env: room(offline), me: yolanda }, play: lead(/^Claim facilitator/) };
export const LeadClaimDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: room(offline), me: yolanda }, play: lead(/^Claim facilitator/) };
export const LeadClaimPhone: Story = { globals: phone, args: { env: room(offline), me: yolanda }, play: lead(/^Claim facilitator/) };
export const LeadClaimPhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: room(offline), me: yolanda }, play: lead(/^Claim facilitator/) };
/** An async standup's facilitator is often away: no card, only a quiet claim below the digest. */
const asyncClaim = (globals: Story["globals"]): Story => {
  const e = { ...env("lobby"), ...offline };
  Object.assign(e.state as object, { mode: "async", commitments: [] });
  return {
    globals,
    args: { env: e, me: yolanda },
    play: async ({ canvasElement }) => {
      await expect(within(canvasElement).getByRole("button", { name: "Claim facilitator" })).toBeVisible();
      await expect(canvasElement.querySelector("[data-claim]")).toBeNull();
    },
  };
};
export const AsyncClaim: Story = asyncClaim(wide);
export const AsyncClaimDark: Story = asyncClaim({ ...wide, theme: "dark" });
export const AsyncClaimPhone: Story = asyncClaim(phone);
export const AsyncClaimPhoneDark: Story = asyncClaim({ ...phone, theme: "dark" });
/** End standup asks first: the dialog is the document's one lead, and the page's has dropped its edge on the first frame. */
const confirmEnd = (globals: Story["globals"]): Story => ({
  globals,
  args: { env: room({ phase: "done" }) },
  play: async ({ canvasElement }) => {
    await leadOne(canvasElement, /End standup/, false);
    await userEvent.click(within(canvasElement).getByRole("button", { name: /End standup/ }));
    await within(document.body).findByRole("dialog", { name: "End this standup?" });
    await expect(edgedControls(document.body).map((b) => b.textContent)).toHaveLength(1);
    await leadOne(document.body, /End standup/, [/Close/, /Keep going/, /End standup/]);
  },
});
/** Keep going returns the page's lead at full strength on the first frame. */
export const DismissEnd: Story = {
  globals: wide,
  args: { env: room({ phase: "done" }) },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: /End standup/ }));
    const dialog = await within(document.body).findByRole("dialog", { name: "End this standup?" });
    await expect(await edgesAfterDismiss(() => userEvent.click(within(dialog).getByRole("button", { name: "Keep going" })))).toEqual(["End standup"]);
  },
};
export const ConfirmEnd: Story = confirmEnd(wide);
export const ConfirmEndDark: Story = confirmEnd({ ...wide, theme: "dark" });
export const ConfirmEndPhone: Story = confirmEnd(phone);
export const ConfirmEndPhoneDark: Story = confirmEnd({ ...phone, theme: "dark" });
export const LeadEnd: Story = { globals: wide, args: { env: room({ phase: "done" }) }, play: lead(/End standup/) };
export const LeadEndDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: room({ phase: "done" }) }, play: lead(/End standup/) };
export const LeadEndPhone: Story = { globals: phone, args: { env: room({ phase: "done" }) }, play: lead(/End standup/) };
export const LeadEndPhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: room({ phase: "done" }) }, play: lead(/End standup/) };
export const LeadRecapClaim: Story = { globals: wide, args: { env: room({ phase: "done", ...offline }), me: kyle }, play: lead(/^Claim facilitator/) };
export const LeadRecapClaimDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: room({ phase: "done", ...offline }), me: kyle }, play: lead(/^Claim facilitator/) };
export const LeadRecapClaimPhone: Story = { globals: phone, args: { env: room({ phase: "done", ...offline }), me: kyle }, play: lead(/^Claim facilitator/) };
export const LeadRecapClaimPhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: room({ phase: "done", ...offline }), me: kyle }, play: lead(/^Claim facilitator/) };
export const LeadEnded: Story = { globals: wide, args: { env: room({ phase: "done", endedAt: now }), me: kyle }, play: lead(/^Back to the space/) };
export const LeadEndedDark: Story = { globals: { ...wide, theme: "dark" }, args: { env: room({ phase: "done", endedAt: now }), me: kyle }, play: lead(/^Back to the space/) };
export const LeadEndedPhone: Story = { globals: phone, args: { env: room({ phase: "done", endedAt: now }), me: kyle }, play: lead(/^Back to the space/) };
export const LeadEndedPhoneDark: Story = { globals: { ...phone, theme: "dark" }, args: { env: room({ phase: "done", endedAt: now }), me: kyle }, play: lead(/^Back to the space/) };
/** The room ends while it is open: the recap's lead hands over to Back to the space. */
function EndsLive(props: React.ComponentProps<typeof StandupRoom>) {
  const [ended, setEnded] = useState(false);
  useEffect(() => { const t = setTimeout(() => setEnded(true), 400); return () => clearTimeout(t); }, []);
  return <StandupRoom {...props} env={ended ? { ...props.env, endedAt: now } : props.env} />;
}
export const LeadLiveToEnded: Story = {
  args: { env: room({ phase: "done" }), me: kyle },
  render: (args) => <EndsLive {...args} />,
  play: async ({ canvasElement }) => {
    await leadOne(canvasElement, /^Copy summary/, false);
    await waitFor(() => expect(canvasElement.textContent).toContain("This room has ended"), { timeout: 3000 });
    await leadOne(canvasElement, /^Back to the space/);
  },
};
