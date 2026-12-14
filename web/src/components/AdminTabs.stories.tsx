import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import { expect, within } from "storybook/test";
import { AdminTabs } from "./AdminTabs";

const tabletop: Decorator = (Story) => (
  <MemoryRouter initialEntries={["/o/acme/admin/members"]}>
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 390 }}>
      <Story />
    </div>
  </MemoryRouter>
);

const meta = { component: AdminTabs, decorators: [tabletop], args: { org: "acme" } } satisfies Meta<typeof AdminTabs>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The route's tab says so; the others do not. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const tabs = within(canvasElement).getByRole("navigation", { name: "Org admin" });
    await expect(within(tabs).getByRole("link", { name: "Members" })).toHaveAttribute("aria-current", "page");
    await expect(within(tabs).getByRole("link", { name: "Spaces" })).not.toHaveAttribute("aria-current");
  },
};
export const DefaultDark: Story = { ...Default, globals: { theme: "dark" } };
