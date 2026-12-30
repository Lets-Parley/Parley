import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

function check(t, links, emptyFolder) {
  const dist = mkdtempSync(join(tmpdir(), "parley-links-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  mkdirSync(join(dist, "guide"));
  if (emptyFolder) mkdirSync(join(dist, emptyFolder));
  writeFileSync(join(dist, "index.html"), '<h1 id="home">Home</h1>');
  writeFileSync(join(dist, "guide", "index.html"), '<h1 id="café">Guide</h1>' + links);
  writeFileSync(join(dist, "download.txt"), "example download");
  const script = fileURLToPath(new URL("./check-internal-links.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, dist], { encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

test("rejects and counts dead paths and fragments", (t) => {
  const result = check(t, [
    '<a href="/does-not-exist/">Missing page</a>',
    '<a href="/does-not-exist/">Same missing page</a>',
    '<a href="../?preview=1#missing">Missing fragment</a>',
  ].join("\n"));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\/guide\/ → \/does-not-exist\/ \(missing path\) ×2/);
  assert.match(result.stderr, /\/guide\/ → \/\?preview=1#missing \(missing fragment\) ×1/);
});

test("resolves index routes, queries, relative links and encoded fragments offline", (t) => {
  const result = check(t, [
    '<a href="#caf%C3%A9">Same page</a>',
    '<a href="/guide?preview=yes&amp;tab=poll#caf%C3%A9">Index route with query</a>',
    '<a href="/guide/index.html#caf%C3%A9">Index file</a>',
    '<a href="../#home">Relative link</a>',
    '<a href="https://www.letsparley.io/guide/#caf%C3%A9">Absolute internal URL</a>',
    '<a href="/download.txt">Static asset</a>',
    '<a href="//external.invalid/does-not-exist">External URL</a>',
    '<a href="mailto:example@example.invalid">Email</a>',
    '<a href="#top">Top of document</a>',
    '<pre>&lt;a href="/not-a-real-link/"&gt;</pre>',
  ].join("\n"));
  assert.equal(result.status, 0, result.stderr);
});

test("checks both branded hosts while ignoring unrelated hosts", (t) => {
  const result = check(t, [
    '<a href="http://www.letsparley.io/missing-on-www/">HTTP www</a>',
    '<a href="https://letsparley.io/guide/#missing-on-apex">HTTPS apex</a>',
    '<a href="//letsparley.io/guide/#caf%C3%A9">Valid apex link</a>',
    '<a href="https://letsparley.io.example.invalid/external-only/">Different host</a>',
  ].join("\n"));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing-on-www.*missing path/);
  assert.match(result.stderr, /missing-on-apex.*missing fragment/);
  assert.doesNotMatch(result.stderr, /external-only/);
});

test("lets links to the demo through only until its folder is added", (t) => {
  const link = '<a href="/demo/">Demo</a>';
  assert.equal(check(t, link).status, 0);
  assert.equal(check(t, '<a href="/demos/">Not the demo</a>').status, 1);
  assert.match(check(t, link, "demo").stderr, /\/demo\/ \(missing path\)/);
});
