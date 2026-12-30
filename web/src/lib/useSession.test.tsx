import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ConnectionStatus } from "./socket";
import { useSession } from "./useSession";

const hub = {
  onState: (() => {}) as (s: unknown) => void,
  accepted: undefined as boolean | void,
  onStatus: (() => {}) as (s: ConnectionStatus) => void,
  onEmote: (() => {}) as (r: { id: string; from: string; to: string; emote: string }) => void,
  stopped: 0,
  retry: vi.fn(),
};

vi.mock("./socket", async (original) => ({
  ...(await original<typeof import("./socket")>()),
  connectSession: ({
    onState,
    onStatus,
    onEmote,
  }: {
    onState: (s: unknown) => boolean | void;
    onStatus: (s: ConnectionStatus) => void;
    onEmote: (r: { id: string; from: string; to: string; emote: string }) => void;
  }) => {
    hub.onState = (s) => {
      hub.accepted = onState(s);
    };
    hub.onStatus = onStatus;
    hub.onEmote = onEmote;
    return {
      stop: () => { hub.stopped += 1; },
      retry: hub.retry,
    };
  },
}));

const envelope = (version: number, title = `v${version}`) => ({
  id: "sess-1",
  version,
  title,
});

function mount(initial = envelope(5), onTransition?: (prev: unknown, next: unknown) => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const fetched: unknown[] = [initial];
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      ({
        status: 200,
        ok: true,
        text: async () => JSON.stringify(fetched[fetched.length - 1]),
      }) as Response,
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return {
    ...renderHook(({ active }: { active: boolean }) => useSession("sess-1", active, onTransition), {
      wrapper,
      initialProps: { active: true },
    }),
    qc,
    fetched,
  };
}

