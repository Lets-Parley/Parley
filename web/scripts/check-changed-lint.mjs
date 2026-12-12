import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [base, report] = process.argv.slice(2);
if (!base || !report) throw new Error("Usage: node scripts/check-changed-lint.mjs <base> <lint-report.json>");
const { diagnostics } = JSON.parse(readFileSync(report, "utf8"));
const changes = new Map();

function changedLines(file) {
  if (changes.has(file)) return changes.get(file);
  const diff = execFileSync("git", [
    "--literal-pathspecs", "diff", "--no-ext-diff", "--no-color", "--no-renames",
    "--unified=0", base, "--", file,
  ], { encoding: "utf8" });
  const ranges = [];
  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = Number(match[2] ?? 1);
    if (count) ranges.push([start, start + count - 1]);
  }
  changes.set(file, ranges);
  return ranges;
}

let failed = false;
for (const d of diagnostics) {
  const span = d.labels[0]?.span;
  const position = span ? `:${span.line}:${span.column}` : "";
  const detail = `${d.filename}${position} [${d.code}] ${d.message}`;
  console.log(detail);
  if (!span) continue;

  const ranges = changedLines(d.filename);
  if (!ranges.length) continue;
  // Oxlint spans use byte offsets. Match against the whole primary diagnostic
  // when an expression extends across multiple lines.
  const source = readFileSync(d.filename);
  let end = span.line;
  for (const byte of source.subarray(span.offset, span.offset + span.length)) {
    if (byte === 10) end++;
  }
  if (ranges.some(([first, last]) => first <= end && last >= span.line)) {
    console.error(`Lint diagnostic on a changed line: ${detail}`);
    failed = true;
  }
}
if (failed) process.exitCode = 1;
