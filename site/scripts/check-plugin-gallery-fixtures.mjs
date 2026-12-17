import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import release from "../src/lean-coffee-release.json" with { type: "json" };

if (process.env.CI !== "true") process.exit(0);

const repo = fileURLToPath(new URL("../../", import.meta.url));
const manifestPath = "plugins/lean-coffee/manifest.json";
const pagePath = "site/src/content/docs/plugins/lean-coffee.mdx";
const releasedManifest = readFileSync(new URL("./fixtures/lean-coffee-release-manifest.json", import.meta.url), "utf8");
assert.equal(createHash("sha256").update(releasedManifest).digest("hex"), release.manifestSha256);

const versionDrift = JSON.parse(releasedManifest);
versionDrift.version = `${Number.parseInt(release.version, 10) + 1}.0.0`;
const permissionsDrift = JSON.parse(releasedManifest);
permissionsDrift.capabilities.find(({ capability }) => capability === "kv").scope += "-gallery-fixture";
const manifestJSON = manifest => JSON.stringify(manifest, null, 2) + "\n";
const fixtures = [
  { name: "matching manifest", manifest: releasedManifest, availability: "prebuilt" },
  {
    name: "version mismatch", manifest: manifestJSON(versionDrift), availability: "source",
    unexpected: "https://github.com/Lets-Parley/Parley/releases/download/v99.0.0/other-plugin-9.9.9.parley",
  },
  {
    name: "same-version permissions mismatch", manifest: manifestJSON(permissionsDrift), availability: "source",
    unexpected: "https://github.com/Lets-Parley/Parley/releases/latest/download/new-publisher-key.pem",
  },
];

const temp = mkdtempSync(join(tmpdir(), "parley-gallery-"));
const checkout = join(temp, "checkout");
const site = join(checkout, "site");
const check = join(site, "scripts/check-plugin-gallery.mjs");

try {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  execFileSync("git", ["clone", "--quiet", "--shared", repo, checkout]);
  // Astro resolves component imports relative to the fixture root.
  cpSync(join(repo, "site/node_modules"), join(site, "node_modules"), {
    recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
  });

  for (const { name, manifest, availability, unexpected } of fixtures) {
    // npm already checked the rendered production pages against this manifest.
    if (manifest === readFileSync(join(repo, manifestPath), "utf8")) {
      console.log(`Plugin gallery fixture passed using the site build (${name})`);
      continue;
    }

    execFileSync("git", ["switch", "--quiet", "--detach", head], { cwd: checkout });
    writeFileSync(join(checkout, manifestPath), manifest);
    const page = readFileSync(join(checkout, pagePath), "utf8");
    const { version } = JSON.parse(manifest);
    writeFileSync(join(checkout, pagePath), `${page}\n\n**${version}** is the synthetic gallery fixture.\n`);
    execFileSync("git", ["add", manifestPath, pagePath], { cwd: checkout });
    execFileSync("git", ["-c", "user.name=Gallery Fixture", "-c", "user.email=gallery-fixture@example.invalid",
      "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", name], { cwd: checkout });
    const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" }).trim();

    const build = spawnSync(process.execPath, ["node_modules/astro/bin/astro.mjs", "build"], {
      cwd: site, encoding: "utf8",
    });
    assert.equal(build.status, 0, build.stderr + build.stdout);
    const args = [check, availability, sourceCommit];
    execFileSync(process.execPath, args, { cwd: site, stdio: "inherit" });

    if (unexpected) {
      const html = join(site, "dist/plugins/lean-coffee/index.html");
      const rendered = readFileSync(html, "utf8");
      writeFileSync(html, rendered.replace("</body>", `<a href="${unexpected}">Unexpected asset</a></body>`));
      const rejected = spawnSync(process.execPath, args, { cwd: site, encoding: "utf8" });
      assert.equal(rejected.status, 1, rejected.stderr);
      assert.match(rejected.stderr, /Unexpected release asset links in plugin detail/);
    }
    console.log(`Plugin gallery fixture passed (${name})`);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
