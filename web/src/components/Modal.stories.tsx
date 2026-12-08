import type { Meta, StoryObj } from "@storybook/react-vite";
import { Modal, buttonPrimary } from "./Modal";

const meta = {
  component: Modal,
  args: {
    title: "Rename room",
    onClose: () => {},
    children: <button className={buttonPrimary}>Save</button>,
  },
} satisfies Meta<typeof Modal>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const Opaque: Story = { args: { opaque: true } };
