// WCAG contrast for Tabletop token pairs, read from tabletop.css. axe checks
// text it can see but has no non-text (1.4.11) rule and misses text over a
// background-image (the felt), so the pairs the #1140 audit lists are pinned
// here: 4.5:1 for text, 3:1 for boundaries, state rings and focus rings.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "tabletop.css"), "utf8");

const block = (head: string) => {
  const start = css.indexOf(`\n${head} {\n`);
  if (start < 0) throw new Error(`no block ${head}`);
  const body = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries([...body.matchAll(/--tt-([\w-]+):\s*(#[0-9A-Fa-f]{6})\b/g)].map((m) => [m[1], m[2]]));
};
const light = block('[data-world="tabletop"]');
const dark = block(':root[data-theme="dark"] [data-world="tabletop"]');
const themes = { light, dark: { ...light, ...dark } };

// The OS-dark block (no data-theme) must carry the same palette as the toggle.
it("prefers-color-scheme dark matches the data-theme dark palette", () => {
  expect(block('  :root:not([data-theme="light"]) [data-world="tabletop"]')).toEqual(dark);
});

// The declaration value of `prop` in the rule whose selector ends with `selector`.
const decl = (selector: string, prop: string) => {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`no rule ${selector}`);
  const rule = css.slice(at, css.indexOf("}", at));
  const m = rule.match(new RegExp(`(?:^|[;{\\s])${prop}:\\s*([^;}]+)`));
  if (!m) throw new Error(`no ${prop} in ${selector}`);
  return m[1].trim();
};
const tokenIn = (value: string) => {
  const m = value.match(/var\(--tt-([\w-]+)\)/);
  if (!m) throw new Error(`no token in ${value}`);
  return m[1];
};

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const over = (fg: number[], alpha: number, bg: number[]) => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));

it("reads the WCAG formula right", () => {
  // Hand-computed: black on white is 21:1, #767676 on white is 4.54:1.
  expect(ratio(rgb("#000000"), rgb("#FFFFFF"))).toBeCloseTo(21, 2);
  expect(ratio(rgb("#767676"), rgb("#FFFFFF"))).toBeCloseTo(4.54, 2);
});

const TEXT = 4.5;
const UI = 3;
const grounds = ["ground", "surface", "raised", "sunken"];
// [foreground token, background token, minimum, where]
const pairs: [string, string, number, string][] = [
  ...grounds.flatMap((g): [string, string, number, string][] => [
    ["ink", g, TEXT, "body text"],
    ["ink-soft", g, TEXT, "secondary text"],
    ["ink-mute", g, TEXT, "mute text, crumb separator"],
    ["link", g, TEXT, "links"],
    ["stop", g, TEXT, "danger text"],
    ["signal-text", g, TEXT, "marigold as text"],
    ["go", g, UI, "live dot, presence"],
    ["line-strong", g, UI, "input border, switch off"],
    ["focus", g, UI, "focus ring"],
  ]),
  ["dim-ink", "dim-bg", TEXT, "offline avatar initials"],
  ["stop", "stop-wash", TEXT, "danger text on wash"],
  ["signal-text", "signal-wash", TEXT, "marigold text on wash"],
  ["ink", "signal-wash", TEXT, "text on signal wash"],
  ["action-ink", "action", TEXT, ".tt-btn-piece"],
  ["go-ink", "go", TEXT, ".tt-btn-go"],
  ["stop-solid-ink", "stop-solid", TEXT, ".tt-btn-danger"],
  ["signal-on", "signal", TEXT, "facilitator puck"],
  ["felt-ink", "felt", TEXT, "seat names, plain button on felt"],
  ["felt-ink", "felt-hi", TEXT, "felt light pool"],
  ["felt-ink-soft", "felt", TEXT, "seat state text"],
  ["felt-ink-soft", "felt-hi", TEXT, "seat state on the pool"],
  ["card-ink", "card-face", TEXT, "playing card value"],
  ["ground", "ink", TEXT, "toast and tooltip"],
  ["signal", "card-back", UI, "diamond mark, card back frame"],
  ["signal", "felt", UI, "my seat ring"],
  ["signal", "felt-deep", UI, "my seat ring on the rail"],
  ["card-ink", "signal", UI, "pressed hand card edge vs marigold band"],
  ["card-ink", "card-face", UI, "pressed hand card edge vs card face"],
  ["focus-halo", "focus", UI, "focus ring halo"],
  ["focus-halo", "action", UI, "focus ring halo on a piece button"],
  ["focus-felt", "felt-deep", UI, "felt focus ring vs halo"],
  ["focus-felt", "felt", UI, "felt focus ring"],
  ["focus-felt", "felt-hi", UI, "felt focus ring on the pool"],
  ["action", "ground", UI, "piece button edge"],
  ["action", "surface", UI, "piece button edge"],
  ["stop-solid", "surface", UI, "danger button edge"],
  ["go", "surface", UI, "go button edge"],
  ["ink-mute", "surface", UI, "away presence ring"],
  ["card-face", "felt", UI, "card edge on felt"],
];

describe.each(Object.entries(themes))("%s theme", (_, t) => {
  const hex = (name: string) => {
    const v = t[name];
    if (!v) throw new Error(`no --tt-${name}`);
    return rgb(v);
  };

  it.each(pairs)("--tt-%s on --tt-%s >= %s (%s)", (fg, bg, min) => {
    expect(ratio(hex(fg), hex(bg))).toBeGreaterThanOrEqual(min);
  });

  // The diamond is marigold at 0.9 opacity on the card back.
  it("diamond mark on the card back >= 3", () => {
    expect(css).toContain("background: var(--tt-signal); opacity: 0.9;");
    expect(ratio(over(hex("signal"), 0.9, hex("card-back")), hex("card-back"))).toBeGreaterThanOrEqual(UI);
  });

  // The rules the audit fixed, read from the stylesheet so a revert fails here.
  it("plain button on the felt uses a text token that holds 4.5 on the felt", () => {
    const fg = tokenIn(decl('[data-felt] .tt-btn:not([class*="tt-btn-"], :disabled, [aria-disabled="true"])', "color"));
    expect(ratio(hex(fg), hex("felt"))).toBeGreaterThanOrEqual(TEXT);
  });

  it("crumb separator holds 4.5 on the top bar", () => {
    const fg = tokenIn(decl("[data-crumbs] [data-crumb-sep]", "color"));
    for (const bg of ["ground", "surface"]) expect(ratio(hex(fg), hex(bg))).toBeGreaterThanOrEqual(TEXT);
  });

  it("pressed hand card draws a card-ink edge inside the marigold band", () => {
    const shadow = decl('[data-hand-fan] .hand-card[aria-pressed="true"]', "box-shadow");
    expect(shadow).toContain("inset 0 0 0 3px var(--tt-signal), inset 0 0 0 5px var(--tt-card-ink)");
  });

  it("empty card slot ring holds 3 on the felt and its light pool", () => {
    const m = decl('[data-pcard="slot"]', "box-shadow").match(/rgb\(255 255 255 \/ ([\d.]+)\)/);
    expect(m).not.toBeNull();
    const alpha = Number(m![1]);
    for (const bg of ["felt", "felt-hi"]) expect(ratio(over([255, 255, 255], alpha, hex(bg)), hex(bg))).toBeGreaterThanOrEqual(UI);
  });
});

// Theme-free stylesheet pins.
const EDGE = "inset 0 0 0 3px var(--tt-signal), inset 0 0 0 5px var(--tt-card-ink)";
it.each([
  "[data-present] .tt-p-col[data-mine] [data-pcard]",
  "[data-present] .tt-p-col[data-win][data-mine] [data-pcard]",
])("present view %s keeps the card-ink edge inside marigold", (sel) => {
  expect(decl(sel, "box-shadow")).toContain(EDGE);
});

// A restated focus ring keeps the control's state layer under it.
it.each([
  [":is([data-rail] [data-logo], [data-home-logo]):focus-visible", "inset 0 0 0 2px var(--tt-signal), var(--tt-focus-ring)"],
  ['.tt-su-q[aria-pressed="true"], [data-profile-seg] [aria-pressed="true"]):focus-visible', "inset 0 0 0 2px var(--tt-ink), var(--tt-focus-ring)"],
  ['[data-nav-row][aria-current="true"]:focus-visible', "inset 0 0 0 1px var(--tt-line-strong), var(--tt-focus-ring)"],
])("%s keeps its state layer", (sel, shadow) => {
  expect(decl(sel, "box-shadow")).toBe(shadow);
});
