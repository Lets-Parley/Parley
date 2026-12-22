import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const html = path => readFileSync(new URL(`../dist/${path}index.html`, import.meta.url), "utf8");
const gallery = html("plugins/");
assert.match(html(""), /href="\/plugins\/"/);
const pages = readdirSync(new URL("../src/content/docs/plugins/", import.meta.url))
  .filter(file => file !== "index.mdx" && file.endsWith(".mdx"))
  .map(file => file.slice(0, -4));
assert.ok(pages.includes("lean-coffee"));
for (const slug of pages) {
  const listing = html(`plugins/${slug}/`);
  assert.ok(gallery.includes(`href="/plugins/${slug}/"`), `Missing gallery link for ${slug}`);
  const manifest = JSON.parse(readFileSync(new URL(`../../plugins/${slug}/manifest.json`, import.meta.url)));
  assert.equal(manifest.name, slug);
  assert.ok(listing.includes(`<strong>${manifest.version}</strong>`), `Update version history for ${slug}`);
  for (const page of [gallery, listing]) {
    assert.ok(page.includes(`data-plugin="${slug}@${manifest.version}"`), `Missing listing for ${slug}`);
  }
  const codes = Array.from(listing.matchAll(/<code\b[^>]*>([^<]+)<\/code>/g), match => match[1]);
  for (const { capability, scope } of manifest.capabilities) {
    assert.ok(codes.includes(capability), `Missing ${capability}`);
    if (scope) assert.ok(codes.includes(scope), `Missing scope ${scope}`);
  }
  assert.ok(listing.includes(`${manifest.version} source ZIP`), `Update source download for ${slug}`);
  const pin = listing.match(/archive\/([0-9a-f]{40})\.zip/)?.[1];
  assert.ok(pin && listing.includes(`/tree/${pin}/plugins/${slug}`), `Match source and instructions for ${slug}`);
  assert.doesNotMatch(listing, /href="\/catalog\/?"/);
}
console.log(`Plugin gallery checked ${pages.length} listing(s)`);
