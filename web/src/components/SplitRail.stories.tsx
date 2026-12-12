import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { splitFanOf } from "../lib/splitFan";
import { splitEnv } from "./splitStoryFixtures";
import { SplitRail } from "./SplitRail";

const env = splitEnv("plan", "b");
const fan = splitFanOf(env.state, "parent")!;

const meta = {
  component: SplitRail,
  decorators: [(S) => <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}><S /></div>],
  args: { fan, currentStoryId: "b", canEdit: true, onDeal: () => {} },
} satisfies Meta<typeof SplitRail>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Interactive: Story = {
  play: async ({ canvasElement }) => {
    const rail = within(canvasElement);
    await expect(rail.getAllByRole("button", { name: /^Deal / }).length).toBe(3);
    await expect(rail.getAllByRole("listitem").length).toBe(4);
  },
};
export const ReadOnly: Story = {
  args: { canEdit: false },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByRole("button").map((b) => b.textContent)).toEqual(["Story details"]);
  },
};
export const Dark: Story = { globals: { theme: "dark" } };
const width = (w: number) => (S: () => React.JSX.Element) => <div style={{ width: w }}><S /></div>;
export const Phone390: Story = { decorators: [width(390)] };
export const Wide1920: Story = { decorators: [width(1920)] };

const onFelt = (w: number) => (S: () => React.JSX.Element) => (
  <main data-world="tabletop" data-present="" style={{ width: w, padding: 40, background: "var(--tt-felt)", fontSize: w >= 2400 ? 28 : w >= 1900 ? 21 : 16 }}>
    <S />
  </main>
);
// Present is a shared display: no Deal and no Story details, so nothing to focus.
export const PresentAt1440: Story = { args: { canEdit: false, onDeal: undefined, showDetails: false }, parameters: { focusCheck: "no-controls" }, decorators: [onFelt(1440)] };
export const PresentAt2560: Story = { args: { canEdit: false, onDeal: undefined, showDetails: false }, parameters: { focusCheck: "no-controls" }, decorators: [onFelt(2560)] };
