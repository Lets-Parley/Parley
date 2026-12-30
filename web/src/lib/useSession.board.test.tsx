import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { BoardState } from "./socket";
import { useSession } from "./useSession";

// The real socket module drives these: frames go in as the text the hub sends.
class FakeSocket {
  static last: FakeSocket;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  close() {}
}

const el = (id: string, text = id, z = "a") => ({
  id, type: "note", x: 0, y: 0, w: 180, h: 140, z, text, props: { color: "yellow" }, geoRev: 1, textRev: 1, styleRev: 1, gen: 1,
});
const board = (version: number, elements: unknown[], delta?: { fromVersion: number; removed: string[] | null }, frozen = false) => ({
  id: "b1", kind: "core.board", version, state: { frozen, elements, ...(delta && { delta }) },
});

type Answer = () => Promise<Response>;
const json = (body: unknown): Response => ({ status: 200, ok: true, text: async () => JSON.stringify(body) }) as Response;
/** What the next GETs answer, in order; the last one repeats. */
let answers: Answer[];
let fetched: ReturnType<typeof vi.spyOn>;

async function open() {
  const qc = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const view = renderHook(() => useSession("b1"), { wrapper });
  await tick();
  return {
    ...view,
    texts: () => (view.result.current.data?.state as unknown as BoardState | undefined)?.elements.map((e) => e.text),
    version: () => view.result.current.data?.version,
  };
}
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const frame = async (body: unknown) => {
  act(() => FakeSocket.last.onmessage?.({ data: JSON.stringify(body) }));
  await tick();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  answers = [async () => json(board(41, [el("a"), el("b")]))];
  fetched = vi.spyOn(globalThis, "fetch").mockImplementation(() => (answers.length > 1 ? answers.shift()! : answers[0])());
});
afterEach(() => vi.unstubAllGlobals());

