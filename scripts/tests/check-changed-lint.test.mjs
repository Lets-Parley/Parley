import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("../../web/scripts/check-changed-lint.mjs", import.meta.url));

function fixture(t, original, changed) {
  const root = mkdtempSync(join(tmpdir(), "parley-lint-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const web = join(root, "web");
  mkdirSync(web);
  const file = join(web, "example.ts");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "lint-fixture@example.test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(file, original);
  git("add", "--", "web/example.ts");
  git("commit", "-m", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(file, changed);
  git("add", "--", "web/example.ts");
  git("commit", "-m", "candidate");
  const head = git("rev-parse", "HEAD");
  return {
    file,
    web,
    check(span) {
      const report = join(root, "report.json");
      writeFileSync(report, JSON.stringify({ diagnostics: [{
        filename: "example.ts",
        code: "eslint(no-unused-vars)",
        message: "fixture diagnostic",
        labels: [{ span }],
      }] }));
      const result = spawnSync(process.execPath, [checker, base, head, report], { cwd: web, encoding: "utf8" });
      assert.ifError(result.error);
      return result;
    },
  };
}

test("catches a diagnostic on the unchanged line next to a pure deletion", (t) => {
  const remaining = "const first = 1;\n// separator\n";
  const f = fixture(t, "const first = 1;\nconsole.log(first);\n// separator\n", remaining);
  const result = f.check({ offset: 6, length: 5, line: 1, column: 7 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /changed line or beside a deletion: example.ts:1:7/);
});

test("matches a multiline span after multibyte text and excludes its terminal newline", (t) => {
  const prefix = "// café 今日は\n";
  const original = prefix + "const a = (\n  1\n);\n";
  const changed = original.replace("  1", "  2");
  const f = fixture(t, original, changed);
  const offset = Buffer.byteLength(prefix);
  const firstLine = Buffer.byteLength("const a = (\n");
  const atBoundary = f.check({ offset, length: firstLine, line: 2, column: 1 });
  assert.equal(atBoundary.status, 0, atBoundary.stderr);
  const overlapping = f.check({ offset, length: firstLine + 1, line: 2, column: 1 });
  assert.equal(overlapping.status, 1);
  assert.match(overlapping.stderr, /changed line or beside a deletion: example.ts:2:1/);
  const wrongOffset = f.check({ offset: prefix.length, length: firstLine, line: 2, column: 1 });
  assert.notEqual(wrongOffset.status, 0);
  assert.match(wrongOffset.stderr, /Lint span does not match the selected head/);
});

test("refuses unstaged or untracked files in the lint checkout", (t) => {
  const changed = "const next = 2;\n";
  const f = fixture(t, "const next = 1;\n", changed);
  const hit = { offset: 6, length: 4, line: 1, column: 7 };
  writeFileSync(f.file, changed + "// local only\n");
  assert.match(f.check(hit).stderr, /clean checkout/);
  writeFileSync(f.file, changed);
  writeFileSync(join(f.web, "untracked.ts"), "const differentlyLinted = 1;\n");
  assert.match(f.check(hit).stderr, /clean checkout/);
});
