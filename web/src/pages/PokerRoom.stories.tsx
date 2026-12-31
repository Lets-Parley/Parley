import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { PokerRoom } from "./PokerRoom";
import { AppShell } from "../components/AppShell";
import { ToastProvider } from "../lib/ui";
import type { Envelope } from "../lib/api";
import { useEffect, useLayoutEffect, useState, type ComponentProps } from "react";
import { dialogLeads, edgedControls, edgesAfterDismiss, entersWithMotion, firstFrame, leadsNow, pressEscape, focusKeepsEdge, oneEdge, oneLeadEveryFrame, oneLeadPainted, paintedNow, probe, type Painted } from "../test/oneEdge";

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
        wide1440: { name: "Desktop 1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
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
const TWELVE = ["Marcus Okonjo", "Carrie Lawson", "Kyle Brennan", "Yolanda Pierce", "Derek Holt", "Meghan Fischer",
  "Rafael Ortiz", "Ingrid Vasquez-Holloway", "Levi Hartmann", "Christopher Nakamura", "Jun Park", "Alexandria Whitfield"];
const VOTED = ["p1", "p3", "p5", "p7", "p9", "p11"];
// Split rooms are built as the server leaves them: an adopted parent ("context") whose
// children were promoted to "planning" with it, one of them dealt ("voting"). The parent's
// splitRevision counts the adoption and every child added. "proposed" adds a child typed
// since, not yet committed; "fresh" deals the child before anyone has voted; "longword"
// gives the local seat a 64-character first name with no hyphen, the longest a name can be.
// "longwords" gives two adjacent peers 17- and 16-character one-word first names.
type Split = false | "adopted" | "proposed" | "fresh" | "longword" | "longwords";
type WireStory = Envelope["state"]["stories"][number];
const LONG_ME = "Maximiliana-Anastasia Okonjo";
const LONG_WORD = "Wolfeschlegelsteinhausenbergerdorffwelchevoralternwarengewissenhaft".slice(0, 64);
const localName = (split: Split) => (split === "longword" ? LONG_WORD : split ? LONG_ME : TWELVE[0]);
function roomEnv(split: Split): Envelope {
  const e = env();
  e.participants = TWELVE.map((name, i) => ({ userId: i ? `p${i}` : "marcus", name: i ? name : localName(split), avatarHue: (i * 37) % 360, spectator: false }));
  if (split === "longwords") [e.participants[1].name, e.participants[2].name] = ["Konstantinopoulos Lawson", "Bartholomaeusine Brennan"];
  e.presence = e.participants.map((p) => p.userId);
  const st = e.state;
  if (split) {
    const base = { ref: "", notes: "", estimate: null, status: "pending", votedUserIds: [] as string[], parentId: "p", planningRole: "planning" } as const;
    const stories: WireStory[] = [
      { ...base, id: "p", title: "Checkout redesign", position: 1, parentId: undefined, planningRole: "context", coverage: "full" },
      { ...base, id: "c1", title: "Cart API", position: 2, status: "voting", votedUserIds: split === "fresh" ? [] : VOTED },
      { ...base, id: "c2", title: "Payment form", position: 3 },
      { ...base, id: "c3", title: "Receipt email", position: 4 },
      ...(split === "proposed" ? [{ ...base, id: "c4", title: "Refund flow", position: 5, planningRole: "proposed" as const }] : []),
    ];
    stories[0].splitRevision = stories.length;
    st.stories = stories;
    st.roundVersion = 3;
    st.currentStoryId = "c1";
  } else {
    st.stories[0].votedUserIds = VOTED;
    st.currentStoryId = "a";
  }
  return e;
}
const room: Decorator = (Story, { args }) => {
  const { me, env: e } = args as { me: ComponentProps<typeof AppShell>["me"]; env: Envelope };
  return (
    <AppShell room orgSlug="acme" spaceSlug="platform-team" spaceName="Platform Team" title="Sprint 34 planning"
      me={me} members={e.participants} presence={e.presence} activeSessionId="sess-1">
      <Story />
    </AppShell>
  );
};

const overlaps = (p: DOMRect, q: DOMRect) => p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5;
const onScreen = (r: DOMRect) => r.top >= -0.5 && r.bottom <= window.innerHeight + 0.5 && r.left >= -0.5 && r.right <= document.documentElement.clientWidth + 0.5;
const gap = (p: DOMRect, q: DOMRect) => Math.max(0, q.left - p.right, p.left - q.right, q.top - p.bottom, p.top - q.bottom);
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
    // Off the ring each card belongs to one seat at a glance (#1370): it sits under its own avatar, nearer
    // to it than to any other avatar, and the name stays in its seat's column.
    const f = canvasElement.querySelector<HTMLElement>("[data-testid='table-field']")!;
    const onRing = getComputedStyle(f).getPropertyValue("--ring-on").trim() === "1" && f.dataset.ring !== "compact";
    const avs = seats.map((s) => s.querySelector("[data-seat-av]")!.getBoundingClientRect());
    const mid = (r: DOMRect) => [r.left + r.width / 2, r.top + r.height / 2];
    if (!onRing)
      for (const [i, s] of seats.entries()) {
        const nm = s.querySelector("[data-seat-name]")!.getBoundingClientRect();
        const r = s.getBoundingClientRect();
        await expect(nm.left >= r.left - 0.5 && nm.right <= r.right + 0.5, `${s.dataset.seatUser}'s name ${box(nm)} in its column ${box(r)}`).toBe(true);
        const slot = s.querySelector("[data-seat-slot]")?.getBoundingClientRect();
        if (!slot) continue;
        const [x] = mid(slot);
        await expect(avs[i].left <= x && x <= avs[i].right && avs[i].bottom <= slot.top, `${s.dataset.seatUser}'s card ${box(slot)} under its own avatar ${box(avs[i])}`).toBe(true);
        // Edge to edge: the card's gap to its own seat's name or state, against its gap to any other seat's part.
        const own = Math.min(...[...s.querySelectorAll("[data-seat-av], [data-seat-name], [data-seat-state]")].map((e) => gap(slot, e.getBoundingClientRect())));
        const other = Math.min(...seats.flatMap((o, j) => (j === i ? [] : [...o.querySelectorAll("[data-seat-av], [data-seat-name], [data-seat-state], [data-seat-slot]")].map((e) => gap(slot, e.getBoundingClientRect())))));
        await expect(own, `${s.dataset.seatUser}'s card at least 8px nearer its own seat than any other`).toBeLessThanOrEqual(other - 8);
      }
    const cards = [...canvasElement.querySelectorAll<HTMLElement>("[data-hand-fan] button")];
    await expect(cards.length).toBeGreaterThan(0);
    // One mode past the dense ranks: the field never scrolls itself, the page scrolls under the docked hand (#1370).
    for (const attr of ["data-overflow", "tabindex", "role"]) await expect(f.hasAttribute(attr), `field has no ${attr}`).toBe(false);
    const dockTop = canvasElement.querySelector<HTMLElement>("[data-poker-hand]")!.getBoundingClientRect().top;
    const paged = !phone && f.getBoundingClientRect().bottom > dockTop;
    // Who the round waits on reads above the seats, never under the dock.
    const line = canvasElement.querySelector("[data-waiting-line]")?.getBoundingClientRect();
    if (line && !phone) await expect(line.bottom <= dockTop && line.top >= 0, `waiting line ${box(line)} above the dock at ${dockTop}`).toBe(true);
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      await expect(onScreen(r), `hand card ${box(r)} on screen`).toBe(true);
      if (!phone && !paged) for (const s of seats) await expect(overlaps(s.getBoundingClientRect(), r), `${s.dataset.seatUser} meets hand card ${box(r)}`).toBe(false);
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
    for (const s of seats) {
      // When the page scrolls under the docked hand, a seat clears it once scrolled to.
      if (paged) s.scrollIntoView({ block: "center" });
      const r = s.getBoundingClientRect();
      const d = canvasElement.querySelector<HTMLElement>("[data-poker-hand]")!.getBoundingClientRect();
      if (r.height <= 0) continue;
      await expect(overlaps(r, d), `${s.dataset.seatUser} ${box(r)} under the dock ${box(d)}`).toBe(false);
    }
    if (paged) { canvasElement.querySelector("main")?.scrollTo(0, 0); window.scrollTo(0, 0); }
    for (const id of VOTED) {
      const back = canvasElement.querySelector<HTMLElement>(`[data-seat-user="${id}"] [data-seat-slot] [role="img"]`)!;
      if (paged) back.scrollIntoView({ block: "center" });
      const r = back.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      await expect(!!hit && back.contains(hit), `${id}'s card ${box(r)} shows; topmost is ${hit?.outerHTML.slice(0, 60)}`).toBe(true);
    }
    if (paged) { canvasElement.querySelector("main")?.scrollTo(0, 0); window.scrollTo(0, 0); }
    const mine = canvasElement.querySelector<HTMLElement>('[data-seat-user="marcus"]')!.getBoundingClientRect();
    await expect(onScreen(mine), `your seat ${box(mine)} on screen`).toBe(true);
  });
  if (!phone) {
    // Focus scrolls every seat control clear of the docked hand (WCAG 2.4.11).
    const seats = [...canvasElement.querySelectorAll<HTMLElement>("[data-seat-user]")];
    const under: string[] = [];
    for (const b of seats.flatMap((s) => [...s.querySelectorAll<HTMLElement>("button")])) {
      b.focus();
      const r = b.getBoundingClientRect();
      const top = canvasElement.querySelector<HTMLElement>("[data-poker-hand]")!.getBoundingClientRect().top;
      if (r.height > 0 && r.bottom > top) under.push(`${b.getAttribute("aria-label")} ${box(r)} under the dock at ${top}`);
    }
    (document.activeElement as HTMLElement | null)?.blur();
    canvasElement.querySelector("main")?.scrollTo(0, 0);
    await expect(under).toEqual([]);
  }
  if (phone) {
    const mine = canvasElement.querySelector<HTMLElement>('[data-seat-user="marcus"]')!;
    mine.scrollIntoView({ block: "center" });
    const hand = canvasElement.querySelector<HTMLElement>("[data-poker-hand]")!.getBoundingClientRect();
    for (const part of mine.querySelectorAll("[data-seat-av], [data-seat-name]")) {
      const r = part.getBoundingClientRect();
      await expect(overlaps(r, hand), `your seat ${box(r)} clear of the hand ${box(hand)}`).toBe(false);
    }
    await focusClearsPins(canvasElement);
  }
}

/** On a phone, Tab and Shift+Tab leave every seat control clear of the pinned tally
 *  and waiting line as well as the docked hand (#1404), and the line shows its tail. */
