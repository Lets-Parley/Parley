import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "parse5";
import leanCoffeeRelease from "../src/lean-coffee-release.json" with { type: "json" };

function* elements(node, tag) {
  if (node.tagName === tag) yield node;
  for (const child of node.childNodes ?? []) yield* elements(child, tag);
}

function downloadLinks(html, slug) {
  const sections = [...elements(parse(html), "div")]
    .filter(node => node.attrs.some(({ name, value }) => name === "data-plugin-download" && value === slug));
  assert.equal(sections.length, 1, `Expected one download section for ${slug}`);
  return [...elements(sections[0], "a")]
    .flatMap(node => node.attrs.filter(({ name }) => name === "href").map(({ value }) => value));
}

function checkoutSourceCommit(slug, manifest) {
  const options = { cwd: new URL("../../", import.meta.url), stdio: ["ignore", "pipe", "ignore"] };
  try {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], options).toString().trim();
    const committed = execFileSync("git", ["show", `${commit}:plugins/${slug}/manifest.json`], options);
    return committed.equals(manifest) ? commit : undefined;
  } catch {
    return undefined;
  }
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
    const expectedLinks = [];
    if (prebuilt) {
      const assets = `${repo}/releases/download/${tag}`;
      expectedLinks.push(
        `${assets}/${slug}-${version}.parley`,
        `${repo}/releases/tag/${tag}`,
        `${assets}/parley-plugin-signing.pub`,
        "/operations/plugins/#trust-a-publisher",
      );
    }
    assert.equal(listing.includes(`<code>${keyId}</code>`), prebuilt, "Signing key ID must match prebuilt availability");

    const expectedRef = prebuilt ? sourceCommit : expectedSourceCommit ?? checkoutSourceCommit(slug, rawManifest);
    if (expectedRef) {
      assert.match(expectedRef, /^[a-f0-9]{40}$/, "Expected an immutable source commit");
      expectedLinks.push(
        `${repo}/archive/${expectedRef}.zip`,
        `${repo}/tree/${expectedRef}/plugins/${slug}#build-and-test`,
        `${repo}/blob/${expectedRef}/LICENSE`,
        `${repo}/blob/${expectedRef}/plugins/${slug}/fonts/OFL.txt`,
      );
    } else {
      expectedLinks.push("/reference/build-your-first-plugin/");
      assert.ok(listing.includes("Use the source checkout that built this page"), "Missing build-from-checkout instructions");
    }
    const pageURL = `https://www.letsparley.io/plugins/${slug}/`;
    const normalize = hrefs => hrefs.map(href => new URL(href, pageURL).href).sort();
    assert.deepEqual(normalize(downloadLinks(listing, slug)), normalize(expectedLinks),
      `Unexpected links in the ${slug} download section`);

    assert.ok(listing.includes('href="/operations/plugins/#lean-coffee"'), "Missing manual admin install guide");
    assert.equal(listing.includes("Build and sign Lean Coffee from source for this version."), !prebuilt);
  }
  const codes = Array.from(listing.matchAll(/<code\b[^>]*>([^<]+)<\/code>/g), match => match[1]);
  for (const { capability, scope } of manifest.capabilities) {
    assert.ok(codes.includes(capability), `Missing ${capability}`);
    if (scope) assert.ok(codes.includes(scope), `Missing scope ${scope}`);
  }
}
console.log(`Plugin gallery checked ${pages.length} listing(s)`);
