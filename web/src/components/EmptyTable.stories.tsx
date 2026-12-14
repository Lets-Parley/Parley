import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { EmptyTable } from "./EmptyTable";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", maxWidth: 760 }}>
    <Story />
  </div>
);

const meta = {
  component: EmptyTable,
  decorators: [tabletop],
  parameters: { focusCheck: "no-controls" },
  args: { heading: "No rooms yet", body: "Open a room to start estimating, or run a standup with the team." },
} satisfies Meta<typeof EmptyTable>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const DefaultDark: Story = { globals: { theme: "dark" } };
export const WithActions: Story = {
  args: {
    actions: <button type="button" className="tt-btn tt-btn-quiet">Invite people</button>,
    footnote: "Rooms you open here are listed for everyone in the space.",
  },
};
export const WithActionsDark: Story = { ...WithActions, globals: { theme: "dark" } };
