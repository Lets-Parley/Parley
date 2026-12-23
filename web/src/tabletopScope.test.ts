import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Unmigrated pages must render unchanged: every component rule in
// tabletop.css needs a Tabletop ancestor (or self) in each of its selectors.
// The computed-style half of the proof is in Modal.stories.tsx.
describe("tabletop.css component rules", () => {
  it("scope every selector to [data-world=\"tabletop\"]", () => {
    const css = readFileSync(path.resolve(__dirname, "./tabletop.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{}@]+)\{[^{}]*\}/g)]
      .flatMap(([, sel]) => sel.split(/,(?![^(]*\))/))
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith("from") && !s.startsWith("to") && !/^\d+%$/.test(s));
    expect(selectors.length).toBeGreaterThan(20);
    // The scope must be a real ancestor (or the element itself): a mention
    // inside :not(), as in `:not([data-world="tabletop"]) dialog`, would
    // select exactly the unmigrated pages.
    // The scope leads the selector (after an optional theme or reduced-motion
    // root), so it is an ancestor or the element itself. The toast region is
    // the one element that carries the attribute itself.
    const lead = /^(?:(?::root(?::not\(\[data-theme="light"\]\)|\[data-theme="dark"\])|html\.reduce) )?\[data-world="tabletop"\]|^\[data-toast\]\[data-world="tabletop"\]/;
    const unscoped = selectors.filter((s) => !lead.test(s));
    expect(unscoped).toEqual([]);
  });

  it("seats the table on an ellipse only on a screen tall enough to clear the hand dock", () => {
    const css = readFileSync(path.resolve(__dirname, "./tabletop.css"), "utf-8");
    const ellipse = css.slice(0, css.indexOf("cos(var(--seat-a))"));
    expect(ellipse.slice(ellipse.lastIndexOf("@media"))).toMatch(/^@media \(min-width: 1024px\) and \(min-height: 880px\) \{/);
  });

  it("draws no center oval on the felt", () => {
    const css = readFileSync(path.resolve(__dirname, "./tabletop.css"), "utf-8");
    expect(css).not.toMatch(/\[data-testid="table-field"\]::(before|after)/);
  });

  it("never lets a press take a lead's edge: a held Reveal keeps it", () => {
    const css = readFileSync(path.resolve(__dirname, "./tabletop.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
    const pressDrops = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /box-shadow/.test(body))
      .flatMap(([, sel]) => sel.split(/,(?![^(]*\))/).map((s) => s.trim()))
      .filter((s) => s.includes(":active") && !/:not\([^)]*\[data-lead\]/.test(s));
    expect(pressDrops).toEqual([]);
  });

  it("never lets a press take a focus ring: Space held on a focused Cancel keeps it", () => {
    const css = readFileSync(path.resolve(__dirname, "./tabletop.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
    const ringDrops = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /box-shadow/.test(body))
      .flatMap(([, sel]) => sel.split(/,(?![^(]*\))/).map((s) => s.trim()))
      .filter((s) => s.includes(":active") && !s.includes(":focus-visible"));
    expect(ringDrops).toEqual([]);
  });
});

// Rules that share an attribute must not reach each other's elements (#1369).
describe("tabletop.css rule scoping", () => {
  const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const read = (f: string) => readFileSync(path.resolve(__dirname, f), "utf-8");
  const tabletop = strip(read("./tabletop.css"));
  const tokens = strip(read("./tokens.css"));
  // Selectors of the rules whose body matches.
  const selectorsOf = (css: string, body: (b: string) => boolean) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , b]) => body(b)).map(([, s]) => s.trim());
  const one = (css: string, body: (b: string) => boolean) => {
    const hits = selectorsOf(css, body);
    expect(hits).toHaveLength(1);
    return hits[0];
  };
  const ring = selectorsOf(tabletop, (b) => b.trim() === "padding: 0;").filter((s) => s.includes("[data-felt]")).join(" | ");

  it("E01/S14: the ring's padding reset reaches only the felt holding the room table", () => {
    expect(ring).toBe('[data-world="tabletop"] [data-felt]:has([data-testid="table-field"]):not(:has([data-ring="compact"]))');
  });
  it("A28: the estimate-menu deck rule does not reach the settings deck rows", () => {
    expect(one(tabletop, (b) => b.includes("padding: 6px 8px 8px"))).toBe('[data-world="tabletop"] [data-slip-menu] [data-deck]');
  });
  it("A28: on a phone the settings deck rows share the card's inline padding", () => {
    expect(one(tabletop, (b) => b.trim() === "padding-inline: var(--tt-s4);")).toContain('[data-world="tabletop"] li[data-deck]');
  });
  it("L17: the global reduced-motion cancel leaves the Tabletop clamp in charge", () => {
    expect(one(tokens, (b) => b.includes("animation: none !important"))).toContain(':not([data-world="tabletop"] *)');
  });
  it("L17: the clamp drops delays, so a delayed `both` animation does not hold its first frame", () => {
    const clamps = selectorsOf(tabletop, (b) => b.includes("animation-duration: 1ms !important"));
    expect(clamps).toHaveLength(2);
    for (const b of [...tabletop.matchAll(/\{([^{}]*animation-duration: 1ms !important[^{}]*)\}/g)].map((m) => m[1])) {
      expect(b).toContain("animation-delay: 0s !important");
      expect(b).toContain("transition-delay: 0s !important");
    }
  });
  it("L20: library-variant specimens keep their own height", () => {
    expect(read("./components/LibraryVariants.stories.tsx")).toContain('alignContent: "start"');
  });
});
