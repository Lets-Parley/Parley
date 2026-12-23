import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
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
  // The same word opening a string or a JSX text.
  /["'`>]Sessions?\b(?!["'`\w])/,
  // A table is the felt inside a room, never a name for a space or a room.
  /\b(No|Finding the|at this|not\s+your) tables?\b|\bseat at (this|the) table\b|\btable you (sat|were)\b|\btables of yours\b|on the table yet/,
  /\bRounds? open\b|\bround open\b|Start a poker round/,
  /\bGo to (?!your spaces\b)/,
  /\b[Rr]oom codes?\b|\b[Pp]asscode [a-z]|["'`>]\s*Passcode\b(?!["'`\w(])/,
  /(?<![\w.])Protected(?! the space)\b/,
  /\bRe-?pin(ned)?\b/i,
  /\bthis instance\b|\binstance admin/i,
  /is unset|runs from PLUGIN_DIR/,
  /Signed · key|Signed by \$\{/,
  /Connected to (?!Jira\b)/,
];
const uncommented = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(?<![:"'`])\/\/.*$/gm, "");
const hits = (source: string, words: RegExp[]) => words.flatMap((word) => source.match(word)?.[0] ?? []);

describe("the entry and admin views' words", () => {
  it.each(APP)("%s uses no retired word", (file) => {
    expect(hits(uncommented(readFileSync(path.resolve(__dirname, file), "utf-8")), RETIRED)).toEqual([]);
  });

  // Docs prose may say "session" (the API and operator word);
  // a bolded label quotes the screen and has to match it.
  // A label may wrap across lines inside its bold.
  const QUOTED = /^Copy room code$|^Re-pin|^Not in catalog|^Start a poker round$|^Protected$|^Go to (?!your spaces)|^Open$/i;
  const quotedIn = (source: string) => [...source.matchAll(/\*\*([^*]+)\*\*|alt="([^"]*)"/g)].map((m) => (m[1] ?? m[2]).replace(/\s+/g, " "));
  it.each(["quickstart.mdx", "features/spaces-and-passcodes.mdx", "features/kudos.mdx", "operations/plugins.mdx"])("docs %s quotes no retired label", (page) => {
    const source = readFileSync(path.resolve(__dirname, "../../site/src/content/docs", page), "utf-8");
    expect(quotedIn(source).filter((label) => QUOTED.test(label))).toEqual([]);
  });
  // "join code" everywhere (#1401). Anchors and file names (preceded by # - /)
  // keep the old words so inbound links hold, as do the notes on the throttle
  // bypass fixed in an old release.
  const ROOM_CODE = /(?<![\w/#-])room[\s-]+codes?\b(?!\s+throttle\s+(?:bypass|that could be bypassed))/i;
  const docs = path.resolve(__dirname, "../../site/src/content/docs");
  // Release history stays as written. The two security pages wait for #1605.
  const SKIPPED = ["project/releases.mdx", "security/authentication.mdx", "security/overview.mdx"];
  const pages = readdirSync(docs, { recursive: true, encoding: "utf-8" }).filter((f) => f.endsWith(".mdx") && !SKIPPED.includes(f));
  it.each(pages)("docs %s says join code", (page) => {
    expect(readFileSync(path.join(docs, page), "utf-8").match(ROOM_CODE)?.[0]).toBeUndefined();
  });
  const api = path.resolve(__dirname, "../../internal/api");
  it("server error strings say join code", () => {
    const sources = readdirSync(api, { recursive: true, encoding: "utf-8" }).filter((f) => f.endsWith(".go") && !f.endsWith("_test.go"));
    const errors = sources.flatMap((f) => readFileSync(path.join(api, f), "utf-8").match(/"error":"[^"]*/g) ?? []);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.filter((e) => ROOM_CODE.test(e))).toEqual([]);
  });

  it("reads a quoted label that wraps across lines", () => {
    expect(quotedIn("shows **Not in catalog —\n   still runs from PLUGIN_DIR**.").filter((label) => QUOTED.test(label))).toHaveLength(1);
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
      'say("Session renamed")',
      "Instance admins add plugins. This instance holds them.",
      "Go to your space {space.name}",
      '"Sessions: none right now"',
      '"Connected to " + name',
      "No seat at the table",
      "<p>The table you were at last, in {org}</p>",
      '<span className="tt-badge">Passcode</span>',
      'label="Repin"',
      "<button>Repin</button>",
    ];
    expect(evasions.map((line) => hits(line, RETIRED).length > 0)).toEqual(evasions.map(() => true));
    const kept = 'api("GET", `/api/sessions/${id}`); s.protected && mixedLocks; <table className="tt-table">; "4 at the table"; "Protected the space with a join code"; <Link>Go to your spaces</Link>; { passcode: code }';
    expect(hits(kept, RETIRED)).toEqual([]);
  });
});
