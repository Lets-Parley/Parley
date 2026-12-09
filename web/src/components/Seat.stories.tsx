import { useState } from "react";
import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { Felt } from "./Felt";
import { PlayingCard } from "./PlayingCard";
import { Seat } from "./Seat";

const onFelt: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
    <Felt style={{ padding: 40, display: "flex", gap: 32, justifyContent: "center" }}>
      <Story />
    </Felt>
  </div>
);

const meta = {
  component: Seat,
  decorators: [onFelt],
  args: { name: "Priya Raman", hue: 200, state: "Voted", children: <PlayingCard state="back" /> },
} satisfies Meta<typeof Seat>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Voted: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const Me: Story = {
  args: { me: true, state: "Choosing", icon: "ada", children: <PlayingCard state="slot" /> },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("Priya Raman (you)")).toBeVisible();
  },
};
export const Offline: Story = {
  args: { offline: true, children: undefined },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("Offline")).toBeVisible();
  },
};
export const OfflineDark: Story = { ...Offline, globals: { theme: "dark" } };

function Emoting() {
  const [emote, setEmote] = useState<{ emote: "party"; id: number } | null>(null);
  return (
    <>
      <Seat name="Priya Raman" hue={200} state="Voted" emote={emote} />
      <button type="button" className="tt-btn tt-btn-piece" onClick={() => setEmote((e) => ({ emote: "party", id: (e?.id ?? 0) + 1 }))}>
        Send party
      </button>
    </>
  );
}

export const Emote: Story = {
  render: () => <Emoting />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.queryByRole("img", { name: "Priya Raman: party" })).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Send party" }));
    await expect(page.getByRole("img", { name: "Priya Raman: party" })).toBeVisible();
  },
};
