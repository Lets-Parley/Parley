import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { JoinCodeBox } from "./JoinCodeBox";

const frame: Decorator = (Story) => (
  <MemoryRouter>
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 390 }}>
      <Story />
    </div>
  </MemoryRouter>
);

const meta = { component: JoinCodeBox, decorators: [frame] } satisfies Meta<typeof JoinCodeBox>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };

// No lookup server in Storybook, so the request fails: this pins that a failed
// lookup is announced in the cells' live region.
export const MissInteraction: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole("textbox", { name: "Character 1 of 8" }));
    await userEvent.keyboard("ACDEFGHJ");
    await waitFor(() => expect(page.getByRole("alert").textContent).not.toBe(""));
    (canvasElement.ownerDocument.activeElement as HTMLElement | null)?.blur();
  },
};
