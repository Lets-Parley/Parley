// Writes the notices for everything the production build ships, and fails when
// it ships a font without a known license. Vite has already written
// javascript-licenses.md for the bundled packages.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("..", import.meta.url));
const dist = process.argv[2] ?? join(web, "dist");
const out = join(dist, "third-party-notices");
const packages = ["geist", "geist-mono"];

const fontsIn = (dir) =>
  readdirSync(dir, { recursive: true })
    .filter((name) => /\.(woff2?|ttf|otf|eot|ttc)$/i.test(name))
    .sort()
    .map((name) => join(dir, name));
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

if (!existsSync(join(out, "javascript-licenses.md"))) {
  console.error("write-third-party-notices: Vite did not write javascript-licenses.md");
  process.exit(1);
}

// Match on bytes: Vite's filenames change with every build.
const known = new Map();
for (const name of packages) {
  const root = join(web, "node_modules/@fontsource-variable", name);
  for (const file of fontsIn(join(root, "files"))) known.set(digest(file), name);
  writeFileSync(join(out, `${name}-license.txt`), readFileSync(join(root, "LICENSE")));
}

const rows = fontsIn(dist).map((file) => [relative(dist, file), known.get(digest(file))]);
const unmapped = rows.filter(([, name]) => !name);
if (rows.length === 0 || unmapped.length > 0) {
  console.error(
    rows.length === 0
      ? "write-third-party-notices: no fonts in the build output"
      : `write-third-party-notices: no known license for ${unmapped.map(([file]) => file).join(", ")}`,
  );
  process.exit(1);
}

writeFileSync(
  join(out, "fonts.tsv"),
  ["file\tpackage\tlicense", ...rows.map(([file, name]) => `${file}\t@fontsource-variable/${name}\t${name}-license.txt`), ""].join("\n"),
);
writeFileSync(join(out, "NOTICE.txt"), readFileSync(join(web, "..", "NOTICE")));
