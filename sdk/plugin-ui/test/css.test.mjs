import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "parley.css"),
  "utf8",
);

test("plugin-ui primitives are classes on host color tokens", () => {
  assert.match(css, /\.parley-btn\b/);
  assert.match(css, /\.parley-panel\b/);
  assert.match(css, /\.parley-input\b/);
  assert.match(css, /var\(--color-accent\)/);
  assert.match(css, /var\(--color-surface\)/);
  assert.match(css, /var\(--color-ink\)/);
});

// Only the colors cross the frame bridge, so any other property needs a fallback.
test("every property that is not a host color has a fallback", () => {
  const bare = [...css.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]);
  assert.deepEqual(bare.filter((name) => !name.startsWith("--color-")), []);
});

/** Every rule's [selector, declarations], with media and supports blocks opened up. */
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .flatMap((m) => m[1].split(/,(?![^(]*\))/).map((sel) => [sel.trim(), m[2]]));
const decls = (sel) => rules.filter(([s]) => s === sel).map(([, d]) => d).join(" ");

// (0,1,0): later in the file than the base class, so it wins there, and below a
// plugin's own class that comes after it. A bare .parley-btn:disabled is (0,2,0)
// and would beat that class.
test("state rules are no stronger than one class", () => {
  const states = rules.map(([s]) => s).filter((s) => /:(hover|active|focus-visible|disabled)/.test(s));
  assert.ok(states.length >= 6, states.join(" | "));
  for (const sel of states) assert.match(sel, /^:where\(\.parley-(btn|input)\):[a-z-]+$/);
  for (const name of ["btn", "input"]) {
    const base = rules.findIndex(([s]) => s === `.parley-${name}`);
    rules.forEach(([s], i) => s.startsWith(`:where(.parley-${name}):`) && assert.ok(i > base, s));
  }
});

test("controls draw focus, hover, press and disabled states", () => {
  for (const name of ["btn", "input"]) {
    assert.match(decls(`:where(.parley-${name}):focus-visible`), /outline: 2px solid var\(--color-accent\)/);
    assert.match(decls(`:where(.parley-${name}):focus-visible`), /outline-color: light-dark\(var\(--color-accent\), var\(--color-brass\)\)/);
    assert.match(decls(`:where(.parley-${name}):disabled`), /background: var\(--color-felt-deep\)/);
  }
  assert.match(decls(":where(.parley-input):focus-visible"), /border-color: var\(--color-ink\)/);
  assert.match(decls(":where(.parley-btn):hover"), /color-mix\(in oklab, var\(--color-accent\) 88%, var\(--color-felt\)\)/);
  assert.match(decls(":where(.parley-btn):active"), /transform: translateY\(2px\)/);
  assert.match(decls(":where(.parley-btn):disabled"), /transform: none/);
  // An unsupported function inside a var() declaration drops the whole color, so both sit behind @supports.
  assert.match(css, /@supports \(color: light-dark\(#000, #fff\)\) \{/);
});

test("touch and reduced motion are read from the device, never from the frame's width", () => {
  assert.match(css, /@media \(pointer: coarse\) \{\s*\.parley-btn,\s*\.parley-input \{\s*min-height: 44px;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.parley-btn \{\s*transition-duration: 1ms;/);
  assert.doesNotMatch(css, /(min|max)-width:/);
});
