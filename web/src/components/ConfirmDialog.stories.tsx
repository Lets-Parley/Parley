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
    title: "End this room?",
    children: "This ends the round for everyone at the table right now. The results stay in the space.",
    action: "End room",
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
export const Safe: Story = {
  args: {
    danger: false,
    title: "Publish the estimates to GitHub?",
    children: "Each story gets its agreed points as a comment. You can edit them on GitHub afterwards.",
    action: "Publish",
    cancel: "Not yet",
  },
};
export const SafeDark: Story = { ...Safe, ...dark };
export const TypeToConfirm: Story = {
  args: {
    title: "Delete Platform Team?",
    children: "Every room, result and guest link in this space goes with it. This can't be undone.",
    action: "Delete space",
    cancel: "Keep the space",
    word: "platform-team",
  },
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
/** Focus starts on the safe choice, and a keyboard user sees the ring there. */
export const Blocked: Story = {
  args: {
    title: "Remove the last owner?",
    children: "Ada is the only owner of this space. Make someone else an owner first.",
    action: "Remove owner",
    cancel: "Keep Ada",
    blocked: true,
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.tab();
    await userEvent.tab({ shift: true });
    const focused = canvasElement.ownerDocument.activeElement as HTMLElement;
    await expect(focused).toBe(page.getByRole("button", { name: "Keep Ada" }));
    await expect(getComputedStyle(focused).boxShadow).not.toBe("none");
  },
};
export const BlockedDark: Story = { ...Blocked, ...dark };