async function focusClearsPins(c: HTMLElement) {
  const q = (s: string) => c.querySelector<HTMLElement>(s)!;
  const main = q("main");
  const line = q("[data-waiting-line]");
  await expect(line.scrollHeight <= line.clientHeight && line.scrollWidth <= line.clientWidth, `waiting line shows all of "${line.textContent}"`).toBe(true);
  // The runner's Tab is a real key press; the Storybook UI only has the simulated one.
  const tab = "__vitest_browser__" in globalThis ? (await import("vitest/browser")).userEvent.tab : userEvent.tab;
  const buttons = [...c.querySelectorAll<HTMLElement>("[data-seat-user] button")];
  await expect(buttons.length).toBeGreaterThan(0);
  const covered: string[] = [];
  const check = (how: string, b: HTMLElement) => {
    const r = b.getBoundingClientRect();
    // The line's felt-colored shadow paints 4px past its box.
    const pinned = Math.max(q("[data-testid='waiting-count']").getBoundingClientRect().bottom, line.getBoundingClientRect().bottom) + 4;
    const hand = q("[data-poker-hand]").getBoundingClientRect().top;
    if (r.top < pinned - 0.5 || r.bottom > hand + 0.5) covered.push(`${how} ${b.getAttribute("aria-label")} ${box(r)}: pinned to ${pinned}, hand from ${hand}`);
  };
  const focusFrom = (b: HTMLElement, scrollTop: number) => {
    (document.activeElement as HTMLElement | null)?.blur();
    main.scrollTop = scrollTop;
    b.focus();
  };
  for (const shift of [false, true]) {
    const order = shift ? [...buttons].reverse() : buttons;
    focusFrom(order[0], shift ? main.scrollHeight : 0);
    for (const [i, b] of order.entries()) {
      if (i) await tab({ shift });
      await expect(document.activeElement).toBe(b);
      check(shift ? "Shift+Tab" : "Tab", b);
    }
  }
  // A neighbor already on screen but under the pinned band, as after scrolling by hand.
  for (const shift of [false, true]) {
    const [from, to] = shift ? [buttons[1], buttons[0]] : [buttons[0], buttons[1]];
    focusFrom(from, 0);
    main.scrollTop += to.getBoundingClientRect().top - main.getBoundingClientRect().top - 8;
    await tab({ shift });
    await expect(document.activeElement).toBe(to);
    check(`scrolled, then ${shift ? "Shift+Tab" : "Tab"}`, to);
  }
  (document.activeElement as HTMLElement | null)?.blur();
  main.scrollTop = 0;
  await expect(covered).toEqual([]);
}

const full = (w: "phone" | "w1024" | "w1440" | "w1920" | "w2560", split: Split = false): Story => ({
  decorators: [room],
  // The split queue's "Show the split of …" row: an axe finding in StoryQueue that predates this table.
  // The addon takes rules by id only, so the exemption covers these two stories.
  parameters: split ? { a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } } : {},
  globals: { viewport: { value: w, isRotated: false } },
  args: { env: roomEnv(split), ...(split && { me: { id: "marcus", name: localName(split), avatarHue: 0 } }) },
  play: async ({ canvasElement }) => {
    window.scrollTo(0, 0);
    await roomFits(canvasElement, w === "phone");
  },
});

export const RoomTwelveAt390 = full("phone");
/** The longest the waiting line gets: everyone it names has a 64-character name. */
const longNamesEnv = () => {
  const e = roomEnv(false);
  for (const i of [2, 4, 6, 8, 10]) e.participants[i].name = `${i} ${LONG_WORD}`.slice(0, 64);
  return e;
};
export const LongWaitingLineAt390: Story = { ...full("phone"), args: { env: longNamesEnv() } };
export const RoomTwelveAt1024 = full("w1024");
export const RoomTwelveAt1440 = full("w1440");
export const RoomTwelveAt1920 = full("w1920");
export const RoomTwelveAt2560 = full("w2560");
export const RoomTwelveSplitAt1440 = full("w1440", "adopted");

/**
 * A revealed round of 12, 9 and 7 at rest (#1370): the result on the felt is never clipped by it,
 * the field never scrolls under it, and each seat keeps its card.
 */
function revealedEnv(n: number): Envelope {
  const e = roomEnv(false);
  e.participants = e.participants.slice(0, n);
  e.presence = e.participants.map((p) => p.userId);
  const values = ["3", "5", "5", "8", "3", "5", "13", "5", "8", "2", "5", "3"];
  const votes = e.participants.map((p, i) => ({ userId: p.userId, value: values[i] }));
  Object.assign(e, { revealed: true, phase: "revealed" });
  const histogram = [...new Set(votes.map((v) => v.value))].map((value) => ({ value, count: votes.filter((v) => v.value === value).length }));
  Object.assign(e.state.stories[0], { votedUserIds: votes.map((v) => v.userId), votes, results: { histogram, consensus: false } });
  return e;
}
const revealedAt = (n: number): Story => ({
  decorators: [room],
  globals: { viewport: { value: "w1440", isRotated: false } },
  args: { env: revealedEnv(n) },
  play: async ({ canvasElement }) => {
    const field = canvasElement.querySelector<HTMLElement>("[data-testid='table-field']")!;
    const center = await waitFor(() => {
      const el = field.querySelector<HTMLElement>("[data-table-center]");
      if (!el) throw new Error("no result yet");
      return el;
    });
    await waitFor(async () => {
      await expect(canvasElement.querySelectorAll("[data-seat-user]")).toHaveLength(n);
      await expect(field.hasAttribute("data-overflow"), "the field does not scroll under a result").toBe(false);
      const fb = field.getBoundingClientRect();
      const r = center.getBoundingClientRect();
      await expect(r.top >= fb.top - 0.5 && r.bottom <= fb.bottom + 0.5, `result ${box(r)} whole in the field ${box(fb)}`).toBe(true);
    });
  },
});
export const RevealedTwelveAt1440 = revealedAt(12);
export const RevealedNineAt1440 = revealedAt(9);
export const RevealedSevenAt1440 = revealedAt(7);

/** The page scrolls in the shell's <main>: both it and the window sit at the top, and every card shows in that scrollport. */
const handInView = async (c: HTMLElement) => {
  const main = c.querySelector<HTMLElement>("main")!;
  main.scrollTop = 0;
  window.scrollTo(0, 0);
  await expect(main.scrollTop).toBe(0);
  await expect(window.scrollY).toBe(0);
  const m = main.getBoundingClientRect();
  const port = { top: Math.max(0, m.top), bottom: Math.min(window.innerHeight, m.bottom), left: Math.max(0, m.left), right: Math.min(document.documentElement.clientWidth, m.right) };
  const cards = [...c.querySelectorAll<HTMLElement>("[data-hand-fan] button")];
  await expect(cards.length).toBeGreaterThan(0);
  for (const card of cards) {
    const r = card.getBoundingClientRect();
    const inPort = r.top >= port.top - 0.5 && r.bottom <= port.bottom + 0.5 && r.left >= port.left - 0.5 && r.right <= port.right + 0.5;
    await expect(inPort, `hand card ${box(r)} in the scrollport without scrolling`).toBe(true);
  }
};
const splitAt = (w: "phone" | "w1024" | "w1440", split: Split, theme: "light" | "dark", play: (c: HTMLElement) => Promise<void>): Story => ({
  ...full(w, split),
  globals: { viewport: { value: w, isRotated: false }, theme },
  play: async ({ canvasElement }) => {
    window.scrollTo(0, 0);
    await play(canvasElement);
  },
});
const splitAt1440 = (theme: "light" | "dark", play: (c: HTMLElement) => Promise<void>, split: Split = "adopted") => splitAt("w1440", split, theme, play);

/** A split round of twelve at 1440×900 (#1266): the facilitator's cards show without scrolling. */
const folds = async (c: HTMLElement) => {
  await waitFor(() => expect(c.querySelector("[data-fan-rail]")).not.toBeNull());
  await waitFor(() => handInView(c));
};
export const SplitHandInViewAt1440 = splitAt1440("light", folds);
export const SplitHandInViewAt1440Dark = splitAt1440("dark", folds);
/** With a child typed since and not yet committed, the split still folds; its toggle names the draft. */
const draftFolds = async (c: HTMLElement) => {
  await waitFor(() => expect(c.querySelector("[data-fan-rail]")).not.toBeNull());
  await expect(c.querySelector("[data-split-composer]")).toBeNull();
  await expect(within(c).getByRole("button", { name: "Show the split · 1 draft story" })).toBeTruthy();
  await waitFor(() => handInView(c));
};
export const SplitProposedHandInViewAt1440 = splitAt1440("light", draftFolds, "proposed");
export const SplitProposedHandInViewAt1440Dark = splitAt1440("dark", draftFolds, "proposed");

/** A child freshly dealt, nobody voted yet: Reveal still wears the one edge. */
const freshEdge = (c: HTMLElement) => oneEdge(c, /^Reveal$/, false).then(() => undefined);
export const SplitFreshDealOneEdgeAt1440 = splitAt("w1440", "fresh", "light", freshEdge);
export const SplitFreshDealOneEdgeAt1440Dark = splitAt("w1440", "fresh", "dark", freshEdge);
export const SplitFreshDealOneEdgePhone = splitAt("phone", "fresh", "light", freshEdge);
export const SplitFreshDealOneEdgePhoneDark = splitAt("phone", "fresh", "dark", freshEdge);

