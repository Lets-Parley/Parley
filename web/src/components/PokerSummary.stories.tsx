import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { MemoryRouter } from "react-router-dom";
import type { Envelope, Story as Row } from "../lib/api";
import { PokerSummary } from "./PokerSummary";

const v = (userId: string, value: string) => ({ userId, value });
const row = (id: string, ref: string, title: string, estimate: string | null, status: Row["status"], votes?: Row["votes"]): Row =>
  ({ id, ref, title, notes: "", position: Number(id), estimate, status, votedUserIds: [], votes });
const person = (userId: string, name: string, avatarHue: number, spectator = false) => ({ userId, name, avatarHue, spectator });

const stories = [
  row("1", "PLAT-410", "Audit log export", "5", "estimated"),
  row("2", "PLAT-411", "Retry webhook deliveries", "3", "estimated"),
  row("3", "PLAT-412", "Fix the empty-state copy", "½", "estimated", [v("c", "½"), v("k", "1"), v("y", "?"), v("d", "coffee")]),
  row("4", "PLAT-413", "Rotate ingest credentials", null, "voting"),
  row("5", "PLAT-414", "Rate-limit the export endpoint", null, "pending"),
];
const env = {
  id: "sess-1", kind: "poker", title: "Sprint 34 planning", phase: "done", revealed: true, version: 1,
  facilitatorId: "c", facilitatorConnected: true, endedAt: "2026-12-08T16:47:00.000Z", presence: [],
  orgSlug: "acme", spaceSlug: "platform", serverTime: "2026-12-08T16:50:00.000Z",
  participants: [
    person("c", "Carrie Lawson", 20), person("k", "Kyle Brennan", 200), person("y", "Yolanda Pierce", 320),
    person("d", "Derek Holt", 140), person("l", "Levi Hartmann", 260, true),
  ],
  state: { deck: { name: "fibonacci", values: ["½", "1", "2", "3", "5", "8", "13", "?", "coffee"], ordinal: false }, autoReveal: false, openVoting: false, currentStoryId: null, stories },
} as unknown as Envelope;

const meta = {
  component: PokerSummary,
  decorators: [(S) => <MemoryRouter><div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}><S /></div></MemoryRouter>],
  args: { env, stories, guest: false, isFacilitator: true, onReopen: () => {} },
} satisfies Meta<typeof PokerSummary>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Ended: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
const width = (w: number) => (S: () => React.JSX.Element) => <div style={{ width: w }}><S /></div>;
export const Wide1920: Story = { decorators: [width(1920)] };
export const Phone390: Story = { decorators: [width(390)] };
export const Guest: Story = { args: { guest: true, isFacilitator: false }, parameters: { focusCheck: "no-controls" } };
export const Empty: Story = { args: { stories: [] } };

/** At 390 the 12px card captions ("unestimated", "needs review") wrap inside their card columns and never run into a neighbor (#1325, #1327). */
export const PhoneCaptions: Story = {
  parameters: { viewport: { options: { phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } },
  globals: { viewport: { value: "phone", isRotated: false } },
  play: async ({ canvasElement }) => {
    const cards = [...canvasElement.querySelectorAll<HTMLElement>("[data-pl]")];
    await expect(cards.length).toBe(5);
    // All five in one row: a 4+1 wrap strands the last card (#1310).
    await expect(new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top))).size).toBe(1);
    for (const card of cards)
      for (const span of card.querySelectorAll<HTMLElement>(":scope > span.text-xs")) {
        await expect(getComputedStyle(span).fontSize).toBe("12px");
        await expect(span.scrollWidth).toBeLessThanOrEqual(span.clientWidth + 0.5);
        // Against its card column, not its own box, which grows with a caption that runs past it (#1327).
        const [r, c] = [span.getBoundingClientRect(), card.getBoundingClientRect()];
        await expect(r.left >= c.left - 0.5 && r.right <= c.right + 0.5, `${span.textContent} [${r.left}-${r.right}] fits its card [${c.left}-${c.right}]`).toBe(true);
      }
    const boxes = cards.map((c) => c.getBoundingClientRect());
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1)) await expect(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5).toBe(true);
  },
};
