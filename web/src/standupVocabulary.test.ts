import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// DESIGN.md "Words on screen": one word per thing. These are the words standup,
// kudos and away days used to say for the same things; none may
// come back, as text, an aria-label or a title.
const FILES = [
  "pages/StandupRoom.tsx",
  "pages/SessionPage.tsx",
  "components/Commitments.tsx",
  "components/AsyncDigest.tsx",
  "components/Kudos.tsx",
  "components/AwayDays.tsx",
];
const RETIRED = [
  /^\s*Done\s*$/m, // a commitment's answer is Landed; Done only ends a turn
  /Marked as landed/,
  /Still open/,
  /Not yet — it/,
  /Put it with the others/,
  /owing an answer|counted as it was/,
  /Session closed|session is still open/,
];

it.each(FILES)("%s uses no retired standup word", (file) => {
  const source = readFileSync(path.resolve(__dirname, file), "utf-8");
  expect(RETIRED.filter((word) => word.test(source)).map(String)).toEqual([]);
});

// Deleting a commitment leaves no record; Dropped keeps one. Away days keep
// their own Remove: a range has no history to lose.
it("a commitment is deleted, never removed", () => {
  const source = readFileSync(path.resolve(__dirname, "components/Commitments.tsx"), "utf-8");
  expect(source).not.toMatch(/^\s*Remove( it)?\s*$|Remove this commitment|Commitment removed/m);
});
