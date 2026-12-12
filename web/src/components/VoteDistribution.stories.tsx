import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { Felt } from "./Felt";
import { VoteDistribution, type VotePerson } from "./VoteDistribution";

const DECK = ["0", "½", "1", "2", "3", "5", "8", "13", "20", "40", "100", "?", "coffee"];
const PEOPLE: Record<string, VotePerson> = {
  carrie: { name: "Carrie Lawson", hue: 20, icon: "ada" },
  kyle: { name: "Kyle Brennan", hue: 95 },
  yolanda: { name: "Yolanda Pierce", hue: 160 },
  derek: { name: "Derek Holt", hue: 230 },
  meghan: { name: "Meghan Fischer", hue: 290 },
  rafael: { name: "Rafael Ortiz", hue: 330 },
  levi: { name: "Levi Hartmann", hue: 60 },
};
const round = (votes: Record<string, string | null>) => ({ votes, voterIds: Object.keys(votes) });

/** On the felt, in the Tabletop scope, at the width the story asks for. */
const onFelt: Decorator = (Story, { parameters }) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: 16, width: parameters.frameWidth, boxSizing: "border-box" }}>
    <Felt variant="slim" style={{ maxWidth: parameters.frameWidth ? undefined : 880, margin: "0 auto", padding: "28px clamp(14px, 3vw, 32px)" }}>
      <Story />
    </Felt>
  </div>
);

const meta = {
  component: VoteDistribution,
  decorators: [onFelt],
  parameters: { focusCheck: "no-controls", layout: "fullscreen" },
  args: {
    ...round({ carrie: "5", kyle: "5", yolanda: "5", derek: "3", meghan: "8" }),
    deck: DECK,
    person: (id: string) => PEOPLE[id],
    me: "carrie",
    still: true,
  },
} satisfies Meta<typeof VoteDistribution>;
export default meta;
type Story = StoryObj<typeof meta>;

const sr = (el: HTMLElement) => el.querySelector("[data-vd-sr]")?.textContent;

/** One card beat the rest: the big 5, Most 3 of 5, Median and Mean on the axis. */
export const ClearWinner: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByText("3 of 5")).toBeVisible();
    await expect(page.getByText("Min")).toBeVisible();
    await expect(page.getByText("Max")).toBeVisible();
    await expect(sr(canvasElement)).toBe("Most 5, 3 of 5 votes. Median 5, mean 5.2, min 3, max 8. 3: 1 vote, 5: 3 votes, 8: 1 vote.");
  },
};
export const ClearWinnerDark: Story = { globals: { theme: "dark" } };

export const Tie: Story = {
  args: round({ carrie: "3", kyle: "5", yolanda: "3", derek: "5", meghan: "8" }),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("3 / 5")).toBeVisible();
    await expect(within(canvasElement).getByText("Tie")).toBeVisible();
  },
};

/** Nobody played the same card twice: no winner to name, the kind says Spread. */
export const Spread: Story = {
  args: round({ carrie: "1", kyle: "2", yolanda: "3", derek: "8", meghan: "13", rafael: "20", levi: "40" }),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByText("No repeats")).toBeVisible();
    await expect(page.getByText("Spread")).toBeVisible();
    await expect(sr(canvasElement)).toBe("No repeats. Median 8, mean 12.43, min 1, max 40. 1: 1 vote, 2: 1 vote, 3: 1 vote, 8: 1 vote, 13: 1 vote, 20: 1 vote, 40: 1 vote.");
  },
};

export const EveryoneAgrees: Story = {
  args: round({ carrie: "5", kyle: "5", yolanda: "5", derek: "5", meghan: "5" }),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("5 of 5")).toBeVisible();
    await expect(within(canvasElement).getByText("Consensus")).toBeVisible();
  },
};

/** Coffee, unsure and away sit apart, and the screen-reader sentence counts them. */
export const CoffeeUnsureAway: Story = {
  args: round({ carrie: "5", kyle: "8", yolanda: "5", derek: "coffee", meghan: "?", rafael: null, levi: null }),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByText("coffee ×1")).toBeVisible();
    await expect(page.getByText("unsure ×1")).toBeVisible();
    await expect(page.getByText("Rafael")).toBeVisible();
    await expect(sr(canvasElement)).toBe(
      "Most 5, 2 of 5 votes. Median 5, mean 6, min 5, max 8. 5: 2 votes, 8: 1 vote. 1 coffee · 1 unsure · no card from Rafael and Levi.",
    );
  },
};

export const OnlyCoffeeUnsure: Story = {
  args: round({ carrie: "coffee", kyle: "?", yolanda: "coffee", derek: "coffee" }),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("No numeric votes")).toBeVisible();
  },
};

/** Nobody played a card. */
export const Empty: Story = {
  args: round({ carrie: null, kyle: null, yolanda: null }),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("No votes")).toBeVisible();
  },
};

