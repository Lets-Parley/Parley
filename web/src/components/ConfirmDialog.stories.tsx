import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { ConfirmDialog } from "./ConfirmDialog";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh" }}>
    <Story />
  </div>
);

const meta = {
  component: ConfirmDialog,
  decorators: [tabletop],
  args: {
    title: "End this session?",
    children: "This ends the round for everyone at the table right now.",
    action: "End session",
    cancel: "Keep playing",
    onConfirm: fn(),
    onCancel: fn(),
  },
} satisfies Meta<typeof ConfirmDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
const dark = { globals: { theme: "dark" } };

export const Danger: Story = {};
export const DangerDark: Story = { ...dark };
export const Safe: Story = { args: { danger: false, title: "Publish the estimates?", action: "Publish" } };
export const TypeToConfirm: Story = {
  args: { title: "Delete Platform Team?", action: "Delete space", cancel: "Cancel", word: "platform-team" },
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement.ownerDocument.body);
    const action = page.getByRole("button", { name: "Delete space" });
    await expect(action).toBeDisabled();
    await userEvent.type(page.getByLabelText(/to confirm/), "platform-team");
    await expect(action).toBeEnabled();
    await userEvent.click(action);
    await expect(args.onConfirm).toHaveBeenCalledTimes(1);
  },
};
export const TypeToConfirmDark: Story = { ...TypeToConfirm, ...dark, play: undefined };
export const Blocked: Story = {
  args: { title: "Remove the last owner?", children: "Promote another owner first.", action: "Remove", blocked: true },
};
export const BlockedDark: Story = { ...Blocked, ...dark };
