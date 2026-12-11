import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
// The guest as the build makes it: board.js, then guest.js, in one script.
// RETRO_GUEST_SRC points at another copy of guest.js, for checking that a
// test can fail. The tracked file is never edited for that.
const source = readFileSync(join(dir, "board.js"), "utf8") + "\n" + readFileSync(process.env.RETRO_GUEST_SRC || join(dir, "guest.js"), "utf8");

const QUOTA = 'writing plugin key "board\u0000s1": plugin storage quota exceeded';

// One call into the guest with a fake host. `stored` is the document the
// store holds, as text; `setError` is what parley_kv_set refuses with.
function call(fn, input, { stored, boards = {}, setError, getError } = {}) {
  const sets = [];
  const gets = [];
  const blocks = [];
  const Memory = {
    fromString: (text) => ({ offset: blocks.push(text) - 1 }),
    find: (offset) => ({ readString: () => blocks[offset] }),
  };
  const answer = (env) => blocks.push(JSON.stringify(env)) - 1;
  const host = {
    parley_kv_get(offset) {
      const req = JSON.parse(blocks[offset]);
      gets.push(req);
      const value = Object.hasOwn(boards, req.key) ? boards[req.key] : req.key === input.session ? stored : undefined;
      return answer(getError ? { ok: false, error: getError } : { ok: true, data: value === undefined ? { found: false } : { found: true, value: Buffer.from(value, "utf8").toString("base64") } });
    },
    parley_kv_set(offset) {
      const req = JSON.parse(blocks[offset]);
      sets.push({ ...req, value: Buffer.from(req.value, "base64").toString("utf8") });
      return answer(setError ? { ok: false, error: setError } : { ok: true, data: { written: 1 } });
    },
  };
  let output;
  const Host = { getFunctions: () => host, inputString: () => JSON.stringify(input), outputString: (text) => (output = text) };
  const module = { exports: {} };
  runInContext(source, createContext({ module, Host, Memory, TextEncoder, TextDecoder, btoa, atob, Date }));
  module.exports[fn]();
  return { output: JSON.parse(output), sets, gets };
}

const act = (action, body, more) => call("on_session_action", { session: "s1", action, user: "alice", body }, more);

test("an accepted action is saved once and answered with nothing", () => {
  const { output, sets } = act("add-card", { columnId: "went-well", text: "saved" });
  assert.deepEqual(output, {});
  assert.equal(sets.length, 1);
  assert.deepEqual([sets[0].scope, sets[0].key], ["board", "s1"]);
  assert.equal(JSON.parse(sets[0].value).cards[0].text, "saved");
});

test("a declined action is answered with its code and the store is never written", () => {
  for (const [action, body, code] of [
    ["add-card", { columnId: "went-well", text: "" }, "invalid"],
    ["vote", { cardId: "c404" }, "not-found"],
    ["explode", {}, "invalid"],
  ]) {
    const { output, sets } = act(action, body);
    assert.deepEqual(output, { refused: code }, action);
    assert.equal(sets.length, 0, action);
  }
  const stored = JSON.stringify(JSON.parse(act("add-card", { columnId: "went-well", text: "bob's" }).sets[0].value)).replace('"alice"', '"bob"');
  const { output, sets } = act("delete-card", { cardId: "c1" }, { stored });
  assert.deepEqual(output, { refused: "forbidden" });
  assert.equal(sets.length, 0);
});

test("a store that is full declines the action; any other refusal by the host is a fault", () => {
  const { output, sets } = act("add-card", { columnId: "went-well", text: "one too many" }, { setError: QUOTA });
  assert.deepEqual(output, { refused: "conflict" });
  assert.equal(sets.length, 1, "the write was tried once");
  assert.throws(() => act("add-card", { columnId: "went-well", text: "x" }, { setError: "kv in scope \"board\": capability not granted" }), /capability not granted/);
  assert.throws(() => act("add-card", { columnId: "went-well", text: "x" }, { getError: "plugin is disabled" }), /plugin is disabled/);
});

test("a stored document that cannot be read is a fault, not an empty board", () => {
  assert.throws(() => act("vote", { cardId: "c1" }, { stored: "{not json" }), { name: "SyntaxError" });
  assert.throws(() => call("on_session_state", { session: "s1" }, { stored: "{not json" }), { name: "SyntaxError" });
  assert.throws(() => act("vote", { cardId: "c1" }, { stored: '{"columns":[]}' }), { name: "TypeError" });
});

test("the state is the redacted board, and reading it writes nothing", () => {
  const saved = act("add-card", { columnId: "went-well", text: "mine" }).sets[0].value;
  const { output, sets } = call("on_session_state", { session: "s1" }, { stored: saved });
  assert.equal(output.cards[0].text, "mine");
  assert.equal(JSON.stringify(output).includes("alice"), false);
  assert.equal(sets.length, 0);
});

