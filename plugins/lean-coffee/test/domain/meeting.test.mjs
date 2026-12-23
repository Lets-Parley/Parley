import assert from "node:assert/strict";
import test from "node:test";
import { emptyMeeting, applyAction, projectMeeting, validateMeeting } from "../../domain/meeting.js";

function room(count = 1) {
  const m = emptyMeeting();
  function act(action, body = {}, user = "a", now = 0) {
    assert.deepEqual(applyAction(m, { action, body, user }, now), {}, action);
    assert.ok(validateMeeting(JSON.parse(JSON.stringify(m))), action);
  }
  function refuse(code, action, body = {}, user = "a") {
    const before = structuredClone(m);
    assert.deepEqual(applyAction(m, { action, body, user }, 0), { refused: code }, action);
    assert.deepEqual(m, before);
  }
  for (let i = 0; i < count; i++) act("add-topic", { text: "Topic " + i });
  return { m, act, refuse, ids: m.topics.map(t => t.id) };
}

function discussion(count) {
  const r = room(count);
  r.act("open-voting");
  r.act("close-voting");
  r.act("start-topic", { id: r.ids[0] });
  return r;
}

test("collection enforces ownership, text and topic limits and never recycles IDs", () => {
  const { m, act, refuse, ids: [id] } = room();
  refuse("forbidden", "edit-topic", { id, text: "overwrite", authorId: "a" }, "b");
  refuse("forbidden", "delete-topic", { id }, "b");
  for (const text of [" ", 42, "x".repeat(161)]) refuse("invalid", "add-topic", { text });
  act("edit-topic", { id, text: " changed " });
  assert.equal(m.topics[0].text, "changed");
  act("moderate-topic", { id }, "b");
  refuse("conflict", "open-voting");
  for (const user of ["a", "b", "c", "d"]) {
    for (let i = 0; i < 10; i++) act("add-topic", { text: "item" }, user);
    refuse("conflict", "add-topic", { text: "extra" }, user);
  }
  refuse("conflict", "add-topic", { text: "extra" }, "e");
  refuse("not-found", "delete-topic", { id });
});

test("private ballots can be replaced and withdrawn, ties keep collection order", () => {
  const { m, act, refuse, ids } = room(4);
  act("open-voting");
  refuse("conflict", "delete-topic", { id: ids[0] });
  const before = projectMeeting(m, 0);
  for (const invalid of [ids, [ids[0], ids[0]], ["missing"], null]) {
    refuse("invalid", "set-ballot", { ids: invalid });
  }
  act("set-ballot", { ids: ids.slice(0, 3) }, "private-voter");
  act("set-ballot", { ids: ids.slice(2) }, "private-voter");
  act("set-ballot", { ids: [ids[1]] }, "b");
  act("set-ballot", { ids: [] }, "b");
  assert.deepEqual(projectMeeting(m, 0), before);
  assert.equal("score" in before.topics[0], false);
  act("close-voting");
  assert.ok(!JSON.stringify(m).includes("private-voter"));
  assert.deepEqual(projectMeeting(m, 0).topics.map(t => [t.id, t.score]),
    [[ids[2], 1], [ids[3], 1], [ids[0], 0], [ids[1], 0]]);
  refuse("conflict", "set-ballot", { ids: [] });
  refuse("conflict", "start-topic", { id: ids[0] });
});

test("timer excludes pauses, time beyond expiry and checks, stale actions cannot affect extensions", () => {
  const { m, act, refuse } = discussion();
  const round = m.round;
  act("timer", { round, rev: 0, op: "pause" }, "a", 10000);
  assert.equal(projectMeeting(m, 60000).timer.remainingMs, 290000);
  act("timer", { round, rev: 1, op: "resume" }, "a", 60000);
  assert.equal(projectMeeting(m, 70000).topics[0].elapsedMs, 20000);
  act("open-check", { round }, "a", 70000);
  const before = projectMeeting(m, 70000);
  refuse("invalid", "set-check", { round, choice: "other" });
  act("set-check", { round, choice: "continue" }, "private-voter");
  act("set-check", { round, choice: "move" }, "private-voter");
  act("set-check", { round, choice: "continue" });
  act("set-check", { round, choice: "none" });
  assert.deepEqual(projectMeeting(m, 90000), before);
  act("close-check", { round });
  assert.ok(!JSON.stringify(m).includes("private-voter"));
  assert.deepEqual(projectMeeting(m, 90000).result, { continue: 0, move: 1 });
  act("extend-topic", { round }, "a", 90000);
  assert.equal(projectMeeting(m, 90000).timer.remainingMs, 120000);
  assert.equal(projectMeeting(m, 230000).timer.remainingMs, 0);
  refuse("conflict", "open-check", { round });
  act("open-check", { round: m.round }, "a", 230000);
  refuse("conflict", "set-check", { round, choice: "move" });
  act("close-check", { round: m.round });
  assert.deepEqual(m.result, { continue: 0, move: 0 });
  refuse("conflict", "complete-topic", { round });
  act("complete-topic", { round: m.round });
  assert.equal(m.topics[0].elapsedMs, 140000);
  assert.equal(m.topics[0].extensions, 1);
  act("finish-meeting");
  refuse("conflict", "resume-meeting");
});

