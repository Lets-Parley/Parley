import { execFileSync } from "node:child_process";

export { VERIFIED_VERSION } from "./version.mjs";

export const revision = (() => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch (error) {
    if (process.env.GITHUB_ACTIONS) throw error;
    return "";
  }
})();
