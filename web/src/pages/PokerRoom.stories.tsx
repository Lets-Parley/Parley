import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { PokerRoom } from "./PokerRoom";
import { AppShell } from "../components/AppShell";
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
    viewport: {
      options: {
        phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        w1024: { name: "1024", styles: { width: "1024px", height: "900px" }, type: "desktop" },
        w1440: { name: "1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
        w2560: { name: "2560", styles: { width: "2560px", height: "1440px" }, type: "desktop" },
      },
    },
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

// A full room of twelve: the shell, the queue, the table and the hand, as SessionPage composes them.
const TWELVE = ["Marcus Okonjo", "Carrie Lawson", "Kyle Brennan", "Yolanda Price", "Derek Shaw", "Priya Raman",
  "Tomás Ortega", "Ingrid Vasquez-Holloway", "Femi Adebayo", "Hannah Lindqvist", "Jun Park", "Sofia Marchetti"];
function roomEnv(split: boolean): Envelope {
  const e = env();
  e.participants = TWELVE.map((name, i) => ({ userId: i ? `p${i}` : "marcus", name, avatarHue: (i * 37) % 360, spectator: false }));
  e.presence = e.participants.map((p) => p.userId);
  const st = e.state as unknown as { currentStoryId: string; stories: Record<string, unknown>[] };
  if (split) {
    st.stories = [
      { ...story("p", "Checkout redesign", 1), planningRole: "planning" },
      { ...story("c1", "Cart API", 2), parentId: "p", planningRole: "planning" },
      { ...story("c2", "Payment form", 3), parentId: "p", planningRole: "planning" },
      { ...story("c3", "Receipt email", 4), parentId: "p", planningRole: "planning" },
    ];
    st.currentStoryId = "c1";
  } else st.currentStoryId = "a";
  return e;
}
const room: Decorator = (Story, { args }) => (
  <AppShell room orgSlug="acme" spaceSlug="platform-team" spaceName="Platform Team" title="Sprint 34 planning"
    me={args.me} members={args.env.participants} presence={args.env.presence} activeSessionId="sess-1">
    <Story />
  </AppShell>
);

const overlaps = (p: DOMRect, q: DOMRect) => p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5;
const view = () => new DOMRect(0, 0, document.documentElement.clientWidth, window.innerHeight);

/**
 * No two seats meet, the hand's cards and the primary action are on screen,
 * and the hand leaves your own seat visible: at rest, or (`scroll`: a phone,
 * or a split whose strip and rail fill the first screen) once it is scrolled to.
 */
async function roomFits(canvasElement: HTMLElement, scroll: boolean) {
  await waitFor(async () => {
    const seats = [...canvasElement.querySelectorAll<HTMLElement>("[data-seat-user]")];
    await expect(seats).toHaveLength(12);
    const boxes = seats.map((s) => ({ id: s.dataset.seatUser, rs: [...s.querySelectorAll("[data-seat-av], [data-seat-name], [data-seat-slot]")].map((e) => e.getBoundingClientRect()) }));
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        for (const p of a.rs)
          for (const q of b.rs)
            await expect(overlaps(p, q), `${a.id} [${p.left},${p.right}]x[${p.top},${p.bottom}] overlaps ${b.id} [${q.left},${q.right}]x[${q.top},${q.bottom}]`).toBe(false);
    const handEl = canvasElement.querySelector<HTMLElement>("[data-poker-hand]")!;
    let hand = handEl.getBoundingClientRect();
    for (const card of canvasElement.querySelectorAll<HTMLElement>("[data-hand-fan] button")) {
      const r = card.getBoundingClientRect();
      await expect(r.top >= -0.5 && r.bottom <= view().bottom + 0.5, `hand card [${r.top},${r.bottom}] on screen`).toBe(true);
    }
    const deal = within(canvasElement).getAllByRole("button", { name: /^Reveal/ })[0].getBoundingClientRect();
    await expect(deal.top >= -0.5 && deal.bottom <= view().bottom + 0.5, `Reveal [${deal.top},${deal.bottom}] on screen`).toBe(true);
    const mine = canvasElement.querySelector<HTMLElement>('[data-seat-user="marcus"]')!;
    if (scroll) {
      mine.scrollIntoView({ block: "center" });
      hand = handEl.getBoundingClientRect();
    }
    for (const part of mine.querySelectorAll("[data-seat-av], [data-seat-name]")) {
      const r = part.getBoundingClientRect();
      await expect(overlaps(r, hand) || r.bottom > view().bottom + 0.5 || r.top < -0.5, `your seat [${r.top},${r.bottom}] clear of the hand [${hand.top},${hand.bottom}] and on screen`).toBe(false);
    }
  });
}

const full = (w: "phone" | "w1024" | "w1440" | "w2560", split = false): Story => ({
  decorators: [room],
  // The queue's "Show the split of …" row names more than its visible title (a known axe finding outside this table).
  parameters: split ? { a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } } : {},
  globals: { viewport: { value: w, isRotated: false } },
  args: { env: roomEnv(split) },
  play: async ({ canvasElement }) => roomFits(canvasElement, w === "phone" || split),
});

export const RoomTwelveAt390 = full("phone");
export const RoomTwelveAt1024 = full("w1024");
export const RoomTwelveAt1440 = full("w1440");
export const RoomTwelveAt2560 = full("w2560");
export const RoomTwelveSplitAt1440 = full("w1440", true);
export const RoomTwelveSplitAt1024 = full("w1024", true);