test("only open actions are offered to space members, and a forged action cannot supply history", () => {
  const first = act("add-action", { text: "Keep the new check", owner: "Taylor" }).sets[0].value;
  const saved = act("add-action", { text: "Already done" }, { stored: first }).sets[0].value;
  const prior = JSON.parse(saved);
  prior.actionItems[1].done = true;
  const boards = { old: JSON.stringify(prior) };
  const spaceHistory = { previousSession: "old", ended: false };
  const state = call("on_session_state", { session: "s1", spaceHistory }, { boards });
  assert.equal(state.output.state, undefined);
  const publicState = call("on_session_state", { session: "s1" }, { boards });
  assert.deepEqual(publicState.gets.map((r) => r.key), ["s1"]);
  assert.deepEqual(publicState.output.actionItems, []);
  assert.equal(publicState.output.fromLastRetro, undefined);
  assert.deepEqual(state.output.spaceMemberState.fromLastRetro, [
    { id: "a1", text: "Keep the new check", owner: "Taylor", status: "open" },
  ]);
  assert.deepEqual(state.gets.map((r) => r.key), ["s1", "old"]);
  assert.deepEqual(state.sets, []);

  const guest = act("set-follow-up", { actionId: "a1", status: "carry", spaceHistory, previousSession: "old" }, { boards });
  assert.deepEqual(guest.output, { refused: "forbidden" });
  assert.deepEqual(guest.gets.map((r) => r.key), ["s1"]);
  assert.deepEqual(guest.sets, []);
});

test("a follow-up is saved only in the successor and keeps its original identity", () => {
  const boards = { old: act("add-action", { text: "Retire the patch", owner: "Taylor" }).sets[0].value };
  const decide = (session, previousSession, actionId, status, more = {}) => call("on_session_action", {
    session, action: "set-follow-up", user: "alice",
    body: { actionId, status, text: "Ignore fabricated text", owner: "Stranger" },
    spaceHistory: { previousSession, ended: false },
  }, { boards, ...more });

  const refused = decide("next", "old", "a1", "carry", { setError: QUOTA });
  assert.deepEqual(refused.output, { refused: "conflict" });
  const first = decide("next", "old", "a1", "carry");
  assert.deepEqual(first.output, {});
  assert.deepEqual(first.sets.map((r) => r.key), ["next"]);
  boards.next = first.sets[0].value;
  const retried = decide("next", "old", "a1", "carry");
  assert.deepEqual(retried.output, {});
  assert.deepEqual(retried.sets, []);
  const copied = JSON.parse(boards.next).followUps[0];
  assert.equal(copied.text, "Retire the patch");
  assert.equal(copied.owner, "Taylor");
  assert.deepEqual(copied.origin, { session: "old", actionId: "a1" });

  const closed = decide("third", "next", copied.id, "done");
  boards.third = closed.sets[0].value;
  assert.deepEqual(JSON.parse(boards.third).followUps[0].origin, copied.origin);
  const state = call("on_session_state", { session: "fourth", spaceHistory: { previousSession: "third" } }, { boards });
  assert.deepEqual(state.output.spaceMemberState.fromLastRetro, []);
  assert.equal(JSON.stringify(state.output).includes("Retire the patch"), false);

  const staleHost = call("on_session_state", { session: "next" }, { boards });
  assert.equal(JSON.stringify(staleHost.output).includes("Retire the patch"), false);
});

test("a restored board offers its accepted carryovers alongside a full legacy action list", () => {
  const source = act("add-action", { text: "Keep the accepted plan", owner: "Taylor" }).sets[0].value;
  const boards = { original: source };
  const update = (session, previousSession, actionId, status) => call("on_session_action", {
    session, action: "set-follow-up", user: "alice", body: { actionId, status },
    spaceHistory: { ended: false, previousSession },
  }, { boards });
  const copied = update("restored", "original", "a1", "carry");
  const restored = JSON.parse(copied.sets[0].value);
  // A version that predates history leaves followUps in storage and allows
  // thirty local actions. Model that saved shape without changing its copy.
  restored.actionItems = Array.from({ length: 30 }, (_, i) => ({
    id: "a" + (i + 2), text: "Local action " + (i + 1), owner: "", sourceIds: [], done: false,
  }));
  restored.nextId = 32;
  boards.restored = JSON.stringify(restored);
  const projection = (session, previousSession) => call("on_session_state",
    { session, spaceHistory: { ended: false, previousSession } }, { boards }).output.spaceMemberState;

  const current = projection("restored", "original");
  assert.equal(current.actionItems.length, 30);
  assert.equal(current.fromLastRetro[0].status, "carry");
  const next = projection("next", "restored").fromLastRetro;
  assert.equal(next.length, 31);
  assert.equal(next[0].text, "Keep the accepted plan");
  assert.equal(next[30].text, "Local action 30");

  for (const item of next.slice(0, 30)) {
    const accepted = update("next", "restored", item.id, "carry");
    assert.deepEqual(accepted.output, {});
    boards.next = accepted.sets[0].value;
  }
  const pending = next[30];
  assert.deepEqual(update("next", "restored", pending.id, "carry").output, { refused: "conflict" });
  boards.next = update("next", "restored", next[1].id, "done").sets[0].value;
  const recovered = update("next", "restored", pending.id, "carry");
  assert.deepEqual(recovered.output, {});
  const saved = JSON.parse(recovered.sets[0].value);
  assert.equal(saved.followUps.length, 31);
  assert.deepEqual(saved.followUps[0].origin, { session: "original", actionId: "a1" });
  assert.equal(saved.followUps.filter((item) => item.status === "carry").length, 30);
});
