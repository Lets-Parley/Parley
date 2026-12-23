import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PUBLIC_COLORS } from "./lib/theme";

// jsdom does not compute CSS custom properties, so this test reads the
// stylesheet source directly and asserts on its text instead of on
// rendered styles.
const cssPath = path.resolve(__dirname, "./tokens.css");
const css = readFileSync(cssPath, "utf-8");

/** Extract the body of a top-level block by its opening selector line. */
function extractBlock(source: string, selector: string): string {
  const start = source.indexOf(selector);
  if (start === -1) {
    throw new Error(`selector not found: ${selector}`);
  }
  const openBrace = source.indexOf("{", start);
  let depth = 0;
  let i = openBrace;
  for (; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) break;
    }
  }
  return source.slice(openBrace + 1, i);
}

function declaredColorTokens(blockText: string): string[] {
  const matches = blockText.matchAll(/(--color-[a-z-]+)\s*:/g);
  return [...matches].map((m) => m[1]);
}

const rootBlock = extractBlock(css, ":root {");
const darkMediaOuter = extractBlock(css, "@media (prefers-color-scheme: dark)");
const darkMediaBlock = extractBlock(darkMediaOuter, ':root:not([data-theme="light"])');
const darkAttrBlock = extractBlock(css, ':root[data-theme="dark"]');

const rootTokens = declaredColorTokens(rootBlock);

describe("tokens.css dark-mode coverage", () => {
  it("declares at least one --color-* token on :root", () => {
    expect(rootTokens.length).toBeGreaterThan(0);
  });

  it.each(rootTokens)(
    "%s declared on :root is also declared in the prefers-color-scheme dark block",
    (token) => {
      const count = declaredColorTokens(darkMediaBlock).filter((t) => t === token).length;
      expect(count).toBe(1);
    },
  );

  it.each(rootTokens)(
    "%s declared on :root is also declared in the :root[data-theme=\"dark\"] block",
    (token) => {
      const count = declaredColorTokens(darkAttrBlock).filter((t) => t === token).length;
      expect(count).toBe(1);
    },
  );

  it("has no duplicate --color-* declarations within the prefers-color-scheme dark block", () => {
    const tokens = declaredColorTokens(darkMediaBlock);
    const duplicates = tokens.filter((t, i) => tokens.indexOf(t) !== i);
    expect(duplicates).toEqual([]);
  });

  it("has no duplicate --color-* declarations within the :root[data-theme=\"dark\"] block", () => {
    const tokens = declaredColorTokens(darkAttrBlock);
    const duplicates = tokens.filter((t, i) => tokens.indexOf(t) !== i);
    expect(duplicates).toEqual([]);
  });
});

/*
 * Tailwind v4 stopped giving buttons the browser's cursor:pointer, and the app
 * shipped a screenful of controls that looked inert. The fix is a single base
 * rule, so the regression guard is a single assertion on it: jsdom computes no
 * cascade, and one true `cursor: pointer` in the source is the whole contract.
 */
