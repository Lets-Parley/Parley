import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// DESIGN.md "Words on screen": one word per thing. These are the words the
// entry and admin views used to say for the same things; none may come back.
// The scan reads the sources with comments removed, so it sees every string,
// template and JSX text or attribute, wherever on a line it sits.
const APP = [
  "pages/Landing.tsx",
  "pages/LinkPage.tsx",
  "pages/SpacePage.tsx",
  "pages/SpaceSettingsPage.tsx",
  "pages/OrgAdminPage.tsx",
  "pages/PluginsPage.tsx",
  "pages/CatalogPage.tsx",
  "components/MemberCard.tsx",
  "components/GrantList.tsx",
  "components/ConsentDialog.tsx",
  "components/JiraConnection.tsx",
  "components/PluginPanel.tsx",
];
const RETIRED = [
  // "session" as a word of prose; paths, keys and identifiers are not copy.
  /(?<![/\w"'`.-])[Ss]essions?\b(?![\w"'`:(.\]/-]| ?=|,\n)/,
  // A table is the felt inside a room, never a name for a space or a room.
  /\b(No|Finding the|at this|not\s+your) tables?\b|\btable you sat\b|\btables of yours\b|on the table yet/,
  /\bRounds? open\b|\bround open\b|Start a poker round/,
  /\bGo to \{|\bGo to \$\{/,
  /\b[Rr]oom codes?\b|\b[Pp]asscode [a-z]/,
  /(?<![\w.])Protected(?! the space)\b/,
  /\bRe-pin(ned)?\b/,
  /\bthis instance\b|\b[Ii]nstance administrator\b/,
  /is unset|runs from PLUGIN_DIR/,
  /Signed · key|Signed by \$\{/,
  /Connected to \$\{/,
];
const uncommented = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(?<![:"'`])\/\/.*$/gm, "");
const hits = (source: string, words: RegExp[]) => words.flatMap((word) => source.match(word)?.[0] ?? []);

describe("the entry and admin views' words", () => {
  it.each(APP)("%s uses no retired word", (file) => {
    expect(hits(uncommented(readFileSync(path.resolve(__dirname, file), "utf-8")), RETIRED)).toEqual([]);
  });

  // Docs prose may say "session" or "room code" (the API and operator words);
  // a bolded label quotes the screen and has to match it.
  const QUOTED = /room code|^Re-pin|^Protected$|^Go to|^Open$/i;
  it.each(["features/spaces-and-passcodes.mdx", "features/kudos.mdx", "operations/plugins.mdx"])("docs %s quotes no retired label", (page) => {
    const source = readFileSync(path.resolve(__dirname, "../../site/src/content/docs", page), "utf-8");
    const quoted = [...source.matchAll(/\*\*([^*\n]+)\*\*|alt="([^"]*)"/g)].map((m) => m[1] ?? m[2]);
    expect(quoted.filter((label) => QUOTED.test(label))).toEqual([]);
  });

  it("catches the same words written another way", () => {
    const evasions = [
      '<span>{"Protected"}</span>',
      "say(`The table you sat at last, in ${org}`)",
      'title="Not in a session right now"',
      "<button>Go to {at.title}</button>",
      'aria-label="Rounds open now"',
      "`Re-pin ${p.name}?`",
      'placeholder="Room code"',
      "<p>Plugins on this instance</p>",
    ];
    expect(evasions.map((line) => hits(line, RETIRED).length > 0)).toEqual(evasions.map(() => true));
    const kept = 'api("GET", `/api/sessions/${id}`); s.protected && mixedLocks; <table className="tt-table">; "4 at the table"; "Protected the space with a join code"; <Link>Go to your spaces</Link>; { passcode: code }';
    expect(hits(kept, RETIRED)).toEqual([]);
  });
});