describe("whiteboard deltas", () => {
  it("applies one that overlaps what is shown: rows replaced or added in stacking order, ids removed", async () => {
    const v = await open();
    await frame(board(44, [el("a", "a edited", "c"), el("n", "new", "b")], { fromVersion: 40, removed: ["b", "never-seen"] }, true));
    expect(v.version()).toBe(44);
    expect(v.texts()).toEqual(["new", "a edited"]);
    // What is cached is a snapshot again, so the next delta has a base.
    expect(v.result.current.data!.state).not.toHaveProperty("delta");
    expect(v.result.current.data!.state).toHaveProperty("frozen", true);
    await frame(board(45, [], { fromVersion: 44, removed: ["n"] }));
    expect(v.texts()).toEqual(["a edited"]);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("ignores one it already has", async () => {
    const v = await open();
    await frame(board(41, [el("a", "stale")], { fromVersion: 40, removed: ["b"] }));
    await frame(board(39, [el("a", "older")], { fromVersion: 38, removed: [] }));
    expect(v.version()).toBe(41);
    expect(v.texts()).toEqual(["a", "b"]);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("takes a full snapshot as it is, also at the version shown: presence moves without one", async () => {
    const v = await open();
    await frame(board(60, [el("z")]));
    expect(v.texts()).toEqual(["z"]);
    await frame({ ...board(60, [el("z")], undefined, true), participants: [{ id: "u7" }] });
    expect(v.result.current.data).toMatchObject({ version: 60, state: { frozen: true }, participants: [{ id: "u7" }] });
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("refetches exactly once for a gap, however many frames land before the answer", async () => {
    const v = await open();
    let answer!: (r: Response) => void;
    answers = [() => new Promise((r) => (answer = r))];
    await frame(board(44, [el("c")], { fromVersion: 43, removed: [] }));
    await frame(board(45, [el("d")], { fromVersion: 44, removed: [] }));
    // Nothing partial is shown while it waits.
    expect(v.version()).toBe(41);
    answer(json(board(45, [el("a"), el("c"), el("d")])));
    await tick(60_000);
    expect(v.texts()).toEqual(["a", "c", "d"]);
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("fetches again when the answer is older than a frame it skipped", async () => {
    const v = await open();
    answers = [async () => json(board(43, [el("old")])), async () => json(board(44, [el("c")]))];
    await frame(board(44, [el("c")], { fromVersion: 43, removed: [] }));
    await tick(5_000);
    expect(v.version()).toBe(44);
    expect(fetched).toHaveBeenCalledTimes(3);
  });

  it("fetches at a steady pace while answers move the room on and others keep editing", async () => {
    const v = await open();
    // Each answer is a version behind by the time it lands: an edit arrived during the fetch.
    const during = (version: number) => async () => {
      FakeSocket.last.onmessage?.({ data: JSON.stringify(board(version + 1, [], { fromVersion: version, removed: [] })) });
      return json(board(version, [el(`v${version}`)]));
    };
    answers = [during(44), during(45), during(46), during(47), async () => json(board(48, [el("current")]))];
    await frame(board(44, [], { fromVersion: 43, removed: [] }));
    await tick(200);
    expect(fetched).toHaveBeenCalledTimes(2);
    // Four pauses of a quarter second, none longer than the last.
    await tick(850);
    expect(v.texts()).toEqual(["current"]);
    expect(fetched).toHaveBeenCalledTimes(6);
  });

  it("backs off while the answers do not move the room on", async () => {
    await open();
    await frame(board(44, [], { fromVersion: 43, removed: [] }));
    await tick(3_000);
    expect(fetched.mock.calls.length).toBeLessThan(8);
  });

  it("reads a delta that removed nothing, whose list the server may send as null", async () => {
    const v = await open();
    await frame(board(42, [el("c")], { fromVersion: 41, removed: null }));
    expect(v.texts()).toEqual(["a", "b", "c"]);
  });

  it("retries a refetch that failed, and stops once the room is current", async () => {
    const v = await open();
    answers = [
      async () => { throw new TypeError("offline"); },
      async () => ({ status: 503, ok: false, text: async () => "{}" }) as Response,
      async () => json(board(44, [el("c")])),
    ];
    await frame(board(44, [el("c")], { fromVersion: 43, removed: [] }));
    expect(v.version()).toBe(41);
    // The same gap seen again while it waits is not a second fetch.
    await frame(board(44, [el("c")], { fromVersion: 43, removed: [] }));
    expect(fetched).toHaveBeenCalledTimes(2);
    await tick(30_000);
    expect(v.texts()).toEqual(["c"]);
    expect(fetched).toHaveBeenCalledTimes(4);
  });

  it("stops retrying when it leaves or loses the room", async () => {
    const v = await open();
    answers = [async () => ({ status: 403, ok: false, text: async () => "{}" }) as Response];
    await frame(board(44, [], { fromVersion: 43, removed: [] }));
    await tick(60_000);
    expect(fetched).toHaveBeenCalledTimes(2);
    answers = [async () => { throw new TypeError("offline"); }];
    await frame(board(45, [], { fromVersion: 44, removed: [] }));
    v.unmount();
    await tick(60_000);
    expect(fetched).toHaveBeenCalledTimes(3);
  });

  it("waits for the first load, rather than showing changes to a board it does not have", async () => {
    let answer!: (r: Response) => void;
    answers = [() => new Promise((r) => (answer = r))];
    const v = await open();
    await frame(board(42, [el("c")], { fromVersion: 41, removed: [] }));
    expect(v.result.current.data).toBeUndefined();
    answer(json(board(42, [el("a"), el("c")])));
    await tick(60_000);
    expect(v.texts()).toEqual(["a", "c"]);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("is not disturbed by live cursors", async () => {
    const v = await open();
    await frame({ cursors: [{ userId: "u7", x: 1, y: 2 }, { userId: "u8", gone: true }] });
    expect(v.version()).toBe(41);
    expect(v.texts()).toEqual(["a", "b"]);
  });

  it("leaves another kind's own delta field alone", async () => {
    const v = await open();
    await frame({ id: "b1", kind: "acme.score", version: 50, state: { delta: { fromVersion: 49 } } });
    expect(v.result.current.data).toMatchObject({ version: 50, state: { delta: { fromVersion: 49 } } });
  });
});
