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
    "Shipped work is in the [completed section of the repository roadmap](" + repoRoot + "ROADMAP.md#completed)",
    "and on the [GitHub releases page](https://github.com/Lets-Parley/Parley/releases). See",
    "[Releases](/project/releases/) for release history.",
    "",
    "## Feature requests",
    "",
    "[Open an issue](https://github.com/lets-parley/parley/issues/new). Being discussed does not mean",
    "accepted; the status on the issue is the honest signal.",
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

export async function verifyRoadmapIssues(source, lookup) {
  const published = section(source, "Now", "Completed");
  const headings = [...published.matchAll(/^(#{2,6}) (.+)$/gm)];
  const issues = new Map();
  let area;
  let hasCurrentEntry = false;
  for (const [index, heading] of headings.entries()) {
    const [line, level, title] = heading;
    if (level === "##") area = title;
    const isCurrentEntry = area === "Now" && level === "###";
    hasCurrentEntry ||= isCurrentEntry;
    const entry = published.slice(heading.index + line.length, headings[index + 1]?.index);
    const tracking = entry.match(/^- Tracking:[^\n]*(?:\n {2,}\S[^\n]*)*/m)?.[0];
    if (!tracking) {
      if (isCurrentEntry || /^- Status:/m.test(entry)) {
        throw new Error("Status needs a Tracking issue under " + area + ": " + title);
      }
      continue;
    }
    const links = [...tracking.matchAll(/\[#(\d+)\]\(https:\/\/github\.com\/lets-parley\/parley\/issues\/\1\)/gi)];
    if (!links.length || links.length !== (tracking.match(/\[#/g) ?? []).length) {
      throw new Error("Invalid Tracking issue link under " + area + ": " + title);
    }
    for (const [, number] of links) {
      if (!issues.has(Number(number))) issues.set(Number(number), area);
    }
  }
  if (!hasCurrentEntry) throw new Error("The Now section has no tracked entries.");

  const problems = [];
  for (const [number, area] of issues) {
    try {
      const issue = await lookup(number);
      if (issue?.number !== number || issue.pull_request || !["open", "closed"].includes(issue.state)) {
        throw new Error("unexpected issue response");
      }
      if (issue.state === "closed") problems.push("#" + number + " is closed but still tracked under " + area);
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
  if (process.argv[2] === "--check-issues") {
    try {
      const count = await verifyRoadmapIssues(await readFile(sourcePath, "utf8"), githubIssue);
      console.log("Tracked roadmap issues are open (" + count + ")");
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  } else {
    await syncRoadmap();
  }
}
