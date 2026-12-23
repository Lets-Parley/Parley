import { useLayoutEffect, useSyncExternalStore } from "react";
import { useMediaQuery } from "./ui";

/**
 * Theme packs — the plugin tier that executes nothing.
 *
 * A pack is a value map, not a stylesheet: the host iterates the known tokens
 * and calls `setProperty` for each one. Author text is never concatenated into
 * CSS, so a selector, an `@import` or a `url()` beacon has nowhere to land, and
 * a token the pack does not name simply cannot be set — which is how motion
 * stays unthemeable and reduced-motion stays honored.
 */

/** The contract: the solid color tokens of tabletop.css, without `--tt-`. */
export const THEME_TOKENS = [
  "ground", "surface", "raised", "sunken", "line", "line-strong",
  "ink", "ink-soft", "ink-mute",
  "felt", "felt-hi", "felt-deep", "felt-ink", "felt-ink-soft",
  "action", "action-ink",
  "signal", "signal-text", "signal-on", "signal-hi", "signal-wash",
  "go", "go-ink",
  "stop", "stop-wash", "stop-solid", "stop-solid-ink",
  "link", "dim-bg", "dim-ink",
  "focus", "focus-halo", "focus-felt",
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];

/**
 * The sixteen `--color-*` names plugin frames receive, and the Tabletop token
 * each one carries. The same table is in DESIGN.md, "Public color tokens".
 */
export const PUBLIC_COLORS = {
  felt: "ground",
  "felt-deep": "sunken",
  surface: "surface",
  "surface-hi": "raised",
  ink: "ink",
  "ink-soft": "ink-soft",
  "ink-faint": "ink-mute",
  line: "line",
  "line-strong": "line-strong",
  accent: "action",
  "accent-ink": "action-ink",
  "accent-soft": "sunken",
  brass: "signal-text",
  settled: "ink",
  go: "go",
  stop: "stop",
} as const satisfies Record<string, ThemeToken>;

export type ThemeMode = "light" | "dark";
const MODES: ThemeMode[] = ["light", "dark"];

export type ThemePalette = Record<ThemeToken, string>;

export type ThemePack = {
  /** Bumped only by a breaking change to this shape. */
  manifest: 2;
  /** `theme` is the no-code-execution tier; later tiers get their own kind. */
  kind: "theme";
  id: string;
  name: string;
  version: string;
  modes: Partial<Record<ThemeMode, ThemePalette>>;
};

export type ParseResult = { ok: true; pack: ThemePack } | { ok: false; errors: string[] };

const ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
/** A literal, and only a literal. Everything CSS can be talked into doing —
 *  `var()`, `url()`, `env()`, `attr()`, `!important`, a stray `;` — is punctuation
 *  this cannot contain. */
const HEX = /^#[0-9A-Fa-f]{6}$/;

export const VERSION_1 =
  "This pack was made for an older version of Parley and no longer works. Ask its author for a version 2 pack.";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Validate an untrusted value into a pack, collecting every problem. */