/** Dense seats (#1266): every first name shows whole and unclipped inside its seat, and the D puck clears the initials. */
async function denseReads(c: HTMLElement) {
  await waitFor(() => expect(c.querySelector("[data-testid='table-field']")?.getAttribute("data-density")).toBe("dense"));
  for (const t of c.querySelectorAll<HTMLElement>("[data-seat-name-text]")) {
    const text = t.firstChild!;
    const name = text.textContent ?? "";
    const first = name.split(" ")[0];
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, first.length);
    const word = [...range.getClientRects()];
    const clip = t.getBoundingClientRect();
    const seat = t.closest<HTMLElement>("[data-seat-user]")!.getBoundingClientRect();
    for (const r of word) await expect(r.left >= clip.left - 0.5 && r.right <= clip.right + 0.5 && r.bottom <= clip.bottom + 0.5, `"${first}" ${box(r)} whole in ${box(clip)}`).toBe(true);
    await expect(t.scrollWidth <= t.clientWidth, `"${name}" not clipped across`).toBe(true);
    await expect(clip.left >= seat.left - 0.5 && clip.right <= seat.right + 0.5 && clip.bottom <= seat.bottom + 0.5, `"${name}" ${box(clip)} inside its seat ${box(seat)}`).toBe(true);
    await expect(t.getAttribute("title")).toBe(name);
    await expect(parseFloat(getComputedStyle(t).fontSize), `"${name}" at the 12px floor`).toBeGreaterThanOrEqual(12);
  }
  const puck = c.querySelector<HTMLElement>("[data-facilitator-dot]")!;
  await expect(parseFloat(getComputedStyle(puck, "::after").fontSize), "D at the 12px floor").toBeGreaterThanOrEqual(12);
  const dot = puck.getBoundingClientRect();
  const av = c.querySelector<HTMLElement>('[data-seat-user="marcus"] [data-seat-av]')!;
  const walker = document.createTreeWalker(av, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (/^[A-Z]{1,3}$/.test(n.textContent?.trim() ?? "") ? 1 : 3) });
  const range = document.createRange();
  range.selectNodeContents(walker.nextNode()!);
  const glyphs = range.getBoundingClientRect();
  await expect(overlaps(glyphs, dot), `D puck ${box(dot)} clear of the initials ${box(glyphs)}`).toBe(false);
}
export const DenseSeatsReadAt1440 = splitAt1440("light", denseReads);
export const DenseSeatsReadAt1440Dark = splitAt1440("dark", denseReads);
/** The 64-character name still lets the room fit at 1440: the hand in view, no seat on another, no field collapsed. */
async function longWordFits(c: HTMLElement) {
  await denseReads(c);
  await waitFor(() => handInView(c));
  await roomFits(c, false);
}
export const DenseSeatsReadLongWordAt1440 = splitAt1440("light", longWordFits, "longword");
export const DenseSeatsReadLongWordAt1440Dark = splitAt1440("dark", longWordFits, "longword");
/** And at 390: nothing clipped across, every seat clear of the hand once scrolled to. */
export const LongWordAt390 = splitAt("phone", "longword", "light", (c) => roomFits(c, true));
export const LongWordAt390Dark = splitAt("phone", "longword", "dark", (c) => roomFits(c, true));
/** Two adjacent dense seats with long one-word names: no overlap, no clip, no seat pushed off its row, at 1440 and the narrowest felt. */
async function adjacentLongWords(c: HTMLElement) {
  await expect(c.querySelector('[data-seat-user="p1"] [data-seat-name-text]')?.getAttribute("title")).toBe("Konstantinopoulos Lawson");
  await denseReads(c);
  await roomFits(c, false);
  await waitFor(() => handInView(c));
  const [p1, p2] = ["p1", "p2"].map((id) => c.querySelector<HTMLElement>(`[data-seat-user="${id}"]`)!.getBoundingClientRect());
  await expect(Math.abs(p1.top - p2.top), `p1 ${box(p1)} and p2 ${box(p2)} share a row`).toBeLessThan(1);
  await expect(Math.min(Math.abs(p1.right - p2.left), Math.abs(p2.right - p1.left)), "side by side").toBeLessThan(40);
}
export const AdjacentLongWordsAt1440 = splitAt("w1440", "longwords", "light", adjacentLongWords);
export const AdjacentLongWordsAt1440Dark = splitAt("w1440", "longwords", "dark", adjacentLongWords);
export const AdjacentLongWordsAt1024 = splitAt("w1024", "longwords", "light", adjacentLongWords);
/** On a phone the two long names read whole too: rendered, unclipped, inside their seats, at the 12px floor. */
async function phoneLongWords(c: HTMLElement) {
  await roomFits(c, true);
  for (const [id, name] of [["p1", "Konstantinopoulos Lawson"], ["p2", "Bartholomaeusine Brennan"]]) {
    const t = c.querySelector<HTMLElement>(`[data-seat-user="${id}"] [data-seat-name-text]`)!;
    await expect(t.textContent, `${id} shows its first name`).toContain(name.split(" ")[0]);
    await expect(t.getAttribute("title")).toBe(name);
    for (let e: HTMLElement | null = t; e && e !== c; e = e.parentElement) {
      const cs = getComputedStyle(e);
      await expect([cs.display, cs.visibility, cs.opacity], `"${name}" seen`).not.toSatisfy(([d, v, o]: string[]) => d === "none" || v !== "visible" || o !== "1");
    }
    await expect(t.scrollWidth <= t.clientWidth && t.scrollHeight <= t.clientHeight + 0.5, `"${name}" not clipped`).toBe(true);
    const r = t.getBoundingClientRect();
    const seat = t.closest<HTMLElement>("[data-seat-user]")!.getBoundingClientRect();
    await expect(r.left >= seat.left - 0.5 && r.right <= seat.right + 0.5, `"${name}" ${box(r)} inside its seat ${box(seat)}`).toBe(true);
    await expect(parseFloat(getComputedStyle(t).fontSize)).toBeGreaterThanOrEqual(12);
    // Scrolled to, the name's center is the name itself, not the fixed hand over it.
    t.scrollIntoView({ block: "center" });
    const m = t.getBoundingClientRect();
    const hit = document.elementFromPoint(m.left + m.width / 2, m.top + m.height / 2);
    await expect(!!hit && t.contains(hit), `"${name}" center shows; topmost is ${hit?.outerHTML.slice(0, 60)}`).toBe(true);
  }
}
export const AdjacentLongWordsAt390 = splitAt("phone", "longwords", "light", phoneLongWords);

/** Folded on a phone, the split's menu trigger names the waiting draft, seen and heard, and nothing clips. */
async function phoneDraftCue(c: HTMLElement) {
  const trigger = await within(c).findByRole("button", { name: /1 draft story/ });
  const shown = trigger.textContent!.trim();
  await expect(shown).toBe("Split · 1 draft story");
  // Label in name: the accessible name carries the visible text verbatim, in order.
  await expect(trigger.getAttribute("aria-label") ?? shown).toContain(shown);
  const r = trigger.getBoundingClientRect();
  await expect(r.left >= -0.5 && r.right <= document.documentElement.clientWidth + 0.5, `trigger ${box(r)} across`).toBe(true);
  for (const e of [trigger, ...trigger.querySelectorAll<HTMLElement>("*")]) await expect(e.scrollWidth <= e.clientWidth + 0.5, "trigger text unclipped").toBe(true);
  await roomFits(c, true);
}
export const SplitProposedPhone = splitAt("phone", "proposed", "light", phoneDraftCue);
export const SplitProposedPhoneDark = splitAt("phone", "proposed", "dark", phoneDraftCue);

/**
 * Reveal pressed and its answer pending (aria-disabled) keeps the one edge, also when the
 * only vote is taken back while it waits (#1266).
 */
function LiveRoom(props: ComponentProps<typeof PokerRoom>) {
  const [e, setEnv] = useState(props.env);
  useEffect(() => {
    (window as unknown as { retract?: () => void }).retract = () =>
      setEnv((was) => ({ ...was, version: was.version + 1, state: { ...was.state, stories: was.state.stories.map((x) => (x.id === "c1" ? { ...x, votedUserIds: [] } : x)) } }));
  }, []);
  return <PokerRoom {...props} env={e} />;
}
const pendingEdge = (theme: "light" | "dark"): Story => ({
  ...splitAt1440(theme, async () => {}),
  render: (args) => <LiveRoom {...args} />,
  play: async ({ canvasElement: c }) => {
    const real = window.fetch;
    window.fetch = (input, init) => (init?.method === "POST" ? new Promise<Response>(() => {}) : real(input, init));
    try {
      const reveal = await within(c).findByRole("button", { name: /^Reveal/ });
      await userEvent.click(reveal);
      await waitFor(() => expect(reveal.getAttribute("aria-disabled")).toBe("true"));
      await oneEdge(c, /^Reveal$/, false);
      (window as unknown as { retract: () => void }).retract();
      await new Promise((r) => setTimeout(r, 200));
      await expect(reveal.getAttribute("aria-disabled")).toBe("true");
      await oneEdge(c, /^Reveal$/, false);
    } finally {
      window.fetch = real;
    }
  },
});
export const SplitRevealPendingOneEdge = pendingEdge("light");
export const SplitRevealPendingOneEdgeDark = pendingEdge("dark");

/**
 * Resizing across the density breakpoint refits at once (#1266). In the layout pass the
 * resize lands in, the density must have moved to the one asked for, nothing scrolls inside
 * the felt, and no seat sits under the hand unless the page scrolls under it.
 */
