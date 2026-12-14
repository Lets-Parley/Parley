import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { EmptyTable } from "./EmptyTable";
import { buttonLead } from "./Modal";
import { oneEdge } from "../test/oneEdge";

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
/** The poker room's empty table: Add a story is the one lead, with its data-lead. */
export const WithLead: Story = {
  args: {
    heading: "Deal the first story",
    body: "Add a story to the queue and start pointing. Keep the numbers wherever you already track them.",
    actions: <button type="button" data-lead="" className={buttonLead}>Add a story</button>,
  },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /^Add a story$/);
  },
};
export const WithLeadDark: Story = { ...WithLead, globals: { theme: "dark" } };
