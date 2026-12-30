import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { DemoPage } from "./DemoPage";

const meta = { component: DemoPage, parameters: { layout: "fullscreen" } } satisfies Meta<typeof DemoPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Light: Story = { globals: { theme: "light" } };
export const Dark: Story = { globals: { theme: "dark" } };

/** At 390×844 the room scrolls the page to the revealed cards, and the guide's button stays on screen. */
export const Phone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    window.scrollTo(0, 0);
    // One card is enough to reveal early, which brings the button up without waiting for the others.
    await userEvent.click(await c.findByRole("button", { name: "5" }));
    await userEvent.click(c.getByRole("button", { name: "Reveal" }));
    const again = await c.findByRole("button", { name: "Let them vote again" });
    await waitFor(() => expect(window.scrollY).toBeGreaterThan(0), { timeout: 3000 });
    window.scrollTo(0, document.documentElement.scrollHeight);
    const { top, bottom } = again.getBoundingClientRect();
    await expect(top).toBeGreaterThanOrEqual(0);
    await expect(bottom).toBeLessThanOrEqual(window.innerHeight);
    // The old hand drops away, inert, before anything else is pressed.
    await waitFor(() => expect(canvasElement.querySelector(".hand-card")).toBeNull(), { timeout: 3000 });
    // With the queue up, the story is hidden, so focus goes to the guide instead of nowhere.
    await userEvent.click(c.getByRole("button", { name: "Queue" }));
    await userEvent.click(again);
    await expect(c.getByRole("region", { name: "Guide" }).contains(document.activeElement)).toBe(true);
  },
};