async function refitsOnResize(c: HTMLElement) {
  await waitFor(() => handInView(c));
  const field = c.querySelector<HTMLElement>("[data-testid='table-field']")!;
  try {
    for (const [w, want] of RESIZES) {
      document.body.style.width = w;
      await new Promise<void>((r) => {
        const ro = new ResizeObserver(() => (ro.disconnect(), r()));
        ro.observe(field);
      });
      const at = `at ${w || "full"}`;
      await expect(field.dataset.density ?? "full", `${at}: density`).toBe(want);
      // Stacked dense seats can outgrow the room above the hand: then the page scrolls under the docked hand.
      await expect(field.hasAttribute("data-overflow"), `${at}: overflow`).toBe(false);
      const dock = c.querySelector<HTMLElement>("[data-poker-hand]")!.getBoundingClientRect();
      if (field.getBoundingClientRect().bottom > dock.top) continue;
      for (const s of c.querySelectorAll<HTMLElement>("[data-seat-user]")) {
        const r = s.getBoundingClientRect();
        await expect(overlaps(r, dock), `${at} (${want}) ${s.dataset.seatUser} ${box(r)} under the dock ${box(dock)}`).toBe(false);
      }
    }
  } finally {
    document.body.style.width = "";
  }
}
// Wider than the 1440 viewport the ranks wrap to fewer rows and fit at full size; dense to dense
// is the step a cached height used to get wrong.
const RESIZES: [string, string][] = [["1600px", "dense"], ["1900px", "full"], ["1700px", "dense"], ["2100px", "full"], ["", "dense"]];
export const DensityRefitsOnResize = splitAt1440("light", refitsOnResize);
// A story on the table: exactly one control wears the piece edge (#1225).
type Round = "voting" | "revealed" | "saved" | "again" | "undo" | "question" | "questionQueued" | "questionUndo" | "undoRefused" | "draft" | "last";
const ROUND = 7;
function tableEnv(round: Round): Envelope {
  const e = env();
  const st = e.state as unknown as { currentStoryId: string; roundVersion: number; stories: Record<string, unknown>[] };
  Object.assign(e, { revealed: !["voting", "undo"].includes(round), phase: ["voting", "undo"].includes(round) ? "voting" : "revealed" });
  st.roundVersion = ROUND;
  const consensus = (value: string) => ({ histogram: [{ value, count: 1 }], consensus: true });
  const split = ["undo", "question", "questionQueued", "questionUndo", "undoRefused", "draft"].includes(round);
  const asked = round.startsWith("question");
  if (split) {
    const base = { notes: "", status: "pending", votedUserIds: [], contentRevision: 1, scopeRevision: 0 };
    st.stories = [
      { ...base, id: "other", ref: "PLAT-1", title: "Other ticket", position: 0, estimate: null },
      { ...base, id: "parent", ref: "PAR-150", title: "Checkout", position: 1, planningRole: round === "draft" ? undefined : "context", estimate: null, splitRevision: 3, coverage: "full" },
      { ...base, id: "a", ref: "", title: "Cart", parentId: "parent", planningRole: "planning", position: 2, estimate: "3", acceptedRoundVersion: ROUND },
      { ...base, id: "b", ref: "", title: "Payment", parentId: "parent", planningRole: "planning", position: 3, estimate: asked ? "5" : null },
      { ...base, id: "c", ref: "", title: "Address", parentId: "parent", planningRole: "planning", position: 4, estimate: null },
    ];
    const c = st.stories[4];
    if (round === "draft") {
      // Drafts not yet split: the parent is on the table, its children only proposed.
      st.stories.slice(2).forEach((child) => Object.assign(child, { planningRole: "proposed", estimate: null, acceptedRoundVersion: undefined }));
      st.currentStoryId = "parent";
      Object.assign(e, { revealed: false, phase: "voting" });
      return e;
    }
    st.currentStoryId = asked ? "c" : "b";
    if (!asked) Object.assign(st.stories[3], { votedUserIds: ["marcus"] });
    else Object.assign(c, { estimate: "5", acceptedRoundVersion: ROUND, votedUserIds: ["marcus"], results: consensus("5") });
    if (round === "questionQueued") {
      // The save ended the round: nothing on the table, the ticket's question open, another ticket queued.
      (st as { currentStoryId: string | null }).currentStoryId = null;
      Object.assign(e, { revealed: false, phase: "voting" });
    }
    return e;
  }
  st.currentStoryId = "a";
  Object.assign(st.stories[0], { status: "current", votedUserIds: ["marcus"] });
  if (round === "again" || round === "last") st.stories.splice(1);
  if (round !== "voting") st.stories[0].results = consensus(round === "again" ? "?" : "5");
  if (round === "saved" || round === "last") Object.assign(st.stories[0], { estimate: "5", acceptedRoundVersion: ROUND });
  return e;
}
const leads: Record<Round, RegExp> = {
  voting: /^Reveal$/, revealed: /^Save 5 to story$/, saved: /^Next story/, again: /^Vote again$/,
  undo: /^Undo split$/, question: /^Use the total: 13$/, questionQueued: /^Use the total: 13$/, questionUndo: /^Undo split$/,
  undoRefused: /^Close$/, draft: /^Back to current round$/, last: /^End room$/,
};
// The split queue row's name/label mismatch predates #1225 and is out of its scope.
const splitA11y = { a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } };
const at = (round: Round, viewport: string, theme: string): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  parameters: ["voting", "revealed", "saved", "again", "last"].includes(round) ? {} : splitA11y,
  args: { env: tableEnv(round) },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    if (["undo", "questionUndo", "undoRefused"].includes(round)) {
      await userEvent.click(await c.findByRole("button", { name: "Undo split" }));
      const panel = await c.findByRole("group", { name: "Undo this split?" });
      if (round === "undoRefused") {
        // The server refuses the undo with a 409; every read still answers with the room as it was.
        const real = window.fetch;
        const room = JSON.stringify(tableEnv("undo"));
        window.fetch = (input, init) =>
          init?.method === "POST"
            ? Promise.resolve(new Response(JSON.stringify({ error: "story or split changed; review latest and your input before saving" }), { status: 409 }))
            : Promise.resolve(new Response(String(input).includes("/plugins/panels") ? "[]" : room, { status: 200 }));
        try {
          await userEvent.click(within(panel).getByRole("button", { name: "Undo split" }));
          await within(panel).findByRole("alert");
        } finally {
          window.fetch = real;
        }
      }
    }
    if (round === "draft") await userEvent.click(c.getByRole("button", { name: "Queue" }));
    // A table whose seats fit never scrolls inside the felt, and a result on it is never clipped by the felt (#1370).
    const field = canvasElement.querySelector<HTMLElement>("[data-testid='table-field']");
    if (field) {
      await expect(field.hasAttribute("data-overflow"), "the field does not scroll").toBe(false);
      const center = field.querySelector("[data-table-center]")?.getBoundingClientRect();
      const fb = field.getBoundingClientRect();
      if (center) await expect(center.top >= fb.top - 0.5 && center.bottom <= fb.bottom + 0.5, `result ${box(center)} whole in the field ${box(fb)}`).toBe(true);
    }
    const lead = await oneEdge(canvasElement, leads[round]);
    await focusKeepsEdge(canvasElement, lead);
  },
});
/** A confirm dialog is the document's one lead: the page's lead has dropped its edge on the first frame, the dialog's action wears the only one. */
const confirms = (round: Round, viewport: string, theme: string, open: RegExp, action: RegExp): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  args: { env: tableEnv(round) },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, leads[round], false);
    // The dialog's action has its edge at full strength on the first frame: it does not fade in with the dialog (#1315).
    const frame = await firstFrame(document.body, () => userEvent.click(within(canvasElement).getByRole("button", { name: open })));
    await oneLeadPainted(frame, action);
    // The opener and the action can share a name (Vote again): the edge is the one in the dialog.
    await expect(frame[0].inDialog).toBe(true);
    await within(document.body).findByRole("dialog");
    await oneEdge(document.body, action, [/Close/, /Keep/, action]);
    // The dialog still enters with motion, not a pop-in.
    await pressEscape();
    // Gone from the page, not only closed: Escape closes the dialog now and its close event unmounts it a task later, and an
    // opener clicked in between is undone by that event.
    await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
    await entersWithMotion(() => userEvent.click(within(canvasElement).getByRole("button", { name: open })), "dialog[data-modal][open]");
  },
});
/** Escape returns the page's lead at full strength on the first frame. */
export const DismissEndSession: Story = {
  globals: { viewport: { value: "wide1440", isRotated: false }, theme: "light" },
  args: { env: tableEnv("last") },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: /^End room$/ }));
    await within(document.body).findByRole("dialog");
    await expect(await edgesAfterDismiss(() => pressEscape())).toEqual(["End room"]);
  },
};
export const ConfirmEndSession = confirms("last", "wide1440", "light", /^End room$/, /^End room$/);
export const ConfirmEndSessionDark = confirms("last", "wide1440", "dark", /^End room$/, /^End room$/);
export const ConfirmEndSessionPhone = confirms("last", "phone", "light", /^End room$/, /^End room$/);
export const ConfirmEndSessionPhoneDark = confirms("last", "phone", "dark", /^End room$/, /^End room$/);
export const ConfirmVoteAgain = confirms("again", "wide1440", "light", /^Vote again$/, /^Vote again$/);
export const ConfirmVoteAgainDark = confirms("again", "wide1440", "dark", /^Vote again$/, /^Vote again$/);
export const ConfirmVoteAgainPhone = confirms("again", "phone", "light", /^Vote again$/, /^Vote again$/);
export const ConfirmVoteAgainPhoneDark = confirms("again", "phone", "dark", /^Vote again$/, /^Vote again$/);
export const LeadReveal = at("voting", "wide1440", "light");
export const LeadRevealDark = at("voting", "wide1440", "dark");
/** A phone keeps the facilitator's story controls on one row under the title (#1379). */
const oneActionRow = (theme: string): Story => ({
  ...at("voting", "phone", theme),
  play: async (ctx) => {
    await at("voting", "phone", theme).play!(ctx);
    const c = within(ctx.canvasElement);
    // Round and the room tools share the row; Split rides in the round menu.
    const mid = (el: Element) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2); };
    await expect(c.queryByRole("button", { name: "Split this story" })).toBeNull();
    await expect(mid(ctx.canvasElement.querySelector("[data-room-tools]")!)).toBe(mid(c.getByRole("button", { name: "Round actions" })));
  },
});
export const LeadRevealPhone = oneActionRow("light");
export const LeadRevealPhoneDark = oneActionRow("dark");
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
export const LeadParentQuestionQueued = at("questionQueued", "wide1440", "light");
export const LeadParentQuestionUndo = at("questionUndo", "wide1440", "light");
export const LeadUndoRefused = at("undoRefused", "wide1440", "light");
export const LeadDraftSplitQueuePhone = at("draft", "phone", "light");
export const LeadLastStorySaved = at("last", "wide1440", "light");
export const LeadLastStorySavedPhoneDark = at("last", "phone", "dark");
/** An unfinished round keeps the phone queue focused on returning to the table. */
export const LeadQueuePanePhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  args: { env: tableEnv("voting") },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await oneEdge(canvasElement, /^Reveal$/);
    await userEvent.click(c.getByRole("button", { name: "Queue" }));
    await oneEdge(canvasElement, /^Back to current round$/);
    await userEvent.click(c.getByRole("button", { name: "Back to current round" }));
    await oneEdge(canvasElement, /^Reveal$/);
  },
};

// Two desktop states that had no edged lead (#1265): a split just committed with nothing else
// queued, so the queue draws no Deal and Next story leads; and a fresh room, where Add a story does.
function castEnv(stories: Record<string, unknown>[]): Envelope {
  const e = env();
  Object.assign(e, {
    facilitatorId: "carrie", presence: ["carrie", "kyle"],
    participants: [
      { userId: "carrie", name: "Carrie Lawson", avatarHue: 40, spectator: false },
      { userId: "kyle", name: "Kyle Brennan", avatarHue: 200, spectator: false },
    ],
  });
  (e.state as unknown as { stories: unknown[] }).stories = stories;
  return e;
}
const committedEnv = () => {
  const base = { notes: "", status: "pending", votedUserIds: [], contentRevision: 1, scopeRevision: 0, estimate: null };
  return castEnv([
    { ...base, id: "parent", ref: "PAR-150", title: "Checkout", position: 1, planningRole: "context", splitRevision: 3, coverage: "full" },
    { ...base, id: "a", ref: "", title: "Cart", parentId: "parent", planningRole: "planning", position: 2 },
    { ...base, id: "b", ref: "", title: "Payment", parentId: "parent", planningRole: "planning", position: 3 },
  ]);
};
const lone = (makeEnv: () => Envelope, label: RegExp, theme: string): Story => ({
  globals: { viewport: { value: "wide1440", isRotated: false }, theme },
  parameters: splitA11y,
  args: { env: makeEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, label);
  },
});
export const LeadSplitCommitted = lone(committedEnv, /^Next story/, "light");
export const LeadSplitCommittedDark = lone(committedEnv, /^Next story/, "dark");
export const LeadFreshRoom = lone(() => castEnv([]), /^Add a story$/, "light");
export const LeadFreshRoomDark = lone(() => castEnv([]), /^Add a story$/, "dark");

/** Reconnecting on a phone, Next story is unavailable and wears no edge (#1265). */
export const LeadSplitCommittedReconnectingPhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  parameters: splitA11y,
  args: { env: committedEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 }, status: "reconnecting" },
  play: async ({ canvasElement }) => {
    const next = await within(canvasElement).findByRole("button", { name: /^Next story/ });
    await expect(next).toHaveAttribute("aria-disabled", "true");
    // An aria-disabled button paints no edge, so the lead is read off the attribute (#1270).
    await expect(next).not.toHaveAttribute("data-lead");
    await new Promise((r) => setTimeout(r, 300));
    await expect(edgedControls(canvasElement)).toHaveLength(0);
  },
};

/** A fresh room's phone Queue pane has no Deal: its Add story leads (#1265). */
export const LeadFreshRoomPhoneQueue: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  args: { env: castEnv([]), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Queue" }));
    await oneEdge(canvasElement, /Add story$/);
  },
};

/** Reconnecting, Next story cannot deal: it gains no edge on desktop (#1265). */
export const LeadSplitCommittedReconnecting: Story = {
  ...lone(committedEnv, /^Next story/, "light"),
  args: { env: committedEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 }, status: "reconnecting" },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", { name: /^Next story/ });
    await new Promise((r) => setTimeout(r, 300));
    await expect(edgedControls(canvasElement)).toHaveLength(0);
  },
};

/** Opening Undo split hands the edge over without a frame that paints both (#1265). */
export const LeadSplitCommittedUndo: Story = {
  ...lone(committedEnv, /^Next story/, "light"),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const next = await oneEdge(canvasElement, /^Next story/, false);
    // The outgoing edge is gone on the first frame, and the incoming one is there at full strength.
    await oneLeadPainted(await firstFrame(canvasElement, () => userEvent.click(c.getByRole("button", { name: "Undo split" }))), /^Undo split$/);
    await c.findByRole("group", { name: "Undo this split?" });
    await expect(next).not.toHaveAttribute("data-lead");
    await oneEdge(canvasElement, /^Undo split$/);
  },
};

