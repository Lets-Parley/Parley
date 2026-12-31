import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heroOf } from "../components/ResultsPanel";
import type { DemoRoom } from "./room";
import { createDemo, GUIDE } from "./script";

const FIRST_STORY = "plat-412";
const SECOND_STORY = "plat-418";
/** Longer than a round of teammates takes. */
const ROUND_MS = 4500;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const onTable = (room: DemoRoom) => room.snapshot().state.stories.find((story) => story.id === room.snapshot().state.currentStoryId)!;

/** Sends a request the way the poker room does, naming the round it saw. */
function send(room: DemoRoom, action: "vote" | "reveal" | "reset" | "select", body: object = {}) {
  const { state } = room.snapshot();
  const reviewed = { storyId: state.currentStoryId, expectedRoundVersion: state.roundVersion };
  const seen = action === "select" ? { expectedCurrentStoryId: state.currentStoryId ?? "", expectedRoundVersion: state.roundVersion } : reviewed;
  expect(room.answer("POST", `/api/sessions/${room.snapshot().id}/actions/${action}`, { ...seen, ...body })).toEqual({ status: 204 });
}

const end = (room: DemoRoom) => room.answer("DELETE", `/api/sessions/${room.snapshot().id}`);

/** A demo whose teammates have sat down. */
function startDemo() {
  const demo = createDemo();
  return { ...demo, stop: demo.play() };
}

/** The value the room offers to save, once everyone has played and the cards are up. */
function offered(room: DemoRoom, card: string | null) {
  if (card) send(room, "vote", { value: card });
  vi.advanceTimersByTime(ROUND_MS);
  send(room, "reveal");
  return heroOf(onTable(room).results!, room.snapshot().state.deck.values).save;
}

describe.each(["1", "2", "3", "5", "8", "13", "21", "34", "?", "coffee", null])("when the visitor plays %s", (card) => {
  it("offers 5, then 8, then 3", () => {
    const { room } = startDemo();
    expect(offered(room, card)).toBe("5");
    send(room, "reset");
    expect(offered(room, card)).toBe("8");
    send(room, "select", { storyId: SECOND_STORY });
    expect(offered(room, card)).toBe("3");
    send(room, "reset");
    expect(offered(room, card)).toBe("3");
  });
});

it("seats the teammates' cards one at a time, Yolanda's last", () => {
  const { room } = startDemo();
  const order: string[][] = [];
  room.subscribe(() => order.push(onTable(room).votedUserIds));
  vi.advanceTimersByTime(ROUND_MS);
  expect(order).toEqual([["kyle"], ["kyle", "meghan"], ["kyle", "meghan", "derek"], ["kyle", "meghan", "derek", "yolanda"]]);
});

