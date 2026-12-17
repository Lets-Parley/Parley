import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import beacon from "../themes/beacon.theme.json";
import {
  GATED_PAIRS,
  PUBLIC_COLORS,
  THEME_TOKENS,
  UNGATED_TOKENS,
  applyThemePack,
  contrastFailures,
  installThemePack,
  installedThemePack,
  pairName,
  pairRatio,
  parseThemePack,
  uninstallThemePack,
  useThemePack,
  type ThemePack,
} from "./theme";

/** A minimal valid pack, mutated per-test. */
function pack(over: Record<string, unknown> = {}): Record<string, unknown> {
  const mode = Object.fromEntries(THEME_TOKENS.map((t) => [t, "#123456"]));
  return {
    manifest: 2,
    kind: "theme",
    id: "test.pack",
    name: "Test Pack",
    version: "1.0.0",
    modes: { light: mode },
    ...over,
  };
}

function ok(input: unknown): ThemePack {
  const r = parseThemePack(input);
  if (!r.ok) throw new Error(`expected valid, got: ${r.errors.join("; ")}`);
  return r.pack;
}

/** A Tabletop token as the pack's own rule carries it. */
const tt = (token: string) =>
  (document.querySelector<HTMLStyleElement>("style[data-theme-pack]")?.sheet?.cssRules[0] as CSSStyleRule | undefined)
    ?.style.getPropertyValue(`--tt-${token}`) ?? "";
const pub = (token: string) => document.documentElement.style.getPropertyValue(`--color-${token}`);

function errors(input: unknown): string[] {
  const r = parseThemePack(input);
  if (r.ok) throw new Error("expected invalid, but it parsed");
  return r.errors;
}

