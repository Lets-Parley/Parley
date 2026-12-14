import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { PluginPanel } from "./PluginPanel";
import { CrashBreaker } from "../lib/pluginBridge";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 560 }}>
    <Story />
  </div>
);

/** A breaker that has already tripped: the panel is paused and says so. */
const tripped = () => {
  const b = new CrashBreaker();
  b.crashed();
  b.crashed();
  b.crashed();
  return b;
};

// The frame points at the server's /plugin-ui route, which Storybook does not serve: the frame is the sandboxed box, empty.
const meta = {
  component: PluginPanel,
  decorators: [tabletop],
  parameters: { focusCheck: "no-controls" },
  args: { name: "retro-notes", version: "1.2.0", grants: [], onAction: fn(async () => undefined), breaker: new CrashBreaker() },
} satisfies Meta<typeof PluginPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The nested panel: a heading, and a sandboxed, titled frame. */
export const Panel: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByRole("region", { name: "retro-notes panel" });
    await expect(within(panel).getByRole("heading", { name: "retro-notes" })).toBeVisible();
    await expect(canvasElement.querySelector("iframe")).toHaveAttribute("title", "retro-notes plugin panel");
    await expect(canvasElement.querySelector("iframe")?.getAttribute("sandbox")).not.toContain("allow-same-origin");
  },
};
export const PanelDark: Story = { ...Panel, globals: { theme: "dark" } };
/** Behind a host modal the frame is inert: focus cannot tab into it. */
export const BehindModal: Story = {
  args: { modalOpen: true },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("iframe")).toHaveAttribute("inert");
  },
};
export const BehindModalDark: Story = { ...BehindModal, globals: { theme: "dark" } };
export const ToolbarSlot: Story = { args: { slot: "toolbar" } };
export const ToolbarSlotDark: Story = { ...ToolbarSlot, globals: { theme: "dark" } };
export const NavSlot: Story = { args: { slot: "nav" } };
export const NavSlotDark: Story = { ...NavSlot, globals: { theme: "dark" } };
export const ExportMenuSlot: Story = { args: { slot: "export-menu" } };
export const ExportMenuSlotDark: Story = { ...ExportMenuSlot, globals: { theme: "dark" } };

export const Paused: Story = {
  args: { breaker: tripped() },
  parameters: { focusCheck: undefined },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status")).toHaveTextContent("retro-notes is paused after repeated failures");
    await expect(canvasElement.querySelector("iframe")).toBeNull();
    await userEvent.tab();
  },
};
export const PausedDark: Story = { ...Paused, globals: { theme: "dark" } };
