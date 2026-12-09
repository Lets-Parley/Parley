import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { TtThemeToggle } from "./TtThemeToggle";

const tabletop: Decorator = (Story, { globals }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  return (
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", color: "var(--tt-ink)", padding: "var(--tt-s6)" }}>
      <header data-top="" style={{ justifyContent: "flex-end" }}>
        <Story />
      </header>
    </div>
  );
};

const meta = { component: TtThemeToggle, decorators: [tabletop] } satisfies Meta<typeof TtThemeToggle>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const ToggleInteraction: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const before = c.getByRole("button").getAttribute("aria-label")!;
    await userEvent.click(c.getByRole("button"));
    await expect(c.getByRole("button").getAttribute("aria-label")).not.toBe(before);
    await userEvent.click(c.getByRole("button"));
    await expect(c.getByRole("button").getAttribute("aria-label")).toBe(before);
  },
};
