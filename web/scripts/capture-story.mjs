// Records one Storybook story as video at 390 and 1440 wide, theme on the URL.
// Usage: node scripts/capture-story.mjs <storybook-url> <story-id> <out-dir> [light|dark] [ms]
// Recipe (before/after): lib/motion/SWEEP.md.
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const [base, id, out, theme = "light", ms = "4000"] = process.argv.slice(2);
if (!base || !id || !out) {
  console.error("usage: capture-story.mjs <storybook-url> <story-id> <out-dir> [light|dark] [ms]");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const url = `${base.replace(/\/$/, "")}/iframe.html?id=${encodeURIComponent(id)}&viewMode=story&globals=theme:${theme}`;
const browser = await chromium.launch();
try {
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, recordVideo: { dir: out, size: { width, height } } });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForTimeout(Number(ms));
    const video = page.video();
    await ctx.close();
    const file = join(out, `${id}--${theme}--${width}.webm`);
    renameSync(await video.path(), file);
    console.log(file);
  }
} finally {
  await browser.close();
}
