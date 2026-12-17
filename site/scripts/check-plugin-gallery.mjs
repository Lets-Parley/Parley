import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import leanCoffeeRelease from "../src/lean-coffee-release.json" with { type: "json" };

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
  if (slug === "lean-coffee") {
    const repo = "https://github.com/Lets-Parley/Parley";
    const { tag, version, keyId, testedSourceCommit } = leanCoffeeRelease;
    const prebuilt = manifest.version === version;
    const availability = prebuilt ? "prebuilt" : "source";
    const label = prebuilt ? "Signed prebuilt bundle available" : "Available from source";
    for (const page of [gallery, listing]) {
      assert.ok(page.includes(`data-plugin="${slug}@${manifest.version}" data-availability="${availability}"`));
      assert.ok(page.includes(label), `Missing ${availability} availability text for ${slug}`);
    }
    const releaseURL = `${repo}/releases/tag/${tag}`;
    const assets = `${repo}/releases/download/${tag}`;
    for (const href of [releaseURL, `${assets}/${slug}-${version}.parley`, `${assets}/parley-plugin-signing.pub`]) {
      assert.equal(listing.includes(`href="${href}"`), prebuilt, `Unexpected release link state for ${href}`);
    }
    assert.equal(listing.includes(`<code>${keyId}</code>`), prebuilt, "Signing key ID must match prebuilt availability");
    const sourceZIP = prebuilt
      ? `${repo}/archive/${testedSourceCommit}.zip`
      : `${repo}/archive/refs/heads/main.zip`;
    assert.ok(listing.includes(`href="${sourceZIP}"`), "Missing matching source download");
    assert.ok(listing.includes('href="/operations/plugins/#lean-coffee"'), "Missing manual admin install guide");
    assert.equal(listing.includes("Build and sign Lean Coffee from source for this version."), !prebuilt);
  }
  const codes = Array.from(listing.matchAll(/<code\b[^>]*>([^<]+)<\/code>/g), match => match[1]);
  for (const { capability, scope } of manifest.capabilities) {
    assert.ok(codes.includes(capability), `Missing ${capability}`);
    if (scope) assert.ok(codes.includes(scope), `Missing scope ${scope}`);
  }
  assert.ok(listing.includes(`/tree/main/plugins/${slug}`));
  assert.doesNotMatch(listing, /href="\/catalog\/?"/);
}
console.log(`Plugin gallery checked ${pages.length} listing(s)`);
