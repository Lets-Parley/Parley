import assert from "node:assert/strict";
import { test } from "node:test";
import { renderRoadmap, verifyCurrentIssues } from "./roadmap.mjs";

const source = "# Roadmap\n\n" +
  "## Now\n\n### In flight\n\n- Tracking: [#101](https://github.com/lets-parley/parley/issues/101)\n\n" +
  "## Next\n\nSee [the guide](CONTRIBUTING.md).\n\n" +
  "## Completed\n\nOlder changes.\n";

test("generates the same priority sections and resolves source-relative links", () => {
  const generated = renderRoadmap(source);
  assert.equal(renderRoadmap(source), generated);
  assert.match(generated, /## Now\n\n### In flight/);
  assert.match(generated, /## Next\n\nSee \[the guide\]\(https:\/\/github\.com\/lets-parley\/parley\/blob\/main\/CONTRIBUTING\.md\)/);
  assert.doesNotMatch(generated, /Older changes/);
});

test("flags a closed current tracker and treats unavailable data as unverified", async () => {
  assert.equal(await verifyCurrentIssues(source, async (number) => ({ number, state: "open" })), 1);
  await assert.rejects(
    verifyCurrentIssues(source, async (number) => ({ number, state: "closed" })),
    /#101 is closed but still listed under Now/,
  );
  await assert.rejects(
    verifyCurrentIssues(source, async () => { throw new Error("HTTP 503"); }),
    /Could not verify #101 against GitHub: HTTP 503/,
  );
});
