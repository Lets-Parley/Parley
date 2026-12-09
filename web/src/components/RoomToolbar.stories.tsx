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
  args: { kind: "poker", presentHref: "#present", soundOn: true, canManage: true, onAction: fn(), onInvite: fn(), onToggleTheme: fn() },
} satisfies Meta<typeof RoomToolbar>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Behavior plays end with the menu closed and nothing focused. */
const rest = async (body: HTMLElement) => {
  if (within(body).queryByRole("menu")) await userEvent.keyboard("{Escape}");
  (body.ownerDocument.activeElement as HTMLElement | null)?.blur();
};

export const Poker: Story = {
  play: async ({ canvasElement }) => {
    const present = within(canvasElement).getByRole("link", { name: /Present/ });
    const label = within(present).getByText("Present").getBoundingClientRect();
    const pill = present.getBoundingClientRect();
    await expect(Math.abs(label.top + label.height / 2 - (pill.top + pill.height / 2))).toBeLessThanOrEqual(1);
  },
};
export const PokerDark: Story = { globals: { theme: "dark" } };
export const PokerInteraction: Story = {
  play: async ({ canvasElement, args }) => {
    const body = canvasElement.ownerDocument.body;
    const page = within(body);
    const trigger = page.getByRole("button", { name: "Room options" });
    await userEvent.click(trigger);
    await expect(page.getByRole("menuitem", { name: "Export CSV" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(page.getByRole("menuitemcheckbox", { name: "Calm celebrations" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect(page.getByRole("menuitem", { name: "End room" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onAction).toHaveBeenCalledWith("end");
    await expect(trigger).toHaveFocus();
    await rest(body);
  },
};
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
/** Members and guests: no Invite, no Hand off or End. */
export const Member: Story = { args: { canManage: false, soundOn: false, onInvite: undefined } };
export const MemberInteraction: Story = {
  args: Member.args,
  play: async ({ canvasElement }) => {
    const body = canvasElement.ownerDocument.body;
    const page = within(body);
    await userEvent.click(page.getByRole("button", { name: "Room options" }));
    await expect(page.queryByRole("menuitem", { name: "End room" })).toBeNull();
    await rest(body);
  },
};
