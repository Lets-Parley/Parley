import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { PokerRoom } from "./PokerRoom";
import { ToastProvider } from "../lib/ui";
import type { Envelope } from "../lib/api";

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
// The cards in the hand are pieces, not controls, and keep theirs.
const oneEdge = (label: RegExp): Story["play"] => async ({ canvasElement }) => {
  await waitFor(async () => {
    const lit = [...canvasElement.querySelectorAll<HTMLElement>("button, a")].filter((b) => !b.closest("[data-hand-fan]") && edged(b));
    await expect(lit.map((b) => b.textContent)).toHaveLength(1);
    await expect(lit[0].textContent).toMatch(label);
  });
};
function tableEnv(round: "voting" | "revealed" | "saved"): Envelope {
  const e = env();
  const st = e.state as unknown as { currentStoryId: string; roundVersion: number; stories: Record<string, unknown>[] };
  Object.assign(e, { revealed: round !== "voting", phase: round === "voting" ? "voting" : "revealed" });
  st.currentStoryId = "a";
  st.roundVersion = 1;
  Object.assign(st.stories[0], { status: "current", votedUserIds: ["marcus"] });
  if (round !== "voting") st.stories[0].results = { histogram: [{ value: "5", count: 1 }], consensus: true, median: 5, average: 5, mode: "5" };
  if (round === "saved") Object.assign(st.stories[0], { estimate: "5", acceptedRoundVersion: 1 });
  return e;
}
const leads = { voting: /^Reveal$/, revealed: /^Save 5 to story$/, saved: /^Next story/ } as const;
const at = (round: keyof typeof leads, viewport: string, theme: string): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  args: { env: tableEnv(round) },
  play: oneEdge(leads[round]),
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
