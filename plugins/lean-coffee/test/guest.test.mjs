import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function guest() {
  const blocks = [];
  let input, output, stored;
  const put = value => blocks.push(JSON.stringify(value)) - 1;
  const hooks = {};
  const functions = {
    parley_kv_get(ptr) {
      assert.deepEqual(JSON.parse(blocks[ptr]), {scope: "meeting", key: "room"});
      return put({ok: true, data: {found: !!stored, value: stored?.toString("base64")}});
    },
    parley_kv_set(ptr) {
      const request = JSON.parse(blocks[ptr]);
      const data = Buffer.from(request.value, "base64");
      if (data.length > room.quota) return put({ok: false, error: "plugin storage quota exceeded"});
      stored = data;
      return put({ok: true});
    },
  };
  const room = {
    quota: Infinity,
    size: () => stored.length,
    read: () => JSON.parse(stored),
    act(action, body = {}, user = "member") {
      input = {session: "room", action, body, user};
      hooks.exports.on_session_action();
      return output;
    },
    view() {
      input = {session: "room"};
      hooks.exports.on_session_state();
      return output;
    },
  };
  runInNewContext(readFileSync(".build/guest.js", "utf8"), {
    module: hooks, atob, btoa, TextEncoder, TextDecoder,
    Host: {getFunctions: () => functions, inputString: () => JSON.stringify(input), outputString: s => output = JSON.parse(s)},
    Memory: {fromString: s => ({offset: blocks.push(s) - 1}), find: i => ({readString: () => blocks[i]})},
  });
  return room;
}

test("quota exhaustion preserves the ballot and permits closing and clearing", () => {
  const g = guest();
  assert.deepEqual(g.act("add-topic", {text: "☕ Café"}), {});
  assert.equal(g.view().topics[0].text, "☕ Café");
  g.act("open-voting");
  const before = g.view();
  g.act("set-ballot", {ids: ["t1"]});
  assert.deepEqual(g.view(), before);
  g.quota = g.size();
  assert.deepEqual(g.act("set-ballot", {ids: ["t1"]}, "other"), {refused: "conflict"});
  assert.deepEqual(g.act("close-voting"), {});
  assert.deepEqual(g.read().ballots, []);
  assert.equal(g.view().topics[0].score, 1);
  assert.deepEqual(g.act("finish-meeting"), {});
  assert.deepEqual(g.act("clear-meeting"), {});
  assert.ok(g.size() < 256);
  assert.deepEqual(g.read().topics, []);
});

test("multilingual room stays within the frame budget, including 50 seats", () => {
  const g = guest();
  const participants = Array.from({length: 50}, (_, i) => ({
    userId: String(i).padStart(36, "0"), name: "🍵".repeat(64), spectator: false, avatarHue: 359,
  }));
  for (const {userId} of participants.slice(0, 40)) {
    assert.deepEqual(g.act("add-topic", {text: "茶".repeat(160)}, userId), {});
  }
  g.act("open-voting");
  g.act("close-voting");
  g.act("start-topic", {id: "t1"});
  for (let i = 0; i < 40; i++) {
    const result = g.act("add-outcome", {topicId: "t1", type: "decision", text: "茶".repeat(240)});
    if (result.refused) {
      assert.equal(result.refused, "conflict");
      break;
    }
  }
  const state = g.view();
  assert.ok(state.outcomes.length > 0 && state.outcomes.length < 40);
  assert.ok(Buffer.byteLength(JSON.stringify(state)) <= 32768);
  const envelope = {participants, presence: participants.map(p => p.userId), title: "🍵".repeat(200), state};
  assert.ok(Buffer.byteLength(JSON.stringify(envelope)) + 1024 < 65536);
});