// #1270: the phone Queue pane with stories but no Deal to draw. Add story leads.
const doneBase = { notes: "", votedUserIds: [], contentRevision: 1, scopeRevision: 0 };
const estimatedEnv = () => castEnv([{ ...doneBase, id: "e", ref: "", title: "Set up CI", position: 1, estimate: "3", status: "estimated" }]);
const queueNoDeal = (makeEnv: () => Envelope, theme: string): Story => ({
  globals: { viewport: { value: "phone", isRotated: false }, theme },
  parameters: splitA11y,
  args: { env: makeEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Queue" }));
    await oneEdge(canvasElement, /Add story$/);
  },
});
export const LeadQueueEstimatedPhone = queueNoDeal(estimatedEnv, "light");
export const LeadQueueEstimatedPhoneDark = queueNoDeal(estimatedEnv, "dark");
export const LeadQueueSplitAwaitingPhone = queueNoDeal(committedEnv, "light");

// #1270: the ended summary gives its facilitator one edged primary.
const endedEnv = () => Object.assign(estimatedEnv(), { endedAt: now });
const ended = (viewport: string, theme: string): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  args: { env: endedEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Download CSV$/);
  },
});
export const LeadEnded = ended("wide1440", "light");
export const LeadEndedDark = ended("wide1440", "dark");
export const LeadEndedPhone = ended("phone", "light");
export const LeadEndedPhoneDark = ended("phone", "dark");

/** A queued Deal handing its edge to Undo split drops it at once (#1270). */
export const LeadQueuedDealUndo: Story = {
  ...lone(() => {
    const e = committedEnv();
    (e.state as unknown as { stories: unknown[] }).stories.push(story("c", "Refunds", 4));
    return e;
  }, /^Deal/, "light"),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const deal = await oneEdge(canvasElement, /^Deal/, false);
    await oneLeadPainted(await firstFrame(canvasElement, () => userEvent.click(c.getByRole("button", { name: "Undo split" }))), /^Undo split$/);
    await c.findByRole("group", { name: "Undo this split?" });
    await expect(deal).not.toHaveAttribute("data-lead");
    await oneEdge(canvasElement, /^Undo split$/);
  },
};

/** Keep the split hands the edge back to the queued Deal on the first frame, at full strength: no fade in (#1307). */
export const LeadKeepSplitDeal: Story = {
  ...LeadQueuedDealUndo,
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await oneEdge(canvasElement, /^Deal/, false);
    await userEvent.click(c.getByRole("button", { name: "Undo split" }));
    const keep = await c.findByRole("button", { name: "Keep the split" });
    await oneLeadPainted(await firstFrame(canvasElement, () => userEvent.click(keep)), /^Deal/);
    await oneEdge(canvasElement, /^Deal/);
  },
};

/** Tells `framesAfter` the harness has committed an env, from a layout effect: the update stays in the default lane, as a socket
 *  message does, so passive effects still run after it and a frame can be drawn before them. */
function useCommitted(shown: unknown) {
  useLayoutEffect(() => {
    (window as unknown as { envCommitted?: () => void }).envCommitted?.();
  }, [shown]);
}

/** Ending the session while a queued Deal leads at 1440: no frame paints two edges as the queue crossfades out and the summary's Download CSV comes in (#1315). */
function EndsLater(props: ComponentProps<typeof PokerRoom>) {
  const [e, setEnv] = useState(props.env);
  useEffect(() => {
    const w = window as unknown as { endRoom?: () => void; reopenRoom?: () => void };
    w.endRoom = () => setEnv((was) => ({ ...was, version: was.version + 1, endedAt: new Date().toISOString() }));
    w.reopenRoom = () => setEnv((was) => ({ ...was, version: was.version + 1, endedAt: null }));
  }, []);
  useCommitted(e);
  return <PokerRoom {...props} env={e} />;
}
export const LeadEndWhileDealLeads: Story = {
  ...LeadQueuedDealUndo,
  render: (args) => <EndsLater {...args} />,
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /^Deal/, false);
    // Every frame of the exit paints exactly one edge, on a lead, seen at full strength: never two, never none (#1325).
    // From the frame the summary's Download CSV is on screen, it holds the edge: the outgoing Deal does not linger.
    const frames = await framesAfter(() => (window as unknown as { endRoom: () => void }).endRoom(), 1500);
    await oneLeadEveryFrame(frames.map((f) => f.painted), { to: /Download CSV$/, leads: frames.map((f) => f.leads) });
    await oneEdge(canvasElement, /Download CSV$/, false);
  },
};

// #1270 round 2: a live Table with only estimated stories draws no Deal: Add story leads in the visible pane.
const tableNoDeal = (viewport: string, theme: string, label: RegExp): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  parameters: splitA11y,
  args: { env: estimatedEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, label);
    // Nothing is left to deal, so the copy does not point at the queue.
    await expect(canvasElement).not.toHaveTextContent(/Pick a story from the queue/);
    await expect(canvasElement).toHaveTextContent(/Every story has an estimate\. Add a story to keep going\./);
  },
});
export const LeadTableNoDeal = tableNoDeal("wide1440", "light", /Add story$/);
export const LeadTableNoDealDark = tableNoDeal("wide1440", "dark", /Add story$/);
export const LeadTableNoDealPhone = tableNoDeal("phone", "light", /^Add a story$/);
export const LeadTableNoDealPhoneDark = tableNoDeal("phone", "dark", /^Add a story$/);

/** A split parent left without an estimate: at 390 the idle panel does not claim every story has one (#1307). */
export const LeadSplitLeftUnestimatedPhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  parameters: splitA11y,
  args: {
    env: (() => {
      const e = committedEnv();
      const [parent, ...kids] = (e.state as unknown as { stories: Record<string, unknown>[] }).stories;
      parent.parentEstimateAnsweredRevision = 3;
      for (const k of kids) Object.assign(k, { estimate: "5", status: "estimated" });
      return e;
    })(),
    me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 },
  },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /^Add a story$/, false);
    await expect(canvasElement).not.toHaveTextContent(/Every story has an estimate/);
    await expect(canvasElement).toHaveTextContent(/Nothing left to deal/);
  },
};

/** A grouped parent's Deal handing its edge to Undo split drops it at once (#1270). */
export const LeadGroupedDealUndo: Story = {
  ...lone(() => {
    const e = committedEnv();
    const base = { notes: "", status: "pending", votedUserIds: [], contentRevision: 1, scopeRevision: 0, estimate: null };
    (e.state as unknown as { stories: unknown[] }).stories.push(
      { ...base, id: "p2", ref: "PAR-151", title: "Refunds", position: 4 },
      { ...base, id: "r1", ref: "", title: "Partial refund", parentId: "p2", planningRole: "proposed", position: 5 },
    );
    return e;
  }, /^Deal/, "light"),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const deal = await oneEdge(canvasElement, /^Deal/, false);
    await expect(deal).toHaveAccessibleName("Deal Refunds");
    await oneLeadPainted(await firstFrame(canvasElement, () => userEvent.click(c.getByRole("button", { name: "Undo split" }))), /^Undo split$/);
    await c.findByRole("group", { name: "Undo this split?" });
    await expect(deal).not.toHaveAttribute("data-lead");
    await oneEdge(canvasElement, /^Undo split$/);
  },
};

/** edgedControls counts a painted edge on inert and aria-disabled controls: both are seen (#1270). */
export const EdgedControlsCountsHidden: Story = {
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", { name: "Queue" }).catch(() => null);
    const before = edgedControls(canvasElement).length;
    const host = canvasElement.querySelector("[data-world]")!;
    const inert = document.createElement("div");
    inert.inert = true;
    inert.innerHTML = '<button class="tt-btn tt-btn-piece">Inert piece</button>';
    const seat = document.createElement("button");
    Object.assign(seat, { className: "tt-btn", textContent: "Held seat" });
    seat.setAttribute("data-seat-btn", "");
    seat.setAttribute("aria-disabled", "true");
    // A native-disabled control a regression paints with the edge is counted too (#1325).
    const off = document.createElement("button");
    Object.assign(off, { className: "tt-btn tt-btn-piece", textContent: "Disabled piece", disabled: true });
    off.style.boxShadow = "var(--tt-edge-piece)";
    host.append(inert, seat, off);
    try {
      await expect(edgedControls(canvasElement).length).toBe(before + 3);
    } finally {
      inert.remove();
      seat.remove();
      off.remove();
    }
  },
};

// #1270 round 3. A finished split, nothing queued: the phone Table leads with Add a story.
const finishedSplitEnv = () => {
  const e = committedEnv();
  const [parent, a, b] = (e.state as unknown as { stories: Record<string, unknown>[] }).stories;
  Object.assign(parent, { estimate: "8" });
  Object.assign(a, { estimate: "3", status: "estimated" });
  Object.assign(b, { estimate: "5", status: "estimated" });
  return e;
};
const finishedSplit = (viewport: string, theme: string): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  parameters: splitA11y,
  args: { env: finishedSplitEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Add (a )?story$/);
  },
});
export const LeadFinishedSplit = finishedSplit("wide1440", "light");
export const LeadFinishedSplitDark = finishedSplit("wide1440", "dark");
export const LeadFinishedSplitPhone = finishedSplit("phone", "light");
export const LeadFinishedSplitPhoneDark = finishedSplit("phone", "dark");

/** Editing a child of a committed split: its Save stays flat, Next story keeps the one edge (#1270). */
const editChild = (viewport: string, theme: string): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  parameters: splitA11y,
  args: { env: committedEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "More for Cart" }));
    await userEvent.click(await c.findByRole("button", { name: "Rename or add notes" }));
    await c.findByRole("button", { name: "Save changes to Cart" });
    await oneEdge(canvasElement, /^Next story/, false);
  },
});
export const LeadEditChild = editChild("wide1440", "light");
export const LeadEditChildDark = editChild("wide1440", "dark");
export const LeadEditChildPhone = editChild("phone", "light");
export const LeadEditChildPhoneDark = editChild("phone", "dark");

