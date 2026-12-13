import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { ConfirmDialog } from "./ConfirmDialog";
import { dialogLeads } from "../test/oneEdge";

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

/** Desktop buttons are 36px: touch-hit's 44px minimum is for phones. */
export const Danger: Story = {
  play: async ({ canvasElement }) => {
    const action = within(canvasElement.ownerDocument.body).getByRole("button", { name: "End room" });
    await expect(getComputedStyle(action).height).toBe("36px");
  },
};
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
    await Promise.all(focused.getAnimations().map((a) => a.finished));
    // Two layers: the 2px halo and the 4px ring of --tt-focus-ring.
    const shadow = getComputedStyle(focused).boxShadow;
    await expect(shadow.match(/ 0px 0px 0px (\d)px/g)).toEqual([" 0px 0px 0px 2px", " 0px 0px 0px 4px"]);
  },
};
export const BlockedDark: Story = { ...Blocked, ...dark };

/** Blocked (a pending retention deletion, a refused sole-owner revoke), the action waits on the sunken fill and keeps the dialog's one edge (#1310). */
const [blockedPhone, blockedWide] = dialogLeads(/^Remove owner$/);
export const LeadBlockedPhone: Story = { ...Blocked, ...blockedPhone };
export const LeadBlockedWide: Story = { ...Blocked, ...blockedWide };
