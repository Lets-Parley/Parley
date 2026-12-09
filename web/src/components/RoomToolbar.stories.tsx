import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { RoomToolbar } from "./RoomToolbar";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

const meta = {
  component: RoomToolbar,
  decorators: [tabletop],
  args: { kind: "poker", presentHref: "#present", soundOn: true, canManage: true, onAction: fn() },
} satisfies Meta<typeof RoomToolbar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Poker: Story = {
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement.ownerDocument.body);
    await expect(page.getByRole("link", { name: /Present/ })).toBeVisible();
    const trigger = page.getByRole("button", { name: "Room options" });
    await userEvent.click(trigger);
    await expect(page.getByRole("menuitem", { name: "Export CSV" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect(page.getByRole("menuitem", { name: "End room" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onAction).toHaveBeenCalledWith("end");
    await expect(trigger).toHaveFocus();
  },
};
export const PokerDark: Story = { globals: { theme: "dark" } };
export const Standup: Story = {
  args: { kind: "standup" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("link", { name: /Present/ })).toBeVisible();
  },
};
/** Retro has no shared-screen view, so no Present. */
export const Retro: Story = {
  args: { kind: "retro" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("link", { name: /Present/ })).toBeNull();
  },
};
export const RetroDark: Story = { ...Retro, globals: { theme: "dark" } };
/** Members and guests get no Hand off or End. */
export const Member: Story = {
  args: { canManage: false, soundOn: false },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(page.getByRole("button", { name: "Room options" }));
    await expect(page.queryByRole("menuitem", { name: "End room" })).toBeNull();
    await userEvent.keyboard("{Escape}");
  },
};
