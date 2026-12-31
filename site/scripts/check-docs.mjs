import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const page = path => readFileSync(new URL(`../dist/${path}index.html`, import.meta.url), "utf8");
assert.ok(page("").includes('id="share-a-link-and-start-the-round"'));
const quick = page("quickstart/").split('class="sl-markdown-content"')[1].split('class="expressive-code"')[0];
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
