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

/** On its side, a phone has no room for the guide to stay, except while its button is wanted. */
export const PhoneLandscape: Story = {
  parameters: { viewport: { options: { landscape: { name: "Phone 844×390", styles: { width: "844px", height: "390px" }, type: "mobile" } } } },
  globals: { viewport: { value: "landscape", isRotated: false } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    window.scrollTo(0, 0);
    await userEvent.click(await c.findByRole("button", { name: "5" }));
    await userEvent.click(c.getByRole("button", { name: "Reveal" }));
    const again = await c.findByRole("button", { name: "Let them vote again" });
    await waitFor(() => expect(canvasElement.querySelector(".hand-card")).toBeNull(), { timeout: 3000 });
    window.scrollTo(0, document.documentElement.scrollHeight);
    await expect(window.innerHeight).toBe(390);
    await expect(again.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    await userEvent.click(again);
    await waitFor(() => expect(c.getByRole("region", { name: "Guide" })).toHaveStyle({ position: "static" }));
  },
};

/** On a laptop the reveal scrolls the page, and what to press next stops below the guide. */
export const Laptop: Story = {
  parameters: { viewport: { options: { laptop: { name: "Laptop 1366×650", styles: { width: "1366px", height: "650px" }, type: "desktop" } } } },
  globals: { viewport: { value: "laptop", isRotated: false } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    window.scrollTo(0, 0);
    await userEvent.click(await c.findByRole("button", { name: "5" }));
    await userEvent.click(c.getByRole("button", { name: "Reveal" }));
    const save = await c.findByRole("button", { name: "Save 5 to story" });
    // The room scrolls more than once as the cards turn, so wait until it has stopped.
    let last = -1;
    await waitFor(async () => {
      const before = last;
      last = window.scrollY;
      await expect(last).toBeGreaterThan(0);
      await expect(last).toBe(before);
    }, { timeout: 5000, interval: 700 });
    const guide = c.getByRole("region", { name: "Guide" }).getBoundingClientRect();
    await expect(save.getBoundingClientRect().top).toBeGreaterThanOrEqual(guide.bottom);
  },
};
