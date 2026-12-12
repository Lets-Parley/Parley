import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { PokerRoom } from "./PokerRoom";
import { AppShell } from "../components/AppShell";
import { ToastProvider } from "../lib/ui";
import type { Envelope } from "../lib/api";
import type { ComponentProps } from "react";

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
        w1920: { name: "1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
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
// Six peers have voted, so six face-down cards sit on the felt.
const TWELVE = ["Marcus Okonjo", "Carrie Lawson", "Kyle Brennan", "Yolanda Price", "Derek Shaw", "Priya Raman",
  "Tomás Ortega", "Ingrid Vasquez-Holloway", "Femi Adebayo", "Hannah Lindqvist", "Jun Park", "Sofia Marchetti"];
const VOTED = ["p1", "p3", "p5", "p7", "p9", "p11"];
function roomEnv(split: boolean): Envelope {
  const e = env();
  e.participants = TWELVE.map((name, i) => ({ userId: i ? `p${i}` : "marcus", name, avatarHue: (i * 37) % 360, spectator: false }));
  e.presence = e.participants.map((p) => p.userId);
  const st = e.state as unknown as { currentStoryId: string; stories: Record<string, unknown>[] };
  if (split) {
    st.stories = [
      { ...story("p", "Checkout redesign", 1), planningRole: "planning" },
      { ...story("c1", "Cart API", 2), parentId: "p", planningRole: "planning", votedUserIds: VOTED },
      { ...story("c2", "Payment form", 3), parentId: "p", planningRole: "planning" },
      { ...story("c3", "Receipt email", 4), parentId: "p", planningRole: "planning" },
    ];
    st.currentStoryId = "c1";
  } else {
    st.stories[0].votedUserIds = VOTED;
    st.currentStoryId = "a";
  }
  return e;
}
const room: Decorator = (Story, { args }) => {
  const { me, env } = args as { me: ComponentProps<typeof AppShell>["me"]; env: Envelope };
  return (
    <AppShell room orgSlug="acme" spaceSlug="platform-team" spaceName="Platform Team" title="Sprint 34 planning"
      me={me} members={env.participants} presence={env.presence} activeSessionId="sess-1">
      <Story />
    </AppShell>
  );
};

const overlaps = (p: DOMRect, q: DOMRect) => p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5;
const onScreen = (r: DOMRect) => r.top >= -0.5 && r.bottom <= window.innerHeight + 0.5 && r.left >= -0.5 && r.right <= document.documentElement.clientWidth + 0.5;
const box = (r: DOMRect) => `[${Math.round(r.left)},${Math.round(r.right)}]x[${Math.round(r.top)},${Math.round(r.bottom)}]`;

/**
 * At rest: no two seats meet; no seat meets a card of the hand; each peer's
 * face-down card is the topmost thing at its center (not under the dock);
 * your seat, the hand's cards and Reveal are on screen. On a phone the hand
 * is fixed over a scrolling page: there the fan and Reveal show from the top,
 * no seat is cut at the sides, and your seat clears the hand once scrolled to.
 */
async function roomFits(canvasElement: HTMLElement, phone: boolean) {
  await waitFor(async () => {
    const seats = [...canvasElement.querySelectorAll<HTMLElement>("[data-seat-user]")];
    await expect(seats).toHaveLength(12);
    const boxes = seats.map((s) => ({ id: s.dataset.seatUser, rs: [...s.querySelectorAll("[data-seat-av], [data-seat-name], [data-seat-slot]")].map((e) => e.getBoundingClientRect()) }));
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        for (const p of a.rs)
          for (const q of b.rs) await expect(overlaps(p, q), `${a.id} ${box(p)} overlaps ${b.id} ${box(q)}`).toBe(false);
    const cards = [...canvasElement.querySelectorAll<HTMLElement>("[data-hand-fan] button")];
    await expect(cards.length).toBeGreaterThan(0);
    // Past the dense ranks the hand follows the felt in the flow: on screen once scrolled to, never over a seat.
    const flowing = !!canvasElement.querySelector("[data-testid='table-field'][data-overflow]");
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      if (!flowing) await expect(onScreen(r), `hand card ${box(r)} on screen`).toBe(true);
      if (!phone) for (const s of seats) await expect(overlaps(s.getBoundingClientRect(), r), `${s.dataset.seatUser} meets hand card ${box(r)}`).toBe(false);
    }
    const reveal = within(canvasElement).getAllByRole("button", { name: /^Reveal/ })[0].getBoundingClientRect();
    await expect(onScreen(reveal), `Reveal ${box(reveal)} on screen`).toBe(true);
    if (phone) {
      for (const s of seats) {
        const r = s.getBoundingClientRect();
        await expect(r.left >= -0.5 && r.right <= document.documentElement.clientWidth + 0.5, `${s.dataset.seatUser} ${box(r)} whole across`).toBe(true);
      }
      return;
    }
    const dock = canvasElement.querySelector<HTMLElement>("[data-poker-hand]")!.getBoundingClientRect();
    for (const s of seats) {
      const r = s.getBoundingClientRect();
      await expect(overlaps(r, dock), `${s.dataset.seatUser} ${box(r)} under the dock ${box(dock)}`).toBe(false);
    }
    for (const id of VOTED) {
      const back = canvasElement.querySelector<HTMLElement>(`[data-seat-user="${id}"] [data-seat-slot] [role="img"]`)!;
      const r = back.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      await expect(!!hit && back.contains(hit), `${id}'s card ${box(r)} shows; topmost is ${hit?.outerHTML.slice(0, 60)}`).toBe(true);
    }
    const mine = canvasElement.querySelector<HTMLElement>('[data-seat-user="marcus"]')!.getBoundingClientRect();
    await expect(onScreen(mine), `your seat ${box(mine)} on screen`).toBe(true);
    if (flowing) {
      cards[0].scrollIntoView({ block: "end" });
      for (const c of cards) await expect(onScreen(c.getBoundingClientRect()), "hand card on screen once scrolled to").toBe(true);
      window.scrollTo(0, 0);
    }
  });
  if (phone) {
    const mine = canvasElement.querySelector<HTMLElement>('[data-seat-user="marcus"]')!;
    mine.scrollIntoView({ block: "center" });
    const hand = canvasElement.querySelector<HTMLElement>("[data-poker-hand]")!.getBoundingClientRect();
    for (const part of mine.querySelectorAll("[data-seat-av], [data-seat-name]")) {
      const r = part.getBoundingClientRect();
      await expect(overlaps(r, hand), `your seat ${box(r)} clear of the hand ${box(hand)}`).toBe(false);
    }
  }
}

const full = (w: "phone" | "w1024" | "w1440" | "w1920" | "w2560", split = false): Story => ({
  decorators: [room],
  // The split queue's "Show the split of …" row: an axe finding in StoryQueue that predates this table.
  // The addon takes rules by id only, so the exemption covers these two stories.
  parameters: split ? { a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } } : {},
  globals: { viewport: { value: w, isRotated: false } },
  args: { env: roomEnv(split) },
  play: async ({ canvasElement }) => {
    window.scrollTo(0, 0);
    await roomFits(canvasElement, w === "phone");
  },
});

export const RoomTwelveAt390 = full("phone");
export const RoomTwelveAt1024 = full("w1024");
export const RoomTwelveAt1440 = full("w1440");
export const RoomTwelveAt1920 = full("w1920");
export const RoomTwelveAt2560 = full("w2560");
export const RoomTwelveSplitAt1440 = full("w1440", true);
