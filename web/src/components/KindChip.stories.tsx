import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { KindOptions } from "../lib/kindIcon";
import { KindChip } from "./KindChip";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", display: "flex", gap: "var(--tt-s4)", alignItems: "center", flexWrap: "wrap", maxWidth: 390 }}>
    <Story />
  </div>
);

const meta = { component: KindChip, decorators: [tabletop], parameters: { focusCheck: "no-controls" }, args: { kind: "poker" } } satisfies Meta<typeof KindChip>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Poker: Story = {};
export const PokerDark: Story = { globals: { theme: "dark" } };
export const Standup: Story = { args: { kind: "standup" } };
export const StandupDark: Story = { ...Standup, globals: { theme: "dark" } };
/** Without the word, the object still names the kind to a screen reader. */
export const Unlabeled: Story = {
  args: { kind: "standup", label: false },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("img", { name: "Standup" })).toBeVisible();
  },
};
export const UnlabeledDark: Story = { ...Unlabeled, globals: { theme: "dark" } };
/** An unregistered kind keeps a quiet text chip with its wire id. */
export const Unregistered: Story = { args: { kind: "retrospective-v2" } };
export const UnregisteredDark: Story = { ...Unregistered, globals: { theme: "dark" } };
export const PickerLarge: Story = { args: { kind: "poker", size: "lg" } };
export const PickerLargeDark: Story = { ...PickerLarge, globals: { theme: "dark" } };
export const PickerPlugin: Story = { args: { kind: "retrospective-v2", size: "lg" } };
export const PickerPluginDark: Story = { ...PickerPlugin, globals: { theme: "dark" } };

export const PickerArtwork: Story = {
  args: { kind: "sample", display: "Sample", size: "lg" },
  decorators: [(Story) => (
    <KindOptions.Provider value={[{
      kind: "sample", display: "Sample", plugin: true,
      icon_png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    }]}>
      <Story />
    </KindOptions.Provider>
  )],
};
export const PickerArtworkDark: Story = { ...PickerArtwork, globals: { theme: "dark" } };
