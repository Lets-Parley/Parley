import type { Decorator, Preview } from "@storybook/react-vite";
import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/instrument-sans/700.css";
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
  return `${outline}|${cs.boxShadow}`;
};
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
// Read end states, not the first frame of a box-shadow transition.
const settle = (parts: (Element | null)[]) => {
  for (const p of parts) p?.getAnimations().forEach((a) => a instanceof CSSTransition && a.finish());
  return parts.map(ring);
};
const checkFocusRings: NonNullable<Preview["afterEach"]> = async ({ canvasElement }) => {
  const missing: string[] = [];
  const unreached: string[] = [];
  for (const el of canvasElement.ownerDocument.body.querySelectorAll<HTMLElement>(`[data-world="tabletop"] :is(${FOCUSABLE})`)) {
    // An inline box-shadow (a token specimen) cannot carry a :focus-visible state.
    if (!el.checkVisibility({ visibilityProperty: true }) || el.style.boxShadow) continue;
    // Behind an open modal dialog a control is inert and cannot take focus.
    const modal = document.querySelector("dialog:modal");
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
    const focused = settle(parts);
    el.blur();
    if (focused.every((r, i) => r === rest[i])) missing.push(el.outerHTML.slice(0, 120));
  }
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
  parameters: { a11y: { test: "error" } },
};

export default preview;
