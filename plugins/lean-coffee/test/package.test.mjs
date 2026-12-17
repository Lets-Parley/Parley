import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { readBundle } from "../../../sdk/plugin-sdk/src/bundle.js";

test("the distributed room has executable hooks, UI and host-enforced permissions", () => {
  const manifest = JSON.parse(readFileSync("manifest.json"));
  const { entries } = readBundle(readFileSync(`dist/lean-coffee-${manifest.version}.parley`));
  assert.deepEqual(JSON.parse(entries["manifest.json"]), manifest);
  assert.deepEqual(JSON.parse(entries["slots.json"]), ["room"]);
  assert.deepEqual(entries["ui.js"], readFileSync("ui.js"));
  new Script(entries["ui.js"].toString());
  const wasm = new WebAssembly.Module(entries["plugin.wasm"]);
  const names = WebAssembly.Module.exports(wasm).map(e => e.name);
  for (const hook of ["on_session_state", "on_session_action"]) assert.ok(names.includes(hook));
  const actions = manifest.kinds[0].actions;
  assert.equal(actions.length, 22);
  assert.ok(actions.every(a => a.verb === "POST"));
  assert.deepEqual(actions.filter(a => !a.facilitatorOnly).map(a => a.name).sort(), [
    "add-outcome", "add-topic", "delete-outcome", "delete-topic", "edit-outcome",
    "edit-topic", "set-action-done", "set-ballot", "set-check",
  ]);
});
