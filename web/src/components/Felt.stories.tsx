import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { Felt } from "./Felt";
import { PlayingCard } from "./PlayingCard";
import { Seat } from "./Seat";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

const meta = {
  parameters: { focusCheck: "no-controls" },
  component: Felt,
  decorators: [tabletop],
  args: {
    style: { height: 220, display: "grid", placeItems: "center" },
    children: (
      <div style={{ display: "flex", gap: 12 }}>
        <PlayingCard state="back" />
        <PlayingCard state="face" value="5" />
        <PlayingCard state="slot" />
      </div>
    ),
  },
} satisfies Meta<typeof Felt>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Table: Story = {};
export const Slim: Story = { args: { variant: "slim" } };
export const Flat: Story = { args: { variant: "flat" } };
/** A 1920+ table: the light pool stays capped, so the ends darken instead of a flat band. */
export const Wide: Story = {
  parameters: { layout: "fullscreen" },
  args: {
    style: { minHeight: 560, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-around", gap: 32, padding: "48px 64px" },
    children: (
      <>
        <Seat name="Carrie Lawson" hue={20} state="you · choosing" me><PlayingCard state="slot" /></Seat>
        <Seat name="Kyle Brennan" hue={200} state="Voted"><PlayingCard state="back" /></Seat>
        <Seat name="Yolanda Pierce" hue={290} state="Voted"><PlayingCard state="back" /></Seat>
        <Seat name="Derek Holt" hue={120} state="Choosing" />
        <Seat name="Meghan Fischer" hue={330} state="Voted"><PlayingCard state="back" /></Seat>
      </>
    ),
  },
};
