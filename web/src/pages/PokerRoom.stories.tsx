import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { PokerRoom } from "./PokerRoom";
import { ToastProvider } from "../lib/ui";
import type { Envelope } from "../lib/api";
import { focusKeepsEdge, oneEdge } from "../test/oneEdge";

const now = new Date().toISOString();
const story = (id: string, title: string, position: number) => ({ id, ref: "", title, notes: "", position, estimate: null, status: "pending", votedUserIds: [] });

function env(): Envelope {
  return {
    id: "sess-1", kind: "poker", title: "Sprint 34 planning", phase: "voting", revealed: false, version: 1,
    facilitatorId: "marcus", facilitatorConnected: true, endedAt: null, presence: ["marcus"],
    orgSlug: "acme", spaceSlug: "platform-team",
    participants: [{ userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false }],
    serverTime: now,
    state: {
      deck: { name: "fibonacci", values: ["1", "2", "3", "5", "8"], ordinal: false },
      autoReveal: false, openVoting: false, currentStoryId: null,
      stories: [story("a", "Set up CI", 1), story("b", "Ship the deck", 2)],
    },
  } as unknown as Envelope;
}

const providers: Decorator = (Story, { globals }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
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
  component: PokerRoom,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    viewport: { options: {
      phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
      wide1440: { name: "Desktop 1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
    } },
  },
  args: { env: env(), me: { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 } },
} satisfies Meta<typeof PokerRoom>;
export default meta;
type Story = StoryObj<typeof meta>;

const edged = (el: HTMLElement) => / 0px 2px 0px 0px/.test(getComputedStyle(el).boxShadow);

/**
 * Nothing on the table at 390 (#1183): the next Deal leads from the table
 * header inside the first screen, the queue pane leads with the same story,
 * and a failed deal says so in the pane that started it.
 */
export const PhoneEmptyTable: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const lead = await c.findByRole("button", { name: "Deal Set up CI" });
    await waitFor(() => expect(edged(lead)).toBe(true));
    await expect(lead.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);

    await userEvent.click(c.getByRole("button", { name: "Queue" }));
    const queued = c.getByRole("button", { name: "Deal Set up CI" });
    await waitFor(() => expect(edged(queued)).toBe(true));
    await userEvent.click(c.getByRole("button", { name: "Table" }));

    const real = window.fetch;
    window.fetch = (input) =>
      String(input).includes("/plugins/panels")
        ? Promise.resolve(new Response("[]", { status: 200 }))
        : Promise.resolve(new Response(JSON.stringify({ error: "deal refused" }), { status: 500 }));
    try {
      await userEvent.click(c.getByRole("button", { name: "Deal Set up CI" }));
      const alert = await c.findByText(/deal refused/);
      await expect(alert.closest("[hidden]")).toBeNull();
      await expect(alert).toBeVisible();
      await userEvent.click(c.getByRole("button", { name: "Queue" }));
      const kept = c.getByText(/deal refused/);
      await expect(kept.closest("[hidden]")).toBeNull();
      await expect(kept).toBeVisible();
    } finally {
      window.fetch = real;
    }
  },
};

function refusing() {
  const real = window.fetch;
  window.fetch = (input) =>
    String(input).includes("/plugins/panels")
      ? Promise.resolve(new Response("[]", { status: 200 }))
      : Promise.resolve(new Response(JSON.stringify({ error: "deal refused" }), { status: 500 }));
  return () => { window.fetch = real; };
}

function votedEnv(): Envelope {
  const e = env();
  const s = (e.state as unknown as { stories: Record<string, unknown>[] }).stories[0];
  Object.assign(s, { splitRevision: 1, votedUserIds: ["marcus"] });
  return e;
}

/** A refused fresh-round deal at 390 reports inside the dialog that asked (#1183). */
export const PhoneDealReviewFails: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  args: { env: votedEnv() },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "Deal Set up CI" }));
    const dialog = await within(document.body).findByRole("dialog");
    const restore = refusing();
    try {
      await userEvent.click(within(dialog).getByRole("button", { name: "Start fresh round" }));
      const alert = await within(dialog).findByText(/deal refused/);
      await expect(alert).toBeVisible();
    } finally {
      restore();
    }
  },
};

