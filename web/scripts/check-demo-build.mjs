// Fails when the demo outgrows its download budget, or when any of it is in the
// app's build. Run it after `npm run build` and `npm run build:demo`.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const BUDGET_KB = 300;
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

// The second story's id is in the demo and nowhere else.
const MARK = "plat-418";
const hasMark = (dir) => filesIn(dir, /\.js$/).some((file) => file.includes(MARK));
if (!hasMark("dist-demo/demo")) fail(`"${MARK}" is not in the demo, so looking for it in the app proves nothing`);
if (hasMark("dist")) fail("the app's build contains the demo");

if (!process.exitCode) console.log(`check-demo-build: ${kb.toFixed(1)} of ${BUDGET_KB} KB`);
