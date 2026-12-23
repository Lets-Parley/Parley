import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { RailError, railHeading } from "./RailPanel";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 390 }}>
    <h2 className={railHeading}>Kudos</h2>
    <Story />
  </div>
);

const meta = {
  component: RailError,
  decorators: [tabletop],
  args: { what: "the kudos wall", busy: false, onRetry: fn() },
} satisfies Meta<typeof RailError>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Retry" }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
  },
};
export const DefaultDark: Story = { ...Default, globals: { theme: "dark" } };
export const Busy: Story = { args: { busy: true }, parameters: { focusCheck: "no-controls" } };
export const BusyDark: Story = { ...Busy, globals: { theme: "dark" } };