beforeEach(() => {
  hub.stopped = 0;
  hub.retry.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe("useSession", () => {
  it("encodes the id into one path segment", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => ({ status: 200, ok: true, text: async () => JSON.stringify(envelope(1)) }) as Response,
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    renderHook(() => useSession("../me?x#y"), { wrapper });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(fetch.mock.calls[0][0]).toBe("/api/sessions/..%2Fme%3Fx%23y");
  });

  it("loads the session and starts out live", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    expect(result.current.data).toMatchObject({ version: 5 });
    expect(result.current.status).toBe("live");
  });

  it("shows a newer broadcast frame", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    hub.onState(envelope(6, "newer"));
    await waitFor(() => expect(result.current.data).toMatchObject({ version: 6 }));
  });

  it("drops a frame older than the board already shows", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    hub.onState(envelope(3, "stale"));
    expect(hub.accepted).toBe(false);
    await waitFor(() => expect(result.current.data).toMatchObject({ version: 5 }));
    expect(result.current.data).not.toMatchObject({ title: "stale" });
  });

  it("lets an equal-version frame through — the guard is strictly greater-than", async () => {
    // Pinning the current rule rather than assuming it: a same-version frame
    // replaces the cached one, so a redundant rebroadcast is not discarded.
    const { result } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    hub.onState(envelope(5, "same version, later frame"));
    await waitFor(() =>
      expect(result.current.data).toMatchObject({ title: "same version, later frame" }),
    );
  });

  it("uses the first frame on each connection as a silent transition baseline", async () => {
    const onTransition = vi.fn();
    const { result } = mount(envelope(1), onTransition);
    await waitFor(() => expect(result.current.data).toBeTruthy());
    hub.onState(envelope(2));
    expect(onTransition).not.toHaveBeenCalled();
    hub.onState(envelope(3));
    expect(onTransition).toHaveBeenCalledOnce();
    hub.onStatus("reconnecting");
    hub.onStatus("live");
    hub.onState(envelope(4));
    expect(onTransition).toHaveBeenCalledOnce();
    hub.onState(envelope(5));
    expect(onTransition).toHaveBeenCalledTimes(2);
  });

  it("delivers every accepted live transition directly and suppresses duplicates", async () => {
    const onTransition = vi.fn();
    const { result } = mount(envelope(1), onTransition);
    await waitFor(() => expect(result.current.data).toBeTruthy());
    hub.onState(envelope(2));
    hub.onState(envelope(3));
    hub.onState(envelope(4));
    hub.onState(envelope(4, "duplicate"));
    hub.onState(envelope(3, "older"));
    expect(onTransition.mock.calls.map(([, next]) => next.version)).toEqual([3, 4]);
  });

  it("does not let a refetch regress the board behind a newer frame", async () => {
    const { result, qc, fetched } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    hub.onState(envelope(9, "from the socket"));
    await waitFor(() => expect(result.current.data).toMatchObject({ version: 9 }));

    // A GET computed before the mutation lands after it.
    fetched.push(envelope(7, "stale refetch"));
    await qc.refetchQueries({ queryKey: ["session", "sess-1"] });
    // Read the cache, not the hook snapshot: `result.current` still holds the
    // pre-refetch render, so asserting on it passes even with the guard gone.
    await waitFor(() =>
      expect(qc.getQueryData(["session", "sess-1"])).toMatchObject({
        version: 9,
        title: "from the socket",
      }),
    );
    expect(qc.getQueryData(["session", "sess-1"])).not.toMatchObject({ title: "stale refetch" });
  });

  it("accepts a refetch that is genuinely newer", async () => {
    const { result, qc, fetched } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    fetched.push(envelope(11, "fresher"));
    await qc.refetchQueries({ queryKey: ["session", "sess-1"] });
    await waitFor(() =>
      expect(qc.getQueryData(["session", "sess-1"])).toMatchObject({
        version: 11,
        title: "fresher",
      }),
    );
  });

  describe("catch-up after a reconnect", () => {
    // The GET after a reconnect resolves only when the test releases it.
    function caught() {
      const seen: [number | undefined, number | undefined][] = [];
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      let body: unknown = envelope(5);
      let held: (() => void) | null = null;
      let hold = false;
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        const text = JSON.stringify(body);
        if (hold) await new Promise<void>((r) => (held = r));
        return { status: 200, ok: true, text: async () => text } as Response;
      });
      const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
      const view = renderHook(
        () => {
          const r = useSession("sess-1");
          seen.push([r.data?.version, r.catchUp?.version]);
          return r;
        },
        { wrapper },
      );
      return {
        ...view,
        seen,
        // As socket.ts does: "live" on open, before the first frame.
        reconnect(next: unknown) {
          body = next;
          hold = true;
          act(() => hub.onStatus("reconnecting"));
          act(() => hub.onStatus("live"));
        },
        // Opens the socket with the GET held.
        open(next?: unknown) {
          if (next) body = next;
          hold = true;
          act(() => hub.onStatus("live"));
        },
        release: async () => {
          await waitFor(() => expect(held).not.toBeNull());
          await act(async () => held!());
          held = null;
          hold = false;
        },
      };
    }

    it.each(["http", "socket"] as const)("marks the snapshot in the render that shows it, %s first", async (first) => {
      const v = caught();
      await waitFor(() => expect(v.result.current.data).toBeTruthy());
      expect(v.result.current.catchUp).toBeNull();
      v.reconnect(envelope(6, "missed"));
      if (first === "socket") act(() => hub.onState(envelope(6, "missed")));
      await v.release();
      if (first === "http") act(() => hub.onState(envelope(6, "missed")));
      await waitFor(() => expect(v.result.current.data).toMatchObject({ version: 6 }));
      const shown = v.seen.filter(([d]) => d === 6);
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.every(([, c]) => c === 6)).toBe(true);
      // A later live frame is not catch-up.
      act(() => hub.onState(envelope(7)));
      await waitFor(() => expect(v.result.current.data).toMatchObject({ version: 7 }));
      expect(v.result.current.catchUp).toMatchObject({ version: 6 });
    });

    it("leaves catch-up pending past a stale frame and a stale GET", async () => {
      const v = caught();
      await waitFor(() => expect(v.result.current.data).toBeTruthy());
      act(() => hub.onState(envelope(9)));
      v.reconnect(envelope(8, "stale GET"));
      act(() => hub.onState(envelope(8, "stale frame")));
      await v.release();
      await waitFor(() => expect(v.seen.at(-1)).toEqual([9, undefined]));
      expect(v.result.current.catchUp).toBeNull();
      act(() => hub.onState(envelope(10, "missed")));
      await waitFor(() => expect(v.result.current.catchUp).toMatchObject({ version: 10 }));
    });

    it("never lets a GET started before the drop consume catch-up", async () => {
      const v = caught();
      await waitFor(() => expect(v.result.current.data).toBeTruthy());
      v.open();
      act(() => hub.onStatus("reconnecting"));
      // Resolves during backoff, same version as the cache.
      await v.release();
      v.open();
      act(() => hub.onState(envelope(6, "missed")));
      await waitFor(() => expect(v.result.current.catchUp).toMatchObject({ version: 6 }));
      await v.release();
    });

    it("never publishes a GET from before the drop, even a newer one", async () => {
      const v = caught();
      await waitFor(() => expect(v.result.current.data).toBeTruthy());
      v.open(envelope(6, "pre-drop"));
      act(() => hub.onStatus("reconnecting"));
      // Resolves during backoff, newer than the cache.
      await v.release();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(v.seen.some(([d]) => d === 6)).toBe(false);
      v.open();
      act(() => hub.onState(envelope(6, "missed")));
      await waitFor(() => expect(v.result.current.catchUp).toMatchObject({ version: 6 }));
      await v.release();
    });

    it("does not carry one room's pending catch-up into the next", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async (url) =>
          ({ status: 200, ok: true, text: async () => JSON.stringify(String(url).includes("sess-2") ? { ...envelope(1), id: "sess-2" } : envelope(5)) }) as Response,
      );
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
      const { result, rerender } = renderHook(({ id }: { id: string }) => useSession(id), { wrapper, initialProps: { id: "sess-1" } });
      await waitFor(() => expect(result.current.data).toBeTruthy());
      act(() => hub.onStatus("reconnecting"));
      rerender({ id: "sess-2" });
      await waitFor(() => expect(result.current.data).toMatchObject({ id: "sess-2" }));
      act(() => hub.onState({ ...envelope(2), id: "sess-2" }));
      await waitFor(() => expect(result.current.data).toMatchObject({ version: 2 }));
      expect(result.current.catchUp).toBeNull();
    });

    it("marks again on a second reconnect", async () => {
      const v = caught();
      await waitFor(() => expect(v.result.current.data).toBeTruthy());
      v.reconnect(envelope(6));
      await v.release();
      await waitFor(() => expect(v.result.current.catchUp).toMatchObject({ version: 6 }));
      v.reconnect(envelope(8));
      await v.release();
      await waitFor(() => expect(v.result.current.catchUp).toMatchObject({ version: 8 }));
    });

    it("keeps the catch-up snapshot, not a later one batched with it", async () => {
      const v = caught();
      await waitFor(() => expect(v.result.current.data).toBeTruthy());
      v.reconnect(envelope(5));
      act(() => {
        hub.onState(envelope(6, "caught up"));
        hub.onState(envelope(7, "live"));
      });
      await waitFor(() => expect(v.result.current.data).toMatchObject({ version: 7 }));
      expect(v.result.current.catchUp).toMatchObject({ version: 6, title: "caught up" });
      await v.release();
    });
  });

  it("surfaces the socket status to the caller", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    hub.onStatus("stale");
    await waitFor(() => expect(result.current.status).toBe("stale"));
  });

  it("refreshes identity after reconnect even though me is infinitely fresh", async () => {
    const { result, qc } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    const refetch = vi.spyOn(qc, "refetchQueries");
    hub.onStatus("reconnecting");
    hub.onStatus("live");
    expect(refetch).toHaveBeenCalledWith({ queryKey: ["me"], exact: true, type: "active" });
  });

  it("retries the socket and refreshes the cached room on request", async () => {
    const { result, qc } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    result.current.retryConnection();
    expect(hub.retry).toHaveBeenCalledOnce();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["session", "sess-1"] });
  });

  it("lets go of the socket on unmount", async () => {
    const { result, unmount } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    unmount();
    expect(hub.stopped).toBe(1);
  });

  // A guest who has left must not keep presenting a spent credential to the
  // server — the socket has to come down the moment the caller says so, not
  // wait for unmount.
  it("stops the socket when switched inactive, without waiting for unmount", async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    rerender({ active: false });
    await waitFor(() => expect(hub.stopped).toBe(1));

    // A frame arriving after teardown must not resurrect state through a
    // socket that is supposed to be gone.
    hub.onState(envelope(6, "after leaving"));
    expect(result.current.data).not.toMatchObject({ title: "after leaving" });
  });
});

