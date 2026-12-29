import { expect, it, vi } from "vitest";
import { createRoom, type DemoRoom } from "./room";
import { SETUP as SCRIPT } from "./script";
import transcript from "./transcript.json";

const SETUP = { ...SCRIPT, id: "demo" };

type Recorded = { version: number; revealed: boolean; ended: boolean; state: { roundVersion: number; currentStoryId: string | null; stories: { id: string }[] } };
type Step = { name: string; actor: string; method: string; action: string; body?: unknown; status: number; error?: string; room?: Recorded };

const FACILITATOR = "$you";
const byText = (a: unknown, b: unknown) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);

function recordedRoom() {
  return createRoom({
    id: "demo",
    title: "Demo",
    people: Object.entries(transcript.people).map(([userId, name]) => ({ userId, name, avatarHue: 0 })),
    stories: transcript.stories,
  });
}

/** The room as the transcript writes it, voters and votes sorted: the server promises no order for either. */
function read(room: DemoRoom, since: number) {
  const { version, revealed, endedAt, state } = room.snapshot();
  const stories = state.stories.map((story) => ({
    ...story,
    votedUserIds: [...story.votedUserIds].sort(byText),
    ...(story.votes && { votes: [...story.votes].sort(byText) }),
  }));
  return { version: version - since, revealed, ended: endedAt !== null, state: { ...state, stories } };
}

/** An expected room filled in with the fields the transcript states once. */
function whole(room: Recorded) {
  const stories = room.state.stories.map((story) => ({
    ...transcript.always.story,
    ...transcript.stories.find((added) => added.id === story.id),
    ...story,
  }));
  return { ...room, state: { ...transcript.always.state, ...room.state, stories } };
}

/**
 * TestDemoTranscript in internal/api plays the same file against the real
 * handlers, so the two rooms cannot come apart without a failure on one side.
 */
it("answers the recorded requests as the server does", () => {
  // Steps cut by mistake would otherwise leave this test passing on less.
  expect(transcript.steps.length).toBeGreaterThanOrEqual(59);
  const room = recordedRoom();
  const since = room.snapshot().version;
  let want = whole(transcript.start);
  expect(read(room, since)).toEqual(want);
  for (const step of transcript.steps as Step[]) {
    const path = `/api/sessions/demo${step.action && `/actions/${step.action}`}`;
    const reply = step.actor === FACILITATOR ? room.answer(step.method, path, step.body ?? undefined) : room.vote(step.actor, step.body as object);
    expect(reply, step.name).toEqual(step.error ? { status: step.status, body: { error: step.error } } : { status: step.status });
    // A step that lists no room is one that must leave it alone.
    if (step.room) want = whole(step.room);
    expect(read(room, since), step.name).toEqual(want);
  }
});

it("plays the recorded stories in the demo", () => {
  const named = (stories: { ref: string; title: string; notes: string }[]) => stories.map(({ ref, title, notes }) => ({ ref, title, notes }));
  expect(named(SETUP.stories)).toEqual(named(transcript.stories));
});

it("gives nothing away about a card before the reveal", () => {
  const [low, high] = ["1", "34"].map((value) => {
    const room = createRoom(SETUP);
    room.vote("yolanda", { storyId: "plat-412", value });
    return room;
  });
  const seen = (room: DemoRoom) => ({ ...room.snapshot(), serverTime: "" });
  expect(seen(low)).toEqual(seen(high));
  for (const room of [low, high]) room.answer("POST", "/api/sessions/demo/actions/reveal", { storyId: "plat-412" });
  expect(seen(low)).not.toEqual(seen(high));
});

it("seats everyone, with no Jira connection and nothing to throw", () => {
  const { participants, presence, ...env } = createRoom(SETUP).snapshot();
  expect(env).toMatchObject({ facilitatorId: "you", facilitatorConnected: true, orgSlug: "", throwsEnabled: false });
  expect(participants.map((person) => person.spectator)).toEqual([false, false, false, false, false]);
  expect(presence).toEqual(participants.map((person) => person.userId));
});

it("tells its readers only when something changes", () => {
  const room = createRoom(SETUP);
  const listener = vi.fn();
  const unsubscribe = room.subscribe(listener);
  const before = room.snapshot();
  room.vote("kyle", { storyId: "plat-412", value: "not a card" });
  expect(listener).not.toHaveBeenCalled();
  expect(room.snapshot()).toBe(before);
  room.vote("kyle", { storyId: "plat-412", value: "5" });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(room.snapshot()).not.toBe(before);
  unsubscribe();
  room.vote("kyle", { storyId: "plat-412", value: "8" });
  expect(listener).toHaveBeenCalledTimes(1);
});

it("serves the room and an empty plugin list", () => {
  const room = createRoom(SETUP);
  expect(room.answer("GET", "/api/sessions/demo")).toEqual({ status: 200, body: room.snapshot() });
  expect(room.answer("GET", "/api/sessions/demo/plugins/panels")).toEqual({ status: 200, body: [] });
});

it.each([
  ["another room", "GET", "/api/sessions/other", undefined],
  ["a new story", "POST", "/api/sessions/demo/actions/stories", { title: "New" }],
  ["the room's settings", "PATCH", "/api/sessions/demo/actions/config", { autoReveal: true }],
  ["the wrong method", "PUT", "/api/sessions/demo/actions/vote", { storyId: "plat-412", value: "5" }],
  ["a new title", "PATCH", "/api/sessions/demo/actions/story", { storyId: "plat-412", title: "New" }],
  ["clearing an estimate", "PATCH", "/api/sessions/demo/actions/story", { storyId: "plat-412", estimate: "" }],
  ["another way to accept an estimate", "PATCH", "/api/sessions/demo/actions/story", { storyId: "plat-412", estimate: "5", acceptanceMode: "other" }],
  ["leaving a story unestimated", "POST", "/api/sessions/demo/actions/select", { storyId: "plat-412", leaveUnestimated: true }],
])("answers 404 to %s", (_, method, path, body) => {
  const room = createRoom(SETUP);
  const before = room.snapshot();
  expect(room.answer(method, path, body).status).toBe(404);
  expect(room.snapshot()).toBe(before);
});