export const Phone: Story = {
  args: CoffeeUnsureAway.args,
  parameters: { frameWidth: 390 },
  play: async ({ canvasElement }) => {
    const el = canvasElement.querySelector<HTMLElement>("[data-vote-distribution]")!;
    await expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth);
  },
};
export const PhoneDark: Story = { ...Phone, globals: { theme: "dark" } };
export const Wide: Story = { args: Spread.args, parameters: { frameWidth: 1920 } };

/** The reveal: discs drop onto their stacks, Median and Mean slide in, the numeral lands last. */
export const Reveal: Story = { args: { still: false, delay: 300 } };

/** A card played off the deck (40 on a 1–8 deck) joins the end of the axis, its voter with it. */
export const OffDeckVote: Story = {
  args: { ...round({ carrie: "3", kyle: "5", yolanda: "40" }), deck: ["1", "2", "3", "5", "8", "?", "coffee"] },
  play: async ({ canvasElement }) => {
    await expect([...canvasElement.querySelectorAll("[data-vd-axis] > div")].map((d) => d.textContent)).toEqual(["1", "2", "3Min", "5", "8", "40Max"]);
    await expect(canvasElement.querySelectorAll("[data-vd-dot]").length).toBe(3);
  },
};

/** ½ is a half: the big ½, Median ½, Mean 1 (0.5 + 0.5 + 2) / 3. */
export const HalfVotes: Story = {
  args: round({ carrie: "½", kyle: "½", yolanda: "2" }),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-vd-hero]")?.textContent).toBe("½");
    await expect(sr(canvasElement)).toBe("Most ½, 2 of 3 votes. Median ½, mean 1, min ½, max 2. ½: 2 votes, 2: 1 vote.");
  },
};

/** Everyone on one card past the cap: five discs high, the top one counting the other two. */
export const TallStack: Story = {
  args: round(Object.fromEntries(Object.keys(PEOPLE).map((id) => [id, "5"]))),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-vd-more]")?.textContent).toBe("+2");
  },
};

/** The reveal at 1920 with the strip's large-screen sizes. */
export const WideReveal: Story = { args: { still: false, delay: 300 }, parameters: { frameWidth: 1920 } };

/**
 * The owner's table: three on 3, one on 2. Nothing in the slot layer (no rule,
 * no lane) may rise above the top of the tallest stack.
 */
export const NoRuleAboveStacks: Story = {
  args: round({ carrie: "2", kyle: "3", yolanda: "3", derek: "3" }),
  play: async ({ canvasElement }) => {
    const top = Math.min(...[...canvasElement.querySelectorAll("[data-vd-dot]")].map((d) => d.getBoundingClientRect().top));
    for (const el of canvasElement.querySelectorAll("[data-vd-slots] > :not([data-vd-col])"))
      await expect(el.getBoundingClientRect().top, el.outerHTML.slice(0, 60)).toBeGreaterThanOrEqual(top - 0.5);
    const axis = canvasElement.querySelector("[data-vd-axis]")!.getBoundingClientRect().top;
    for (const el of canvasElement.querySelectorAll("[data-vd-tick], [data-vd-dia]"))
      await expect(el.getBoundingClientRect().top).toBeGreaterThanOrEqual(axis);
  },
};

/** 1 and 1.0 are two faces: No consensus and Most 2 of 3, never a unanimous line. */
export const NumericAlias: Story = {
  args: { ...round({ carrie: "1.0", kyle: "1", yolanda: "1" }), deck: ["1", "1.0", "2", "3", "?", "coffee"] },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("No consensus")).toBeVisible();
  },
};

/** A range ends on its faces, 0.124 and 0.125, and Median and Mean stay inside it. */
export const RoundedRange: Story = {
  args: { ...round({ carrie: "0.124", kyle: "0.125", yolanda: "0.125" }), deck: ["0.124", "0.125", "1", "?"] },
  play: async ({ canvasElement }) => {
    await expect(sr(canvasElement)).toBe("Most 0.125, 2 of 3 votes. Median 0.125, mean 0.125, min 0.124, max 0.125. 0.124: 1 vote, 0.125: 2 votes.");
  },
};

/** 0 and ?: Most alone, the unsure card apart, no marker stacked on the 0. */
export const ZeroAndUnsure: Story = {
  args: round({ carrie: "0", kyle: "?" }),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-vd-marks]")).toBeNull();
  },
};

/** A link guest's roster has lost Derek, but his revealed 8 still counts: No consensus, as members see it. */
export const BallotOffRoster: Story = {
  args: {
    votes: { carrie: "5", kyle: "5", derek: "8" },
    voterIds: ["carrie", "kyle"],
    person: (id: string) => (id === "derek" ? { name: "someone", hue: 0 } : PEOPLE[id]),
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("No consensus")).toBeVisible();
  },
};
