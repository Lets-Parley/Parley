import type { Decorator, Preview } from "@storybook/react-vite";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/700.css";
import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/geist-mono/index.css";
import "../src/tokens.css";

// vitest.storybook.config.ts defines this per theme project; the dev server leaves it undefined.
declare const STORYBOOK_TEST_THEME: string | undefined;

// tokens.css keys the palette off <html data-theme>, so the toolbar sets that.
const withTheme: Decorator = (Story, { globals }) => {
  document.documentElement.dataset.theme = globals.theme === "dark" ? "dark" : "light";
  // The app's theme hook reads this too; a value left by an earlier story must not leak.
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  // Paint the canvas with the Tabletop ground (--tt-ground light/dark) without
  // scoping every story: each story still has to bring its own data-world.
  document.body.style.background = globals.theme === "dark" ? "#101216" : "#F3F4F6";
  return <Story />;
};

// axe has no focus-indicator rule, so every story checks that each Tabletop
// control it renders draws a :focus-visible ring (on itself, a parent or its
// first child) that differs from its rest state.
const ring = (el: Element | null) => {
  if (!el) return "";
  const cs = getComputedStyle(el);
  // A transparent outline (the forced-colors fallback) is not a visible ring.
  const outline = cs.outlineStyle === "none" || cs.outlineColor === "rgba(0, 0, 0, 0)" ? "" : `${cs.outlineColor} ${cs.outlineWidth}`;
  return `${outline}|${visibleShadow(cs.boxShadow)}`;
};
// Box-shadow layers that paint: a zero-alpha or zero-size layer is no ring.
function visibleShadow(shadow: string) {
  if (shadow === "none") return "";
  return shadow
    .split(/,(?![^(]*\))/)
    .map((l) => l.trim())
    .filter((l) => {
      const alpha = l.match(/rgba\([^)]*,\s*([\d.]+)\)/);
      if (alpha && Number(alpha[1]) === 0) return false;
      return /[1-9]/.test(l.replace(/rgba?\([^)]*\)/, "").replace(/inset/, ""));
    })
    .join(", ");
}
// WCAG ratio of two canvas-resolved colors, for the diamond mark check.
const rgbaOf = (c: string) => {
  const ctx = document.createElement("canvas").getContext("2d")!;
  ctx.fillStyle = c;
  ctx.fillRect(0, 0, 1, 1);
  return [...ctx.getImageData(0, 0, 1, 1).data];
};
const lum = (c: number[]) => {
  const [r, g, b] = c.slice(0, 3).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
// The first opaque background at or above el.
const backdrop = (el: Element) => {
  for (let n: Element | null = el; n; n = n.parentElement) {
    const c = rgbaOf(getComputedStyle(n).backgroundColor);
    if (c[3] === 255) return c;
  }
  return rgbaOf(getComputedStyle(document.body).backgroundColor);
};
const FOCUSABLE = 'a[href], summary, button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
// Read end states, not the first frame of a box-shadow transition.
const settle = (parts: (Element | null)[]) => {
  for (const p of parts) p?.getAnimations().forEach((a) => a instanceof CSSTransition && a.finish());
  return parts.map(ring);
};
const checkFocusRings: NonNullable<Preview["afterEach"]> = async ({ canvasElement, parameters }) => {
  const missing: string[] = [];
  const unreached: string[] = [];
  let checked = 0;
  // The marigold diamond must hold 3:1 against whatever it is drawn on.
  for (const path of canvasElement.ownerDocument.body.querySelectorAll('svg[data-icon="mark"] path')) {
    const r = contrast(rgbaOf(getComputedStyle(path).fill), backdrop(path.parentElement!));
    if (r < 3) throw new Error(`Diamond mark at ${r.toFixed(2)}:1 on its background`);
  }
  for (const el of canvasElement.ownerDocument.body.querySelectorAll<HTMLElement>(`[data-world="tabletop"] :is(${FOCUSABLE})`)) {
    // An inline box-shadow (a token specimen) cannot carry a :focus-visible state.
    if (!el.checkVisibility({ visibilityProperty: true }) || el.style.boxShadow) continue;
    // Behind an open modal dialog a control is inert and cannot take focus;
    // with dialogs stacked, only the last opened (topmost) one is live.
    const modal = [...document.querySelectorAll("dialog:modal")].pop();
    if (modal && !modal.contains(el)) continue;
    const parts = [el, el.parentElement, el.firstElementChild];
    (document.activeElement as HTMLElement | null)?.blur();
    const rest = settle(parts);
    el.focus({ focusVisible: true } as FocusOptions);
    // A visible, enabled control that cannot reach :focus-visible is a failure, not a skip.
    if (document.activeElement !== el || !el.matches(":focus-visible")) {
      unreached.push(el.outerHTML.slice(0, 120));
      continue;
    }
    checked++;
    const focused = settle(parts);
    el.blur();
    if (focused.every((r, i) => r === rest[i])) missing.push(el.outerHTML.slice(0, 120));
  }
  // A Tabletop story with nothing checked is vacuous unless it declares it has no controls.
  if (!checked && canvasElement.ownerDocument.querySelector('[data-world="tabletop"]') && parameters.focusCheck !== "no-controls")
    throw new Error('No Tabletop control was focus-checked; set parameters.focusCheck = "no-controls" if the story has none');
  if (unreached.length) throw new Error(`Never reached :focus-visible:\n${unreached.join("\n")}`);
  if (missing.length) throw new Error(`No :focus-visible ring on:\n${missing.join("\n")}`);
};

const preview: Preview = {
  decorators: [withTheme],
  afterEach: checkFocusRings,
  globalTypes: {
    theme: {
      description: "Color theme",
      toolbar: {
        title: "Theme",
        icon: "circlehollow",
        items: [
          { value: "light", title: "Light" },
          { value: "dark", title: "Dark" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: typeof STORYBOOK_TEST_THEME === "undefined" ? "light" : STORYBOOK_TEST_THEME },
  parameters: {
    a11y: { test: "error" },
    // The two widths every one-edge dialog story is read at; a file may add its own.
    viewport: {
      options: {
        phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        wide1440: { name: "Desktop 1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
      },
    },
  },
};

export default preview;
