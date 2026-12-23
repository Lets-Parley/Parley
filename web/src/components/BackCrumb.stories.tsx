import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import { expect, within } from "storybook/test";
import { BackCrumb } from "./BackCrumb";

const frame: Decorator = (Story) => (
  <MemoryRouter initialEntries={["/session/s1"]}>
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s4)" }}>
      <Story />
    </div>
  </MemoryRouter>
);

const meta = {
  component: BackCrumb,
  decorators: [frame],
  parameters: { layout: "fullscreen" },
  args: {
    items: [
      { label: "Platform Team", to: "/o/acme/s/platform-team" },
      { label: "Sprint 34 planning" },
    ],
  },
} satisfies Meta<typeof BackCrumb>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Member: Story = {};
export const MemberInteraction: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("link", { name: "Back to Platform Team" })).toBeVisible();
  },
};
export const MemberDark: Story = { globals: { theme: "dark" } };
export const Guest: Story = { args: { guest: true }, parameters: { focusCheck: "no-controls" } };
export const GuestDark: Story = { ...Guest, globals: { theme: "dark" } };
export const GuestInteraction: Story = {
  ...Guest,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryAllByRole("link")).toHaveLength(0);
  },
};

/** At 390 a long room name wraps in full and the header grows to hold it (#1183). */
export const PhoneLongTitle: Story = {
  args: {
    items: [
      { label: "Platform Team", to: "/o/acme/s/platform-team" },
      { label: "Sprint 34 planning for the checkout and payments rewrite, part two" },
    ],
  },
  decorators: [(Story) => <header data-top="" style={{ display: "flex" }}><Story /></header>],
  parameters: { viewport: { options: { phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } },
  globals: { viewport: { value: "phone", isRotated: false } },
  play: async ({ canvasElement }) => {
    const title = within(canvasElement).getByRole("heading", { level: 1 });
    const header = canvasElement.querySelector<HTMLElement>("[data-top]")!;
    await expect(title.scrollHeight).toBeLessThanOrEqual(title.clientHeight);
    await expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    await expect(title.getBoundingClientRect().bottom).toBeLessThanOrEqual(header.getBoundingClientRect().bottom);
  },
};
