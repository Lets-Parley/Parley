import type { Meta, StoryObj } from "@storybook/react-vite";
import { Avatar } from "./Avatar";

const meta = { component: Avatar, args: { name: "Ada Lovelace", hue: 210 } } satisfies Meta<typeof Avatar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Facilitator: Story = { args: { facilitator: true, size: "lg" } };
