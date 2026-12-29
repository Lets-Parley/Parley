import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { DemoPage } from "./DemoPage";

const meta = { component: DemoPage, parameters: { layout: "fullscreen" } } satisfies Meta<typeof DemoPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Light: Story = { globals: { theme: "light" } };
export const Dark: Story = { globals: { theme: "dark" } };

/** The guide's button stays on screen at 390×844, however far down the table the visitor is. */
export const Phone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    // One card is enough to reveal early, which brings the button up without waiting for the others.
    await userEvent.click(await c.findByRole("button", { name: "5" }));
    await userEvent.click(c.getByRole("button", { name: "Reveal" }));
    const again = await c.findByRole("button", { name: "Let them vote again" });
    const room = c.getByRole("main");
    await waitFor(() => expect(room.scrollHeight).toBeGreaterThan(room.clientHeight));
    room.scrollTop = room.scrollHeight;
    const { top, bottom } = again.getBoundingClientRect();
    await expect(top).toBeGreaterThanOrEqual(0);
    await expect(bottom).toBeLessThanOrEqual(window.innerHeight);
    // The old hand drops away, inert, before the story is checked at rest.
    await waitFor(() => expect(canvasElement.querySelector(".hand-card")).toBeNull(), { timeout: 3000 });
  },
};
