import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "parse5";
import leanCoffeeRelease from "../src/lean-coffee-release.json" with { type: "json" };

function links(html) {
  const hrefs = [];
  function visit(node) {
    if (node.tagName === "a") {
      const href = node.attrs.find(({ name }) => name === "href");
      if (href) hrefs.push(href.value);
    }
    node.childNodes?.forEach(visit);
  }
  visit(parse(html));
  return hrefs;
}

function releaseAsset(href) {
  const path = decodeURIComponent(new URL(href, "https://www.letsparley.io").pathname);
  return /\.(?:parley|pub)$/i.test(path) || /\/releases\/(?:(?:latest\/)?download|assets)\//i.test(path);
}

const [expectedAvailability, expectedSourceCommit] = process.argv.slice(2);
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
  const rawManifest = readFileSync(new URL(`../../plugins/${slug}/manifest.json`, import.meta.url));
  const manifest = JSON.parse(rawManifest);
  assert.equal(manifest.name, slug);
  assert.ok(listing.includes(`<strong>${manifest.version}</strong>`), `Update version history for ${slug}`);
  for (const page of [gallery, listing]) {
    assert.ok(page.includes(`data-plugin="${slug}@${manifest.version}"`), `Missing listing for ${slug}`);
  }
  if (slug === "lean-coffee") {
    const repo = "https://github.com/Lets-Parley/Parley";
    const { tag, version, keyId, manifestSha256, sourceCommit } = leanCoffeeRelease;
    const digest = createHash("sha256").update(rawManifest).digest("hex");
    const prebuilt = manifest.version === version && digest === manifestSha256;
    const availability = prebuilt ? "prebuilt" : "source";
    if (expectedAvailability) assert.equal(availability, expectedAvailability);
    const label = prebuilt ? "Signed prebuilt bundle available" : "Available from source";
    for (const page of [gallery, listing]) {
      assert.ok(page.includes(`data-plugin="${slug}@${manifest.version}" data-availability="${availability}"`),
        `Wrong availability for ${slug}. Expected ${availability}`);
      assert.ok(page.includes(label), `Missing ${availability} availability text for ${slug}`);
    }
    assert.ok(gallery.includes(`aria-label="View Lean Coffee plugin · ${label}"`), "Missing accessible availability text");
    assert.deepEqual(links(gallery).filter(releaseAsset), [], "Unexpected release asset links in gallery");
    const detailLinks = links(listing);
    const assets = `${repo}/releases/download/${tag}`;
    const expectedAssets = prebuilt ? [`${assets}/${slug}-${version}.parley`, `${assets}/parley-plugin-signing.pub`] : [];
    assert.deepEqual(detailLinks.filter(releaseAsset), expectedAssets, "Unexpected release asset links in plugin detail");
    assert.equal(detailLinks.includes(`${repo}/releases/tag/${tag}`), prebuilt, "Wrong release link state");
    assert.equal(listing.includes(`<code>${keyId}</code>`), prebuilt, "Signing key ID must match prebuilt availability");

    const sourceArchives = detailLinks.filter(link => link.startsWith(`${repo}/archive/`));
    const expectedRef = prebuilt ? sourceCommit : expectedSourceCommit;
    if (expectedRef) {
      assert.deepEqual(sourceArchives, [`${repo}/archive/${expectedRef}.zip`], "Wrong source checkout");
    }
    for (const archive of sourceArchives) {
      const match = /\/archive\/([a-f0-9]{40})\.zip$/.exec(archive);
      assert.ok(match, `Mutable source archive ${archive}`);
      assert.ok(detailLinks.includes(`${repo}/tree/${match[1]}/plugins/${slug}#build-and-test`), "Source build link differs from the ZIP checkout");
    }
    if (!sourceArchives.length) {
      assert.ok(listing.includes("Use the source checkout that built this page"), "Missing build-from-checkout instructions");
    }
    assert.ok(listing.includes('href="/operations/plugins/#lean-coffee"'), "Missing manual admin install guide");
    assert.equal(listing.includes("Build and sign Lean Coffee from source for this version."), !prebuilt);
  }
  const codes = Array.from(listing.matchAll(/<code\b[^>]*>([^<]+)<\/code>/g), match => match[1]);
  for (const { capability, scope } of manifest.capabilities) {
    assert.ok(codes.includes(capability), `Missing ${capability}`);
    if (scope) assert.ok(codes.includes(scope), `Missing scope ${scope}`);
  }
  assert.doesNotMatch(listing, /href="\/catalog\/?"/);
}
console.log(`Plugin gallery checked ${pages.length} listing(s)`);