describe("the frozen token contract", () => {
  it("is the solid color tokens tabletop.css declares, and nothing else", () => {
    // A new solid color belongs in THEME_TOKENS, or here with the reason a pack cannot set it.
    const notThemeable = ["card-back", "card-face", "card-ink", /* artwork */ "scrim" /* translucent */];
    const css = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "../tabletop.css"), "utf8");
    const colors = [...css.matchAll(/--tt-([\w-]+):\s*(?:#[0-9a-f]{3,8}|(?:rgb|hsl|oklch|oklab)a?\([^()]*\))\s*;/gi)].map((m) => m[1]);
    expect([...new Set(colors)].sort()).toEqual([...THEME_TOKENS, ...notThemeable].sort());
  });

  it("requires every token in every declared mode", () => {
    const short = pack();
    delete (short.modes as Record<string, Record<string, string>>).light["signal-text"];
    expect(errors(short).join(" ")).toContain("signal-text");
  });

  it("refuses a mode that carries an unknown key", () => {
    const extra = pack();
    (extra.modes as Record<string, Record<string, string>>).light["card-back"] = "#000000";
    expect(errors(extra).join(" ")).toContain("card-back");
  });

  it.each(["card-face", "scrim", "shadow-float", "felt-image"])("refuses %s, which is not a solid palette color", (key) => {
    const extra = pack();
    (extra.modes as Record<string, Record<string, string>>).light[key] = "#000000";
    expect(errors(extra)).toEqual([`light: ${key} is not a themeable token`]);
  });

  it("refuses motion tokens, so a theme cannot fight reduced-motion", () => {
    const motion = pack();
    (motion.modes as Record<string, Record<string, string>>).light["ease-spring"] = "linear";
    expect(errors(motion).join(" ")).toContain("ease-spring");
  });
});

describe("values must be literals", () => {
  it.each([
    "var(--tt-ink)",
    "url(https://example.test/beacon.png)",
    "env(safe-area-inset-top)",
    "attr(data-x)",
    "#123456 !important",
    "red; background: url(https://example.test/b.png)",
    "rgb(1 2 3)",
    "#12345",
    "#12345g",
    "",
  ])("rejects %j", (value) => {
    const bad = pack();
    (bad.modes as Record<string, Record<string, string>>).light.ink = value;
    expect(errors(bad).join(" ")).toContain("ink");
  });

  it("accepts a six-digit hex in either case", () => {
    const p = pack();
    (p.modes as Record<string, Record<string, string>>).light.ink = "#aBcDeF";
    expect(ok(p).modes.light?.ink).toBe("#aBcDeF");
  });
});

describe("manifest shape", () => {
  it.each([
    ["a future manifest version", pack({ manifest: 3 })],
    ["a non-theme kind", pack({ kind: "wasm" })],
    ["an id with punctuation", pack({ id: "test/pack" })],
    ["a non-semver version", pack({ version: "1.0" })],
    ["a missing name", pack({ name: "" })],
    ["no modes at all", pack({ modes: {} })],
    ["an unknown mode", pack({ modes: { sepia: {} } })],
    ["a non-object", "not a pack"],
    ["null", null],
  ])("rejects %s", (_label, input) => {
    expect(errors(input).length).toBeGreaterThan(0);
  });

  it("refuses a version 1 pack with one message that asks for a new one", () => {
    const old = pack({ manifest: 1, modes: { light: { felt: "#EFEEE9" } } });
    expect(errors(old)).toEqual([
      "This pack was made for an older version of Parley and no longer works. Ask its author for a version 2 pack.",
    ]);
  });

  it("collects every problem rather than stopping at the first", () => {
    expect(errors(pack({ id: "test/pack", version: "1.0" })).length).toBeGreaterThan(1);
  });
});

describe("the contrast gate", () => {
  it("names what it does not gate rather than implying it is safe", () => {
    expect(UNGATED_TOKENS.length).toBeGreaterThan(0);
    for (const note of UNGATED_TOKENS) expect(note.why.length).toBeGreaterThan(0);
  });

  it("measures WCAG ratios, through a layer too", () => {
    const at = (foreground: (typeof GATED_PAIRS)[number]["foreground"], background: "#FFFFFF" | "#767676") =>
      pairRatio({ foreground, background, required: 3, where: "" }, {});
    expect(at("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(at("#767676", "#FFFFFF")).toBeCloseTo(4.54, 2);
    // Half black over white is rgb(127.5), 4.00:1 on white.
    expect(at({ color: "#000000", alpha: 0.5, over: "#FFFFFF" }, "#FFFFFF")).toBeCloseTo(4.0, 1);
  });

  it("measures a pair with card artwork at the artwork's built-in value", () => {
    const pale = structuredClone(beacon) as ThemePack;
    // Dark text on a cream table reads, but the cream card faces vanish on it.
    Object.assign(pale.modes.light!, { felt: "#F6F3EA", "felt-hi": "#F6F3EA", "felt-ink": "#000000" });
    expect(contrastFailures(pale).map(pairName)).toContain("card-face on felt");
  });

  it("fails a low-contrast mode, naming the pair and the ratio", () => {
    const flat = ok(pack());
    const failures = contrastFailures(flat);
    expect(failures.length).toBeGreaterThan(0);
    expect(failures[0].mode).toBe("light");
    expect(failures[0].ratio).toBeCloseTo(1, 5);
  });

  it("passes the first-party pack", () => {
    expect(contrastFailures(ok(beacon))).toEqual([]);
  });

  it.each(["light", "dark"] as const)("the first-party pack keeps quiet text apart from body text, %s", (mode) => {
    // Placeholders and disabled controls are drawn in ink-mute. The built-in pair is 2.96:1 in light.
    const quiet = { foreground: "ink-mute", background: "ink", required: 2.4, where: "" } as const;
    expect(pairRatio(quiet, beacon.modes[mode])).toBeGreaterThanOrEqual(quiet.required);
  });

  it("holds exactly these pairs to exactly these thresholds", () => {
    // Hand-written, not derived from GATED_PAIRS' own logic: this is the pinned
    // contract, so an edit that quietly drops a pair or loosens a threshold
    // shows up as a diff here.
    const pages = ["ground", "surface", "raised", "sunken"];
    const cloth = ["felt", "felt-hi"];
    const expected: [string, string[], number][] = [
      ...["ink", "ink-soft", "ink-mute", "link", "stop", "signal-text", "go", "action"].map(
        (t): [string, string[], number] => [t, pages, 4.5],
      ),
      ["line-strong", pages, 3],
      ["focus", pages, 3],
      ["focus-halo", ["focus", "action"], 3],
      ["ground", ["ink"], 4.5],
      ["surface", ["ink"], 4.5],
      ["dim-ink", ["dim-bg"], 4.5],
      ["ink", ["signal-wash", "stop-wash", "go at 14% over surface", "sunken at 92% over line-strong"], 4.5],
      ["signal-text", ["signal-wash"], 4.5],
      ["stop", ["stop-wash"], 4.5],
      ["go", pages.map((g) => `go at 16% over ${g}`), 4.5],
      ["action-ink", ["action", "action at 88% over ground", "go", "stop", "signal-text"], 4.5],
      ["go-ink", ["go"], 4.5],
      ["stop-solid-ink", ["stop-solid"], 4.5],
      ["stop-solid", ["ground", "surface", "raised"], 3],
      ["signal-on", ["signal", "signal-hi"], 4.5],
      ["#FFFFFF", ["line-strong"], 3],
      ["felt-ink", ["felt", "felt-hi", "felt-deep", "#FFFFFF at 18% over felt"], 4.5],
      ["felt-ink", cloth.map((c) => `#000000 at 32% over ${c}`), 4.5],
      ["felt-ink-soft", ["felt", "felt-hi", "felt-deep"], 4.5],
      ["felt-ink-soft", cloth.map((c) => `#000000 at 22% over ${c}`), 4.5],
      ...cloth.flatMap((c): [string, string[], number][] => [
        [`#FFFFFF at 60% over ${c}`, [c], 3],
        [`felt-ink-soft at 60% over #000000 at 16% over ${c}`, [`#000000 at 16% over ${c}`], 3],
      ]),
      ["#FFB8AC", cloth, 3],
      ["#FF9D8E", cloth, 3],
      ["felt-deep", ["felt-ink"], 4.5],
      ["signal", ["felt", "felt-hi", "felt-deep"], 3],
      ["focus-felt", ["felt", "felt-hi", "felt-deep"], 3],
      ["signal-on", ["felt-ink"], 3],
      ["card-face", cloth, 3],
      ["card-ink", ["signal"], 3],
      ["felt-ink", ["card-back"], 3],
      ["felt-ink-soft", ["card-back"], 3],
      ["felt-ink-soft at 90% over card-back", ["card-back"], 3],
    ];
    const want = expected.flatMap(([fg, bgs, min]) => bgs.map((bg) => `${fg} on ${bg} | ${min}`));
    expect(GATED_PAIRS.map((p) => `${pairName(p)} | ${p.required}`).sort()).toEqual(want.sort());
  });

  it("fails a pair sitting between the non-text floor and the text threshold", () => {
    // #8A8A8A on #FFFFFF measures ~3.45:1 (verified independently) - short
    // of the 4.5:1 body-text requirement but above the 3:1 non-text floor.
    // If ink/surface's `required` were ever weakened from 4.5 to 3, this ratio
    // would stop failing and this test would catch it.
    const p = pack();
    (p.modes as Record<string, Record<string, string>>).light.ink = "#8A8A8A";
    (p.modes as Record<string, Record<string, string>>).light.surface = "#FFFFFF";
    const built = ok(p);
    const ink = contrastFailures(built).find((f) => pairName(f) === "ink on surface");
    expect(ink?.ratio).toBeCloseTo(3.45, 2);
    expect(ink?.required).toBe(4.5);
  });
});

it("rejects a stop color that clears the boundary floor but not small text contrast", () => {
  const candidate = structuredClone(beacon) as ThemePack;
  candidate.modes.light!.stop = "#777777";
  expect(contrastFailures(candidate).some((failure) => failure.foreground === "stop" && failure.background === "sunken" && failure.required === 4.5)).toBe(true);
});

describe("applying and removing a pack", () => {
  const root = document.documentElement;
  beforeEach(() => {
    root.removeAttribute("style");
    document.querySelector("style[data-theme-pack]")?.remove();
  });

  it("writes every Tabletop token and every public color from the pack", () => {
    applyThemePack(ok(beacon), "light");
    for (const t of THEME_TOKENS) expect(tt(t)).toBe(beacon.modes.light[t]);
    for (const [name, t] of Object.entries(PUBLIC_COLORS)) expect(pub(name)).toBe(beacon.modes.light[t]);
    // Hand-checked: the page ground is the public `felt`, the main button its `accent`.
    expect([pub("felt"), pub("accent"), pub("brass")]).toEqual(["#DDE3EC", "#000000", "#573900"]);
  });

  it("keeps the stylesheet's own text fixed, whatever the pack says", () => {
    applyThemePack(ok(beacon), "light");
    const styles = document.querySelectorAll("style[data-theme-pack]");
    expect(styles).toHaveLength(1);
    expect(styles[0].textContent).toBe(':root:root:root [data-world="tabletop"] {}');
  });

  it("returns to the built-in tokens with nothing left behind", () => {
    applyThemePack(ok(beacon), "light");
    applyThemePack(null, "light");
    for (const t of THEME_TOKENS) expect(tt(t)).toBe("");
    for (const name of Object.keys(PUBLIC_COLORS)) expect(pub(name)).toBe("");
  });

  it("adds nothing to the page when no pack was ever applied", () => {
    applyThemePack(null, "light");
    expect(document.querySelector("style[data-theme-pack]")).toBeNull();
  });

  it("falls back to the built-in palette for a mode the pack does not declare", () => {
    const lightOnly = ok(pack());
    applyThemePack(lightOnly, "light");
    expect(tt("ink")).toBe("#123456");
    applyThemePack(lightOnly, "dark");
    expect(tt("ink")).toBe("");
    expect(pub("ink")).toBe("");
  });

  it("applies nothing, and does not throw, when the browser gives the rule no stylesheet", () => {
    // A proxy that tightens style-src blocks the rule; a throw here would blank the app on every load.
    vi.spyOn(HTMLStyleElement.prototype, "sheet", "get").mockReturnValue(null);
    onTestFinished(() => void vi.restoreAllMocks());
    expect(() => applyThemePack(ok(beacon), "light")).not.toThrow();
    for (const name of Object.keys(PUBLIC_COLORS)) expect(pub(name)).toBe("");
    expect(() => applyThemePack(null, "light")).not.toThrow();
  });

  it("never leaves half a palette applied", () => {
    applyThemePack(ok(beacon), "dark");
    applyThemePack(ok(beacon), "light");
    for (const t of THEME_TOKENS) expect(tt(t)).toBe(beacon.modes.light[t]);
  });
});

describe("installing and resetting", () => {
  beforeEach(() => {
    localStorage.clear();
    uninstallThemePack();
    document.documentElement.removeAttribute("style");
  });

  it("refuses a pack that fails the gate without an explicit acknowledgment", () => {
    expect(() => installThemePack(ok(pack()))).toThrow(/contrast/i);
    expect(installedThemePack()).toBeNull();
  });

  it("installs one that fails the gate when the failure is acknowledged", () => {
    installThemePack(ok(pack()), { acknowledgeContrast: true });
    expect(installedThemePack()?.id).toBe("test.pack");
  });

  it("survives a reload, so the reset affordance is always reachable", () => {
    installThemePack(ok(beacon));
    expect(parseThemePack(JSON.parse(localStorage.getItem("parley:theme-pack")!)).ok).toBe(true);
    expect(installedThemePack()?.id).toBe(ok(beacon).id);
  });

  it("ignores a stored pack that no longer validates", () => {
    localStorage.setItem("parley:theme-pack", JSON.stringify(pack({ manifest: 3 })));
    expect(installedThemePack()).toBeNull();
  });

  it("ignores a stored version 1 pack and removes it", () => {
    localStorage.setItem("parley:theme-pack", JSON.stringify(pack({ manifest: 1 })));
    expect(installedThemePack()).toBeNull();
    expect(localStorage.getItem("parley:theme-pack")).toBeNull();
  });

  it("uninstalling clears both the store and the applied palette", () => {
    installThemePack(ok(beacon));
    applyThemePack(installedThemePack(), "light");
    uninstallThemePack();
    expect(installedThemePack()).toBeNull();
    expect(tt("ink")).toBe("");
  });
});

describe("useThemePack", () => {
  beforeEach(() => {
    localStorage.clear();
    uninstallThemePack();
    document.documentElement.removeAttribute("style");
    document.documentElement.removeAttribute("data-theme");
  });

  it("applies the installed pack and resets on uninstall", () => {
    const { result } = renderHook(() => useThemePack());
    act(() => result.current.install(ok(beacon)));
    expect(tt("ink")).toBe(
      ok(beacon).modes.light!.ink,
    );
    expect(result.current.pack?.name).toBe(ok(beacon).name);
    act(() => result.current.uninstall());
    expect(tt("ink")).toBe("");
    expect(result.current.pack).toBeNull();
  });

  it("follows the document into a pinned dark palette", async () => {
    installThemePack(ok(beacon));
    renderHook(() => useThemePack());
    // The observer fires on a microtask, so the flush has to be awaited.
    await act(async () => document.documentElement.setAttribute("data-theme", "dark"));
    expect(tt("ink")).toBe(
      ok(beacon).modes.dark!.ink,
    );
  });
});
