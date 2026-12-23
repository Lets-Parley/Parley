import { useState } from "react";
import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Felt } from "./Felt";
import { PlayingCard } from "./PlayingCard";

const onFelt: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
    <Felt style={{ padding: 40, display: "flex", gap: 12, justifyContent: "center" }}>
      <Story />
    </Felt>
  </div>
);

const meta = { parameters: { focusCheck: "no-controls" }, component: PlayingCard, decorators: [onFelt], args: { state: "face", value: "8" } } satisfies Meta<typeof PlayingCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Face: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const Back: Story = { args: { state: "back" } };
export const Slot: Story = { args: { state: "slot" } };
export const Large: Story = { args: { width: 72, value: "13" } };
export const Coffee: Story = { args: { value: "coffee", width: 64 } };

function Reveal() {
  const [up, setUp] = useState(false);
  return (
    <>
      <PlayingCard state={up ? "face" : "back"} value="5" width={64} />
      <button type="button" className="tt-btn tt-btn-piece" onClick={() => setUp(true)}>
        Reveal
      </button>
    </>
  );
}

// Back to face runs the shared flip; the face only appears once it lands.
export const FlipInteraction: Story = {
  render: () => <Reveal />,
  play: async ({ canvasElement }) => {
    await new Promise((r) => setTimeout(r, 600));
    const page = within(canvasElement);
    await userEvent.click(page.getByRole("button", { name: "Reveal" }));
    await waitFor(() => expect(page.getByRole("img", { name: "card 5" }).textContent).toBe("5"), { timeout: 3000 });
    await userEvent.keyboard("{Escape}");
    (canvasElement.ownerDocument.activeElement as HTMLElement | null)?.blur();
  },
};
