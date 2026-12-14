// Selector scoping between rules that share an attribute (#1369). Each case
// names the rule that leaked and the element it must no longer reach.
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const dir = path.dirname(new URL(import.meta.url).pathname);
const read = (f: string) => readFileSync(path.join(dir, f), "utf8");
const tabletop = read("tabletop.css");
const tokens = read("tokens.css");

// The selector of the single rule in `css` that sets `decl`.
const selectorOf = (css: string, decl: string, body = (b: string) => b.includes(decl)) => {
  const hits = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , b]) => body(b));
  expect(hits, decl).toHaveLength(1);
  return hits[0][1].trim();
};

const ringPadding = selectorOf(tabletop, "ring padding", (b) => b.trim() === "padding: 0;");

it("E01: the ring's padding reset skips the Live now card", () => {
  expect(ringPadding).toContain(":not([data-live-room])");
});

it("S14: the ring's padding reset skips the standup recap strip", () => {
  expect(ringPadding).toContain(":not(.tt-su-recap)");
});

it("A28: the estimate-menu deck rule does not reach the settings deck rows", () => {
  expect(selectorOf(tabletop, "padding: 6px 8px 8px")).toBe('[data-world="tabletop"] [data-slip-menu] [data-deck]');
});

it("L17: the global reduced-motion cancel leaves the Tabletop clamp in charge", () => {
  expect(selectorOf(tokens, "animation: none !important")).toContain(':not([data-world="tabletop"] *)');
});

it("L20: library-variant specimens keep their own height", () => {
  expect(read("components/LibraryVariants.stories.tsx")).toContain('alignContent: "start"');
});
