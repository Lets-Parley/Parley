import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// DESIGN.md "Words on screen": one word per thing. These are the words the
// poker room used to say for the same things; none may come back. The scan
// reads the sources with comments removed, so it sees every string and all
// JSX text, wherever on a line it sits.
const APP = [
  "pages/PokerRoom.tsx",
  "pages/PresentPage.tsx",
  "pages/MeetAddon.tsx",
  "pages/SessionPage.tsx",
  "components/RoomToolbar.tsx",
  "components/EndedBanner.tsx",
  "components/StoryQueue.tsx",
  "components/PokerSummary.tsx",
  "components/SplitRail.tsx",
  "components/SplitPublication.tsx",
  "components/StoryDependencies.tsx",
  "components/StoryTree.tsx",
  "components/StoryCard.tsx",
  "components/EstimateCard.tsx",
  "components/Table.tsx",
  "components/LinkPanel.tsx",
  "lib/derive.ts",
  "lib/kinds.ts",
];
const RETIRED = [
  // "session" as a word of prose; paths, keys and identifiers are not copy.
  /(?<![/\w"'`.-])[Ss]essions?\b(?![\w"`:(\]/-]|'(?!s\b)|\.\w| ?=)/,
  /\bReset(ting)?\b/,
  /(?<!Leave |Left |[A-Za-z])[Uu]nestimated/,
  /\b(not|never)(\W+yet)?\W+dealt\b|undealt/i,
  /Table antics|\bAntics\b/,
  /\bcelebrations\b/,
  /\bPAT\b/,
  /node ID/i,
  /preflight/i,
  /Facilitator-set|Poker consensus/,
];
const uncommented = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(?<![:"'`])\/\/.*$/gm, "");
const hits = (source: string, words: RegExp[]) => words.flatMap((word) => source.match(word)?.[0] ?? []);

describe("the poker room's words", () => {
  it.each(APP)("%s uses no retired word", (file) => {
    expect(hits(uncommented(readFileSync(path.resolve(__dirname, file), "utf-8")), RETIRED)).toEqual([]);
  });

  // Docs prose may say "session" (the API word); a bolded label or an alt
  // text quotes the screen and has to match it.
  const QUOTED = /session|Reset|antics|(?<!Leave )Unestimated|Not dealt|Full celebrations/i;
  it.each(["planning-poker.mdx", "presenting-a-room.mdx", "reactions.mdx"])("docs %s quotes no retired label", (page) => {
    const source = readFileSync(path.resolve(__dirname, "../../site/src/content/docs/features", page), "utf-8");
    const quoted = [...source.matchAll(/\*\*([^*\n]+)\*\*|alt="([^"]*)"/g)].map((m) => m[1] ?? m[2]);
    expect(quoted.filter((label) => QUOTED.test(label))).toEqual([]);
  });

  it("catches the same words written another way", () => {
    const evasions = ['<button>{"Reset"}</button>', 'title="End the session?"', 'say("The session is over")', '"never " + "dealt"', "<b>Undealt</b>", "<p>End this session.</p>", "<h2>This session's results</h2>", "Not yet dealt"];
    expect(evasions.map((line) => hits(line, RETIRED).length > 0)).toEqual(evasions.map(() => true));
    expect(hits('api("DELETE", `/api/sessions/${env.id}`); qc.invalidateQueries({ queryKey: ["session", id] }); <button>Leave unestimated</button>', RETIRED)).toEqual([]);
  });
});
