// llms-small.txt is for tools with a small context window, so it has to stay
// short and still carry the pages that say what Parley is.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";

const dist = path => new URL(`../dist/${path}`, import.meta.url);
const LIMIT = 150_000;

const size = statSync(dist("llms-small.txt")).size;
assert.ok(size <= LIMIT, `llms-small.txt is ${size} bytes, over the ${LIMIT} limit; extend exclude in astro.config.mjs`);

const small = readFileSync(dist("llms-small.txt"), "utf8");
for (const page of ["index", "quickstart", "compare", "features/index", "known-limitations"]) {
  const source = readFileSync(new URL(`../src/content/docs/${page}.mdx`, import.meta.url), "utf8");
  // The homepage is headed by its hero title, which comes after `title`.
  const title = (source.match(/^  title: (.+)$/m) ?? source.match(/^title: (.+)$/m))[1].replace(/^"(.*)"$/, "$1");
  assert.ok(small.split("\n").includes(`# ${title}`), `llms-small.txt is missing ${page} ("${title}")`);
}

const links = Array.from(readFileSync(dist("llms.txt"), "utf8").matchAll(/\]\(https:\/\/www\.letsparley\.io\/([^)]+)\)/g), match => match[1]);
assert.ok(links.length > 0, "llms.txt links to nothing");
for (const link of links) assert.ok(existsSync(dist(link)), `llms.txt links to missing ${link}`);
console.log(`llms guard: ok (llms-small.txt ${size} bytes, ${links.length} links)`);
