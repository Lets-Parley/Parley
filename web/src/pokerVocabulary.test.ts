import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// DESIGN.md "Words on screen": one word per thing. These are the words the
// poker room used to say for the same things; none may come back.
const FILES = [
  "pages/PokerRoom.tsx",
  "pages/PresentPage.tsx",
  "pages/MeetAddon.tsx",
  "components/RoomToolbar.tsx",
  "components/EndedBanner.tsx",
  "components/StoryQueue.tsx",
  "components/PokerSummary.tsx",
  "components/SplitRail.tsx",
  "components/SplitPublication.tsx",
  "components/StoryDependencies.tsx",
  "components/EstimateCard.tsx",
  "components/LinkPanel.tsx",
  "lib/derive.ts",
  "lib/kinds.ts",
];
const RETIRED = [
  /End (this )?session/,
  /session has ended/i,
  /Session (closed|ended)/,
  /\bUnestimated\b/,
  /\d\}? (left )?unestimated/,
  /\bnot dealt\b/i,
  /\bnever dealt`/,
  /^\s*Reset\s*$/m,
  /Reset (votes|this round)/,
  /Table antics/,
  /Full celebrations/,
  /\bPAT\b/,
  /node ID/,
  /Fresh preflight/,
  /Facilitator-set|Poker consensus/,
];

it.each(FILES)("%s uses no retired poker word", (file) => {
  const source = readFileSync(path.resolve(__dirname, file), "utf-8");
  expect(RETIRED.filter((word) => word.test(source)).map(String)).toEqual([]);
});
