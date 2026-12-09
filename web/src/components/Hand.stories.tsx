import { useState } from "react";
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

export const Default: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const Picked: Story = { args: { selected: "5" } };

const tabletop = (width: number): Decorator =>
  function World(Story) {
    return (
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s4)", width }}>
        <Story />
      </div>
    );
  };

// Selection lives in the story so the pressed state can be seen to move.
function Picking(args: Parameters<typeof Hand>[0]) {
  const [selected, setSelected] = useState(args.selected);
  return <Hand {...args} selected={selected} onPick={(v) => (setSelected(v), args.onPick(v))} />;
}

export const TabletopFan: Story = {
  args: { values: FIB },
  decorators: [tabletop(1100)],
  render: (args) => <Picking {...args} />,
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement);
    await userEvent.tab();
    await userEvent.tab(); // past Spectate, onto the first card
    await expect(page.getByRole("button", { name: "0" })).toHaveFocus();
    await userEvent.keyboard("{Tab}{Enter}");
    await expect(args.onPick).toHaveBeenCalledWith("1");
    await expect(page.getByRole("button", { name: "1" })).toHaveAttribute("aria-pressed", "true");
  },
};
export const TabletopDark: Story = { ...TabletopFan, globals: { theme: "dark" } };

// FIXES lane A: at a ~800px tablet every card is on screen, at least 24×24,
// and none overlaps its neighbor.
export const Tablet800: Story = {
  args: { values: FIB },
  decorators: [tabletop(800)],
  play: async ({ canvasElement }) => {
    const cards = within(canvasElement).getAllByRole("button").filter((b) => b.classList.contains("hand-card"));
    await expect(cards).toHaveLength(13);
    const boxes = cards.map((c) => c.getBoundingClientRect());
    for (const [i, r] of boxes.entries()) {
      await expect(r.width).toBeGreaterThanOrEqual(24);
      await expect(r.height).toBeGreaterThanOrEqual(24);
      await expect(r.right).toBeLessThanOrEqual(800);
      const next = boxes[i + 1];
      if (next && Math.abs(next.top - r.top) < 1) await expect(next.left).toBeGreaterThanOrEqual(r.right - 2);
    }
  },
};

// After the reveal the played card keeps its marigold frame and its value.
export const TabletopPlayed: Story = {
  args: { values: FIB, disabled: true, played: "8" },
  decorators: [tabletop(1100)],
  play: async ({ canvasElement }) => {
    const card = within(canvasElement).getByRole("button", { name: "8" });
    await expect(card).toHaveAttribute("data-played", "true");
    await expect(getComputedStyle(card).opacity).toBe("1");
  },
};
