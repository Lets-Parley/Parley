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

test("controls draw a focus ring and a disabled state", () => {
  for (const name of ["btn", "input"]) {
    assert.match(css, new RegExp(`\\.parley-${name}:focus-visible[^{]*\\{[^}]*outline: 2px solid var\\(--color-accent\\)`));
    assert.match(css, new RegExp(`\\.parley-${name}:disabled`));
  }
});
