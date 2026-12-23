import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { Table } from "./Table";
import type { Person } from "../lib/api";

const felt: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: 16 }}>
    <div data-felt>
      <Story />
    </div>
  </div>
);

const LONG = "Bartholomew Pennington-Abernathy Whitcombe";
const people = (n: number, name = (i: number) => `${LONG} ${i + 1}`): Person[] =>
  Array.from({ length: n }, (_, i) => ({ userId: `p${i}`, name: name(i), avatarHue: (i * 37) % 360, spectator: false }));

const meta = {
  component: Table,
  decorators: [felt],
  parameters: {
    layout: "fullscreen",
    focusCheck: "no-controls",
    viewport: {
      options: {
        w390: { name: "390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        w1440: { name: "1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
        w1920: { name: "1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
      },
    },
  },
  args: {
    seated: people(4),
    spectators: [],
    online: new Set(people(12).map((p) => p.userId)),
    votedUserIds: [],
    votes: new Map(),
    revealed: false,
    consensus: false,
    facilitatorId: "p0",
    meId: "p0",
  },
} satisfies Meta<typeof Table>;
export default meta;
type Story = StoryObj<typeof meta>;

const inside = (r: DOMRect, f: DOMRect) =>
  r.left >= f.left - 0.5 && r.right <= f.right + 0.5 && r.top >= f.top - 0.5 && r.bottom <= f.bottom + 0.5;

/** Every seat's name and card sit inside the felt's box, and inside the viewport. */
async function fits(canvasElement: HTMLElement) {
  await waitFor(async () => {
    const field = canvasElement.querySelector<HTMLElement>("[data-testid='table-field']")!.getBoundingClientRect();
    const view = new DOMRect(0, 0, document.documentElement.clientWidth, window.innerHeight * 4);
    for (const seat of canvasElement.querySelectorAll<HTMLElement>("[data-seat-user]")) {
      const id = seat.dataset.seatUser;
      for (const part of ["[data-seat-name]", "[data-seat-slot]"]) {
        const el = seat.querySelector(part);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        await expect(inside(r, field), `${id} ${part} [${r.left},${r.right}]x[${r.top},${r.bottom}] in felt [${field.left},${field.right}]x[${field.top},${field.bottom}]`).toBe(true);
        await expect(inside(r, view), `${id} ${part} in viewport`).toBe(true);
      }
    }
    // No two seats' avatar, name or card boxes overlap.
    const seats = [...canvasElement.querySelectorAll<HTMLElement>("[data-seat-user]")].map((s) => ({
      id: s.dataset.seatUser,
      boxes: [...s.querySelectorAll("[data-seat-av], [data-seat-name], [data-seat-slot]")].map((e) => e.getBoundingClientRect()),
    }));
    for (const [i, a] of seats.entries()) {
      for (const b of seats.slice(i + 1)) {
        for (const p of a.boxes) {
          for (const q of b.boxes) {
            const hit = p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5;
            await expect(hit, `${a.id} [${p.left},${p.right}]x[${p.top},${p.bottom}] overlaps ${b.id} [${q.left},${q.right}]x[${q.top},${q.bottom}]`).toBe(false);
          }
        }
      }
    }
  });
}

/** The characters of `text` up to the end of `want` all paint inside the name's box: none clipped or clamped away. */
async function shows(canvasElement: HTMLElement, want: string) {
  for (const el of canvasElement.querySelectorAll<HTMLElement>("[data-seat-name-text]")) {
    const node = el.firstChild!;
    const end = node.textContent!.indexOf(want) + want.length;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, end);
    const box = el.getBoundingClientRect();
    for (const r of range.getClientRects()) {
      await expect(r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top - 2 && r.bottom <= box.bottom + 2, `"${want}" of ${node.textContent} visible: [${r.left},${r.right}]x[${r.top},${r.bottom}] in [${box.left},${box.right}]x[${box.top},${box.bottom}]`).toBe(true);
    }
  }
}

const long = (n: number, w: 390 | 1440 | 1920): Story => ({
  globals: { viewport: { value: `w${w}`, isRotated: false } },
  args: { seated: people(n) },
  play: async ({ canvasElement }) => {
    await fits(canvasElement);
    if (n === 4 && w > 390) await shows(canvasElement, "Bartholomew Pennington");
  },
});

export const Long4At390 = long(4, 390);
export const Long4At1440 = long(4, 1440);
export const Long4At1920 = long(4, 1920);
export const Long8At390 = long(8, 390);
export const Long8At1440 = long(8, 1440);
export const Long8At1920 = long(8, 1920);
export const Long12At390 = long(12, 390);
export const Long12At1440 = long(12, 1440);
export const Long12At1920 = long(12, 1920);
export const Short12At1440: Story = { ...long(12, 1440), args: { seated: people(12, (i) => `Kai ${i + 1}`) } };

const FACES = ["XXL-plus", "10000000", "XXL-plus", "10000000"];
const faces = (w: 390 | 1440 | 1920): Story => ({
  globals: { viewport: { value: `w${w}`, isRotated: false } },
  args: {
    seated: people(4, (i) => ["Carrie", "Kyle", "Yolanda", "Derek"][i]),
    votedUserIds: ["p0", "p1", "p2", "p3"],
    votes: new Map(FACES.map((v, i) => [`p${i}`, v])),
    revealed: true,
    deck: ["XXL-plus", "10000000"],
  },
  play: async ({ canvasElement }) => {
    await fits(canvasElement);
    // The whole face shows on its card: nothing cut to an ellipsis.
    const shown = [...canvasElement.querySelectorAll<HTMLElement>(".tt-seat-face > span")];
    await expect(shown).toHaveLength(4);
    for (const s of shown) {
      const card = s.parentElement!.getBoundingClientRect();
      const r = s.getBoundingClientRect();
      await expect(parseFloat(getComputedStyle(s).fontSize), `${s.textContent} is at least 11px`).toBeGreaterThanOrEqual(11);
      await expect(s.scrollWidth, `${s.textContent} (${s.scrollWidth}/${s.clientWidth}) fits its line`).toBeLessThanOrEqual(s.clientWidth);
      await expect(r.width <= card.width + 0.5 && r.height <= card.height + 0.5, `${s.textContent} [${r.width}x${r.height}] fits its card [${card.width}x${card.height}]`).toBe(true);
    }
  },
});

export const EightCharFacesAt390 = faces(390);
export const EightCharFacesAt1440 = faces(1440);
export const EightCharFacesAt1920 = faces(1920);

/** Live-round labels at 390 (voted, away, spectators) are 12px at least: the owner's text floor. */
export const LiveLabelsAt390: Story = {
  globals: { viewport: { value: "w390", isRotated: false } },
  args: {
    seated: people(4, (i) => ["Carrie", "Kyle", "Yolanda", "Derek"][i]),
    spectators: [{ userId: "s0", name: "Sam", avatarHue: 200, spectator: true }],
    online: new Set(["p0", "p1", "p2", "s0"]),
    votedUserIds: ["p0"],
  },
  play: async ({ canvasElement }) => {
    // Every element holding text of its own, however many nodes it has (the away count is several).
    const own = (el: Element) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("").trim();
    const labels = [...canvasElement.querySelectorAll<HTMLElement>("*")].filter((el) => own(el) && el.checkVisibility());
    await expect(labels.map(own)).toEqual(expect.arrayContaining(["voted", "Spectators", expect.stringMatching(/away/)]));
    for (const l of labels) await expect(parseFloat(getComputedStyle(l).fontSize), `${l.textContent}`).toBeGreaterThanOrEqual(12);
    // Initials at the floor still fit their disc.
    for (const disc of canvasElement.querySelectorAll<HTMLElement>("[data-avatar-disc]"))
      for (const t of [...disc.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) {
        const range = document.createRange();
        range.selectNodeContents(t);
        const [r, d] = [range.getBoundingClientRect(), disc.getBoundingClientRect()];
        await expect(r.left >= d.left && r.right <= d.right, `${t.textContent} [${r.width}] fits its ${d.width}px disc`).toBe(true);
      }
  },
};
