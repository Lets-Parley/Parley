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

  it("never lets a press take a lead's edge: a held Reveal keeps it (#1327)", () => {
    const css = readFileSync(path.resolve(__dirname, "./tabletop.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
    const pressDrops = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /box-shadow/.test(body))
      .flatMap(([, sel]) => sel.split(/,(?![^(]*\))/).map((s) => s.trim()))
      .filter((s) => s.includes(":active") && !/:not\([^)]*\[data-lead\]/.test(s));
    expect(pressDrops).toEqual([]);
  });

  it("never lets a press take a focus ring: Space held on a focused Cancel keeps it (#1310)", () => {
    const css = readFileSync(path.resolve(__dirname, "./tabletop.css"), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
    const ringDrops = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /box-shadow/.test(body))
      .flatMap(([, sel]) => sel.split(/,(?![^(]*\))/).map((s) => s.trim()))
      .filter((s) => s.includes(":active") && !s.includes(":focus-visible"));
    expect(ringDrops).toEqual([]);
  });
});
