import assert from "node:assert/strict";
import { test } from "node:test";
import { renderRoadmap, verifyRoadmapIssues } from "./roadmap.mjs";

const source = "# Roadmap\n\n" +
  "## Now\n\n### In flight\n\n- Status: In Progress\n" +
  "- Tracking: [#101](https://github.com/lets-parley/parley/issues/101)\n\n" +
  "## Next\n\nSee [the guide](CONTRIBUTING.md).\n\n" +
  "## Completed\n\n### Older changes\n\n" +
  "- Tracking: [#100](https://github.com/lets-parley/parley/issues/100)\n";

test("generates the same priority sections and resolves source-relative links", () => {
  const generated = renderRoadmap(source);
  assert.equal(renderRoadmap(source), generated);
  assert.match(generated, /## Now\n\n### In flight/);
  assert.match(generated, /## Next\n\nSee \[the guide\]\(https:\/\/github\.com\/lets-parley\/parley\/blob\/main\/CONTRIBUTING\.md\)/);
  assert.doesNotMatch(generated, /Older changes/);
});

test("flags a closed current tracker and ignores completed history", async () => {
  const checked = [];
  const count = await verifyRoadmapIssues(source, async (number) => {
    checked.push(number);
    return { number, state: "open" };
  });
  assert.equal(count, 1);
  assert.deepEqual(checked, [101]);
  await assert.rejects(
    verifyRoadmapIssues(source, async (number) => ({ number, state: "closed" })),
    /#101 is closed but still tracked under Now/,
  );
});

test("treats unavailable issue data as unverified", async () => {
  await assert.rejects(
    verifyRoadmapIssues(source, async () => { throw new Error("HTTP 503"); }),
    /Could not verify #101 against GitHub: HTTP 503/,
  );
});

test("checks explicit statuses outside Now, including nested and multiline trackers", async () => {
  const published = source.replace("## Completed", [
    "### Tabletop",
    "",
    "#### Accepted slice",
    "",
    "- Status: Backlog",
    "- Tracking: [#102](https://github.com/lets-parley/parley/issues/102),",
    "  [#103](https://github.com/lets-parley/parley/issues/103)",
    "",
    "## Later",
    "",
    "### Another accepted slice",
    "",
    "- Status: Backlog",
    "- Tracking: [#104](https://github.com/lets-parley/parley/issues/104)",
    "",
    "## Completed",
  ].join("\n"));
  for (const [closed, area] of [[102, "Next"], [103, "Next"], [104, "Later"]]) {
    await assert.rejects(
      verifyRoadmapIssues(published, async (number) => ({ number, state: number === closed ? "closed" : "open" })),
      new RegExp("#" + closed + " is closed but still tracked under " + area),
    );
  }
  assert.equal(await verifyRoadmapIssues(published, async (number) => ({ number, state: "open" })), 4);
});

test("requires a tracker for explicit status in published work", async () => {
  const published = source.replace("## Completed", "### Undocumented\n\n- Status: Backlog\n\n## Completed");
  await assert.rejects(
    verifyRoadmapIssues(published, async (number) => ({ number, state: "open" })),
    /Status needs a Tracking issue under Next: Undocumented/,
  );
});
