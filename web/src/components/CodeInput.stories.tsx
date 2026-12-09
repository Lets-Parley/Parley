import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { CodeInput } from "./CodeInput";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

const meta = {
  component: CodeInput,
  decorators: [tabletop],
  args: { label: "Join code", onComplete: fn() },
} satisfies Meta<typeof CodeInput>;
export default meta;
type Story = StoryObj<typeof meta>;
const dark = { globals: { theme: "dark" } };

export const Default: Story = {
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByLabelText("Character 1 of 8"));
    await userEvent.keyboard("k7qm-4pac");
    await expect(args.onComplete).toHaveBeenCalledWith("K7QM4PAC");
  },
};
export const DefaultDark: Story = { ...dark };
/** Doors that still take an older 6-character code. */
export const SixOrEight: Story = {
  args: { acceptLengths: [6, 8] },
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByLabelText("Character 1 of 8"));
    await userEvent.paste("K7Q M4P");
    await expect(args.onComplete).toHaveBeenCalledWith("K7QM4P");
  },
};
export const SixOrEightDark: Story = { ...SixOrEight, ...dark, play: undefined };
export const WithError: Story = { args: { error: "No room has that code. Check it and try again." } };
export const WithErrorDark: Story = { ...WithError, ...dark };
/** The code matched a room. */
export const Found: Story = {
  args: { found: true },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByLabelText("Character 1 of 8"));
    await userEvent.paste("K7QM4PAC");
    await expect(within(canvasElement).getByLabelText("Character 8 of 8")).toHaveValue("C");
  },
};
export const FoundDark: Story = { ...Found, ...dark, play: undefined };
