import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import { fn } from "storybook/test";
import { SaveBar } from "./SaveBar";

const tabletop: Decorator = (Story) => (
  <MemoryRouter>
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 760 }}>
      <Story />
    </div>
  </MemoryRouter>
);

const meta = {
  component: SaveBar,
  decorators: [tabletop],
  args: { state: "idle", dirty: true, name: "Carrie Lawson", face: "a-0052030", onDiscard: fn(), onSave: fn() },
} satisfies Meta<typeof SaveBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NotSaved: Story = {};
export const NotSavedDark: Story = { globals: { theme: "dark" } };
// Saving and Saved disable both buttons: nothing to focus.
export const Saving: Story = { args: { state: "saving" }, parameters: { focusCheck: "no-controls" } };
export const Saved: Story = { args: { state: "saved", dirty: false }, parameters: { focusCheck: "no-controls" } };
export const SavedDark: Story = { args: { state: "saved", dirty: false }, parameters: { focusCheck: "no-controls" }, globals: { theme: "dark" } };
export const SplitError: Story = { args: { state: "error", error: "Your name saved. Your face did not. Your choice is still here." } };
export const SplitErrorDark: Story = { ...SplitError, globals: { theme: "dark" } };