describe("cards still to come", () => {
  /** Starts a round and stops it once Kyle has played and the others have not. */
  function partWay() {
    const demo = startDemo();
    vi.advanceTimersByTime(1000);
    expect(onTable(demo.room).votedUserIds).toEqual(["kyle"]);
    return demo;
  }

  it("are dropped by a reveal", () => {
    const { room } = partWay();
    send(room, "reveal");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("are dropped when the room ends", () => {
    const { room } = partWay();
    end(room);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("are dropped when the page closes the demo", () => {
    const { room, stop } = partWay();
    stop();
    vi.advanceTimersByTime(ROUND_MS);
    expect(onTable(room).votedUserIds).toEqual(["kyle"]);
  });

  it.each([
    ["a reset", (room: DemoRoom) => send(room, "reset")],
    ["dealing another story", (room: DemoRoom) => send(room, "select", { storyId: SECOND_STORY })],
  ])("start over after %s", (_, change) => {
    const { room } = partWay();
    const refused = vi.fn();
    const vote = room.vote;
    room.vote = (who, req) => {
      const reply = vote(who, req);
      if (reply.status !== 204) refused();
      return reply;
    };
    change(room);
    // Meghan's card for the old round was due now, and Kyle's for the new one is not.
    vi.advanceTimersByTime(800);
    expect(onTable(room).votedUserIds).toEqual([]);
    vi.advanceTimersByTime(ROUND_MS);
    expect(onTable(room).votedUserIds).toHaveLength(4);
    expect(refused).not.toHaveBeenCalled();
  });
});

it("seats the teammates again after they were sent away", () => {
  // React's StrictMode runs an effect, its cleanup, and the effect again.
  const { room, play, stop } = startDemo();
  stop();
  play();
  vi.advanceTimersByTime(ROUND_MS);
  expect(onTable(room).votedUserIds).toEqual(["kyle", "meghan", "derek", "yolanda"]);
});

it("gives every room its own id", () => {
  const first = createDemo().room.snapshot().id;
  vi.advanceTimersByTime(1);
  expect(createDemo().room.snapshot().id).not.toBe(first);
});

it("keeps the cards on a story that is dealt again", () => {
  const { room } = startDemo();
  vi.advanceTimersByTime(ROUND_MS);
  send(room, "select", { storyId: SECOND_STORY });
  send(room, "select", { storyId: FIRST_STORY });
  expect(onTable(room).votedUserIds).toEqual(["kyle", "meghan", "derek", "yolanda"]);
});

describe("the guide", () => {
  const withoutButton = (guide: typeof GUIDE.start) => ({ ...guide, canVoteAgain: false });

  it("follows a whole round", () => {
    const { room, guide } = startDemo();
    expect(guide()).toBe(GUIDE.start);
    vi.advanceTimersByTime(ROUND_MS);
    expect(guide()).toBe(GUIDE.start);
    send(room, "reveal");
    expect(guide()).toBe(GUIDE.reason);
    send(room, "reset");
    expect(guide()).toEqual(withoutButton(GUIDE.reason));
    vi.advanceTimersByTime(ROUND_MS);
    send(room, "reveal");
    expect(guide()).toBe(GUIDE.moved);
    send(room, "select", { storyId: SECOND_STORY });
    expect(guide()).toBe(GUIDE.next);
    vi.advanceTimersByTime(ROUND_MS);
    send(room, "reveal");
    expect(guide()).toBe(GUIDE.unsure);
    end(room);
    expect(guide()).toBe(GUIDE.ended);
  });

  it("gives Yolanda's reason after an early reveal, before anyone moves to 8", () => {
    const { room, guide } = startDemo();
    vi.advanceTimersByTime(1000);
    send(room, "reveal");
    expect(guide()).toBe(GUIDE.early);
    send(room, "reset");
    expect(guide()).toBe(GUIDE.next);
    expect(offered(room, null)).toBe("5");
    expect(guide()).toBe(GUIDE.reason);
  });

  it("does not offer to save a round that is over", () => {
    const { room, guide } = startDemo();
    for (let round = 0; round < 2; round++) {
      offered(room, null);
      send(room, "reset");
    }
    expect(guide()).toBe(GUIDE.next);
  });

  it("explains the unsure card and the break while they are on the table", () => {
    const { room, guide } = startDemo();
    send(room, "select", { storyId: SECOND_STORY });
    offered(room, null);
    expect(onTable(room).votes!.map((vote) => vote.value)).toEqual(expect.arrayContaining(["?", "coffee"]));
    expect(guide()).toBe(GUIDE.unsure);
    send(room, "reset");
    expect(guide()).toBe(GUIDE.next);
  });

  function save(room: DemoRoom, estimate: string) {
    const { state, id } = room.snapshot();
    const { id: storyId, contentRevision, scopeRevision } = onTable(room);
    room.answer("PATCH", `/api/sessions/${id}/actions/story`, {
      storyId, estimate, acceptanceMode: "poker", expectedRevision: contentRevision, expectedScopeRevision: scopeRevision, expectedRoundVersion: state.roundVersion,
    });
  }

  it("moves on once the round on the table is saved, split or not", () => {
    const { room, guide } = startDemo();
    offered(room, null);
    expect(guide()).toBe(GUIDE.reason);
    save(room, "5");
    expect(guide()).toBe(GUIDE.saved);
    send(room, "reset");
    expect(guide()).toBe(GUIDE.next);
    offered(room, null);
    expect(guide()).toBe(GUIDE.moved);
    send(room, "select", { storyId: SECOND_STORY });
    offered(room, null);
    save(room, "3");
    expect(guide()).toBe(GUIDE.savedLast);
  });

  it("does not send the visitor to a next story that is not there", () => {
    const { room, guide } = startDemo();
    send(room, "select", { storyId: SECOND_STORY });
    offered(room, null);
    save(room, "3");
    send(room, "select", { storyId: FIRST_STORY });
    offered(room, null);
    send(room, "reset");
    offered(room, null);
    expect(guide()).toBe(GUIDE.movedLast);
    send(room, "reset");
    expect(guide()).toBe(GUIDE.next);
  });

  it("claims no round when the room ends before a reveal", () => {
    const { room, guide } = startDemo();
    end(room);
    expect(guide()).toBe(GUIDE.endedUnplayed);
  });

  it("is up to date before the room's other readers hear of a change", () => {
    const { room, guide } = startDemo();
    vi.advanceTimersByTime(ROUND_MS);
    let read = "";
    room.subscribe(() => {
      read = guide().text;
    });
    send(room, "reveal");
    expect(read).toBe(GUIDE.reason.text);
  });
});
