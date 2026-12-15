import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { RevokeLinkConfirm } from "./RevokeLinkConfirm";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh" }}>
    <Story />
  </div>
);

/** The one guest-link revoke confirm, used by the room's link panel and by Settings. */
const meta = {
  component: RevokeLinkConfirm,
  decorators: [tabletop],
  args: { label: "the Sprint 34 planning guest link", redemptions: 3, onConfirm: fn(), onCancel: fn() },
} satisfies Meta<typeof RevokeLinkConfirm>;
export default meta;
type Story = StoryObj<typeof meta>;
const dark = { globals: { theme: "dark" } };

/** Focus starts on Cancel; the red action fires only when pressed. */
export const Used: Story = {
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement.ownerDocument.body);
    const dialog = page.getByRole("dialog", { name: "Revoke the Sprint 34 planning guest link?" });
    await expect(dialog).toHaveTextContent("anyone using it right now is removed from the room. It has been used 3 times.");
    await expect(canvasElement.ownerDocument.activeElement).toBe(page.getByRole("button", { name: "Cancel" }));
    await userEvent.click(page.getByRole("button", { name: "Revoke link" }));
    await expect(args.onConfirm).toHaveBeenCalledTimes(1);
  },
};
export const UsedDark: Story = { ...dark };
export const Unused: Story = { args: { label: "link 1", redemptions: 0 } };
