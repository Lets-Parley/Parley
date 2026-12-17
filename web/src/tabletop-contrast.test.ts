// WCAG contrast for Tabletop token pairs, read from tabletop.css. axe checks
// text it can see but has no non-text (1.4.11) rule and misses text over a
// background-image (the felt), so the pairs the #1140 audit lists are pinned
// here: 4.5:1 for text, 3:1 for boundaries, state rings and focus rings.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "tabletop.css"), "utf8");

const block = (head: string) => {
  const start = css.indexOf(`\n${head} {\n`);
  if (start < 0) throw new Error(`no block ${head}`);
  const body = css.slice(start, css.indexOf("\n}", start));
  const out: Record<string, string> = {};
  for (const [, name, raw] of body.matchAll(/--tt-([\w-]+):\s*([^;]+);/g)) {
    const v = raw.replace(/\/\*.*?\*\//g, "").trim();
    if (/^#[0-9A-Fa-f]{6}$/.test(v) || /^rgba?\(/.test(v)) out[name] = v;
    // Any other color literal would be skipped silently; refuse it instead.
    else if (/^(#|hsla?\(|hwb\(|lab\(|lch\(|oklab\(|oklch\(|color\()/i.test(v)) throw new Error(`--tt-${name}: unparsed color ${v}`);
  }
  return out;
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

const rgb = (c: string) => {
  if (c.startsWith("#")) return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const n = c.match(/[\d.]+/g)!.map(Number);
  if (n.length > 3 && n[3] < 1) throw new Error(`translucent ${c} has no fixed contrast`);
  return n.slice(0, 3);
};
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
  ["signal-on", "signal", TEXT, ".tt-btn-signal"],
  ["action-ink", "action", TEXT, "facilitator D puck"],
  ["felt-ink", "felt", TEXT, "seat names, plain button on felt"],
  ["ink", "sunken", UI, "selected day fill vs unselected"],
  ["felt-ink", "felt-hi", TEXT, "felt light pool"],
  ["felt-ink-soft", "felt", TEXT, "seat state text"],
  ["felt-ink-soft", "felt-hi", TEXT, "seat state on the pool"],
  ["card-ink", "card-face", TEXT, "playing card value"],
  ["ground", "ink", TEXT, "toast and tooltip"],
  ["felt-ink-soft", "card-back", UI, "face-down card frame"],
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
  ["card-face", "felt", UI, "card edge on felt"],
  ["go", "surface", UI, "checked switch track"],
  ["go", "raised", UI, "checked switch track"],
  ["go-ink", "go", UI, "checked switch thumb"],
];

// The pair above only holds if the rule draws with those tokens.
it("checked switch track is --tt-go", () => {
  expect(decl('[data-world="tabletop"] .tt-switch:checked', "background")).toBe("var(--tt-go)");
  expect(decl('[data-world="tabletop"] .tt-switch:checked::after', "background")).toBe("var(--tt-go-ink)");
});

// Menu rows are buttons, so their switch is the same .tt-switch read from
// aria-checked. Felt on raised was 1.66:1 in dark; go on raised is pinned above.
it("a menu row's switch is the same .tt-switch, go when on", () => {
  expect(css).not.toMatch(/\[data-switch\]/);
  expect(decl('[data-world="tabletop"] [aria-checked="true"] > .tt-switch', "background")).toBe("var(--tt-go)");
  expect(decl('[data-world="tabletop"] [aria-checked="true"] > .tt-switch::after', "background")).toBe("var(--tt-go-ink)");
});

// "You" and "now" are different marks: the 7px dot is yours alone; the
// speaker and your turn get the ring and the baton, never a dot.
it("only your seat wears the marigold dot", () => {
  expect(decl('[data-world="tabletop"] [data-seat-dot]', "background")).toBe("var(--tt-signal)");
  for (const now of ['[data-st="speaking"] [data-seat-state]::before', ".tt-su-yours::before", '.tt-p-seat[data-now] [data-seat-state]::before'])
    expect(css).not.toContain(now);
});

describe.each(Object.entries(themes))("%s theme", (_, t) => {
  const hex = (name: string) => {
    const v = t[name];
    if (!v) throw new Error(`no --tt-${name}`);
    return rgb(v);
  };

  it.each(pairs)("--tt-%s on --tt-%s >= %s (%s)", (fg, bg, min) => {
    expect(ratio(hex(fg), hex(bg))).toBeGreaterThanOrEqual(min);
  });

  // Marigold is me/now (#1135): a face-down card is anyone's, so its frame
  // and diamond are neutral, the diamond at 0.9 opacity on the card back.
  // Your seat's empty outline while your card is in the air sits on the felt.
  it("throwing seat outline on the felt >= 3", () => {
    const tok = tokenIn(decl('[data-world="tabletop"] [data-seat-slot][data-throwing]::before', "border"));
    for (const ground of ["felt", "felt-hi"]) expect(ratio(hex(tok), hex(ground))).toBeGreaterThanOrEqual(UI);
  });

  it("diamond mark on the card back >= 3", () => {
    expect(css).toContain("background: var(--tt-felt-ink-soft); opacity: 0.9;");
    expect(ratio(over(hex("felt-ink-soft"), 0.9, hex("card-back")), hex("card-back"))).toBeGreaterThanOrEqual(UI);
  });

  it("face-down cards, the D puck and the resting baton are not marigold", () => {
    for (const sel of ['[data-world="tabletop"] [data-pcard]', '[data-world="tabletop"] .tt-seat-back,\n[data-world="tabletop"] [data-flyer="back"]'])
      expect(decl(sel, "box-shadow")).toContain("inset 0 0 0 2px var(--tt-felt-ink-soft)");
    expect(decl('[data-world="tabletop"] [data-facilitator-dot]', "background")).toBe("var(--tt-action)");
    expect(decl('[data-world="tabletop"] [data-facilitator-dot]', "color")).toBe("var(--tt-action-ink)");
    expect(decl('[data-world="tabletop"] .tt-su-baton-rest', "background")).toBe("var(--tt-felt-ink)");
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
  [":is([data-rail] [data-logo], [data-home-logo]):focus-visible", "inset 0 0 0 2px color-mix(in oklab, var(--tt-card-face) 28%, transparent), var(--tt-focus-ring)"],
  ['.tt-su-q[aria-pressed="true"]:focus-visible', "inset 0 0 0 2px var(--tt-ink), var(--tt-focus-ring)"],
  ['[data-nav-row][aria-current="true"]:focus-visible', "inset 0 0 0 1px var(--tt-line-strong), var(--tt-focus-ring)"],
])("%s keeps its state layer", (sel, shadow) => {
  expect(decl(sel, "box-shadow")).toBe(shadow);
});

it("parses rgb() tokens and refuses other color formats", () => {
  expect(light.scrim).toBe("rgb(10 12 16 / 0.45)");
  expect(rgb("rgb(20, 23, 31)")).toEqual([20, 23, 31]);
});

// Pressed button-group segments carry a 3:1 ink edge, kept under the focus ring.
it("pressed button-group segment keeps an ink edge, focused or not", () => {
  expect(decl('[data-btn-group] > .tt-btn[aria-pressed="true"]', "box-shadow")).toBe("inset 0 0 0 2px var(--tt-ink)");
  expect(decl('[data-btn-group] > .tt-btn[aria-pressed="true"]:focus-visible', "box-shadow")).toBe("inset 0 0 0 2px var(--tt-ink), var(--tt-focus-ring)");
});

// Selected days wear the pressed ring every pressed toggle wears, never an ink fill (A9, #1376).
it("selected day toggle wears the pressed ring", () => {
  expect(decl('[data-days] button[aria-pressed="true"]', "background")).toBe("var(--tt-surface)");
  expect(decl('[data-days] button[aria-pressed="true"]', "box-shadow")).toBe("inset 0 0 0 2px var(--tt-ink)");
  // Unpressed is an outline on no fill, so a sunken slab cannot read as "on" in dark.
  expect(decl("[data-days] button", "background")).toBe("transparent");
  expect(decl("[data-days] button", "box-shadow")).toBe("inset 0 0 0 1px var(--tt-line-strong)");
});

// A turn-bar button keeps focus while aria-disabled or held; the ring must win.
it("aria-disabled and pressed buttons keep the focus ring, after the rules that clear it", () => {
  const sel = '.tt-btn:is([aria-disabled="true"], [data-pressed]):focus-visible';
  expect(decl(sel, "box-shadow")).toBe("var(--tt-focus-ring)");
  const at = css.indexOf(`${sel} {`);
  expect(at).toBeGreaterThan(css.indexOf('.tt-btn:is(:disabled, [aria-disabled="true"]) {'));
  expect(at).toBeGreaterThan(css.indexOf(".tt-btn[data-pressed] {"));
});

// Marigold is me/now only. The logo, the kind icons, the Join pills, Claim, the
// offline dot and the daybreak sun are none of those (#1156, #1183).
const srcDir = path.dirname(new URL(import.meta.url).pathname);
const srcFile = (f: string) => readFileSync(path.join(srcDir, f), "utf8");
it("every copy of the logo is cream cards on the card-back navy", () => {
  const repo = path.join(srcDir, "../..");
  const marks = [
    "web/src/assets/logo.svg", "web/public/favicon.svg", "web/public/favicon-16.svg",
    "site/src/assets/logo.svg", "site/public/favicon.svg", "docs/logo.svg",
    "deploy/google-meet/listing/card-banner.svg",
  ].map((f) => readFileSync(path.join(repo, f), "utf8"));
  marks.push(readFileSync(path.join(repo, "internal/api/embed.go"), "utf8").match(/<div class="logo">.*<\/div>/)![0]);
  for (const svg of marks) {
    expect(new Set(svg.match(/#[0-9A-F]{6}/gi))).toEqual(new Set(["#1B2440", "#FFFDF8"]));
  }
  for (const sel of ["[data-rail] [data-logo]", '[data-world="tabletop"] [data-home-logo]']) {
    expect(decl(sel, "background")).toBe("var(--tt-card-back)");
    expect(decl(sel, "box-shadow")).not.toContain("--tt-signal");
  }
});
it("a card in flight wears the same diamond as the seat's face-down card", () => {
  const diamond = /h-3 w-3 rotate-45 border-2 [^"]+/;
  const flying = srcFile("lib/cardThrow.ts").match(diamond)?.[0];
  expect(flying).toContain("--tt-felt-ink-soft");
  expect(srcFile("components/Table.tsx").match(diamond)?.[0]).toBe(flying);
});
it("the page behind every root, and the browser chrome, is the Tabletop ground", () => {
  const tokens = srcFile("tokens.css");
  expect(tokens).toMatch(/\nbody \{\s*background: #F3F4F6;/);
  expect(tokens.match(/body \{ background: #101216; \}/g)).toHaveLength(2);
  const html = srcFile("../index.html");
  expect([...html.matchAll(/name="theme-color".*content="(#\w+)"/g)].map((m) => m[1])).toEqual(["#F3F4F6", "#101216"]);
});
it.each(["components/FacilitatorControls.tsx", "pages/OrgDirectory.tsx", "pages/SpacePage.tsx"])("%s draws no marigold", (f) => {
  // The join gate's Take a seat is the one exception: the signal is for taking your seat.
  expect(srcFile(f).replace(/\nfunction Gate\([\s\S]*?\n}\n/, "\n")).not.toMatch(/tt-signal|tt-btn-signal/);
});
it("the join gate's Take a seat is the signal, like every other door", () => {
  expect(srcFile("pages/SpacePage.tsx")).toContain('className="tt-btn tt-btn-signal touch-hit mt-5"');
});
it("Landing's room Join is ink, not marigold: several can show at once", () => {
  expect(srcFile("pages/Landing.tsx")).not.toContain('"text-(color:--tt-signal-text)"');
});
it("the daybreak sun is not marigold", () => {
  const su = srcFile("pages/StandupRoom.tsx");
  expect(su.slice(su.indexOf("function DaybreakArt"))).not.toContain("--tt-signal");
});

// The rail is sticky and one viewport tall, so the frame paints the rail's column
// itself: a page taller than the viewport keeps the rail to the bottom (#1156).
it("the home frame paints the rail column the full height of the page", () => {
  expect(decl('[data-world="tabletop"][data-home]', "background")).toBe(
    "linear-gradient(to right, var(--tt-surface) calc(var(--tt-rail-w) - 1px), var(--tt-line) 0 var(--tt-rail-w), var(--tt-ground) 0)",
  );
});

// The seat avatar sits on the felt, so its focus ring is the felt ring.
it("seat avatar button keeps the felt focus ring", () => {
  expect(decl('[data-world="tabletop"] button[data-seat-av]:focus-visible', "box-shadow")).toBe("var(--tt-focus-ring-felt)");
});

// A pinned selector is only worth something if the markup still uses its hooks.
it.each([
  "data-btn-group", "data-days", "tt-su-q", "data-nav-row", "data-logo", "data-home-logo",
  "data-crumb-sep", "data-pcard", "tt-p-col", "hand-card", "data-felt", "data-seat-av", "data-pressed",
])("markup still uses %s", (hook) => {
  const src = path.dirname(new URL(import.meta.url).pathname);
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx") && !/\.(test|stories)\.tsx$/.test(f));
  expect(files.some((f) => readFileSync(path.join(src, f), "utf8").includes(hook))).toBe(true);
});