export function parseThemePack(input: unknown): ParseResult {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ["not a theme manifest object"] };

  // Every other complaint about a version 1 pack follows from its version.
  if (input.manifest === 1) return { ok: false, errors: [VERSION_1] };
  if (input.manifest === undefined) errors.push("manifest is missing");
  else if (input.manifest !== 2) errors.push(`manifest must be 2, got ${JSON.stringify(input.manifest)}`);
  if (input.kind === undefined) errors.push("kind is missing");
  else if (input.kind !== "theme") errors.push(`kind must be "theme", got ${JSON.stringify(input.kind)}`);
  if (typeof input.id !== "string" || !ID.test(input.id) || input.id.length > 64)
    errors.push("id must be lowercase dot- or hyphen-separated, 64 characters or fewer");
  if (typeof input.name !== "string" || input.name.trim() === "" || input.name.length > 60)
    errors.push("name must be a non-empty string of 60 characters or fewer");
  if (typeof input.version !== "string" || !SEMVER.test(input.version))
    errors.push("version must be major.minor.patch");

  const modes: Partial<Record<ThemeMode, ThemePalette>> = {};
  if (!isRecord(input.modes)) {
    errors.push("modes must be an object");
  } else {
    const names = Object.keys(input.modes);
    if (names.length === 0) errors.push("modes must declare at least one of light, dark");
    for (const name of names) {
      if (!MODES.includes(name as ThemeMode)) {
        errors.push(`unknown mode ${JSON.stringify(name)}`);
        continue;
      }
      const palette = input.modes[name];
      if (!isRecord(palette)) {
        errors.push(`mode ${name} must be an object of token values`);
        continue;
      }
      for (const key of Object.keys(palette)) {
        if (!(THEME_TOKENS as readonly string[]).includes(key))
          errors.push(`${name}: ${key} is not a themeable token`);
      }
      for (const token of THEME_TOKENS) {
        const value = palette[token];
        if (value === undefined) errors.push(`${name}: ${token} is missing`);
        else if (typeof value !== "string" || !HEX.test(value))
          errors.push(`${name}: ${token} must be a #rrggbb literal, got ${JSON.stringify(value)}`);
      }
      modes[name as ThemeMode] = palette as ThemePalette;
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  const { manifest, kind, id, name, version } = input as unknown as ThemePack;
  return { ok: true, pack: { manifest, kind, id, name, version, modes } };
}

/* --------------------------------------------------------------- contrast -- */

function relativeLuminance(rgb: number[]): number {
  const c = rgb
    .map((v) => v / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** WCAG 2.2 contrast ratio between two `[r, g, b]` colors. */
function ratioOf(a: number[], b: number[]): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** A token, a `#rrggbb` literal the stylesheet hard-codes, or one laid over another. */
type Paint = ThemeToken | keyof (typeof FIXED)["light"] | `#${string}` | { color: Paint; alpha: number; over: Paint };

export type GatedPair = {
  foreground: Paint;
  background: Paint;
  /** 4.5 for text (AA 1.4.3), 3 for large text, boundaries and marks (AA 1.4.3, 1.4.11). */
  required: number;
  /** Where the app or a plugin frame draws it. */
  where: string;
};

/** Artwork a pack cannot set, at its built-in value, for the pairs that meet a token. */
export const FIXED = {
  light: { "card-back": "#1B2440", "card-face": "#FFFDF8", "card-ink": "#14171F" },
  dark: { "card-back": "#1B2440", "card-face": "#F6F3EA", "card-ink": "#14171F" },
} as const;

const TEXT = 4.5;
const UI = 3;
const GROUNDS: ThemeToken[] = ["ground", "surface", "raised", "sunken"];
const CLOTH: ThemeToken[] = ["felt", "felt-hi"];

/**
 * `color` at `alpha` over `over`, mixed in sRGB. Hover fills mix in oklab, where
 * the ratio can differ by about 16%, so a pack near the limit can pass here and
 * still hover below it.
 */
const laid = (color: Paint, alpha: number, over: Paint): Paint => ({ color, alpha, over });
/** One foreground on each of several backgrounds. */
const on = (foreground: Paint, backgrounds: Paint[], required: number, where: string): GatedPair[] =>
  backgrounds.map((background) => ({ foreground, background, required, where }));

/**
 * The pairs a pack is held to, and the ones `tabletop-contrast.test.ts` holds
 * the built-in palette to: what the app and plugin frames draw, each at the
 * WCAG level its role requires. A new pairing in the app belongs here.
 * `UNGATED_TOKENS` names what this list leaves out.
 */
export const GATED_PAIRS: GatedPair[] = [
  // The page
  ...on("ink", GROUNDS, TEXT, "body text"),
  ...on("ink-soft", GROUNDS, TEXT, "secondary text"),
  ...on("ink-mute", GROUNDS, TEXT, "quiet text"),
  ...on("link", GROUNDS, TEXT, "links"),
  ...on("stop", GROUNDS, TEXT, "error text"),
  ...on("signal-text", GROUNDS, TEXT, "marigold as text"),
  ...on("go", GROUNDS, TEXT, "success text"),
  ...on("action", GROUNDS, TEXT, "main button edge, accent text in plugins"),
  ...on("line-strong", GROUNDS, UI, "control borders"),
  ...on("focus", GROUNDS, UI, "focus ring"),
  ...on("focus-halo", ["focus", "action"], UI, "focus ring halo"),
  ...on("ground", ["ink"], TEXT, "toasts and tooltips"),
  ...on("surface", ["ink"], TEXT, "picked vote in Google Meet"),
  ...on("dim-ink", ["dim-bg"], TEXT, "offline initials"),
  ...on("ink", ["signal-wash"], TEXT, "selected text"),
  ...on("signal-text", ["signal-wash"], TEXT, "marigold text on its wash"),
  ...on("ink", ["stop-wash"], TEXT, "text in an error note"),
  ...on("stop", ["stop-wash"], TEXT, "error text on its wash"),
  ...on("go", GROUNDS.map((g) => laid("go", 0.16, g)), TEXT, "success badge"),
  ...on("ink", [laid("go", 0.14, "surface")], TEXT, "accepted join code"),
  // Buttons and switches
  ...on("action-ink", ["action", laid("action", 0.88, "ground")], TEXT, "main button"),
  ...on("action-ink", ["go", "stop", "signal-text"], TEXT, "filled buttons and badges in plugins"),
  ...on("ink", [laid("sunken", 0.92, "line-strong")], TEXT, "quiet button, hovered"),
  ...on("go-ink", ["go"], TEXT, "go button, switch that is on"),
  ...on("stop-solid-ink", ["stop-solid"], TEXT, "destructive button"),
  ...on("stop-solid", ["ground", "surface", "raised"], UI, "destructive button edge"),
  ...on("signal-on", ["signal", "signal-hi"], TEXT, "marigold button and tag"),
  ...on("#FFFFFF", ["line-strong"], UI, "switch that is off"),
  // The table
  ...on("felt-ink", [...CLOTH, "felt-deep"], TEXT, "names on the table"),
  ...on("felt-ink-soft", [...CLOTH, "felt-deep"], TEXT, "quiet text on the table"),
  ...on("felt-ink", [laid("#FFFFFF", 0.18, "felt")], TEXT, "button on the shared screen, hovered"),
  ...CLOTH.flatMap((c) => [
    ...on("felt-ink", [laid("#000000", 0.32, c)], TEXT, "text on a tinted panel on the table"),
    ...on("felt-ink-soft", [laid("#000000", 0.22, c)], TEXT, "quiet text on a tinted panel on the table"),
    ...on(laid("#FFFFFF", 0.6, c), [c], UI, "empty card slot"),
    ...on("#FFB8AC", [c], UI, "overtime clock"),
    ...on("#FF9D8E", [c], UI, "overtime ring"),
    ...on(laid("felt-ink-soft", 0.6, laid("#000000", 0.16, c)), [laid("#000000", 0.16, c)], UI, "missing card, shared screen"),
  ]),
  ...on("felt-deep", ["felt-ink"], TEXT, "consensus badge"),
  ...on("signal", [...CLOTH, "felt-deep"], UI, "your seat and turn ring"),
  ...on("focus-felt", [...CLOTH, "felt-deep"], UI, "focus ring on the table"),
  ...on("signal-on", ["felt-ink"], UI, "resting baton"),
  // Cards, which a pack cannot set, against what it can
  ...on("card-face", CLOTH, UI, "card edge on the table"),
  ...on("card-ink", ["signal"], UI, "picked card band"),
  ...on("felt-ink", ["card-back"], UI, "room tile mark"),
  ...on("felt-ink-soft", ["card-back"], UI, "face-down card frame"),
  ...on(laid("felt-ink-soft", 0.9, "card-back"), ["card-back"], UI, "face-down card diamond"),
];

/** A paint as `[r, g, b]`, resolved against one mode's colors. */
function channels(paint: Paint, colors: Record<string, string>): number[] {
  if (typeof paint === "object") {
    const under = channels(paint.over, colors);
    return channels(paint.color, colors).map((v, i) => v * paint.alpha + under[i] * (1 - paint.alpha));
  }
  const hex = paint.startsWith("#") ? paint : colors[paint];
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** A gated pair's contrast in one mode. `colors` holds the palette and the fixed artwork. */
export function pairRatio(pair: GatedPair, colors: Record<string, string>): number {
  return ratioOf(channels(pair.foreground, colors), channels(pair.background, colors));
}

/** A pair as an admin reads it: "ink on sunken". */
export function pairName({ foreground, background }: Pick<GatedPair, "foreground" | "background">): string {
  const name = (p: Paint): string =>
    typeof p === "object" ? `${name(p.color)} at ${Math.round(p.alpha * 100)}% over ${name(p.over)}` : p;
  return `${name(foreground)} on ${name(background)}`;
}

/**
 * What the gate does not measure. Written down rather than left implied: an
 * unlisted pair is unchecked, not proven safe. The docs page repeats it.
 */
export const UNGATED_TOKENS: { token: string; why: string }[] = [
  {
    token: "line",
    why: "a hairline divider, deliberately faint. `line-strong` is the boundary that identifies a control, and that one is gated at 3:1.",
  },
  {
    token: "signal on the page",
    why: "marigold is gated on the table and under its own text. On the page it is a ring or a mark beside words that say the same, and the built-in value is under 3:1 there too.",
  },
  {
    token: "felt on the page",
    why: "the table and the room tiles are large shapes with their own content, not controls.",
  },
  {
    token: "card-back, card-face, card-ink",
    why: "not themeable at all — the playing cards are artwork, not palette.",
  },
  {
    token: "color-blind separability",
    why: "a ratio check cannot see hue. A pack can pass every pair and still make go and stop the same color to a viewer with deuteranopia.",
  },
];

export type ContrastFailure = GatedPair & { mode: ThemeMode; ratio: number };

/** Every gated pair a pack fails, across every mode it declares. */
export function contrastFailures(pack: ThemePack): ContrastFailure[] {
  const failures: ContrastFailure[] = [];
  for (const mode of MODES) {
    const palette = pack.modes[mode];
    if (!palette) continue;
    const colors = { ...palette, ...FIXED[mode] };
    for (const pair of GATED_PAIRS) {
      const ratio = pairRatio(pair, colors);
      if (ratio < pair.required) failures.push({ ...pair, mode, ratio });
    }
  }
  return failures;
}

/* ------------------------------------------------------------ application -- */

/**
 * The one rule a pack writes to. Its text is fixed here; values reach it only
 * through `setProperty`. Two more `:root`s than it needs to match put it above
 * both dark blocks in tabletop.css in any order, and it covers every Tabletop
 * root, dialogs and later mounts included. The CSP allows it (`style-src
 * 'unsafe-inline'`), in the Google Meet add-on's frame as well. Null when there
 * is no rule, or when a stricter policy added in front of Parley blocks it.
 */
function packRule(create: boolean): CSSStyleDeclaration | null {
  let el = document.querySelector<HTMLStyleElement>("style[data-theme-pack]");
  if (!el) {
    if (!create) return null;
    el = document.createElement("style");
    el.dataset.themePack = "";
    el.textContent = ':root:root:root [data-world="tabletop"] {}';
    document.head.append(el);
  }
  return (el.sheet?.cssRules[0] as CSSStyleRule | undefined)?.style ?? null;
}

/**
 * Apply a pack's palette for one mode, or hand the page back to the built-in
 * tokens when the pack is null or does not declare that mode. Every token is
 * written or cleared in the same pass, so there is no half-applied palette.
 *
 * The public `--color-*` names go on the root element's own style: that is what
 * an open plugin panel watches, so its frame is re-sent the colors.
 */
export function applyThemePack(pack: ThemePack | null, mode: ThemeMode): void {
  const wanted = pack?.modes[mode];
  const rule = packRule(!!wanted);
  // Without the rule the pages cannot follow, so plugin frames do not either.
  const palette = rule ? wanted : undefined;
  const set = (style: CSSStyleDeclaration, name: string, token: ThemeToken) => {
    if (palette) style.setProperty(name, palette[token]);
    else style.removeProperty(name);
  };
  if (rule) for (const token of THEME_TOKENS) set(rule, `--tt-${token}`, token);
  for (const [name, token] of Object.entries(PUBLIC_COLORS))
    set(document.documentElement.style, `--color-${name}`, token);
}

/* ------------------------------------------------------------------ store -- */

const PACK_KEY = "parley:theme-pack";
const listeners = new Set<() => void>();
let cached: { raw: string | null; pack: ThemePack | null } = { raw: null, pack: null };

function readRaw(): string | null {
  try {
    return localStorage.getItem(PACK_KEY);
  } catch {
    return null;
  }
}

/**
 * The installed pack, or null — including when the stored one no longer
 * validates. A stored version 1 pack can never apply again, so it is removed.
 */
export function installedThemePack(): ThemePack | null {
  const raw = readRaw();
  if (raw === cached.raw) return cached.pack;
  let pack: ThemePack | null = null;
  try {
    const value: unknown = raw === null ? null : JSON.parse(raw);
    const parsed = parseThemePack(value);
    if (parsed.ok) pack = parsed.pack;
    else if (isRecord(value) && value.manifest === 1) localStorage.removeItem(PACK_KEY);
  } catch {
    pack = null;
  }
  cached = { raw, pack };
  return pack;
}

export function themeColorsBlocked(): boolean {
  return !!document.querySelector("style[data-theme-pack]") && !packRule(false);
}

function announce() {
  for (const l of listeners) l();
}

/**
 * Install a pack. A pack that fails the contrast gate is refused unless the
 * caller passes an acknowledgment — the operator has to say the words.
 */
export function installThemePack(pack: ThemePack, opts?: { acknowledgeContrast?: boolean }): void {
  const failures = contrastFailures(pack);
  if (failures.length > 0 && !opts?.acknowledgeContrast) {
    const worst = failures[0];
    throw new Error(
      `contrast gate: ${worst.mode} ${pairName(worst)} is ${worst.ratio.toFixed(2)}:1, below ${worst.required}:1 (${failures.length} failing pairs)`,
    );
  }
  try {
    localStorage.setItem(PACK_KEY, JSON.stringify(pack));
  } catch {
    // Private mode: the theme applies for this session and does not persist.
  }
  cached = { raw: readRaw(), pack };
  packRule(true);
  announce();
}

/** Back to the built-in tokens, with nothing left applied. */
export function uninstallThemePack(): void {
  try {
    localStorage.removeItem(PACK_KEY);
  } catch {
    // Nothing stored to remove.
  }
  cached = { raw: null, pack: null };
  applyThemePack(null, "light");
  announce();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    removeEventListener("storage", listener);
  };
}

/**
 * The palette the document is actually on. Read from `data-theme` rather than
 * from whichever component owns the theme state, so a pack cannot drift out of
 * step with the built-in tokens it is overriding.
 */
function subscribePinned(notify: () => void): () => void {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

const pinnedTheme = () => document.documentElement.getAttribute("data-theme");

/** The installed pack, kept current across components and browser tabs. */
export const useInstalledThemePack = () => useSyncExternalStore(subscribe, installedThemePack, () => null);

/** The mode on screen, live: the pinned theme, or the system's when none is pinned. */
export function useThemeMode(): ThemeMode {
  const prefersDark = useMediaQuery("(prefers-color-scheme: dark)");
  const pinned = useSyncExternalStore(subscribePinned, pinnedTheme, () => null);
  return pinned === "dark" || pinned === "light" ? pinned : prefersDark ? "dark" : "light";
}

/**
 * Keeps the document's palette in step with the installed pack and the
 * resolved mode. Unpinned resolves through the media query, live, so a pack
 * follows the OS flipping to dark.
 */
export function useThemePack() {
  const mode = useThemeMode();
  const pack = useInstalledThemePack();

  // Before paint, so a reload does not flash the built-in palette.
  useLayoutEffect(() => {
    applyThemePack(pack, mode);
  }, [pack, mode]);

  return { pack, mode, install: installThemePack, uninstall: uninstallThemePack };
}
