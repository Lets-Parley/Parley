import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { Felt } from "./Felt";
import { PlayingCard } from "./PlayingCard";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

const meta = {
  component: Felt,
  decorators: [tabletop],
  args: {
    style: { height: 220, display: "grid", placeItems: "center" },
    children: (
      <div style={{ display: "flex", gap: 12 }}>
        <PlayingCard state="back" />
        <PlayingCard state="face" value="5" />
        <PlayingCard state="slot" />
      </div>
    ),
  },
} satisfies Meta<typeof Felt>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Table: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const Slim: Story = { args: { variant: "slim" } };
export const Flat: Story = { args: { variant: "flat" } };
