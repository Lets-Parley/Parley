// Records one Storybook story as video at 390 and 1440 wide, theme on the URL.
// Usage: node scripts/capture-story.mjs <storybook-url> <story-id> <out-dir> [light|dark] [ms] [slow] [--allow-loop]
// The play-on-load must finish before the click; a story that never stops (a loop) fails unless --allow-loop.
// Each clip starts at a click on the story's Replay button (the load is trimmed off with ffmpeg), so
// frame 0 is the start of the motion. "slow" also writes a 0.5x copy, <name>--0.5x.webm.
// Recipe (before/after): lib/motion/SWEEP.md.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const allowLoop = process.argv.includes("--allow-loop");
const [base, id, out, theme = "light", ms = "4000", slow] = process.argv.slice(2).filter((a) => a !== "--allow-loop");
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args]);
if (!base || !id || !out) {
  console.error("usage: capture-story.mjs <storybook-url> <story-id> <out-dir> [light|dark] [ms] [slow] [--allow-loop]");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const url = `${base.replace(/\/$/, "")}/iframe.html?id=${encodeURIComponent(id)}&viewMode=story&globals=theme:${theme}`;
const browser = await chromium.launch();
try {
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, recordVideo: { dir: out, size: { width, height } } });
    const page = await ctx.newPage();
    const t0 = Date.now(); // the recording starts with the page, not the context
    await page.goto(url, { waitUntil: "networkidle" });
    const replay = page.getByRole("button", { name: "Replay" }).first();
    await replay.waitFor();
    // Let the play-on-load finish, so nothing from it is still on screen at frame 0.
    const settled = await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), null, { timeout: 20000 }).then(() => true, () => false);
    if (!settled) {
      console.error(`capture-story: ${id} at ${width}: animations still running after 20s; frame 0 may show the play-on-load.`);
      if (!allowLoop) {
        await ctx.close();
        process.exitCode = 1;
        break;
      }
    }
    await page.waitForTimeout(300);
    // Clicked in the page, so no actionability wait sits between the timestamp and the click.
    const clickAt = (Date.now() - t0) / 1000;
    await replay.evaluate((b) => b.click());
    await page.waitForTimeout(Number(ms));
    const video = page.video();
    await ctx.close();
    const raw = await video.path();
    const file = join(out, `${id}--${theme}--${width}.webm`);
    // Re-encoded, so the cut lands on the click rather than the nearest keyframe.
    ffmpeg("-ss", clickAt.toFixed(3), "-i", raw, "-c:v", "libvpx", "-b:v", "4M", "-an", file);
    rmSync(raw);
    console.log(file);
    if (slow) {
      const half = file.replace(/\.webm$/, "--0.5x.webm");
      ffmpeg("-i", file, "-filter:v", "setpts=2*PTS", "-c:v", "libvpx", "-b:v", "4M", "-an", half);
      console.log(half);
    }
  }
} finally {
  await browser.close();
}
