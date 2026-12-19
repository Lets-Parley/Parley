import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectSession, type ConnectionStatus } from "./socket";

/** Every socket the module under test opened, in order. */
const sockets: FakeSocket[] = [];

class FakeSocket {
  static OPEN = 1;
  onopen: (() => void) | null = null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  closed = false;
  url: string;
  constructor(url: string) {
    this.url = url;
    sockets.push(this);
  }
  close() {
    this.closed = true;
  }
  /** Drive the socket the way a browser would. */
  open() {
    this.onopen?.();
  }
  drop(code = 1006, reason = "") {
    this.onclose?.({ code, reason });
  }
  send(data: string) {
    this.onmessage?.({ data });
  }
}

function connect() {
  const onState = vi.fn();
  const onKick = vi.fn();
  const onEmote = vi.fn();
  const statuses: ConnectionStatus[] = [];
  const reasons: (string | undefined)[] = [];
  const connection = connectSession({
    sessionId: "sess 1",
    onState,
    onKick,
    onEmote,
    onStatus: (s, reason) => {
      statuses.push(s);
      reasons.push(reason);
    },
  });
  return { onState, onKick, onEmote, statuses, reasons, ...connection };
}

beforeEach(() => {
  sockets.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("location", { protocol: "http:", host: "parley.test:8080" });
  // Deterministic jitter: always the top of the jitter window.
  vi.spyOn(Math, "random").mockReturnValue(1);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("connectSession", () => {
  it("opens a ws:// socket for the session, url-encoding the id", () => {
    connect();
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe("ws://parley.test:8080/ws?session=sess%201");
  });

  it("upgrades to wss:// on a secure page", () => {
    vi.stubGlobal("location", { protocol: "https:", host: "parley.test" });
    connect();
    expect(sockets[0].url).toBe("wss://parley.test/ws?session=sess%201");
  });

  it("reports live on open and hands parsed frames to the caller", () => {
    const { onState, statuses } = connect();
    sockets[0].open();
    expect(statuses).toEqual(["live"]);
    sockets[0].send('{"id":"sess 1","version":3}');
    expect(onState).toHaveBeenCalledWith({ id: "sess 1", version: 3 });
  });

  it("ignores an unparseable frame instead of tearing the room down", () => {
    const { onState } = connect();
    sockets[0].open();
    expect(() => sockets[0].send("not json")).not.toThrow();
    expect(onState).not.toHaveBeenCalled();
  });

  it("reconnects after a drop, with jittered backoff inside the expected window", () => {
    const { statuses } = connect();
    sockets[0].open();
    sockets[0].drop();
    expect(statuses).toEqual(["live", "reconnecting"]);

    // First backoff is 500ms, so the delay lives in [250, 500).
    vi.advanceTimersByTime(249);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(251);
    expect(sockets).toHaveLength(2);
  });

  it("never fires two clients at the same instant — the delay carries jitter", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    connect();
    sockets[0].drop();
    vi.advanceTimersByTime(249);
    expect(sockets).toHaveLength(1); // floor of the window is 250ms, not 0
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
  });

  it("backs off exponentially and caps well under the facilitator grace", () => {
    connect();
    let opened = 1;
    for (let i = 0; i < 12; i++) {
      sockets[sockets.length - 1].drop();
      vi.advanceTimersByTime(15_000);
      expect(sockets).toHaveLength(++opened);
    }
    // The cap matters: a 60s+ backoff would outlast the grace period and
    // strand the table with nobody able to take the chair.
    sockets[sockets.length - 1].drop();
    vi.advanceTimersByTime(14_999);
    expect(sockets).toHaveLength(opened);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(opened + 1);
  });

  it("resets the backoff once the connection resynchronizes", () => {
    connect();
    for (let i = 0; i < 5; i++) {
      sockets[sockets.length - 1].drop();
      vi.advanceTimersByTime(15_000);
    }
    sockets[sockets.length - 1].open();
    sockets[sockets.length - 1].send('{"id":"sess 1","version":3}');
    const before = sockets.length;
    sockets[before - 1].drop();
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(before + 1);
  });

  it.each([0, 1])("keeps the same stale deadline through repeated failures with jitter %s", (jitter) => {
    vi.mocked(Math.random).mockReturnValue(jitter);
    const { statuses } = connect();
    sockets[0].open();
    sockets[0].send('{"id":"sess 1","version":3}');
    sockets[0].drop();
    let elapsed = 0;
    let attempts = 0;
    while (attempts < 120) {
      const delay = Math.min(15_000, 500 * 2 ** attempts) * (1 + jitter) / 2;
      if (elapsed + delay >= 10_000) break;
      elapsed += delay;
      vi.advanceTimersByTime(delay);
      sockets[++attempts].drop();
    }
    vi.advanceTimersByTime(9_999 - elapsed);
    expect(statuses).not.toContain("stale");
    vi.advanceTimersByTime(1);
    expect(statuses.at(-1)).toBe("stale");

    for (; attempts < 120; attempts++) {
      vi.advanceTimersByTime(15_000);
      sockets[sockets.length - 1].drop();
      expect(statuses.at(-1)).toBe("stale");
    }
    expect(statuses.filter((s) => s === "stale")).toHaveLength(1);
  });

  it.each([false, true])("waits for a new room snapshot even if WebSocket open arrives (%s)", (opens) => {
    const { statuses } = connect();
    sockets[0].open();
    sockets[0].send('{"id":"sess 1","version":3}');
    sockets[0].drop();
    vi.advanceTimersByTime(500);
    if (opens) sockets[1].open();
    vi.advanceTimersByTime(9_499);
    expect(statuses.at(-1)).toBe("reconnecting");
    vi.advanceTimersByTime(1);
    expect(statuses.at(-1)).toBe("stale");
    if (!opens) sockets[1].open();

    sockets[1].send('{"kick":{"userId":"u7"}}');
    sockets[1].send('{"id":"some-other-room","version":5}');
    expect(statuses.at(-1)).toBe("stale");
    sockets[1].send('{"id":"sess 1","version":4}');
    expect(statuses.at(-1)).toBe("live");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("calls the board stale once it has been down long enough to distrust", () => {
    const { statuses } = connect();
    sockets[0].open();
    sockets[0].drop();
    vi.advanceTimersByTime(9_999);
    expect(statuses).not.toContain("stale");
    vi.advanceTimersByTime(1);
    expect(statuses).toContain("stale");
  });

  it("clears the stale warning when it comes back", () => {
    const { statuses } = connect();
    sockets[0].drop();
    vi.advanceTimersByTime(500);
    sockets[1].open();
    sockets[1].send('{"id":"sess 1","version":3}');
    vi.advanceTimersByTime(60_000);
    expect(statuses).not.toContain("stale");
  });

  it("closes the socket on a transport error so the reconnect path takes over", () => {
    connect();
    sockets[0].onerror?.();
    expect(sockets[0].closed).toBe(true);
  });

  it("stops reconnecting once the caller lets go", () => {
    const { stop, statuses } = connect();
    sockets[0].open();
    stop();
    expect(sockets[0].closed).toBe(true);
    sockets[0].drop();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(statuses).toEqual(["live"]);
  });

  it("stops reconnecting when the server closes with 1008 — retrying cannot help", () => {
    const { statuses } = connect();
    sockets[0].open();
    sockets[0].drop(1008);
    expect(statuses).toEqual(["live", "removed"]);
    // No retry, and no delayed "stale" claim about a connection that is gone
    // for a reason we can name.
    vi.advanceTimersByTime(120_000);
    expect(sockets).toHaveLength(1);
    expect(statuses).toEqual(["live", "removed"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still reconnects on an ordinary close code", () => {
    const { statuses } = connect();
    sockets[0].open();
    sockets[0].drop(1006);
    expect(statuses).toEqual(["live", "reconnecting"]);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
  });

  it("replaces a hanging retry and ignores late events from that socket", () => {
    const { onState, retry, statuses, stop } = connect();
    sockets[0].open();
    sockets[0].drop();
    vi.advanceTimersByTime(10_000);
    expect(statuses.at(-1)).toBe("stale");

    retry();
    expect(sockets).toHaveLength(3);
    expect(sockets[1].closed).toBe(true);
    sockets[1].open();
    sockets[1].send('{"id":"sess 1","version":6}');
    sockets[1].drop(4001);
    expect(onState).not.toHaveBeenCalled();
    expect(statuses.at(-1)).toBe("stale");
    expect(vi.getTimerCount()).toBe(0);

    sockets[2].open();
    onState.mockReturnValueOnce(false);
    sockets[2].send('{"id":"sess 1","version":2}');
    expect(statuses.at(-1)).toBe("stale");
    sockets[2].send('{"id":"sess 1","version":6}');
    expect(statuses.at(-1)).toBe("live");

    sockets[2].drop();
    stop();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer behind after stop", () => {
    const { stop } = connect();
    sockets[0].drop();
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a room removal", () => {
  it("is its own terminal status, carrying the facilitator's message", () => {
    const { statuses, reasons } = connect();
    sockets[0].open();
    sockets[0].drop(4001, "we're taking this one offline");
    // 1008 still means the space; 4001 means this room, and they must not
    // share a screen.
    expect(statuses).toEqual(["live", "kicked"]);
    expect(reasons[1]).toBe("we're taking this one offline");
    vi.advanceTimersByTime(120_000);
    expect(sockets).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("says nothing extra when no message was sent with it", () => {
    const { reasons } = connect();
    sockets[0].open();
    sockets[0].drop(4001);
    expect(reasons[1]).toBe("");
  });

  it("hands a kick frame to onKick and never to onState", () => {
    const { onState, onKick } = connect();
    sockets[0].open();
    sockets[0].send(JSON.stringify({ kick: { userId: "u7" } }));
    expect(onKick).toHaveBeenCalledWith("u7");
    // An event is not a snapshot: letting it through would overwrite the
    // envelope the whole room is rendered from.
    expect(onState).not.toHaveBeenCalled();
  });

  it("hands a seat emote to onEmote and never to onState", () => {
    const { onState, onEmote } = connect();
    sockets[0].open();
    sockets[0].send(JSON.stringify({ emote: { id: "e1", userId: "u7", emote: "party" } }));
    expect(onEmote).toHaveBeenCalledWith({ id: "e1", from: "u7", to: "u7", emote: "party", throwsOn: true });
    sockets[0].send(JSON.stringify({ emote: { id: "e2", userId: "u7", emote: "heart", to: "u9", throwsOn: true } }));
    expect(onEmote).toHaveBeenLastCalledWith({ id: "e2", from: "u7", to: "u9", emote: "heart", throwsOn: true });
    // The server's reading of the room's switch rides on the frame.
    sockets[0].send(JSON.stringify({ emote: { id: "e3", userId: "u7", emote: "party", throwsOn: false } }));
    expect(onEmote).toHaveBeenLastCalledWith({ id: "e3", from: "u7", to: "u7", emote: "party", throwsOn: false });
    expect(onState).not.toHaveBeenCalled();
  });

  it("re-clamps a throw's flick and drops a malformed or self one", () => {
    const { onEmote } = connect();
    sockets[0].open();
    const emote = (id: string, extra: object) => sockets[0].send(JSON.stringify({ emote: { id, userId: "u7", emote: "heart", ...extra } }));
    emote("f1", { to: "u9", flick: { ang: -4, spd: 110 } });
    expect(onEmote).toHaveBeenLastCalledWith({ id: "f1", from: "u7", to: "u9", emote: "heart", throwsOn: true, flick: { ang: -4, spd: 110 } });
    emote("f2", { to: "u9", flick: { ang: 40, spd: 10 } });
    expect(onEmote).toHaveBeenLastCalledWith({ id: "f2", from: "u7", to: "u9", emote: "heart", throwsOn: true, flick: { ang: 15, spd: 75 } });
    emote("f3", { to: "u9", flick: { ang: -99, spd: 999 } });
    expect(onEmote).toHaveBeenLastCalledWith({ id: "f3", from: "u7", to: "u9", emote: "heart", throwsOn: true, flick: { ang: -15, spd: 130 } });
    emote("f4", { to: "u9", flick: { ang: 1.5, spd: 100 } });
    expect(onEmote).toHaveBeenLastCalledWith({ id: "f4", from: "u7", to: "u9", emote: "heart", throwsOn: true });
    emote("f5", { to: "u9", flick: { ang: "3", spd: 100 } });
    expect(onEmote).toHaveBeenLastCalledWith({ id: "f5", from: "u7", to: "u9", emote: "heart", throwsOn: true });
    emote("f6", { flick: { ang: 3, spd: 100 } });
    expect(onEmote).toHaveBeenLastCalledWith({ id: "f6", from: "u7", to: "u7", emote: "heart", throwsOn: true });
  });

  it("drops an emote outside the fixed set", () => {
    const { onState, onEmote } = connect();
    sockets[0].open();
    sockets[0].send(JSON.stringify({ emote: { id: "e1", userId: "u7", emote: "skull" } }));
    sockets[0].send(JSON.stringify({ emote: { userId: "u7", emote: "party" } }));
    sockets[0].send(JSON.stringify({ emote: { id: "e3", userId: "u7", emote: "party", to: 5 } }));
    expect(onEmote).not.toHaveBeenCalled();
    expect(onState).not.toHaveBeenCalled();
  });

  it("still routes ordinary envelopes to onState", () => {
    const { onState, onKick } = connect();
    sockets[0].open();
    sockets[0].send(JSON.stringify({ id: "sess 1", version: 3 }));
    expect(onState).toHaveBeenCalledWith({ id: "sess 1", version: 3 });
    expect(onKick).not.toHaveBeenCalled();
  });
});
