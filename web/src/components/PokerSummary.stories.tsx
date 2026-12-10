import type { Meta, StoryObj } from "@storybook/react-vite";
import type { Story as Row } from "../lib/api";
import { PokerSummary } from "./PokerSummary";

const v = (userId: string, value: string) => ({ userId, value });
const row = (id: string, ref: string, title: string, estimate: string | null, status: Row["status"], votes?: Row["votes"]): Row =>
  ({ id, ref, title, notes: "", position: Number(id), estimate, status, votedUserIds: [], votes });
const names: Record<string, string> = { c: "Carrie Mitchell", k: "Kyle Brennan", y: "Yolanda Ortiz", d: "Derek Hall", m: "Meghan Price" };

const meta = {
  component: PokerSummary,
  decorators: [(S) => <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}><S /></div>],
  args: {
    deck: ["½", "1", "2", "3", "5", "8", "13", "?", "coffee"],
    nameOf: (id: string) => names[id] ?? id,
    points: 8.5,
    stories: [
      row("1", "PLAT-410", "Audit log export", "5", "estimated", [v("c", "5"), v("k", "5"), v("y", "8"), v("d", "3")]),
      row("2", "PLAT-411", "Retry webhook deliveries", "3", "estimated", [v("c", "3"), v("k", "3"), v("y", "3")]),
      row("3", "PLAT-412", "Fix the empty-state copy", "½", "estimated", [v("c", "½"), v("m", "1")]),
      row("4", "PLAT-413", "Rotate ingest credentials", null, "voting"),
      row("5", "PLAT-414", "Rate-limit the export endpoint", null, "pending"),
    ],
  },
} satisfies Meta<typeof PokerSummary>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Ended: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
const width = (w: number) => (S: () => React.JSX.Element) => <div style={{ width: w }}><S /></div>;
export const Wide1920: Story = { decorators: [width(1920)] };
export const Phone390: Story = { decorators: [width(390)] };
export const Empty: Story = { args: { stories: [], points: 0 } };
