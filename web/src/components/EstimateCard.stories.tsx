import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { EstimateCard, StandingWords } from "./EstimateCard";
import type { Story as TicketStory } from "../lib/api";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

const ticket = (over: Partial<TicketStory>): TicketStory => ({
  id: "a", ref: "", title: "Rotate credentials in staging", notes: "", position: 1, estimate: null, status: "pending", votedUserIds: [], ...over,
});

/** Each standing as the split rows draw it: the card, then the words beside it. */
function Row({ story, isOnTable = false }: { story: TicketStory; isOnTable?: boolean }) {
  return (
    <div style={{ display: "flex", gap: "var(--tt-s3)", alignItems: "center", color: "var(--tt-ink)" }}>
      <EstimateCard story={story} isOnTable={isOnTable} />
      <StandingWords story={story} isOnTable={isOnTable} />
    </div>
  );
}

const meta = { component: Row, decorators: [tabletop], parameters: { focusCheck: "no-controls" } } satisfies Meta<typeof Row>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Accepted: Story = { args: { story: ticket({ estimate: "5", estimateProvenance: "poker" }) } };
export const AcceptedDark: Story = { ...Accepted, globals: { theme: "dark" } };
export const LongFace: Story = { args: { story: ticket({ estimate: "XXL", estimateProvenance: "facilitator-set" }) } };
export const LongFaceDark: Story = { ...LongFace, globals: { theme: "dark" } };
export const NeedsReview: Story = { args: { story: ticket({ estimate: "8", estimateNeedsReview: true }) } };
export const NeedsReviewDark: Story = { ...NeedsReview, globals: { theme: "dark" } };
export const OnTable: Story = { args: { story: ticket({}), isOnTable: true } };
export const OnTableDark: Story = { ...OnTable, globals: { theme: "dark" } };
export const NotEstimated: Story = { args: { story: ticket({}) } };
export const NotEstimatedDark: Story = { ...NotEstimated, globals: { theme: "dark" } };