describe("base cursor", () => {
  const base = extractBlock(css, "@layer base");

  it("gives enabled buttons a pointer", () => {
    expect(base).toContain("button:not(:disabled)");
    expect(base).toMatch(/cursor:\s*pointer/);
  });

  it("leaves disabled buttons alone", () => {
    // A bare `button {}` would hand a pointer to a control that does nothing.
    expect(base).not.toMatch(/(^|,|\s)button\s*[,{]/);
  });
});

/**
 * Text sizes under the 12px floor in one source file. Reads literal px and rem
 * (any case) in Tailwind `text-[…]`/`text-[length:…]`, CSS `font-size` and the
 * `font` shorthand, inline and SVG `fontSize` (unitless means px), quoted sizes
 * in a computed `fontSize`, and the x-small/xx-small/smaller keywords. It does
 * not evaluate em, clamp(), calc(), custom properties or zoom; the rendered
 * stories hold those.
 */
function floorViolations(src: string): string[] {
  const bad: string[] = [];
  const toPx = (n: string, unit = "px") => Number(n) * (unit.toLowerCase() === "rem" ? 16 : 1);
  const sized =
    /(?:text-\[(?:length:)?|font-size:\s*|\bfont:\s*["'`]?(?:(?:italic|oblique|normal|bold|bolder|lighter|small-caps|\d{3})\s+)*)(\d*\.?\d+)(px|rem)\b/gi;
  for (const m of src.matchAll(sized)) if (toPx(m[1], m[2]) < 12) bad.push(m[0]);
  for (const m of src.matchAll(/fontSize\s*[:=]\s*\{?\s*["'`]?(\d*\.?\d+)(px|rem)?["'`]?\s*[,}\s>/]/gi))
    if (toPx(m[1], m[2]) < 12) bad.push(m[0]);
  // A computed fontSize ("a ? '.6rem' : '1rem'") hides its sizes in quotes.
  for (const line of src.split("\n").filter((l) => /fontSize/i.test(l)))
    for (const m of line.matchAll(/["'](\d*\.?\d+)(px|rem)["']/gi)) if (toPx(m[1], m[2]) < 12) bad.push(m[0]);
  for (const m of src.matchAll(/(?:font-size|\bfont|fontSize)\s*[:=][^;\n]*\b(xx-small|x-small|smaller)\b/gi)) bad.push(m[0]);
  return [...new Set(bad)];
}

describe("type floor", () => {
  it.each([
    "font-size: 11px;",
    "font-size: 9PX;",
    "font-size:.6rem;",
    "font: 600 10px/1 x;",
    "font: italic 600 10px/1 x;",
    "font-size: x-small;",
    "style={{ fontSize: 11.5 }}",
    "style={{ fontSize: 11 }}",
    'style={{ fontSize: "11px" }}',
    'style={{ font: "italic 600 10px var(--f)" }}',
    'className="text-[10px]"',
    'className="text-[length:10px]"',
    'className="text-[0.6rem]"',
    '<text fontSize="9">',
    "<text fontSize={9}>",
    'fontSize: v.length > 5 ? ".6rem" : "1rem",',
  ])("catches %s", (src) => {
    expect(floorViolations(src)).not.toEqual([]);
  });

  it.each(["font-size: 12px;", "font: 600 var(--tt-t-micro) var(--f);", 'className="text-xs"', "fontSize: Math.max(12, n)", "<text fontSize={12}>"])(
    "passes %s",
    (src) => {
      expect(floorViolations(src)).toEqual([]);
    },
  );

  it("has no literal size under 12px in web/src", () => {
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) walk(p);
        else if (/\.(tsx?|css)$/.test(f.name) && !/\.test\./.test(f.name))
          for (const v of floorViolations(readFileSync(p, "utf8"))) bad.push(`${path.relative(__dirname, p)}: ${v}`);
      }
    };
    walk(__dirname);
    expect(bad).toEqual([]);
  });
});

/** Every source file under web/src that ships (no tests, no stories). */
function shippedSources(dir: string, ext = /\.(tsx|css)$/, out: string[] = []): string[] {
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) shippedSources(p, ext, out);
    else if (ext.test(f.name) && !/\.(test|stories)\./.test(f.name)) out.push(p);
  }
  return out;
}

// DESIGN.md: round is for people. Badges take 6px, controls 8px.
describe("shape rules", () => {
  const tt = readFileSync(path.resolve(__dirname, "./tabletop.css"), "utf-8");
  /** The declarations of every rule whose selector matches. */
  const rulesFor = (sel: RegExp) =>
    [...tt.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => sel.test(m[1])).map((m) => `${m[1].trim()} => ${m[2]}`);

  it("defines a 6px badge radius", () => {
    expect(tt).toMatch(/--tt-r-badge:\s*6px;/);
  });

  it("gives every badge the badge radius", () => {
    // Any selector naming a badge (.tt-badge-go, .tt-badge:is(…), [data-x-badge]).
    // Present mode scales every length in em, so its badge is left out.
    const rules = rulesFor(/badge/).filter((r) => !/data-present/.test(r.split(" => ")[0]) && /border-radius/.test(r));
    expect(rules.length).toBeGreaterThanOrEqual(4);
    expect(rules.filter((r) => !/border-radius:\s*var\(--tt-r-badge\)/.test(r))).toEqual([]);
    const chip = readFileSync(path.resolve(__dirname, "./components/KindChip.tsx"), "utf-8");
    // The unregistered-kind chip; the round token below it stays round.
    expect(chip).toMatch(/title=\{name\}\s*className="[^"]*rounded-\(--tt-r-badge\)/);
  });

  it("draws Thank on the member card as a shared button", () => {
    const card = readFileSync(path.resolve(__dirname, "./components/MemberCard.tsx"), "utf-8");
    expect(card).toMatch(/className="tt-btn tt-btn-quiet touch-hit"[^\n]*>\s*Thank \{name\}/);
  });

  it.each([".tt-btn", "[data-arrow]", ".tt-su-upnext"])("%s is a control, not a pill or a circle", (sel) => {
    // Every rule naming it, states and pseudo-classes included.
    const rules = rulesFor(new RegExp(sel.replace(/[\\[\].]/g, "\\$&"))).filter((r) => /border-radius/.test(r));
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) expect(r).toMatch(/border-radius:\s*var\(--tt-r-control\)/);
  });
});

// DESIGN.md No Eyebrow rule: no uppercase tracked labels.
/** Uppercase labels in one source file: tracked class lists in either order, inline textTransform, CSS rules. */
function eyebrows(src: string): string[] {
  const bad: string[] = [];
  for (const m of src.matchAll(/className=(?:"[^"]*"|\{[^>]*?\})/g))
    if (/\buppercase\b/.test(m[0]) && /\btracking-/.test(m[0])) bad.push(m[0].slice(0, 80));
  for (const m of src.matchAll(/textTransform:\s*["'`]uppercase/g)) bad.push(m[0]);
  // CSS: only a ::first-letter (sentence case for alerts) may uppercase.
  for (const m of src.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{[^{}]*text-transform:\s*uppercase[^{}]*\}/g))
    if (m[1].split(",").some((sel) => !/::first-letter\s*$/.test(sel.trim()))) bad.push(m[1].trim());
  return bad;
}

describe("no eyebrows", () => {
  it.each([
    '<p className="uppercase tracking-wide">',
    '<p className="tracking-[0.08em] uppercase">',
    '<p className={cx("uppercase", "tracking-wide")}>',
    '<p style={{ textTransform: "uppercase", letterSpacing: 1 }}>',
    ".label { text-transform: uppercase; letter-spacing: .08em; }",
  ])("catches %s", (src) => {
    expect(eyebrows(src)).not.toEqual([]);
  });

  it.each(['<input className="font-mono uppercase">', "[role=alert]::first-letter { text-transform: uppercase; }"])("passes %s", (src) => {
    expect(eyebrows(src)).toEqual([]);
  });

  it("has no uppercase labels in shipped code", () => {
    const bad = shippedSources(__dirname).flatMap((p) => eyebrows(readFileSync(p, "utf8")).map((e) => `${path.relative(__dirname, p)}: ${e}`));
    expect(bad).toEqual([]);
  });
});

// US English: lists and dates format as en-US, never hand-joined prose.
describe("en-US formatting", () => {
  it("has no en-GB locale and no hand-joined \"a, b and c\" lists", () => {
    const bad = shippedSources(__dirname, /\.tsx?$/).filter((p) => p !== path.join(__dirname, "lib/displayName.ts")).flatMap((p) => {
      const src = readFileSync(p, "utf8");
      // Lists go through listNames (lib/displayName.ts), the one Intl.ListFormat("en-US").
      return [/["']en-GB["']/, /Intl\.ListFormat/, /join\(", "\)\} and /, /\}, \$\{[^}]*\} and /]
        .filter((re) => re.test(src))
        .map((re) => `${path.relative(__dirname, p)}: ${re}`);
    });
    expect(bad).toEqual([]);
  });
});

describe("responsive tokens", () => {
  it("limits hand-card lift to fine pointers", () => {
    expect(css).toMatch(/@media \(hover: hover\) and \(pointer: fine\)/);
    expect(css).toMatch(/\.hand-card:hover:not\(:disabled\)/);
  });

  it("gives a checkbox and its label a 24px target", () => {
    const base = extractBlock(css, "@layer base");
    expect(base).toMatch(/label:has\(> input\[type="checkbox"\]\)[^{]*\{[^}]*min-height:\s*1\.5rem/);
  });

  it("defines the touch-hit utility", () => {
    expect(css).toMatch(/@layer utilities[\s\S]*\.touch-hit/);
  });
});

/* --- Contrast, computed rather than asserted in a comment ------------------
 *
 * `line-strong` exists for exactly one reason: WCAG 2.2 AA 1.4.11 wants 3:1 on
 * the boundary that identifies a control, and `line` — a deliberately faint
 * hairline — measures 1.18–1.49 against the grounds those controls sit on. A
 * number that lives only in a commit message is a number nothing defends, and
 * the next person to warm up a surface by a few percent would take the token
 * under the floor with nothing going red.
 */
function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The value of a token as declared inside one block. */
function tokenValue(blockText: string, token: string): string {
  const m = blockText.match(new RegExp(`${token}\\s*:\\s*(#[0-9A-Fa-f]{6})`));
  if (!m) throw new Error(`no value for ${token}`);
  return m[1].toUpperCase();
}

/** Every ground a free-standing control is drawn on. */
const CONTROL_GROUNDS = ["--color-felt", "--color-felt-deep", "--color-surface", "--color-surface-hi"];

describe("control boundary contrast", () => {
  it("keeps stop text readable on every ground in both themes", () => {
    for (const block of [rootBlock, darkAttrBlock]) {
      for (const ground of CONTROL_GROUNDS) {
        expect(contrastRatio(tokenValue(block, "--color-stop"), tokenValue(block, ground))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  for (const [themeName, block] of [
    ["light", rootBlock],
    ["dark", darkAttrBlock],
  ] as const) {
    it(`line-strong clears 3:1 on every control ground in the ${themeName} theme`, () => {
      const boundary = tokenValue(block, "--color-line-strong");
      for (const ground of CONTROL_GROUNDS) {
        const ratio = contrastRatio(boundary, tokenValue(block, ground));
        expect(
          ratio,
          `${boundary} on ${ground} (${themeName}) is ${ratio.toFixed(3)}:1`,
        ).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it("keeps a margin over the floor, so a surface tweak cannot silently break it", () => {
    const worst = Math.min(
      ...([rootBlock, darkAttrBlock].flatMap((block) =>
        CONTROL_GROUNDS.map((ground) =>
          contrastRatio(tokenValue(block, "--color-line-strong"), tokenValue(block, ground)),
        ),
      )),
    );
    expect(worst).toBeGreaterThanOrEqual(3.2);
  });

  it("documents why line itself cannot serve as a control boundary", () => {
    // Not a regression guard — a record of the measurement that justifies the
    // second token existing at all. If someone darkens `line` enough to pass
    // on its own, this fails and the extra token can be reconsidered.
    const worstLine = Math.min(
      ...([rootBlock, darkAttrBlock].flatMap((block) =>
        CONTROL_GROUNDS.map((ground) =>
          contrastRatio(tokenValue(block, "--color-line"), tokenValue(block, ground)),
        ),
      )),
    );
    expect(worstLine).toBeLessThan(3);
  });
});

describe("programmatic focus targets", () => {
  // A tabIndex={-1} container takes focus from script after navigation, and
  // Chrome may match :focus-visible on it with no user input — a ring around a
  // whole column that reads as a rendering bug.
  it("draws no ring on a container focused from script", () => {
    expect(css).not.toContain('[tabindex="-1"]:focus-visible');
    expect(extractBlock(css, ".focus-target:focus-visible")).toMatch(/outline:\s*none/);
  });
});

const block = (name: string) => css.match(new RegExp(`@keyframes ${name} \\{[\\s\\S]*?\\n\\}`))?.[0] ?? "";
const squash = (s: string) => s.replace(/\s+/g, " ");

// The reveal's rotations (#1533): no angle springs. A card's angle moves one
// way and stops; it reverses at most once, and only where it strikes something.
const stops = (name: string) =>
  [...block(name).matchAll(/([\d.]+)%\s*\{([^}]*)\}/g)].map(([, at, body]) => ({ at: Number(at), body }));
/** Rotation offset at each stop that sets one, in degrees: rotate() past --rot, or rotateY(). */
const angles = (name: string, fn: "rotate" | "rotateY") =>
  stops(name).flatMap(({ at, body }) => {
    const m = body.match(fn === "rotate" ? /rotate\((?:calc\(var\(--rot,\s*0deg\)\s*([+-])\s*([\d.]+)deg\)|(-?[\d.]+)deg|var\(--rot,\s*0deg\))\)/ : /rotateY\((-?[\d.]+)deg\)/);
    if (!m) return [];
    const v = fn === "rotateY" ? Number(m[1]) : m[3] !== undefined ? Number(m[3]) : m[1] ? Number(m[1] + m[2]) : 0;
    return [{ at, v }];
  });
const reversals = (a: { v: number }[]) => {
  const d = a.slice(1).map((p, i) => Math.sign(p.v - a[i].v)).filter(Boolean);
  return d.slice(1).filter((x, i) => x !== d[i]).length;
};

describe("reveal rotations", () => {
  it("never reverses a rotation in the deal or the flip", () => {
    for (const name of ["deal-in", "flip-in", "card-turn-out", "card-turn-in", "card-hop"]) {
      for (const fn of ["rotate", "rotateY"] as const) expect(reversals(angles(name, fn)), `${name} ${fn}`).toBe(0);
    }
  });

  // A cartoon settle is allowed only as a reaction: it starts at the resting
  // angle at the contact (0%), every swing is smaller than the one before, it
  // reverses a bounded number of times and is back at rest by 100%.
  const settle = (a: { at: number; v: number }[]) => ({
    starts: a[0].at === 0 && a[0].v === 0,
    ends: a[a.length - 1].at === 100 && a[a.length - 1].v === 0,
    swings: a.slice(1, -1).map((p) => p.v),
    reversals: reversals(a),
  });

  it("rocks a landed ? card out in four shrinking swings", () => {
    expect(settle(angles("card-wobble-question", "rotate"))).toEqual({ starts: true, ends: true, swings: [9, -4.5, 2, -0.6], reversals: 4 });
    expect(block("card-wobble-question")).toMatch(/0%\s*\{ transform: rotate\(var\(--rot, 0deg\)\) scale\(1\.12, 0\.86\) \}/);
  });

  it("rocks a landed coffee card out in three, heavier and shorter", () => {
    expect(settle(angles("card-wobble-coffee", "rotate"))).toEqual({ starts: true, ends: true, swings: [5, -2, 0.6], reversals: 3 });
    expect(block("card-wobble-coffee")).toMatch(/0%\s*\{ transform: rotate\(var\(--rot, 0deg\)\) scale\(1\.1, 0\.88\) \}/);
  });

  // The pair lean into the slap: upright through the jump (to 32%), leaning
  // hardest at the contact (48%, IMPACT), rebounding smaller, upright by 86%.
  it("leans each high-five seat into the slap and lets it spring back", () => {
    const right = angles("highfive-right", "rotate");
    expect(right).toEqual([
      { at: 0, v: 0 }, { at: 14, v: 0 }, { at: 32, v: 0 }, { at: 48, v: 12 }, { at: 58, v: -4 }, { at: 78, v: 1.5 }, { at: 86, v: 0 }, { at: 100, v: 0 },
    ]);
    expect(reversals(right)).toBe(3);
    expect(angles("highfive-left", "rotate").map((p) => p.v)).toEqual([0, 0, 0, -12, 4, -1.5, 0, 0]);
  });

  it("does not tilt a lone seat with no partner to slap", () => {
    expect(block("highfive-solo")).not.toMatch(/rotate/);
  });

  // Skids to rest under constant friction from 14deg under its angle:
  // offset = -14 (1-u)^2 at u = 0, .2, .4, .6, .8, 1.
  it("deals a card that skids to its angle, its spin slowing every step", () => {
    const a = angles("deal-in", "rotate");
    expect(a).toEqual([
      { at: 0, v: -14 }, { at: 20, v: -8.96 }, { at: 40, v: -5.04 }, { at: 60, v: -2.24 }, { at: 80, v: -0.56 }, { at: 100, v: 0 },
    ]);
    // Angle covered per 20% step: 5.04, 3.92, 2.8, 1.68, 0.56. |omega| only falls.
    const w = a.slice(1).map((p, i) => Math.abs(p.v - a[i].v));
    for (let i = 1; i < w.length; i++) expect(w[i]).toBeLessThan(w[i - 1]);
    expect(block("deal-in")).not.toMatch(/cubic-bezier/);
  });

  // Back rises to the balance point slowing (90 (1-(1-u)^2)); the face falls
  // from it speeding up (-90 (1-u^2)) and lands flat, never past it.
  it("turns a card over through its balance point without overshooting flat", () => {
    expect(angles("card-turn-out", "rotateY").map((p) => p.v)).toEqual([0, 39.375, 67.5, 84.375, 90]);
    expect(angles("card-turn-in", "rotateY").map((p) => p.v)).toEqual([-90, -84.375, -67.5, -39.375, 0]);
    expect(angles("flip-in", "rotateY").map((p) => p.v)).toEqual([90, 84.375, 67.5, 39.375, 0]);
    for (const name of ["card-turn-out", "card-turn-in", "flip-in"]) expect(block(name)).not.toMatch(/cubic-bezier/);
  });

  // y = up*u + fall*u^2: a parabola in time, fall = g T^2 / 2 set per bit.
  it("throws confetti on a parabola", () => {
    const k = squash(block("highfive-confetti"));
    expect(k).toContain("50% { transform: translate(calc(var(--dx) * 0.5), calc(var(--up) * 0.5 + var(--fall) * 0.25)) rotate(calc(var(--spin) * 0.5)) }");
    expect(k).toContain("100% { transform: translate(var(--dx), calc(var(--up) + var(--fall))) rotate(var(--spin)); opacity: 0 }");
  });

  it("still cancels every animation under reduced motion", () => {
    const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(reduced).toContain("animation: none !important");
  });

  // Reduce movement, keep meaning: a state change (Reveal, Save, a toggled
  // chip) still needs to read as a change, so color and opacity ease over a
  // short beat; nothing that moves is allowed to transition.
  it("keeps short color and opacity transitions, and never transitions a transform", () => {
    const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(reduced).not.toMatch(/transition:\s*none/);
    expect(reduced).toMatch(/transition-duration:\s*120ms !important/);
    const props = reduced.match(/transition-property:([^;]+)!important/)?.[1] ?? "";
    expect(props).toContain("opacity");
    expect(props).toContain("background-color");
    expect(props).not.toMatch(/transform|translate|rotate|scale|all/);
  });
});

/* --- Tabletop scope ---------------------------------------------------------
 * `--tt-*` tokens exist only under `[data-world="tabletop"]`, so `:root` cannot
 * read them: the public `--color-*` tokens repeat their values as literals.
 */
describe("tabletop scope", () => {
  const tt = readFileSync(path.resolve(__dirname, "./tabletop.css"), "utf-8");
  const ttLight = extractBlock(tt, '[data-world="tabletop"] {');
  const ttDarkAttr = extractBlock(tt, ':root[data-theme="dark"] [data-world="tabletop"]');
  const ttDarkMedia = extractBlock(
    extractBlock(tt, "@media (prefers-color-scheme: dark)"),
    ':root:not([data-theme="light"]) [data-world="tabletop"]',
  );

  // The sixteen public color tokens, hand-copied: [token, Tabletop role, light, dark].
  // The mapping is recorded in DESIGN.md, "Public color tokens".
  const PUBLIC: [string, string, string, string][] = [
    ["felt", "ground", "#F3F4F6", "#101216"], ["felt-deep", "sunken", "#E6E8EC", "#0A0B0E"],
    ["surface", "surface", "#FFFFFF", "#1A1D23"], ["surface-hi", "raised", "#FFFFFF", "#20242B"],
    ["ink", "ink", "#14171F", "#F1F2F4"], ["ink-soft", "ink-soft", "#474F5E", "#B5BBC7"],
    ["ink-faint", "ink-mute", "#5B6372", "#8D95A4"], ["line", "line", "#D3D7DE", "#2B303A"],
    ["line-strong", "line-strong", "#767E8D", "#737C8C"], ["accent", "action", "#14171F", "#F1F2F4"],
    ["accent-ink", "action-ink", "#FFFFFF", "#101216"], ["accent-soft", "sunken", "#E6E8EC", "#0A0B0E"],
    ["brass", "signal-text", "#7A5200", "#F0B429"], ["settled", "ink", "#14171F", "#F1F2F4"],
    ["go", "go", "#14594B", "#5FC9A8"], ["stop", "stop", "#B8301F", "#F0796A"],
  ];

  it("pins every public color token, and the mapping a theme pack goes through", () => {
    expect(PUBLIC.map(([t, role]) => [t, role])).toEqual(Object.entries(PUBLIC_COLORS));
  });

  it.each(PUBLIC)("--color-%s carries --tt-%s in light and both dark paths", (token, role, light, dark) => {
    for (const [pub, scoped, want] of [
      [rootBlock, ttLight, light], [darkAttrBlock, ttDarkAttr, dark], [darkMediaBlock, ttDarkMedia, dark],
    ]) {
      expect(tokenValue(pub, `--color-${token}`)).toBe(want);
      expect(tokenValue(scoped, `--tt-${role}`)).toBe(want);
    }
  });

  it("declares every tabletop token only inside the scope", () => {
    expect(css).not.toMatch(/--tt-[a-z0-9-]+\s*:/);
    const outside = tt.replace(/\[data-world="tabletop"\][^{]*\{[^}]*\}/g, "");
    expect(outside).not.toMatch(/--tt-[a-z0-9-]+\s*:/);
    expect(css).toContain('@import "./tabletop.css";');
  });

  it("resolves the tabletop values in light and in both dark paths", () => {
    expect(tokenValue(ttLight, "--tt-felt")).toBe("#14594B");
    expect(tokenValue(ttLight, "--tt-signal")).toBe("#F0B429");
    expect(tokenValue(ttLight, "--tt-focus")).toBe("#14171F");
    for (const dark of [ttDarkAttr, ttDarkMedia]) {
      expect(tokenValue(dark, "--tt-ground")).toBe("#101216");
      expect(tokenValue(dark, "--tt-go")).toBe("#5FC9A8");
      expect(tokenValue(dark, "--tt-focus")).toBe("#F0B429");
    }
    expect(ttDarkAttr).toBe(ttDarkMedia.replace(/\n {2}/g, "\n").replace(/ {2}$/, ""));
  });

  it("paints [data-felt] a solid felt color apart from its image layers", () => {
    const rule = tt.match(/\[data-world="tabletop"\] \[data-felt\] \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/background-color:\s*var\(--tt-felt\)/);
    expect(rule).toMatch(/background-image:\s*var\(--tt-felt-image\)/);
    // A shorthand would drop the color along with any layer the engine rejects.
    expect(rule).not.toMatch(/(^|[\s;])background:/);
  });

  it("keeps the dark felt darker than the light felt, so it never glows", () => {
    for (const dark of [ttDarkAttr, ttDarkMedia]) {
      expect(["--tt-felt", "--tt-felt-hi", "--tt-felt-deep"].map((t) => tokenValue(dark, t))).toEqual(["#12503F", "#19604F", "#0B362D"]);
      for (const t of ["--tt-felt", "--tt-felt-hi", "--tt-felt-deep"]) {
        expect(relativeLuminance(tokenValue(dark, t))).toBeLessThan(relativeLuminance(tokenValue(ttLight, t)));
      }
    }
  });

  // Every pair the Tabletop UI draws as text, at the level its role needs.
  const TEXT_PAIRS: [string, string, number][] = [
    ...["--tt-ink", "--tt-ink-soft", "--tt-ink-mute"].flatMap((fg) =>
      ["--tt-ground", "--tt-surface", "--tt-raised", "--tt-sunken"].map((bg) => [fg, bg, 4.5] as [string, string, number]),
    ),
    ...["--tt-felt-ink", "--tt-felt-ink-soft"].flatMap((fg) =>
      ["--tt-felt", "--tt-felt-hi", "--tt-felt-deep"].map((bg) => [fg, bg, 4.5] as [string, string, number]),
    ),
    ...["--tt-signal-text", "--tt-stop", "--tt-link"].flatMap((fg) =>
      ["--tt-ground", "--tt-surface", "--tt-raised", "--tt-sunken"].map((bg) => [fg, bg, 4.5] as [string, string, number]),
    ),
    ["--tt-signal-text", "--tt-signal-wash", 4.5],
    ["--tt-signal-on", "--tt-signal", 4.5],
    ["--tt-signal-on", "--tt-signal-hi", 4.5],
    ["--tt-go", "--tt-surface", 4.5],
    ["--tt-action-ink", "--tt-action", 4.5],
    ["--tt-go-ink", "--tt-go", 4.5],
    ["--tt-stop", "--tt-stop-wash", 4.5],
    ["--tt-stop-solid-ink", "--tt-stop-solid", 4.5],
    ["--tt-card-ink", "--tt-card-face", 4.5],
    ["--tt-dim-ink", "--tt-dim-bg", 4.5],
    ["--tt-line-strong", "--tt-surface", 3],
    ["--tt-focus", "--tt-ground", 3],
    ["--tt-focus", "--tt-surface", 3],
    ["--tt-focus", "--tt-focus-halo", 3],
    ["--tt-focus-felt", "--tt-felt-deep", 3],
    ["--tt-focus-felt", "--tt-felt", 3],
    ["--tt-focus-felt", "--tt-felt-hi", 3],
  ];
  const value = (dark: string | null, token: string) =>
    dark !== null && new RegExp(`${token}\\s*:`).test(dark) ? tokenValue(dark, token) : tokenValue(ttLight, token);

  for (const [name, dark] of [["light", null], ["dark", ttDarkAttr]] as const) {
    it.each(TEXT_PAIRS)(`${name}: %s on %s clears %s:1`, (fg, bg, min) => {
      expect(contrastRatio(value(dark, fg), value(dark, bg))).toBeGreaterThanOrEqual(min);
    });
  }

  // The Foundations story lists tokens by hand; every color and radius the
  // scope declares has to appear there, so the front page cannot drift.
  it("shows every declared color and radius token in the Foundations story", () => {
    const story = readFileSync(path.resolve(__dirname, "./components/Foundations.stories.tsx"), "utf-8");
    const declared = [...ttLight.matchAll(/--tt-([a-z0-9-]+)\s*:\s*#[0-9A-Fa-f]{6}/g), ...ttLight.matchAll(/--tt-(r-[a-z-]+)\s*:/g)].map((m) => m[1]);
    expect(declared.length).toBeGreaterThan(40);
    // Only the COLORS and RADII lists count: a name that appears elsewhere in
    // the file (a text sample's background, say) is not on the page as a swatch.
    const listed = (name: string) => story.match(new RegExp(`const ${name}[^=]*= \\[([\\s\\S]*?)\\];`))?.[1] ?? "";
    const lists = listed("COLORS") + listed("RADII");
    expect(lists.length).toBeGreaterThan(0);
    expect(declared.filter((name) => !lists.includes(`"${name}"`))).toEqual([]);
  });
});

// Tailwind `font-mono` is the same Geist Mono as --tt-font-mono, so a timer
// and a join code never look like different kinds of thing.
it("font-mono resolves to Geist Mono", () => {
  expect(css).toMatch(/--font-mono: "Geist Mono Variable", ui-monospace, monospace;/);
  expect(css).not.toMatch(/JetBrains/);
});

describe("spring samplers", () => {
  const SAMPLER = /\b(springSamples|springSettle|springKick|animateSpring)\(/g;
  /** From the "(" at `open`, the text up to its matching ")". */
  const call = (src: string, open: number) => {
    for (let i = open, depth = 0; i < src.length; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")" && --depth === 0) return src.slice(open, i + 1);
    }
    return src.slice(open);
  };
  /** Every rotation a sampler's output reaches: its own call, a `.map` on it, or a `.map` on a name it was stored in. */
  const springRotations = (src: string) => {
    const hits: string[] = [];
    for (const m of src.matchAll(SAMPLER)) {
      const open = m.index! + m[0].length - 1;
      const own = call(src, open);
      const after = src.slice(open + own.length);
      const chained = after.startsWith(".map(") ? call(after, 4) : "";
      if (/rotate/.test(own + chained)) hits.push(m[1]);
      const name = src.slice(0, m.index).match(/(\w+)\s*=\s*$/)?.[1];
      if (!name) continue;
      for (const use of src.matchAll(new RegExp(`\\b${name}\\.map\\(`, "g"))) {
        if (/rotate/.test(call(src, use.index! + use[0].length - 1))) hits.push(`${m[1]} via ${name}`);
      }
    }
    return hits;
  };

  it("flags a rotation built from a stored spring, as the ring mark once was", () => {
    const ring = "const k = springSettle();\nconst a = el.animate(k.map((x) => ({ transform: `rotate(${x}deg)` })), { duration: 1 });";
    expect(springRotations(ring)).toEqual(["springSettle via k"]);
    expect(springRotations("animateSpring(card, T, (p) => ({ rotate: `${p}deg` }), 40);")).toEqual(["animateSpring"]);
    expect(springRotations("const k = springKick();\nel.animate(k.map((v) => ({ transform: `translateY(${v}px)` })));")).toEqual([]);
  });

  // A spring drives translation or scale; it never turns anything (#1533).
  it("feed no rotation anywhere in the app", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.(test|stories)\./.test(e.name) ? [path.join(dir, e.name)] : []);
    const offenders = walk(path.join(__dirname)).flatMap((file) =>
      springRotations(readFileSync(file, "utf-8")).map((hit) => `${path.relative(__dirname, file)}: ${hit}`));
    expect(offenders).toEqual([]);
  });
});