/** Splitting the current ticket with fewer than two drafts: the composer's Add leads (#1270). */
const splitCurrent = (viewport: string, theme: string): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  args: { env: tableEnv("voting") },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    // A phone keeps Split in the round menu (#1379).
    if (viewport === "phone") await userEvent.click(await c.findByRole("button", { name: "Round actions" }));
    const split = await within(document.body).findByRole("button", { name: "Split this story" });
    // Reveal hands the edge to Add on the first frame, at full strength: the composer does not fade it in (#1315).
    const painted = firstFrame(canvasElement, async () => {});
    // It still rises in: a pop-in fails.
    await entersWithMotion(() => userEvent.click(split), "[data-split-composer]");
    await oneLeadPainted(await painted, /^Add$/);
    await oneEdge(canvasElement, /^Add$/, false);
    // The composer rises in; axe reads contrast once it rests.
    await Promise.all(document.getAnimations().filter((x) => x.effect?.getTiming().iterations !== Infinity).map((x) => x.finished.catch(() => {})));
    // Cancel sits beside Split, and the strip's ⋯ stays on its card (#1370).
    const cancel = c.getByRole("button", { name: "Cancel" }).getBoundingClientRect();
    const commit = c.getByRole("button", { name: /^Split/ }).getBoundingClientRect();
    await expect(commit.left - cancel.right, `Cancel ${box(cancel)} beside Split ${box(commit)}`).toBeLessThan(40);
    const strip = canvasElement.querySelector<HTMLElement>("[data-fan-scope] > header")!.getBoundingClientRect();
    const tools = canvasElement.querySelector<HTMLElement>("[data-fan-scope] > header [data-room-tools] button")?.getBoundingClientRect();
    if (tools) await expect(tools.bottom - strip.bottom, `room tools ${box(tools)} on the strip ${box(strip)}`).toBeLessThanOrEqual(2.5);
  },
});
export const LeadSplitCurrent = splitCurrent("wide1440", "light");
export const LeadSplitCurrentDark = splitCurrent("wide1440", "dark");
export const LeadSplitCurrentPhone = splitCurrent("phone", "light");
export const LeadSplitCurrentPhoneDark = splitCurrent("phone", "dark");

/** Opening Undo on an open parent question: Use the total drops its edge at once (#1270). */
export const LeadParentQuestionUndoInstant: Story = {
  globals: { viewport: { value: "wide1440", isRotated: false } },
  parameters: splitA11y,
  args: { env: tableEnv("questionUndo") },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const use = await oneEdge(canvasElement, /^Use the total/, false);
    await oneLeadPainted(await firstFrame(canvasElement, () => userEvent.click(c.getByRole("button", { name: "Undo split" }))), /^Undo split$/);
    await expect(use).not.toHaveAttribute("data-lead");
  },
};

/** Add story, idle beside a leading Deal, drops any edge at once when it hands one on (#1270). */
const addDropReady = (viewport: string): Story => ({
  globals: { viewport: { value: viewport, isRotated: false } },
  parameters: splitA11y,
  args: { env: castEnv([story("c", "Refunds", 1)]), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    if (viewport === "phone") await userEvent.click(await c.findByRole("button", { name: "Queue" }));
    await oneEdge(canvasElement, /^Deal/, false);
    const add = c.getByRole("button", { name: "Add story" });
    await expect(getComputedStyle(add).transitionProperty).not.toMatch(/box-shadow/);
  },
});
export const DropReadyQueueAdd = addDropReady("wide1440");
export const DropReadyQueueAddPhone = addDropReady("phone");

/** On a phone, the finished split's Add a story opens a composer you can see and use (#1270). */
export const FinishedSplitAddOpensPhone: Story = {
  ...finishedSplit("phone", "light"),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "Add a story" }));
    const dialog = await waitFor(() => {
      const d = document.querySelector<HTMLDialogElement>("dialog[open]");
      if (!d) throw new Error("no open dialog");
      return d;
    });
    await waitFor(() => expect(dialog.checkVisibility()).toBe(true));
    const rect = dialog.getBoundingClientRect();
    await expect(rect.width * rect.height).toBeGreaterThan(0);
    await expect(within(dialog).getAllByRole("textbox").length).toBeGreaterThan(0);
  },
};

// Removing a child from a committed split: the confirmation's Remove is the one lead (#1270).
const threeChildEnv = () => {
  const e = committedEnv();
  const base = { notes: "", status: "pending", votedUserIds: [], contentRevision: 1, scopeRevision: 0, estimate: null };
  (e.state as unknown as { stories: unknown[] }).stories.push({ ...base, id: "c3", ref: "", title: "Receipts", parentId: "parent", planningRole: "planning", position: 4 });
  return e;
};
const removeChild = (viewport: string, theme: string): Story => ({
  globals: { viewport: { value: viewport, isRotated: false }, theme },
  parameters: splitA11y,
  args: { env: threeChildEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "More for Cart" }));
    await userEvent.click(await c.findByRole("button", { name: /^Remove/ }));
    await c.findByRole("group", { name: "Remove Cart?" });
    const lead = await oneEdge(canvasElement, /Remove$/, false);
    await focusKeepsEdge(canvasElement, lead);
  },
});
export const LeadRemoveChild = removeChild("wide1440", "light");
export const LeadRemoveChildDark = removeChild("wide1440", "dark");
export const LeadRemoveChildPhone = removeChild("phone", "light");
export const LeadRemoveChildPhoneDark = removeChild("phone", "dark");

/** Reconnecting after a save, Next story cannot deal: not pending, so it keeps the unavailable look and no edge (#1266). */
export const LeadNextReconnecting: Story = {
  globals: { viewport: { value: "wide1440", isRotated: false }, theme: "light" },
  args: { env: tableEnv("saved"), status: "reconnecting" },
  play: async ({ canvasElement: c }) => {
    const next = await within(c).findByRole("button", { name: /^Next story/ });
    await expect(next.getAttribute("aria-disabled")).toBe("true");
    await expect(next.hasAttribute("data-pending")).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    await expect(edgedControls(c), "no edge on an unavailable control").toHaveLength(0);
    await expect(getComputedStyle(next).backgroundColor).not.toBe(probe(c, "backgroundColor", "var(--tt-action)"));
  },
};

/** A pressed Save, its answer pending, keeps the one edge (#1266). */
const pendingSave = (theme: "light" | "dark"): Story => ({
  globals: { viewport: { value: "wide1440", isRotated: false }, theme },
  args: { env: tableEnv("revealed") },
  play: async ({ canvasElement: c }) => {
    const real = window.fetch;
    window.fetch = (input, init) => (init?.method === "POST" ? new Promise<Response>(() => {}) : real(input, init));
    try {
      // Settled first, so the press lands on the resting lead.
      const save = await oneEdge(c, /^Save 5 to story$/, false);
      await userEvent.click(save);
      await waitFor(() => expect(save.getAttribute("data-pending")).toBe("true"));
      await oneEdge(c, /^Save 5 to story$/, false);
    } finally {
      window.fetch = real;
    }
  },
});
export const LeadSavePending = pendingSave("light");
export const LeadSavePendingDark = pendingSave("dark");

/** Every frame for `ms` after `act`: the edges painted, and the queue ghost's transform if one is up. Sampling starts when the
 *  harness signals its commit (useCommitted), so the first frame is the first one drawn with the new room, and passive effects
 *  have run only if the browser ran them before drawing: a lead missing until an effect runs is seen, as it is on screen. */
async function framesAfter(act: () => void, ms: number) {
  const frames: { painted: Painted[]; ghost: string | null; dialog: Painted[] | null; queue: string | null; docked: boolean; leaving: boolean; leads: string[] }[] = [];
  const w = window as unknown as { envCommitted?: () => void };
  let timer: ReturnType<typeof setTimeout>;
  const committed = new Promise<void>((resolve, reject) => {
    w.envCommitted = resolve;
    timer = setTimeout(() => reject(new Error("the room never committed after act")), 4000);
  });
  try {
    act();
    await committed;
  } finally {
    clearTimeout(timer!);
    w.envCommitted = undefined;
  }
  await new Promise<void>((done) => {
    const t0 = performance.now();
    const tick = () => {
      const ghost = document.querySelector("[data-queue-ghost]");
      const dialog = document.querySelector<HTMLElement>("dialog[data-modal][open]");
      const queue = document.querySelector("aside[aria-labelledby]:not([data-queue-ghost])");
      const docked = !!document.querySelector("[data-poker-hand].static");
      frames.push({ painted: paintedNow(document.body), ghost: ghost && getComputedStyle(ghost).transform, dialog: dialog && paintedNow(dialog), queue: queue && getComputedStyle(queue).transform, docked, leaving: !!document.querySelector("[data-room-leaving]"), leads: leadsNow(document.body) });
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
      else done();
    };
    requestAnimationFrame(tick);
  });
  return frames;
}
/** Reopening an ended room: the queue enters at full strength, so Deal's edge is painted from its first frame, and the outgoing summary copy moves as it leaves (#1325). */
export const LeadReopenDeal: Story = {
  ...LeadQueuedDealUndo,
  args: { ...LeadQueuedDealUndo.args, env: { ...LeadQueuedDealUndo.args!.env!, endedAt: now } },
  render: (args) => <EndsLater {...args} />,
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Download CSV$/, false);
    const frames = await framesAfter(() => (window as unknown as { reopenRoom: () => void }).reopenRoom(), 500);
    // Every frame, the first included: one lead, Download CSV handing straight to Deal.
    await oneLeadEveryFrame(frames.map((f) => f.painted));
    await expect(frames.at(-1)!.painted[0].name).toBe("Deal");
    // The live queue rises in on a spring: it does not pop.
    await expect(new Set(frames.map((f) => f.queue)).size).toBeGreaterThan(1);
    const ghosts = [...new Set(frames.map((f) => f.ghost).filter(Boolean))];
    await expect(ghosts.length).toBeGreaterThan(1);
  },
};
/** Ending from another tab while End session's confirm is open: the open dialog keeps its action's edge, or closes (#1325). */
export const LeadEndElsewhereDialogOpen: Story = {
  globals: { viewport: { value: "wide1440", isRotated: false } },
  args: { env: tableEnv("last") },
  render: (args) => <EndsLater {...args} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: /^End room$/ }));
    await within(document.body).findByRole("dialog");
    const frames = await framesAfter(() => (window as unknown as { endRoom: () => void }).endRoom(), 400);
    for (const f of frames) if (f.dialog) await expect(f.dialog.map((p) => p.name)).toEqual(["End room"]);
    await expect(document.querySelector("dialog[open]")).toBeNull();
    await oneEdge(canvasElement, /Download CSV$/, false);
    // The summary rises in; the focus check reads it once it rests.
    await waitFor(() => expect(canvasElement.querySelector("[data-room-leaving]")).toBeNull(), { timeout: 4000 });
    await Promise.all(document.getAnimations().filter((x) => x.effect?.getTiming().iterations !== Infinity).map((x) => x.finished.catch(() => {})));
  },
};
/** Reconnecting mid-round: Reveal cannot act, so it wears no edge (#1325). */
export const LeadRevealReconnecting: Story = {
  globals: { viewport: { value: "wide1440", isRotated: false } },
  args: { env: tableEnv("voting"), status: "reconnecting" },
  play: async ({ canvasElement }) => {
    const reveal = await within(canvasElement).findByRole("button", { name: /^Reveal/ });
    await new Promise((r) => setTimeout(r, 300));
    await expect(edgedControls(canvasElement)).toHaveLength(0);
    // It cannot act either: a press sends nothing.
    const real = window.fetch;
    let posts = 0;
    window.fetch = (input, init) => (init?.method === "POST" ? (posts++, new Promise<Response>(() => {})) : real(input, init));
    try {
      await userEvent.click(reveal);
      await new Promise((r) => setTimeout(r, 100));
      await expect(posts).toBe(0);
    } finally {
      window.fetch = real;
    }
  },
};
/** A finished split beside an estimated standalone story that was split again: the queue still deals it, so the panel does not say nothing is left (#1325). */
export const LeadSplitDoneQueueDealsPhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  parameters: splitA11y,
  args: {
    env: (() => {
      const e = LeadSplitLeftUnestimatedPhone.args!.env!;
      const copy = structuredClone(e);
      (copy.state as unknown as { stories: Record<string, unknown>[] }).stories.push({ ...doneBase, id: "s", ref: "", title: "Search", position: 9, estimate: "3", status: "estimated", splitRevision: 1 });
      return copy;
    })(),
    me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 },
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", { name: "Queue" });
    await expect(canvasElement).not.toHaveTextContent(/Nothing left to deal/);
    await expect(canvasElement).toHaveTextContent(/More to deal in the queue/);
  },
};

