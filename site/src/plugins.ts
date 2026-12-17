import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { createHash } from "node:crypto";
import manifest from "../../plugins/lean-coffee/manifest.json";
import manifestSource from "../../plugins/lean-coffee/manifest.json?raw";
import release from "./lean-coffee-release.json";
import light from "./assets/lean-coffee-light.png";
import dark from "./assets/lean-coffee-dark.png";

const manifestSha256 = createHash("sha256").update(manifestSource).digest("hex");
const prebuilt = manifestSha256 === release.manifestSha256 && manifest.version === release.version
  ? release
  : undefined;

function checkoutSourceCommit() {
  const options: ExecFileSyncOptionsWithStringEncoding = { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] };
  try {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], options).trim();
    const committedManifest = execFileSync("git", ["show", `${commit}:plugins/lean-coffee/manifest.json`], options);
    return committedManifest === manifestSource ? commit : undefined;
  } catch {
    return undefined;
  }
}

export const listings = [{
  manifest,
  publisher: "Parley",
  origin: "Official",
  prebuilt,
  sourceCommit: prebuilt?.sourceCommit ?? checkoutSourceCommit(),
  summary: "Let the group rank topics, time each discussion and leave with a recap of decisions and assigned actions.",
  preview: { light, dark, alt: "A five-minute discussion on handoffs with a ranked agenda, a decision and an action assigned to Gus." },
}];
