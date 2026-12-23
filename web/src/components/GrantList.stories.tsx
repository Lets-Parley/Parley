import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { GrantList } from "./GrantList";
import type { DescribedGrant } from "../lib/plugins";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 560 }}>
    <Story />
  </div>
);

const grants: DescribedGrant[] = [
  { capability: "room.read", scope: "", permits: "Read who is in the room and what has been voted." },
  {
    capability: "net.fetch",
    scope: "api.example.com",
    permits: "Fetch pages from the hosts you list.",
    limits: "10 requests a minute, 64 KB each.",
    allows: ["api.example.com"],
    refuses: ["internal.example.com"],
  },
];

const meta = { component: GrantList, decorators: [tabletop], parameters: { focusCheck: "no-controls" }, args: { grants } } satisfies Meta<typeof GrantList>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const DefaultDark: Story = { globals: { theme: "dark" } };
export const Added: Story = { args: { tone: "add" } };
export const AddedDark: Story = { ...Added, globals: { theme: "dark" } };
export const Dropped: Story = { args: { tone: "drop" } };
export const DroppedDark: Story = { ...Dropped, globals: { theme: "dark" } };
export const Kept: Story = { args: { tone: "kept" } };
export const KeptDark: Story = { ...Kept, globals: { theme: "dark" } };