test("outcomes stay attached to the active topic, recap freezes them until resume or clear", () => {
  const { m, act, refuse, ids: [topicId, other] } = discussion(2);
  const item = { topicId, type: "action", text: "Fix", owner: "Sam" };
  refuse("conflict", "add-outcome", { ...item, topicId: other });
  refuse("invalid", "add-outcome", { ...item, owner: "x".repeat(65) });
  refuse("invalid", "add-outcome", { ...item, text: "x".repeat(241) });
  act("add-outcome", item);
  const id = m.outcomes[0].id;
  refuse("forbidden", "edit-outcome", { id, text: "overwrite" }, "b");
  refuse("forbidden", "delete-outcome", { id }, "b");
  refuse("forbidden", "set-action-done", { id, done: true }, "b");
  act("moderate-outcome", { id, text: "Deploy", owner: "Lee" }, "b");
  act("set-action-done", { id, done: true });
  const round = m.round;
  act("open-check", { round });
  act("close-check", { round });
  act("complete-topic", { round });
  refuse("conflict", "clear-meeting");
  act("finish-meeting");
  refuse("conflict", "delete-outcome", { id });
  assert.deepEqual(projectMeeting(m, 0).outcomes,
    [{ id, topicId, authorId: "a", type: "action", text: "Deploy", owner: "Lee", done: true }]);
  act("resume-meeting");
  act("moderate-outcome", { id, remove: true }, "b");
  assert.equal(m.outcomes.length, 0);
  act("finish-meeting");
  act("clear-meeting");
  assert.deepEqual(m, { ...emptyMeeting(), stage: "cleared" });
  refuse("conflict", "add-topic", { text: "new" });
});

test("storage rejects malformed records and unsupported versions", () => {
  const { m } = discussion();
  for (const bad of [null, {}, { ...m, schemaVersion: 2 }, { ...m, timer: null },
    { ...m, activeId: "missing" }, { ...m, topics: [null] }]) {
    assert.equal(validateMeeting(bad), false);
  }
});

test("full voting still permits replacing and withdrawing ballots", () => {
  const { act, refuse, ids, m } = room();
  act("open-voting");
  for (let i = 0; i < 200; i++) act("set-ballot", { ids }, "v" + i);
  refuse("conflict", "set-ballot", { ids });
  act("set-ballot", { ids }, "v0");
  act("set-ballot", { ids: [] }, "v1");
  act("set-ballot", { ids });
  act("close-voting");
  assert.equal(m.topics[0].score, 200);
});

test("decisions cannot be checked off and deletion frees outcome space", () => {
  const { act, refuse, m } = discussion();
  const decision = { topicId: m.activeId, type: "decision", text: "Ship" };
  for (let i = 0; i < 40; i++) act("add-outcome", decision);
  refuse("conflict", "add-outcome", decision);
  const id = m.outcomes[0].id;
  refuse("invalid", "set-action-done", { id, done: true });
  act("delete-outcome", { id });
  act("add-outcome", decision);
  refuse("not-found", "edit-outcome", { id, text: "old" });
});

test("a delayed pause cannot undo a newer resume within one round", () => {
  const {act, refuse, m} = discussion();
  const pause = {round: m.round, rev: 0, op: "pause"};
  act("timer", pause);
  act("timer", {...pause, rev: 1, op: "resume"});
  refuse("conflict", "timer", pause);
});

test("storage cannot reuse an issued ID or restore content after clearing", () => {
  const {m} = room();
  assert.equal(validateMeeting({...m, sequence: 0}), false);
  assert.equal(validateMeeting({...m, stage: "cleared"}), false);
});

test("decisions cannot store hidden owner labels", () => {
  const {m, refuse} = discussion();
  refuse("invalid", "add-outcome", {type: "decision", topicId: m.activeId, text: "Ship", owner: "Lee"});
});
