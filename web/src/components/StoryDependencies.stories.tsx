import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { BlockedByMenu, DependencyChips, TicketEstimate } from "./StoryDependencies";
import { blockerLinks, splitFanOf } from "../lib/splitFan";
import { splitEnv } from "./splitStoryFixtures";
import type { PokerState } from "../lib/api";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", minHeight: 420, maxWidth: 390 }}>
    <Story />
  </div>
);

const fan = splitFanOf(splitEnv("plan").state as PokerState, "parent")!;
const story = (id: string) => fan.children.find((s) => s.id === id)!;

const meta = { component: DependencyChips, decorators: [tabletop], parameters: { focusCheck: "no-controls" } } satisfies Meta<typeof DependencyChips>;
export default meta;
type Story = StoryObj<typeof meta>;

/** "waits on" chips: one settled edge, one whose blocker left the split and needs review. */
export const Chips: Story = {
  args: { links: [...blockerLinks(fan, "b"), { edgeId: "gone", blockerId: "x", title: "Draft the rollout note", isUnavailable: true }] },
  play: async ({ canvasElement }) => {
    const chips = within(canvasElement).getByRole("list", { name: "Waits on" });
    await expect(within(chips).getAllByRole("listitem")).toHaveLength(2);
    await expect(chips).toHaveTextContent("needs review");
  },
};
export const ChipsDark: Story = { ...Chips, globals: { theme: "dark" } };

const estimates = (
  <ul style={{ color: "var(--tt-ink)", display: "grid", gap: "var(--tt-s2)", listStyle: "none", padding: 0 }}>
    <li><TicketEstimate story={story("a")} /></li>
    <li><TicketEstimate story={story("c")} /></li>
    <li><TicketEstimate story={story("b")} /></li>
  </ul>
);
/** Provenance, needs review, and unestimated. */
export const Estimates: Story = { args: { links: [] }, render: () => estimates };
export const EstimatesDark: Story = { ...Estimates, globals: { theme: "dark" } };

/** The card disclosure behind "Blocked by…": ticking a sibling links it; a refused one says why. */
const menuMeta = {
  args: { links: [] },
  render: () => {
    const onToggle = fn();
    return (
      <div className="tt-card" style={{ position: "relative", padding: "var(--tt-s4)" }}>
        <BlockedByMenu fan={fan} story={story("b")} error="" onToggle={onToggle} onClose={() => {}} />
      </div>
    );
  },
  parameters: { focusCheck: undefined },
} satisfies Story;
export const BlockedBy: Story = {
  ...menuMeta,
  play: async ({ canvasElement }) => {
    const menu = within(canvasElement).getByRole("group", { name: "Cut production over after the vault policy lands is blocked by" });
    await expect(within(menu).getAllByRole("checkbox").length).toBeGreaterThan(1);
    await userEvent.tab();
  },
};
export const BlockedByDark: Story = { ...BlockedBy, globals: { theme: "dark" } };
export const BlockedByRefused: Story = {
  ...menuMeta,
  render: () => (
    <div className="tt-card" style={{ position: "relative", padding: "var(--tt-s4)" }}>
      <BlockedByMenu fan={fan} story={story("a")} error="Could not save that link. Try again." onToggle={() => {}} onClose={() => {}} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("alert")).toHaveTextContent("Could not save that link");
    await expect(within(canvasElement).getAllByText("It already waits on this story")[0]).toBeVisible();
  },
};
export const BlockedByRefusedDark: Story = { ...BlockedByRefused, globals: { theme: "dark" } };
