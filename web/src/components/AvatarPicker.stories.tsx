import { useState } from "react";
import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { AvatarPicker } from "./AvatarPicker";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-surface)", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

const meta = {
  component: AvatarPicker,
  args: { name: "Ada Lovelace", hue: 210, value: "", onChange: fn() },
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <div style={{ maxWidth: 416 }}>
        <AvatarPicker
          {...args}
          value={value}
          onChange={(id) => {
            setValue(id);
            args.onChange(id);
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof AvatarPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { decorators: [tabletop] };
export const Dark: Story = { decorators: [tabletop], globals: { theme: "dark" } };
// Outside the scope the Maritime sheet is unchanged (LinkPage still uses it).
export const Maritime: Story = {};

export const SelectionInteraction: Story = {
  decorators: [tabletop],
  play: async ({ canvasElement, args }) => {
    await new Promise((r) => setTimeout(r, 600));
    const page = within(canvasElement);
    await expect(page.getByRole("radio", { name: "Initials" })).toBeChecked();
    await userEvent.click(page.getByRole("radio", { name: "Bo" }));
    await expect(args.onChange).toHaveBeenCalledWith("bo");
    await expect(page.getByRole("radio", { name: "Bo" })).toBeChecked();
    await userEvent.keyboard("{ArrowRight}");
    await expect(page.getByRole("radio", { name: "Bo" })).not.toBeChecked();
    await userEvent.keyboard("{Escape}");
    (canvasElement.ownerDocument.activeElement as HTMLElement | null)?.blur();
  },
};

// The join screen's picker: a large preview, arrows, a strip and Shuffle.
export const Carousel: Story = { decorators: [tabletop], args: { layout: "carousel", value: "bo" } };
export const CarouselDark: Story = { decorators: [tabletop], args: { layout: "carousel", value: "bo" }, globals: { theme: "dark" } };

export const CarouselInteraction: Story = {
  decorators: [tabletop],
  args: { layout: "carousel", value: "", random: () => 0 },
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole("button", { name: "Next face" }));
    await expect(args.onChange).toHaveBeenLastCalledWith("ada");
    await userEvent.click(page.getByRole("button", { name: "Previous face" }));
    await expect(args.onChange).toHaveBeenLastCalledWith("");
    // random() = 0 lands on the face after the current one, never the same.
    await userEvent.click(page.getByRole("button", { name: "Shuffle" }));
    await expect(args.onChange).toHaveBeenLastCalledWith("ada");
    await expect(page.getByRole("button", { name: "Ada" })).toHaveAttribute("aria-pressed", "true");
    (canvasElement.ownerDocument.activeElement as HTMLElement | null)?.blur();
  },
};
