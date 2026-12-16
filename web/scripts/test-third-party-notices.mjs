import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const script = fileURLToPath(new URL("./write-third-party-notices.mjs", import.meta.url));
const fixture = mkdtempSync(join(tmpdir(), "parley-font-inventory-"));
try {
  cpSync(dist, fixture, { recursive: true });
  const lines = readFileSync(join(fixture, "third-party-notices", "fonts.tsv"), "utf8").trimEnd().split("\n");
  assert.ok(lines.some((line) => line.startsWith("embed-fonts/instrument-sans-400.woff2\t")));
  assert.ok(lines.some((line) => line.startsWith("embed-fonts/jetbrains-mono-400.woff2\t")));
  const [filename] = lines.find((line) => line.startsWith("assets/")).split("\t");
  const renamed = "assets/renamed-build-font.woff2";
  renameSync(join(fixture, filename), join(fixture, renamed));
  const run = () => spawnSync(process.execPath, [script, fixture], { encoding: "utf8" });
  const known = run();
  assert.equal(known.status, 0, known.stderr);
  const inventory = readFileSync(join(fixture, "third-party-notices", "fonts.tsv"), "utf8");
  assert.ok(inventory.includes(`${renamed}\t`));
  const unknown = "assets/unmapped.woff2";
  writeFileSync(join(fixture, unknown), "fixture that cannot match a reviewed font");
  const unknownResult = run();
  assert.equal(unknownResult.status, 1);
  assert.ok(unknownResult.stderr.includes(`unmapped distributed font: ${unknown}`));
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
