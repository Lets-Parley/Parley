import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ParticipationChart } from "./ParticipationChart";

const card: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-surface)", padding: "var(--tt-s5)", maxWidth: 360 }}>
    <Story />
  </div>
);

const meta = {
  parameters: { focusCheck: "no-controls" },
  component: ParticipationChart,
  decorators: [card],
  args: {
    weeks: [
      { weekStart: "2026-10-19", ratio: 0.7 },
      { weekStart: "2026-10-26", ratio: 0.8 },
      { weekStart: "2026-11-02", suppressed: true },
      { weekStart: "2026-11-09", ratio: 0.9 },
      { weekStart: "2026-11-16", ratio: 1 },
    ],
  },
} satisfies Meta<typeof ParticipationChart>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Weeks: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("Week of Nov 16: everyone answered.")).toBeVisible();
    await expect(within(canvasElement).getByText("Under four people, not shown")).toBeVisible();
  },
};
export const Dark: Story = { globals: { theme: "dark" } };
export const Empty: Story = {
  args: { weeks: [{ weekStart: "2026-11-16", suppressed: true }] },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("No weeks to show yet")).toBeVisible();
  },
};