describe("useSession identity", () => {
  it("keeps the socket when the first id loads and rebuilds it on a new id", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => ({ status: 200, ok: true, text: async () => JSON.stringify(envelope(5)) }) as Response,
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const before = hub.stopped;
    const { rerender } = renderHook(
      ({ who }: { who: string }) => useSession("sess-1", true, undefined, who),
      { wrapper, initialProps: { who: "" } },
    );
    rerender({ who: "u1" });
    expect(hub.stopped).toBe(before);
    rerender({ who: "u2" });
    expect(hub.stopped).toBe(before + 1);
  });

  it("keeps reactions by event id: a repeat is a second reaction, an echoed id is one", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.data).toBeTruthy());
    act(() => hub.onEmote({ id: "a1", from: "kyle", to: "kyle", emote: "party" }));
    act(() => hub.onEmote({ id: "a2", from: "kyle", to: "kyle", emote: "party" }));
    act(() => hub.onEmote({ id: "a2", from: "kyle", to: "kyle", emote: "party" }));
    expect(result.current.reactions.get().map((r) => r.id)).toEqual(["a1", "a2"]);
  });

  it("takes an emote without re-rendering the room that holds the session", async () => {
    let renders = 0;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => ({ status: 200, ok: true, text: async () => JSON.stringify(envelope(1)) }) as Response,
    );
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => { renders += 1; return useSession("sess-1"); }, { wrapper });
    await waitFor(() => expect(result.current.data).toBeTruthy());
    const before = renders;
    act(() => hub.onEmote({ id: "e1", from: "kyle", to: "meghan", emote: "heart" }));
    act(() => hub.onEmote({ id: "e2", from: "kyle", to: "meghan", emote: "party" }));
    expect(renders).toBe(before);
    expect(result.current.reactions.get().map((r) => r.id)).toEqual(["e1", "e2"]);
  });

  it("drops reactions older than their lifetime, so a late mount never replays them", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const { result } = mount();
      await vi.waitFor(() => expect(result.current.data).toBeTruthy());
      act(() => hub.onEmote({ id: "old", from: "kyle", to: "meghan", emote: "heart" }));
      expect(result.current.reactions.get()).toHaveLength(1);
      act(() => { vi.advanceTimersByTime(3001); });
      expect(result.current.reactions.get()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops one room's reactions when the session changes", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => ({ status: 200, ok: true, text: async () => JSON.stringify(envelope(1)) }) as Response,
    );
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result, rerender } = renderHook(({ id }: { id: string }) => useSession(id), { wrapper, initialProps: { id: "sess-1" } });
    act(() => hub.onEmote({ id: "h1", from: "kyle", to: "kyle", emote: "heart" }));
    expect(result.current.reactions.get()).toHaveLength(1);
    rerender({ id: "sess-2" });
    expect(result.current.reactions.get()).toEqual([]);
  });
});