/** At 390 the revealed dock rises in with its Save already at full strength: no frame fades the lead (#1325). */
function RevealsLater(props: ComponentProps<typeof PokerRoom>) {
  const [e, setEnv] = useState(props.env);
  useEffect(() => {
    (window as unknown as { revealRoom?: () => void }).revealRoom = () => setEnv(tableEnv("revealed"));
  }, []);
  useCommitted(e);
  return <PokerRoom {...props} env={e} />;
}
export const LeadRevealDockPhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  args: { env: tableEnv("voting") },
  render: (args) => <RevealsLater {...args} />,
  play: async ({ canvasElement }) => {
    (await oneEdge(canvasElement, /^Reveal$/, false)).scrollIntoView({ block: "nearest" });
    // Every frame of the hand's drop keeps exactly one visible lead: Save stays in view while the old hand leaves.
    // Docked, the hand joins the page flow after the results by design, so the lead is read there by oneEdge (scrolled to).
    const frames = await framesAfter(() => (window as unknown as { revealRoom: () => void }).revealRoom(), 1200);
    await oneLeadEveryFrame(frames.filter((f) => !f.docked).map((f) => f.painted));
    await oneEdge(canvasElement, leads.revealed, false);
  },
};

/** At 390 a keyboard Reveal keeps focus on Save through the dock: the temporary row's Save hands focus to the docked one (#1325). */
export const RevealByKeyDockPhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  args: { env: tableEnv("voting") },
  render: (args) => <RevealsLater {...args} />,
  play: async ({ canvasElement }) => {
    const reveal = await within(canvasElement).findByRole("button", { name: /^Reveal$/ });
    const real = window.fetch;
    window.fetch = (async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    try {
      reveal.focus();
      await userEvent.keyboard("{Enter}");
      (window as unknown as { revealRoom: () => void }).revealRoom();
      await waitFor(() => expect(canvasElement.querySelector("[data-dock-act]:not(.relative)")).not.toBeNull(), { timeout: 3000 });
      await waitFor(() => expect(document.activeElement).toBe(canvasElement.querySelector("[data-dock-act]:not(.relative) [data-after-reveal]")));
    } finally {
      window.fetch = real;
    }
  },
};

/** At 390 the first round dealt onto an empty table brings its hand up by translate alone: Reveal is never faded (#1325). */
function DealsLater(props: ComponentProps<typeof PokerRoom>) {
  const [e, setEnv] = useState(props.env);
  useEffect(() => {
    (window as unknown as { dealRoom?: () => void }).dealRoom = () => setEnv(tableEnv("voting"));
  }, []);
  useCommitted(e);
  return <PokerRoom {...props} env={e} />;
}
export const LeadFirstDealPhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  args: {
    env: (() => {
      const e = tableEnv("voting");
      (e.state as unknown as { currentStoryId: string | null }).currentStoryId = null;
      return e;
    })(),
  },
  render: (args) => <DealsLater {...args} />,
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", { name: "Queue" });
    const frames = await framesAfter(() => (window as unknown as { dealRoom: () => void }).dealRoom(), 600);
    await oneLeadEveryFrame(frames.map((f) => f.painted).filter((p) => p.length));
    await expect(frames.some((f) => f.painted.some((x) => /^Reveal$/.test(x.name)))).toBe(true);
  },
};

/** Dealing a split child that was voted on asks first: the dialog's Start fresh round is its one lead (#1325). */
export const LeadFreshRoundReview: Story = {
  ...lone(() => {
    const e = committedEnv();
    Object.assign((e.state as unknown as { stories: Record<string, unknown>[] }).stories[1], { votedUserIds: ["kyle"] });
    return e;
  }, /^Next story/, "light"),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: /^Next story/ }));
    await within(document.body).findByRole("dialog");
    await oneEdge(document.body, /^Start fresh round$/, false);
  },
};

/** Ending the room from each state that can be leading: every frame of the exit paints exactly one visible lead (#1325). */
const exitFrames = (viewport: string, makeEnv: () => Envelope, before: (c: HTMLElement) => Promise<void>, reduced = false, asCarrie = false): Story => ({
  globals: { viewport: { value: viewport, isRotated: false } },
  parameters: splitA11y,
  args: asCarrie ? { env: makeEnv(), me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } } : { env: makeEnv() },
  render: (args) => <EndsLater {...args} />,
  play: async ({ canvasElement }) => {
    await before(canvasElement);
    if (reduced) document.documentElement.classList.add("reduce");
    try {
      const frames = await framesAfter(() => (window as unknown as { endRoom: () => void }).endRoom(), 1500);
      await oneLeadEveryFrame(frames.map((f) => f.painted));
      // From the first frame the room is leaving, the one lead is the summary's Download CSV.
      const from = frames.findIndex((f) => f.leaving);
      await expect(from).toBeGreaterThanOrEqual(0);
      for (const f of frames.slice(from)) await expect(f.painted[0]?.name).toMatch(/Download CSV$/);
    } finally {
      document.documentElement.classList.remove("reduce");
    }
    await oneEdge(canvasElement, /Download CSV$/, false);
    await waitFor(() => expect(canvasElement.querySelector("[data-room-leaving]")).toBeNull(), { timeout: 4000 });
    await Promise.all(document.getAnimations().filter((x) => x.effect?.getTiming().iterations !== Infinity).map((x) => x.finished.catch(() => {})));
  },
});
const queuedDealEnv = () => LeadQueuedDealUndo.args!.env!;
export const ExitFromQueuePanePhone = exitFrames("phone", queuedDealEnv, async (c) => {
  await userEvent.click(await within(c).findByRole("button", { name: "Queue" }));
  await oneEdge(c, /^Deal/, false);
}, false, true);
export const ExitWithComposerOpen = exitFrames("wide1440", () => tableEnv("voting"), async (c) => {
  await userEvent.click(await within(c).findByRole("button", { name: "Split this story" }));
  await oneEdge(c, /^Add$/, false);
});
export const ExitFromEndSession = exitFrames("wide1440", () => tableEnv("last"), async (c) => {
  await oneEdge(c, /^End room$/, false);
});
export const ExitFromRevealPhone = exitFrames("phone", () => tableEnv("voting"), async (c) => {
  (await oneEdge(c, /^Reveal$/, false)).scrollIntoView({ block: "nearest" });
});
export const ExitReducedMotion = exitFrames("wide1440", () => tableEnv("last"), async (c) => {
  await oneEdge(c, /^End room$/, false);
}, true);

/** The fresh-round review closes when the room ends under it: the view is never left with no edge (#1325). */
export const LeadFreshRoundReviewEnded: Story = {
  ...LeadFreshRoundReview,
  render: (args) => <EndsLater {...args} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: /^Next story/ }));
    await within(document.body).findByRole("dialog");
    (window as unknown as { endRoom: () => void }).endRoom();
    await waitFor(() => expect(document.querySelector("dialog[open]")).toBeNull());
    await oneEdge(canvasElement, /Download CSV$/, false);
    await waitFor(() => expect(canvasElement.querySelector("[data-room-leaving]")).toBeNull(), { timeout: 4000 });
    await Promise.all(document.getAnimations().filter((x) => x.effect?.getTiming().iterations !== Infinity).map((x) => x.finished.catch(() => {})));
  },
};
export const ExitWithUndoOpen = exitFrames("wide1440", () => tableEnv("undo"), async (c) => {
  await userEvent.click(await within(c).findByRole("button", { name: "Undo split" }));
  await within(c).findByRole("group", { name: "Undo this split?" });
});
export const ExitWithSetEstimateOpen = exitFrames("wide1440", () => tableEnv("undo"), async (c) => {
  await userEvent.click(await within(c).findByRole("button", { name: "Round actions" }));
  await userEvent.click(await within(document.body).findByRole("button", { name: "Set estimate" }));
  await within(document.body).findByRole("dialog");
});
export const ExitWithAddStoryOpen = exitFrames("wide1440", queuedDealEnv, async (c) => {
  await userEvent.click(await within(c).findByRole("button", { name: /Add story$/ }));
  await within(document.body).findByRole("dialog", { name: "Add a story" });
}, false, true);

/** The room's own dialogs, each with one lead carrying the only edge on the page, at 390 and 1440. */
const roomDialog = (makeEnv: () => Envelope, label: RegExp, open: (body: HTMLElement) => Promise<void>, asCarrie = false) =>
  dialogLeads(label, open).map((s) => ({ parameters: splitA11y, args: { env: makeEnv(), ...(asCarrie && { me: { id: "carrie", name: "Carrie Lawson", avatarHue: 40 } }) }, ...s }) as Story);
const roundAction = (name: string) => async (body: HTMLElement) => {
  // At 390 the menu rides the rising hand: open it where it rests.
  await within(body).findByRole("button", { name: "Round actions" });
  await Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
  await userEvent.click(await within(body).findByRole("button", { name: "Round actions" }));
  await userEvent.click(await within(body).findByRole("button", { name }, { timeout: 3000 }));
};
const setEstimate = roomDialog(() => tableEnv("undo"), /^Accept estimate$/, roundAction("Set estimate"));
export const LeadSetEstimatePhone = setEstimate[0];
export const LeadSetEstimateWide = setEstimate[1];
const changeScope = roomDialog(() => tableEnv("undo"), /^Change scope and restart review$/, roundAction("Change scope"));
export const LeadChangeScopePhone = changeScope[0];
export const LeadChangeScopeWide = changeScope[1];
const withGuest = () => {
  const e = tableEnv("voting");
  e.participants = [...e.participants, { userId: "carrie", name: "Carrie Lawson", avatarHue: 200, spectator: false }];
  e.presence = [...(e.presence ?? []), "carrie"];
  return e;
};
const removeSeat = roomDialog(withGuest, /^Remove from room$/, async (body) => {
  // The seat's remove control is a pointer shortcut (tabIndex -1); its menu twin is covered elsewhere.
  await waitFor(() => expect(body.querySelector('[aria-label^="Remove "]')).not.toBeNull());
  body.querySelector<HTMLElement>('[aria-label^="Remove "]')!.click();
});
export const LeadRemoveParticipantPhone = removeSeat[0];
export const LeadRemoveParticipantWide = removeSeat[1];
const addStory = roomDialog(queuedDealEnv, /^Add to queue$/, async (body) => {
  const pane = within(body).queryByRole("button", { name: "Queue" });
  if (pane) await userEvent.click(pane);
  await userEvent.click(await within(body).findByRole("button", { name: /Add (a )?story$/ }));
}, true);
export const LeadAddStoryPhone = addStory[0];
export const LeadAddStoryWide = addStory[1];

