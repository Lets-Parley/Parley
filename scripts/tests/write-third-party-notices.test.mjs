// Needs a finished `npm run build` in web/: it runs the script on a copy of dist.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const path = (name) => fileURLToPath(new URL(`../../web/${name}`, import.meta.url));

test("maps fonts by content and refuses an unknown one", () => {
  const dist = mkdtempSync(join(tmpdir(), "parley-notices-"));
  const run = () =>
    spawnSync(process.execPath, [path("scripts/write-third-party-notices.mjs"), dist], { encoding: "utf8" });
  const inventory = () => readFileSync(join(dist, "third-party-notices/fonts.tsv"), "utf8");
  try {
    cpSync(path("dist"), dist, { recursive: true });
    assert.match(inventory(), /^embed-fonts\/geist-latin-wght-normal\.woff2\t.*geist-license\.txt$/m);

    const [font] = inventory().match(/^assets\/\S+/m);
    renameSync(join(dist, font), join(dist, "assets/renamed.woff2"));
    assert.equal(run().status, 0);
    assert.match(inventory(), /^assets\/renamed\.woff2\t/m);

    writeFileSync(join(dist, "assets/unknown.woff2"), "not a font we know");
    const refused = run();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /no known license for assets\/unknown\.woff2/);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
