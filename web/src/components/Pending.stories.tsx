import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { Pending } from "./Pending";

// Pending paints its own Tabletop world. The slow state needs ten real seconds, so it is not read here.
const meta = { component: Pending, parameters: { focusCheck: "no-controls" }, args: { children: "Loading the room…" } } satisfies Meta<typeof Pending>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status")).toHaveTextContent("Loading the room…");
    await expect(within(canvasElement).queryByRole("button")).toBeNull();
  },
};
export const DefaultDark: Story = { ...Default, globals: { theme: "dark" } };
