import type { Meta, StoryObj } from "@storybook/react-vite";
import { TableIcon, type TableIconName } from "./TableIcon";

const NAMES: TableIconName[] = ["coffee", "eye", "thumbs-up", "party", "laugh", "thinking", "heart"];

const meta = {
  parameters: { focusCheck: "no-controls" },
  component: TableIcon,
  args: { name: "coffee" },
  render: () => (
    <div data-world="tabletop" style={{ display: "flex", gap: 16, padding: 24, background: "var(--tt-ground)", color: "var(--tt-ink)" }}>
      {NAMES.map((n) => (
        <TableIcon key={n} name={n} className="h-6 w-6" />
      ))}
    </div>
  ),
} satisfies Meta<typeof TableIcon>;
export default meta;
type Story = StoryObj<typeof meta>;

export const All: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
