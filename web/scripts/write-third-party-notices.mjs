// Inventory the fonts that Vite actually emitted, including copied public files.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../", import.meta.url));
const dist = process.argv[2] ?? join(web, "dist");
const fontExtensions = new Set([".woff", ".woff2", ".ttf", ".otf", ".eot", ".ttc"]);
const isFont = (name) => fontExtensions.has(extname(name).toLowerCase());
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

const packages = [
  ["Geist", "@fontsource-variable/geist"],
  ["Geist Mono", "@fontsource-variable/geist-mono"],
  ["JetBrains Mono", "@fontsource/jetbrains-mono"],
];
const sources = new Map();
const licenses = new Map();
for (const [family, name] of packages) {
  const path = join(web, "node_modules", name);
  const { version } = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
  const fonts = join(path, "files");
  for (const filename of readdirSync(fonts).filter(isFont).sort()) {
    const hash = digest(join(fonts, filename));
    sources.set(hash, { family, source: `${name}@${version}/files/${filename}` });
  }
  licenses.set(family, readFileSync(join(path, "LICENSE"), "utf8"));
}

// The embed font comes from the separately locked site package. The Docker
// web build can verify the copied bytes without installing site dependencies.
sources.set("9a91efaa3599a6ef01b2f49e9ec670e3a2f39baeef09c73198f1052cf3bb0850", {
  family: "Instrument Sans",
  source: "@fontsource/instrument-sans@5.3.1/files/instrument-sans-latin-400-normal.woff2",
});
licenses.set("Instrument Sans", readFileSync(join(web, "licenses", "Instrument-Sans.txt"), "utf8"));

const outputFonts = readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && isFont(entry.name))
  .map((entry) => join(entry.parentPath, entry.name))
  .sort();
if (outputFonts.length === 0) throw new Error("no fonts found in the production output");
const rows = [["Distributed file", "Family", "Source file", "SHA-256", "License file"]];
const used = new Set();
for (const path of outputFonts) {
  const hash = digest(path);
  const match = sources.get(hash);
  if (!match) throw new Error(`unmapped distributed font: ${relative(dist, path)}`);
  used.add(match.family);
  rows.push([relative(dist, path), match.family, match.source, hash, `${match.family}.txt`]);
}

const out = join(dist, "third-party-notices");
if (!existsSync(join(out, "javascript-licenses.md"))) {
  throw new Error("Vite did not emit the bundled dependency notices");
}
mkdirSync(out, { recursive: true });
for (const family of used) {
  writeFileSync(join(out, `${family}.txt`), licenses.get(family));
}
writeFileSync(join(out, "fonts.tsv"), rows.map((row) => row.join("\t")).join("\n") + "\n");
writeFileSync(join(out, "NOTICE.txt"), readFileSync(join(web, "..", "NOTICE")));
