// Fails when the demo outgrows its download budget, loses its security policy or a
// file it loads, or when any of it is in the app's build. Run it after `npm run build` and `npm run build:demo`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const BUDGET_KB = 300;
const POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'";
const web = fileURLToPath(new URL("..", import.meta.url));
const filesIn = (dir, type) =>
  readdirSync(join(web, dir), { recursive: true })
    .filter((name) => type.test(name))
    .map((name) => readFileSync(join(web, dir, name)));
const fail = (message) => {
  console.error(`check-demo-build: ${message}`);
  process.exitCode = 1;
};

const kb = filesIn("dist-demo/demo", /\.(js|css)$/).reduce((sum, file) => sum + gzipSync(file).length, 0) / 1000;
if (kb > BUDGET_KB) fail(`${kb.toFixed(1)} KB of compressed JavaScript and CSS, over the ${BUDGET_KB} KB budget`);

const page = readFileSync(join(web, "dist-demo/demo/index.html"), "utf8").replace(/\s+/g, " ");
if (!page.includes(`http-equiv="Content-Security-Policy" content="${POLICY}"`)) fail("the page's security policy is not the expected one");
for (const [, path] of page.matchAll(/(?:src|href)="\/(demo\/[^"]+)"/g)) {
  if (!existsSync(join(web, "dist-demo", path))) fail(`the page loads /${path}, which was not built`);
}

// Text from script.ts and room.ts that is in the demo and nowhere else.
const demo = filesIn("dist-demo/demo", /\.js$/);
const app = filesIn("dist", /\.js$/);
if (!app.length) fail("the app is not built, so there is nothing to look for the demo in");
for (const mark of ["plat-418", "the demo does not answer that"]) {
  if (!demo.some((file) => file.includes(mark))) fail(`"${mark}" is not in the demo, so looking for it in the app proves nothing`);
  if (app.some((file) => file.includes(mark))) fail(`the app's build contains the demo ("${mark}")`);
}

if (!process.exitCode) console.log(`check-demo-build: ${kb.toFixed(1)} of ${BUDGET_KB} KB`);
