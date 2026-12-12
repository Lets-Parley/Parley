import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sourcePath = new URL("../../ROADMAP.md", import.meta.url);
const outputPath = new URL("../src/content/docs/project/roadmap.mdx", import.meta.url);
const issueOrigin = "https://api.github.com/repos/Lets-Parley/Parley/issues/";
const repoRoot = "https://github.com/lets-parley/parley/blob/main/";

function section(markdown, from, until) {
  const source = markdown.replaceAll("\r\n", "\n");
  const start = source.indexOf("\n## " + from + "\n");
  const finish = source.indexOf("\n## " + until + "\n", start + 1);
  if (start === -1 || finish === -1) throw new Error("Missing roadmap sections: " + from + ", " + until);
  return source.slice(start + 1, finish).trim();
}

export function renderRoadmap(source) {
  const current = section(source, "Now", "Completed").replaceAll(
    /\]\((?![a-z]+:|[\/#])([^)\s]+)\)/gi,
    (_, path) => "](" + new URL(path, repoRoot).href + ")",
  );
  return [
    "---",
    "title: Roadmap",
    "description: Current priorities and accepted work from the Parley roadmap.",
    "---",
    "",
    "This page summarizes the [roadmap](" + repoRoot + "ROADMAP.md). See the",
    "[Parley Roadmap project](https://github.com/orgs/Lets-Parley/projects/1) for live status.",
    "",
    current,
    "",
    "## Completed",
    "",
    "The [completed work in the repository roadmap](" + repoRoot + "ROADMAP.md#completed)",
    "includes [kudos delivery](" + repoRoot + "ROADMAP.md#v0150) in v0.15.0. See [Releases](/project/releases/)",
    "for release history.",
    "",
  ].join("\n");
}

export async function syncRoadmap() {
  const generated = renderRoadmap(await readFile(sourcePath, "utf8"));
  const previous = await readFile(outputPath, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (previous !== generated) await writeFile(outputPath, generated);
}

export async function verifyCurrentIssues(source, lookup) {
  const now = section(source, "Now", "Next");
  const entries = now.split(/^### /m).slice(1);
  if (!entries.length) throw new Error("The Now section has no tracked entries.");
  const issues = new Set();
  for (const entry of entries) {
    const tracking = entry.match(/^- Tracking: \[#(\d+)\]\(https:\/\/github\.com\/lets-parley\/parley\/issues\/\1\)\s*$/im);
    if (!tracking) throw new Error("Current roadmap entry needs a Tracking issue: " + entry.split("\n", 1)[0]);
    issues.add(Number(tracking[1]));
  }

  const problems = [];
  for (const number of issues) {
    try {
      const issue = await lookup(number);
      if (issue?.number !== number || issue.pull_request || !["open", "closed"].includes(issue.state)) {
        throw new Error("unexpected issue response");
      }
      if (issue.state === "closed") problems.push("#" + number + " is closed but still listed under Now");
    } catch (error) {
      problems.push("Could not verify #" + number + " against GitHub: " + error.message);
    }
  }
  if (problems.length) throw new Error(problems.join("\n"));
  return issues.size;
}

async function githubIssue(number) {
  const headers = { Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = "Bearer " + process.env.GITHUB_TOKEN;
  const response = await fetch(issueOrigin + number, { headers, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv[2] === "--check-current") {
    try {
      const count = await verifyCurrentIssues(await readFile(sourcePath, "utf8"), githubIssue);
      console.log("Current roadmap issues are open (" + count + ")");
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  } else {
    await syncRoadmap();
  }
}
