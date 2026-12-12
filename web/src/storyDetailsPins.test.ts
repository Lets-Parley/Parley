import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(__dirname, rel), "utf-8");

describe("story details pins", () => {
  it("keeps the anchoring rules inside @supports, so a browser without anchor positioning centers the popover", () => {
    const css = read("./tabletop.css");
    const outside = css.replace(/@supports \(top: anchor\(bottom\)\) \{[\s\S]*?\n\}/g, "");
    expect(outside).not.toMatch(/anchor\(bottom\)|position-anchor|anchor-name/);
    expect(css).toMatch(/@supports \(top: anchor\(bottom\)\) \{[\s\S]*?position-anchor: --tt-slip[^}]*margin: 6px 0 0/);
  });

  it("counts <summary> as focusable in the Storybook focus harness", () => {
    expect(read("../.storybook/preview.tsx")).toMatch(/const FOCUSABLE = '[^']*\bsummary\b/);
  });
});
