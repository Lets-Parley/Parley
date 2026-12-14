import type { Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import { expect, within } from "storybook/test";
import { DeadEnd } from "./DeadEnd";
import { edgedControls } from "../test/oneEdge";

// DeadEnd paints its own Tabletop world and takes focus on its heading.
const meta = {
  component: DeadEnd,
  decorators: [(Story) => <MemoryRouter><Story /></MemoryRouter>],
  parameters: { layout: "fullscreen", viewport: { options: { phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } },
  args: { title: "That space is not here", why: "It may have been removed, or the link was mistyped." },
} satisfies Meta<typeof DeadEnd>;
export default meta;
type Story = StoryObj<typeof meta>;

const phone = { viewport: { value: "phone", isRotated: false } };
// Finding: the link wears the piece edge through its class but carries no data-lead, so oneEdge() would refuse it.
const leadsHome: Story["play"] = async ({ canvasElement }) => {
  await expect(within(canvasElement).getByRole("heading", { level: 1 })).toHaveFocus();
  await expect(edgedControls(canvasElement).map((b) => b.textContent)).toEqual(["Go to your spaces"]);
};

export const Default: Story = { play: leadsHome };
export const DefaultDark: Story = { ...Default, globals: { theme: "dark" } };
export const Phone: Story = { ...Default, globals: phone };
export const PhoneDark: Story = { ...Default, globals: { ...phone, theme: "dark" } };

/** A signed-link guest has no spaces to go back to: the sentence is the way on, and nothing leads. */
export const Guest: Story = {
  args: { home: false, why: "This link has expired. Ask whoever shared it for a new one." },
  parameters: { focusCheck: "no-controls" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("link")).toBeNull();
  },
};
export const GuestDark: Story = { ...Guest, globals: { theme: "dark" } };
