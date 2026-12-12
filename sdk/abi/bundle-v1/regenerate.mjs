import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadKey, pack, readBundle } from "../../plugin-sdk/src/bundle.js";

const fixtures = dirname(fileURLToPath(import.meta.url));
const wasmHeader = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

export function regenerateGoldenVectors(output) {
  const seed = loadKey(readFileSync(join(fixtures, "TEST-ONLY-signing.key"), "utf8"));
  for (const [folder, paddingSize, extraFiles] of [
    ["", 0, ["ui.js", "slots.json"]],
    ["large", 140_000, []],
  ]) {
    const input = join(fixtures, folder, "input");
    const padding = Buffer.alloc(paddingSize);
    for (let i = 0; i < padding.length; i++) {
      padding[i] = (7 * i) % 251;
    }

    const wasm = Buffer.concat([wasmHeader, padding]);
    const files = { "plugin.wasm": wasm };
    for (const name of extraFiles) files[name] = readFileSync(join(input, name));
    const bundle = pack(readFileSync(join(input, "manifest.json")), files, seed);

    const dest = join(output, folder);
    mkdirSync(join(dest, "input"), { recursive: true });
    writeFileSync(join(dest, "input", "plugin.wasm"), wasm, { flag: "wx" });
    writeFileSync(join(dest, "expected.parley"), bundle, { flag: "wx" });
    writeFileSync(join(dest, "expected.digest"), readBundle(bundle).digest + "\n", { flag: "wx" });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3) {
    console.error("Usage: node sdk/abi/bundle-v1/regenerate.mjs <output-directory>");
    process.exitCode = 1;
  } else {
    regenerateGoldenVectors(process.argv[2]);
  }
}
