import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * A weight the app asks for but never imports is a silent failure: the browser
 * synthesizes it by smearing the nearest face, and nothing in the type system,
 * the test suite or the build says a word. That shipped — every `font-bold` in
 * the app was a faux bold over Instrument Sans 600, and the card faces fell
 * back to ui-monospace because mono 400 was never loaded.
 *
 * These are source-level guards because the imports are side-effecting CSS
 * that jsdom does not execute. Crude, and still the cheapest thing that would
 * have caught it — but a plain substring match would also be satisfied by the
 * import sitting inside a comment or a string, so it has to be matched as a
 * real statement at the start of a line.
 */
function imports(specifier: string): boolean {
  // Matched line by line against a fixed pattern rather than by building a
  // regex out of the specifier. Escaping a string into a pattern is its own
  // small bug surface: the first version's replacement collapsed to a no-op,
  // so every character stood for itself and `.` still matched anything. An
  // exact string comparison cannot go wrong that way, and is stricter.
  return main.split("\n").some((line) => {
    const m = line.match(/^\s*import\s+['"]([^'"]+)['"]\s*;?\s*$/);
    return m?.[1] === specifier;
  });
}

const here = path.dirname(new URL(import.meta.url).pathname);
const main = readFileSync(path.join(here, "main.tsx"), "utf-8");

describe("font faces the app actually asks for", () => {
  it("loads Geist, the one family for body and display", () => {
    expect(imports("@fontsource-variable/geist/index.css")).toBe(true);
  });

  it("no longer loads Instrument Sans", () => {
    expect(main).not.toMatch(/instrument-sans/);
  });

  it("loads Geist Mono, the one mono for codes, refs and timers", () => {
    expect(imports("@fontsource-variable/geist-mono/index.css")).toBe(true);
  });

  it("no longer loads JetBrains Mono in the main app", () => {
    expect(main).not.toMatch(/jetbrains-mono/);
  });

  it("is not satisfied by a commented-out or quoted import", () => {
    // The hole a plain substring match would leave: this is the same class of
    // mistake as a test that derives its expectation from the code under test.
    expect(imports("@fontsource-variable/geist/index.css")).toBe(true);
    expect(
      /^\s*\/\/\s*import\s+['"]@fontsource/m.test(main),
    ).toBe(false);
  });
});
