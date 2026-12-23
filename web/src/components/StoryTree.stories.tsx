import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import type { Envelope } from "../lib/api";
import { splitEnv } from "./splitStoryFixtures";
import { StoryTree } from "./StoryTree";

const noRefresh = async (): Promise<Envelope> => splitEnv("plan");

const meta = {
  component: StoryTree,
  decorators: [(S) => <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}><S /></div>],
  args: {
    env: splitEnv("plan", "b"),
    parentId: "parent",
    canEdit: true,
    status: "live",
    refresh: noRefresh,
    estimateCards: ["1", "2", "3", "5", "8", "13", "21"],
    onDeal: () => {},
    onSetEstimate: () => {},
  },
} satisfies Meta<typeof StoryTree>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Drafting: Story = {
  args: { env: splitEnv("draft"), isComposerRequested: true },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("button", { name: "Split into 3 stories" })).toBeTruthy();
  },
};
export const Planning: Story = {
  play: async ({ canvasElement }) => {
    const split = within(canvasElement);
    await expect(split.getAllByRole("heading", { level: 3 }).length).toBe(4);
    // A saved card shows one menu; the estimate and Blocked by are inside it.
    await expect(split.queryByRole("button", { name: /estimate for|is blocked by/ })).toBeNull();
    await userEvent.click(split.getByRole("button", { name: "More for Rotate credentials in staging" }));
    await expect(split.getByRole("button", { name: "Change estimate for Rotate credentials in staging" })).toBeVisible();
    await expect(split.getByRole("button", { name: "Set what Rotate credentials in staging is blocked by" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
  },
};
export const Resting: Story = { args: { env: splitEnv("rest") } };
export const WatchingDraft: Story = { args: { env: splitEnv("draft"), canEdit: false }, parameters: { focusCheck: "no-controls" } };
export const Participant: Story = {
  args: { canEdit: false },
  parameters: { focusCheck: "no-controls" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryAllByRole("button")).toEqual([]);
  },
};
/** Deal is the row action, drawn at rest; nothing waits for a hover. */
export const ManyStories: Story = {
  args: { env: splitEnv("many", "b") },
  play: async ({ canvasElement }) => {
    const deals = within(canvasElement).getAllByRole("button", { name: /^Deal / });
    await expect(deals.map((b) => getComputedStyle(b).opacity)).toEqual(["1", "1", "1", "1", "1"]);
  },
};
export const InRoundRail: Story = { args: { isCollapsed: true } };
export const Empty: Story = { args: { env: splitEnv("draft"), canEdit: false }, parameters: { focusCheck: "no-controls" } };
export const Dark: Story = { globals: { theme: "dark" } };
export const DraftingDark: Story = { ...Drafting, globals: { theme: "dark" } };
const width = (w: number) => (S: () => React.JSX.Element) => <div style={{ width: w }}><S /></div>;
export const Phone390: Story = { decorators: [width(390)] };
export const DraftingPhone390: Story = { args: Drafting.args, decorators: [width(390)] };
export const Wide1920: Story = { decorators: [width(1920)] };
