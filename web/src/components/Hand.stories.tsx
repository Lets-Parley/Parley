import type { Meta, StoryObj } from "@storybook/react-vite";
import { Hand } from "./Hand";

const meta = {
  component: Hand,
  args: {
    values: ["1", "2", "3", "5", "8", "coffee"],
    deckName: "fibonacci",
    selected: null,
    spectating: false,
    canSpectate: true,
    status: "live",
    onPick: () => {},
    onToggleSpectate: () => {},
  },
} satisfies Meta<typeof Hand>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const Picked: Story = { args: { selected: "5" } };
