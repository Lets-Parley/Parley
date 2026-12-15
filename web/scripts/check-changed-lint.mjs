import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [baseRef, headRef, report] = process.argv.slice(2);
if (!baseRef || !headRef || !report) {
  throw new Error("Usage: node scripts/check-changed-lint.mjs <base> <head> <lint-report.json>");
}

function commit(ref) {
  return execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], {
    encoding: "utf8",
  }).trim();
}

const base = commit(baseRef);
const head = commit(headRef);
const tracked = spawnSync("git", ["diff", "--quiet", head, "--", "."], { stdio: "inherit" });
if (tracked.error || tracked.status > 1 || tracked.signal) {
  throw tracked.error ?? new Error("Could not compare the lint checkout with the selected head");
}
const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "--", "."]);
if (tracked.status === 1 || untracked.length) {
  throw new Error("Run lint in a clean checkout of the selected head");
}

const { diagnostics } = JSON.parse(readFileSync(report, "utf8"));
const changes = new Map();

function changedLines(file) {
  if (changes.has(file)) return changes.get(file);
  const diff = execFileSync("git", [
    "--literal-pathspecs", "diff", "--no-ext-diff", "--no-color", "--no-renames",
    "--unified=0", base, head, "--", file,
  ], { encoding: "utf8" });
  const ranges = [];
  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = Number(match[2] ?? 1);
    if (count) ranges.push([start, start + count - 1]);
    // In a pure deletion Git names the retained line immediately before it.
    else ranges.push([Math.max(1, start), start + 1]);
  }
  changes.set(file, ranges);
  return ranges;
}

function newlines(bytes) {
  let count = 0;
  for (const byte of bytes) {
    if (byte === 10) count++;
  }
  return count;
}

let failed = false;
let checked = 0;
let onChanged = 0;
for (const d of diagnostics) {
  const span = d.labels?.[0]?.span;
  const detail = `${d.filename}${span ? `:${span.line}:${span.column}` : ""} [${d.code}] ${d.message}`;
  console.log(detail);
  // A path or span the checker cannot resolve must fail, never skip.
  const found = spawnSync("git", ["--literal-pathspecs", "ls-files", "--error-unmatch", "--", d.filename], { stdio: "ignore" });
  if (found.error || found.status !== 0) throw new Error(`Lint diagnostic path is not a tracked file: ${detail}`);
  if (!span) throw new Error(`Lint diagnostic has no span: ${detail}`);
  checked++;

  const ranges = changedLines(d.filename);
  if (!ranges.length) continue;
  // Oxlint spans use byte offsets. The final newline belongs to the line it
  // terminates, so a diagnostic ending there does not touch the next line.
  const source = execFileSync("git", ["cat-file", "blob", `${head}:./${d.filename}`]);
  const { offset, length, line } = span;
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 ||
      offset + length > source.length || newlines(source.subarray(0, offset)) + 1 !== line) {
    throw new Error(`Lint span does not match the selected head: ${detail}`);
  }
  const end = line + newlines(source.subarray(offset, offset + Math.max(0, length - 1)));
  if (ranges.some(([first, last]) => first <= end && last >= line)) {
    console.error(`Lint diagnostic on a changed line or beside a deletion: ${detail}`);
    failed = true;
    onChanged++;
  }
}
console.log(`${checked} diagnostics checked, ${onChanged} on changed lines`);
if (failed) process.exitCode = 1;