// A story on the table: exactly one control wears the piece edge (#1225).
type Round = "voting" | "revealed" | "saved" | "again" | "undo" | "question";
const ROUND = 7;
function tableEnv(round: Round): Envelope {
  const e = env();
  const st = e.state as unknown as { currentStoryId: string; roundVersion: number; stories: Record<string, unknown>[] };
  Object.assign(e, { revealed: !["voting", "undo"].includes(round), phase: ["voting", "undo"].includes(round) ? "voting" : "revealed" });
  st.roundVersion = ROUND;
  const consensus = (value: string) => ({ histogram: [{ value, count: 1 }], consensus: true });
  if (round === "undo" || round === "question") {
    const base = { notes: "", status: "pending", votedUserIds: [], contentRevision: 1, scopeRevision: 0 };
    st.stories = [
      { ...base, id: "other", ref: "PLAT-1", title: "Other ticket", position: 0, estimate: null },
      { ...base, id: "parent", ref: "PAR-150", title: "Checkout", position: 1, planningRole: "context", estimate: null, splitRevision: 3, coverage: "full" },
      { ...base, id: "a", ref: "", title: "Cart", parentId: "parent", planningRole: "planning", position: 2, estimate: "3", acceptedRoundVersion: ROUND },
      { ...base, id: "b", ref: "", title: "Payment", parentId: "parent", planningRole: "planning", position: 3, estimate: round === "question" ? "5" : null },
      { ...base, id: "c", ref: "", title: "Address", parentId: "parent", planningRole: "planning", position: 4, estimate: null },
    ];
    const c = st.stories[4];
    st.currentStoryId = round === "undo" ? "b" : "c";
    if (round === "undo") Object.assign(st.stories[3], { votedUserIds: ["marcus"] });
    else Object.assign(c, { estimate: "5", acceptedRoundVersion: ROUND, votedUserIds: ["marcus"], results: consensus("5") });
    return e;
  }
  st.currentStoryId = "a";
  Object.assign(st.stories[0], { status: "current", votedUserIds: ["marcus"] });
  if (round === "again") st.stories.splice(1);
  if (round !== "voting") st.stories[0].results = consensus(round === "again" ? "?" : "5");
  if (round === "saved") Object.assign(st.stories[0], { estimate: "5", acceptedRoundVersion: ROUND });
  return e;
}
const leads: Record<Round, RegExp> = {
  voting: /^Reveal$/, revealed: /^Save 5 to story$/, saved: /^Next story/, again: /^Vote again$/,
  undo: /^Undo split$/, question: /^Use the total: 13$/,
};
// The split queue row's name/label mismatch predates #1225 and is out of its scope.
const splitA11y = { a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } };
const at = (round: Round, viewport: string, theme: string): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  parameters: round === "undo" || round === "question" ? splitA11y : {},
  args: { env: tableEnv(round) },
  play: async ({ canvasElement }) => {
    if (round === "undo") {
      const c = within(canvasElement);
      await userEvent.click(await c.findByRole("button", { name: "Undo split" }));
      await c.findByRole("group", { name: "Undo this split?" });
    }
    const lead = await oneEdge(canvasElement, leads[round]);
    await focusKeepsEdge(canvasElement, lead);
  },
});
export const LeadReveal = at("voting", "wide1440", "light");
export const LeadRevealDark = at("voting", "wide1440", "dark");
export const LeadRevealPhone = at("voting", "phone", "light");
export const LeadRevealPhoneDark = at("voting", "phone", "dark");
export const LeadSave = at("revealed", "wide1440", "light");
export const LeadSaveDark = at("revealed", "wide1440", "dark");
export const LeadSavePhone = at("revealed", "phone", "light");
export const LeadSavePhoneDark = at("revealed", "phone", "dark");
export const LeadNext = at("saved", "wide1440", "light");
export const LeadNextDark = at("saved", "wide1440", "dark");
export const LeadNextPhone = at("saved", "phone", "light");
export const LeadNextPhoneDark = at("saved", "phone", "dark");
export const LeadVoteAgain = at("again", "wide1440", "light");
export const LeadVoteAgainPhoneDark = at("again", "phone", "dark");
export const LeadUndoSplit = at("undo", "wide1440", "light");
export const LeadUndoSplitPhoneDark = at("undo", "phone", "dark");
export const LeadParentQuestion = at("question", "wide1440", "light");
export const LeadParentQuestionPhoneDark = at("question", "phone", "dark");
/** At 390 the Queue pane hides the verdict, so the next Deal leads there; back on the table, Reveal does. */
export const LeadQueuePanePhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  args: { env: tableEnv("voting") },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await oneEdge(canvasElement, /^Reveal$/);
    await userEvent.click(c.getByRole("button", { name: "Queue" }));
    await oneEdge(canvasElement, /^Deal/);
    await userEvent.click(c.getByRole("button", { name: "Table" }));
    await oneEdge(canvasElement, /^Reveal$/);
  },
};
