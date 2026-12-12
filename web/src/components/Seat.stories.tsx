import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { Felt } from "./Felt";
import { PlayingCard } from "./PlayingCard";
import { Seat } from "./Seat";

const onFelt: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
    <Felt style={{ padding: "40px", display: "flex", gap: 32, justifyContent: "center" }}>
      <Story />
    </Felt>
  </div>
);

const meta = {
  parameters: { focusCheck: "no-controls" },
  component: Seat,
  decorators: [onFelt],
  args: { name: "Yolanda Pierce", hue: 200, state: "Voted", children: <PlayingCard state="back" /> },
} satisfies Meta<typeof Seat>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Voted: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const Me: Story = {
  args: { me: true, state: "you · choosing", icon: "ada", children: <PlayingCard state="slot" /> },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-seat-dot]")).toBeVisible();
    await expect(within(canvasElement).getByText("you · choosing")).toBeVisible();
  },
};
export const Offline: Story = {
  args: { offline: true, state: undefined, children: undefined },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("Offline")).toBeVisible();
  },
};
export const OfflineDark: Story = { ...Offline, globals: { theme: "dark" } };
/** Away from the table with a card still down: the avatar dims, the state says why. */
export const AwayGuest: Story = {
  args: { offline: true, state: "guest · away", children: <PlayingCard state="back" /> },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("guest · away")).toBeVisible();
  },
};
/** Whoever runs the room wears the puck. */
export const Facilitator: Story = {
  args: { facilitator: true },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-facilitator-dot]")).toBeVisible();
  },
};
