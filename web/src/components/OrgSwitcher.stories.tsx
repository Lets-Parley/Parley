import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { OrgSwitcher } from "./OrgSwitcher";

const frame: Decorator = (Story) => (
  <MemoryRouter>
    <div data-world="tabletop" data-crumb-lead="" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s4)" }}>
      <Story />
    </div>
  </MemoryRouter>
);

const meta = {
  component: OrgSwitcher,
  decorators: [frame],
  parameters: { layout: "fullscreen" },
  args: {
    current: "acme",
    orgs: [
      { slug: "acme", name: "Acme", role: "admin" },
      { slug: "guild", name: "Platform Guild", role: "member" },
    ],
  },
} satisfies Meta<typeof OrgSwitcher>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Owner: Story = {};
export const OwnerInteraction: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = page.getByRole("button", { name: "Acme, switch organization" });
    await userEvent.click(trigger);
    await expect(await page.findByRole("link", { name: "Org admin" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(trigger).toHaveFocus();
  },
};
export const OwnerDark: Story = { globals: { theme: "dark" } };
export const Member: Story = { args: { current: "guild" } };
export const MemberDark: Story = { ...Member, globals: { theme: "dark" } };
