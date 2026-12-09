import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { AvatarPicker } from "./AvatarPicker";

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

export const Default: Story = {
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement);
    await expect(page.getByRole("radio", { name: "Initials" })).toBeChecked();
    await userEvent.click(page.getByRole("radio", { name: "Bo" }));
    await expect(args.onChange).toHaveBeenCalledWith("bo");
    await expect(page.getByRole("radio", { name: "Bo" })).toBeChecked();
    await userEvent.keyboard("{ArrowRight}");
    await expect(page.getByRole("radio", { name: "Bo" })).not.toBeChecked();
  },
};
export const Dark: Story = { globals: { theme: "dark" } };
