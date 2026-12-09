import { useEffect, useState } from "react";
import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Hand } from "./Hand";

const FIB = ["0", "1", "2", "3", "5", "8", "13", "21", "34", "55", "89", "?", "coffee"];

const meta = {
  component: Hand,
  args: {
    values: ["1", "2", "3", "5", "8", "coffee"],
    deckName: "fibonacci",
    selected: null,
    spectating: false,
    canSpectate: true,
    status: "live",
    onPick: fn(),
    onToggleSpectate: () => {},
  },
} satisfies Meta<typeof Hand>;
export default meta;
type Story = StoryObj<typeof meta>;

// Maritime, unchanged.
export const Default: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const Picked: Story = { args: { selected: "5" } };

const tabletop = (width: number | string): Decorator =>
  function World(Story) {
    return (
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s4)", width, maxWidth: 1100, boxSizing: "border-box" }}>
        <Story />
      </div>
    );
  };

const cardsIn = (root: HTMLElement) => within(root).getAllByRole("button").filter((b) => b.classList.contains("hand-card"));

const settle = () => new Promise((r) => setTimeout(r, 600));

async function endAtRest(root: HTMLElement) {
  await userEvent.keyboard("{Escape}");
  (root.ownerDocument.activeElement as HTMLElement | null)?.blur();
}

/** Every card is at least 40×24, inside the container, and none overlaps its row neighbor; returns the row count. */
async function expectReachable(root: HTMLElement, width: number) {
  const boxes = cardsIn(root).map((c) => c.getBoundingClientRect());
  for (const [i, r] of boxes.entries()) {
    await expect(r.width).toBeGreaterThanOrEqual(39.5);
    await expect(r.height).toBeGreaterThanOrEqual(24);
    await expect(r.right).toBeLessThanOrEqual(width);
    const next = boxes[i + 1];
    if (next && Math.abs(next.top - r.top) < 4) await expect(next.left).toBeGreaterThanOrEqual(r.right - 2);
  }
  return new Set(boxes.map((r) => Math.round(r.top / 8))).size;
}

// Selection lives in the story so the pressed state can be seen to move.
function Picking(args: Parameters<typeof Hand>[0]) {
  const [selected, setSelected] = useState(args.selected);
  return <Hand {...args} selected={selected} onPick={(v) => (setSelected(v), args.onPick(v))} />;
}

// Wide enough for the arc fan (13 cards need a 788px row).
export const TabletopFan: Story = { args: { values: FIB }, decorators: [tabletop("100%")] };
export const TabletopDark: Story = { ...TabletopFan, globals: { theme: "dark" } };
export const TabletopPicked: Story = { args: { values: FIB, selected: "5" }, decorators: [tabletop("100%")] };

// Tab moves between cards (the prototype has no arrow navigation in the hand).
export const TabletopFanInteraction: Story = {
  args: { values: FIB },
  decorators: [tabletop("100%")],
  render: (args) => <Picking {...args} />,
  play: async ({ canvasElement, args }) => {
    await settle();
    const page = within(canvasElement);
    // The fan needs a 788px row; narrower viewports get the wrap.
    if (window.innerWidth >= 900) await expect(canvasElement.querySelector("[data-fan]")).not.toBeNull();
    await userEvent.tab();
    await userEvent.tab(); // past Spectate, onto the first card
    await expect(page.getByRole("button", { name: "0" })).toHaveFocus();
    await userEvent.keyboard("{Tab}{Enter}");
    await expect(args.onPick).toHaveBeenCalledWith("1");
    await expect(page.getByRole("button", { name: "1" })).toHaveAttribute("aria-pressed", "true");
    await endAtRest(canvasElement);
  },
};

// FIXES lane A: at a ~800px tablet the row wraps rather than overlapping.
export const Tablet800: Story = {
  args: { values: FIB },
  decorators: [tabletop(800)],
  play: async ({ canvasElement }) => {
    await expect(cardsIn(canvasElement)).toHaveLength(13);
    await expect(canvasElement.querySelector("[data-fan]")).toBeNull();
    await expectReachable(canvasElement, 800);
  },
};

export const TabletopFluid: Story = {
  args: { values: FIB },
  decorators: [tabletop("100%")],
  play: async ({ canvasElement }) => {
    const root = canvasElement.querySelector<HTMLElement>("[data-world]")!;
    if (!root.querySelector("[data-fan]")) await expectReachable(canvasElement, root.getBoundingClientRect().right);
  },
};

export const TabletopNarrow360: Story = {
  args: { values: FIB },
  decorators: [tabletop(360)],
  play: async ({ canvasElement }) => {
    await expect(await expectReachable(canvasElement, 360)).toBeGreaterThan(1);
    await expect(within(canvasElement).getByRole("heading", { hidden: true })).not.toBeVisible();
  },
};

// After the reveal the played card is an outline with its value, lowered.
export const TabletopPlayed: Story = {
  args: { values: FIB, disabled: true, played: "8" },
  decorators: [tabletop("100%")],
  play: async ({ canvasElement }) => {
    const card = within(canvasElement).getByRole("button", { name: "8" });
    await expect(card).toHaveAttribute("data-played", "true");
    await expect(card.textContent).toBe("8");
    await expect(getComputedStyle(card).outlineStyle).toBe("dashed");
  },
};

// Picked, then the reveal lands and the pick becomes the played card.
function SelectedThenPlayed(args: Parameters<typeof Hand>[0]) {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setRevealed(true), 600);
    return () => clearTimeout(t);
  }, []);
  return <Hand {...args} selected={revealed ? null : "8"} played={revealed ? "8" : null} disabled={revealed} />;
}
export const TabletopSelectedToPlayed: Story = {
  args: { values: FIB },
  decorators: [tabletop("100%")],
  render: (args) => <SelectedThenPlayed {...args} />,
};

// Tabletop names the coffee card in text; the glyph never appears.
export const TabletopCoffeePicked: Story = {
  args: { values: FIB, selected: "coffee" },
  decorators: [tabletop("100%")],
  play: async ({ canvasElement }) => {
    const status = canvasElement.querySelector("[data-hand-status]")!;
    await expect(status.textContent).toBe("picked Coffee break");
    await expect(status.textContent).not.toContain("☕");
  },
};

export const Narrow390Picked: Story = { args: { values: FIB, selected: "5" }, decorators: [tabletop(390)] };
export const Narrow390Played: Story = { args: { values: FIB, disabled: true, played: "8" }, decorators: [tabletop(390)] };
