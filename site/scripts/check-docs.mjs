import { parse } from "parse5";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const page = path => readFileSync(new URL(`../dist/${path}index.html`, import.meta.url), "utf8");
const ids = new Set();
const heroLinks = new Set();
const contentLinks = new Set();
const closingLinks = new Set();
const headings = [];
let software;
function inspect(node, links) {
  const attrs = Object.fromEntries((node.attrs ?? []).map(a => [a.name, a.value]));
  const classes = attrs.class?.split(/\s+/) ?? [];
  if (classes.includes("hero")) links = heroLinks;
  if (classes.includes("sl-markdown-content")) links = contentLinks;
  if (classes.includes("home-end")) links = closingLinks;
  if (attrs.id) ids.add(attrs.id);
  if (node.tagName === "h1") headings.push(attrs.id);
  if (node.tagName === "a" && attrs.href) {
    links?.add(attrs.href);
    const url = new URL(attrs.href, "https://www.letsparley.io");
    assert.notEqual(url.hostname, "localhost", attrs.href);
    assert.doesNotMatch(url.pathname, /^\/demo(?:\/|$)/);
  }
  if (attrs.type === "application/ld+json") {
    const graph = JSON.parse(node.childNodes[0].value)["@graph"];
    software ||= graph?.find(item => item["@type"].includes("SoftwareApplication"));
  }
  node.childNodes?.forEach(child => inspect(child, links));
}
inspect(parse(page("")));
assert.deepEqual(headings, ["_top"]);
assert.ok(software?.softwareVersion);
for (const id of ["share-a-link-and-start-the-round", "the-first-screen-and-the-whole-sign-up",
  "whats-in-it", "what-parley-doesnt-do", "in-production", "choose-how-to-deploy-parley", "what-a-round-looks-like"]) {
  assert.ok(ids.has(id), "Missing homepage bookmark " + id);
}
for (const href of ["/quickstart/", "#what-a-round-looks-like", "#choose-how-to-deploy-parley"]) {
  assert.ok(heroLinks.has(href), "Missing hero link " + href);
}
assert.ok(closingLinks.has("/quickstart/"), "Missing closing deployment link");
for (const href of ["/quickstart/#the-short-way", "/quickstart/#on-your-own-machine"]) {
  assert.ok(contentLinks.has(href), "Missing installer link " + href);
}
const quick = page("quickstart/").split('class="sl-markdown-content"')[1].split(/<h2\b|<pre\b/)[0];
for (const id of ["the-short-way", "on-your-own-machine"]) {
  assert.ok(quick.includes(`href="#${id}"`), `Missing installer choice before commands: ${id}`);
}

if (process.env.GITHUB_ACTIONS) {
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  for (const [route, target] of [
    ["reference/api/", `blob/${sha}/internal/board/board.go`],
    ["known-limitations/", `tree/${sha}/internal/api`],
  ]) {
    assert.ok(page(route).includes(`/${target}"`), `Missing source link on ${route}: ${target}`);
  }
}