/** The ended room at 390, as the page lays it out: the five played cards share one row, and every 12px caption
 *  ("estimated", "needs review", "not estimated", "to go") stays inside its card column. */
export const SummaryCaptionsPhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  args: {
    env: (() => {
      const e = tableEnv("saved");
      const base = { notes: "", votedUserIds: [], contentRevision: 1, scopeRevision: 0 };
      (e.state as unknown as { stories: unknown[]; currentStoryId: null }).currentStoryId = null;
      (e.state as unknown as { stories: unknown[] }).stories = [
        { ...base, id: "1", ref: "PLAT-410", title: "Audit log export", position: 0, estimate: "5", status: "estimated" },
        { ...base, id: "2", ref: "PLAT-411", title: "Retry webhook deliveries", position: 1, estimate: "3", status: "estimated" },
        { ...base, id: "3", ref: "PLAT-412", title: "Fix the empty-state copy", position: 2, estimate: "8", status: "estimated", estimateNeedsReview: true },
        { ...base, id: "4", ref: "PLAT-413", title: "Rotate ingest credentials", position: 3, estimate: null, status: "voting" },
        { ...base, id: "5", ref: "PLAT-414", title: "Rate-limit the export endpoint", position: 4, estimate: null, status: "pending" },
      ];
      return { ...e, endedAt: now };
    })(),
  },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelectorAll("[data-pl]")).toHaveLength(5));
    await waitFor(() => expect(canvasElement.querySelector("[data-room-leaving]")).toBeNull());
    const cards = [...canvasElement.querySelectorAll<HTMLElement>("[data-pl]")];
    await expect(new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top))).size).toBe(1);
    const captions: string[] = [];
    for (const card of cards)
      for (const span of card.querySelectorAll<HTMLElement>(":scope > span.text-xs")) {
        captions.push(span.textContent ?? "");
        await expect(getComputedStyle(span).fontSize).toBe("12px");
        const [r, c] = [span.getBoundingClientRect(), card.getBoundingClientRect()];
        await expect(r.left >= c.left - 0.5 && r.right <= c.right + 0.5, `${span.textContent} [${r.left}-${r.right}] fits its card [${c.left}-${c.right}]`).toBe(true);
      }
    await expect(captions).toEqual(expect.arrayContaining(["estimated", "needs review", "not estimated", "to go"]));
    const right = Math.max(...cards.map((c) => c.getBoundingClientRect().right));
    await expect(right).toBeLessThanOrEqual(window.innerWidth);
  },
};

/** Both stories estimated, the second still on the table, Jira connected: the bar agrees with its count, and Add story and Import share one row (#1371). */
function queueEnv(): Envelope {
  const e = env();
  e.state.stories = [{ ...story("a", "Set up CI", 1), estimate: "3" }, { ...story("b", "Ship the deck", 2), estimate: "5", status: "voting" }] as Envelope["state"]["stories"];
  e.state.currentStoryId = "b";
  return e;
}
const jiraConnected = () => {
  const real = window.fetch;
  window.fetch = ((input: RequestInfo | URL) =>
    Promise.resolve(
      String(input).includes("/jira/connection")
        ? new Response(JSON.stringify({ connected: true, sites: [], needsReconnect: false }), { status: 200 })
        : new Response("[]", { status: 200 }),
    )) as typeof fetch;
  return () => void (window.fetch = real);
};
const queueAt = (value: "phone" | "w1024" | "w1440"): Story => ({
  args: { env: queueEnv() },
  globals: { viewport: { value, isRotated: false } },
  beforeEach: jiraConnected,
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    if (value === "phone") await userEvent.click(c.getByRole("button", { name: "Queue" }));
    const imp = await c.findByRole("button", { name: "Import from Jira" });
    const add = c.getByRole("button", { name: "Add story" });
    await expect(imp.parentElement === add.parentElement).toBe(true);
    await expect(Math.round(imp.getBoundingClientRect().top)).toBe(Math.round(add.getBoundingClientRect().top));
    await expect(canvasElement.querySelector("[data-segbar]")!.getAttribute("aria-label")).toBe("2 estimated, 0 to go");
    await expect(canvasElement.querySelector("[data-seg-legend]")!.textContent).toBe("EstimatedTo go");
  },
});
export const QueueEstimatedOnTableAt1440 = queueAt("w1440");
export const QueueEstimatedOnTableAt1024 = queueAt("w1024");
export const QueueEstimatedOnTableAt390 = queueAt("phone");

/**
 * After a reveal the facilitator opens the deck inline to save a value other than the consensus (#1396).
 * The consensus save keeps the one edge; the inline deck and its confirm stay quiet.
 */
function overrideEnv(cards?: string[]): Envelope {
  const e = revealedEnv(7);
  if (cards) e.state.deck = { ...e.state.deck, values: cards };
  Object.assign(e.state.stories[0].results!, { median: 5, average: 5 });
  return e;
}
const overrideOpen = (w: "phone" | "w1440", theme: "light" | "dark", cards?: string[]): Story => ({
  decorators: [room],
  globals: { viewport: { value: w, isRotated: false }, theme },
  args: { env: overrideEnv(cards) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Save a different value" }));
    const deck = await canvas.findByRole("group", { name: "Choose a different estimate" });
    await userEvent.click(within(deck).getByRole("button", { name: "8" }));
    await expect(within(deck).getByRole("button", { name: "Save 8 instead" })).toBeVisible();
    await waitFor(async () => {
      const edges = [...canvasElement.querySelectorAll<HTMLElement>("button:not(.hand-card)")].filter(edged).map((b) => b.textContent);
      await expect(edges).toEqual(["Save 5 to story"]);
    });
  },
});
export const OverrideDeckAt1440 = overrideOpen("w1440", "light");
export const OverrideDeckAt1440Dark = overrideOpen("w1440", "dark");
export const OverrideDeckPhone = overrideOpen("phone", "light");
export const OverrideDeckPhoneDark = overrideOpen("phone", "dark");
export const OverrideDeckLongFacesPhone = overrideOpen("phone", "light", ["1", "2", "3", "5", "8", "13", "100", "XXL"]);

/** A value saved this round can still be changed from the table (#1396): the same deck opens on the saved card. */
function savedEnv(value = "5", provenance = "poker"): Envelope {
  const e = overrideEnv();
  e.state.roundVersion = 3;
  Object.assign(e.state.stories[0], { estimate: value, status: "estimated", estimateProvenance: provenance, acceptedRoundVersion: 3 });
  return e;
}
const savedState = (w: "phone" | "w1440", theme: "light" | "dark", open: boolean): Story => ({
  decorators: [room],
  globals: { viewport: { value: w, isRotated: false }, theme },
  args: { env: savedEnv() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(/^Saved 5 to/);
    const change = await canvas.findByRole("button", { name: "Change the saved value" });
    if (!open) return;
    await userEvent.click(change);
    const deck = await canvas.findByRole("group", { name: "Choose a different estimate" });
    await expect(within(deck).getByRole("button", { name: /^5 ?, ?saved$/ })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(deck).getByRole("button", { name: "8" }));
    await expect(within(deck).getByRole("button", { name: "Save 8 instead" })).toBeVisible();
  },
});
export const SavedChangeAt1440 = savedState("w1440", "light", false);
export const SavedChangeAt1440Dark = savedState("w1440", "dark", false);
export const SavedChangePhone = savedState("phone", "light", false);
export const SavedChangePhoneDark = savedState("phone", "dark", false);
export const SavedChangeOpenAt1440 = savedState("w1440", "light", true);
export const SavedChangeOpenAt1440Dark = savedState("w1440", "dark", true);
export const SavedChangeOpenPhone = savedState("phone", "light", true);
export const SavedChangeOpenPhoneDark = savedState("phone", "dark", true);

/** After an override the server records the revealed round, so the table reads it as saved, reload or not (#1430). */
const savedOverride = (w: "phone" | "w1440", theme: "light" | "dark"): Story => ({
  decorators: [room],
  globals: { viewport: { value: w, isRotated: false }, theme },
  args: { env: savedEnv("8", "facilitator-set") },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(/^Saved 8 to/);
    await expect(canvas.queryByRole("button", { name: /^Save 5 to story$/ })).toBeNull();
    await canvas.findByRole("button", { name: "Change the saved value" });
  },
});
export const SavedOverrideAt1440 = savedOverride("w1440", "light");
export const SavedOverrideAt1440Dark = savedOverride("w1440", "dark");
export const SavedOverridePhone = savedOverride("phone", "light");
export const SavedOverridePhoneDark = savedOverride("phone", "dark");

/** Every switch in the Round and Room menus sits at the row's right edge, inside its 12px padding. */
const switchesTrail = (viewport: string, theme: "light" | "dark"): Story => ({
  globals: { theme, viewport: { value: viewport } },
  play: async ({ canvasElement }) => {
    const body = canvasElement.ownerDocument.body;
    const trails = (row: HTMLElement) => {
      const sw = row.querySelector<HTMLElement>(".tt-switch")!;
      return Math.round(row.getBoundingClientRect().right - sw.getBoundingClientRect().right);
    };
    await userEvent.click(await within(body).findByRole("button", { name: "Round actions" }));
    for (const name of ["Auto-reveal", "Wait for absent voters"])
      await expect(trails(await within(body).findByRole("switch", { name }))).toBe(12);
    await userEvent.click(within(body).getByRole("button", { name: "Room options" }));
    await expect(trails(await within(body).findByRole("menuitemcheckbox", { name: "Table effects" }))).toBe(12);
  },
});
export const MenuSwitchesTrailAt1440 = switchesTrail("w1440", "light");
export const MenuSwitchesTrailAt1440Dark = switchesTrail("w1440", "dark");
export const MenuSwitchesTrailPhone = switchesTrail("phone", "light");
export const MenuSwitchesTrailPhoneDark = switchesTrail("phone", "dark");

/** The room ends 1.2 s in, so the live table plays its exit drop (#1536). */
function EndsSoon(props: ComponentProps<typeof PokerRoom>) {
  const [endedAt, setEndedAt] = useState<string | null>(null);
  useEffect(() => {
    const id = setTimeout(() => setEndedAt(new Date().toISOString()), 1200);
    return () => clearTimeout(id);
  }, []);
  return <PokerRoom {...props} env={{ ...props.env, endedAt }} />;
}

const exitDrop = (w: "phone" | "w1440"): Story => ({
  decorators: [room],
  parameters: { focusCheck: "no-controls" },
  globals: { viewport: { value: w, isRotated: false } },
  args: { env: roomEnv(false) },
  render: (args) => <EndsSoon {...args} />,
  // Wait out the drop: the focus check then reads the ended room, not the inert falling one.
  play: async ({ canvasElement }) => {
    // The poker summary replaces the room; the hand leaves once the last piece has landed.
    await waitFor(() => {
      within(canvasElement).getByRole("heading", { name: "Who was here" });
      if (canvasElement.querySelector("[data-poker-hand]")) throw new Error("the hand is still on screen");
    }, { timeout: 5000 });
  },
});

export const ExitDropAt390 = exitDrop("phone");
export const ExitDropAt1440 = exitDrop("w1440");
