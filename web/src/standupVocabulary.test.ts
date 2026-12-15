import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// DESIGN.md "Words on screen": one word per thing. These are the words standup,
// kudos, away days and the Meet panel used to say for the same things; none may
// come back. Comments are stripped and the rest is searched whole, so a word is
// caught as JSX text, a string or template literal, or an attribute value.
const code = (file: string) =>
  readFileSync(path.resolve(__dirname, file), "utf-8").replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "");

const EVERYWHERE = [
  /Marked as/,
  /Still open/,
  /Not yet —/,
  /Put it with the others/,
  /owing an answer|counted as it was/,
  /(Session|Room) closed|Session ended/,
  /what you already saved/,
];
// The docs may say "session" for the stored object; app copy says "room".
const APP = [/session (is|has|doesn)/];
const RETIRED: Record<string, RegExp[]> = {
  "pages/StandupRoom.tsx": [/End session/],
  "pages/SessionPage.tsx": [],
  "pages/MeetAddon.tsx": [],
  "components/AsyncDigest.tsx": [/\bDone\b/],
  "components/AwayDays.tsx": [],
  // A commitment's answer is Landed (Done only ends a turn), and it is deleted,
  // not removed: Dropped keeps a record and Delete does not.
  "components/Commitments.tsx": [/\bDone\b/, /\bRemove\b/, /\bremoved\b/],
  // "Keep" is the app's word for backing out, and this button sends the letter away.
  "components/Kudos.tsx": [/\bKeep\b(?! it)/],
  "../../site/src/content/docs/features/daily-standup.mdx": [/\*\*Done\*\*/, /choose \*\*Remove\*\*/, /End session/],
  "../../site/src/content/docs/features/async-standup-guide.mdx": [/\bDone\b/, /End session/],
  "../../site/src/content/docs/features/kudos.mdx": [/\*\*Keep\*\*/],
};

it.each(Object.keys(RETIRED))("%s uses no retired standup word", (file) => {
  const source = code(file);
  expect([...EVERYWHERE, ...(file.endsWith(".mdx") ? [] : APP), ...RETIRED[file]].filter((word) => word.test(source)).map(String)).toEqual([]);
});
