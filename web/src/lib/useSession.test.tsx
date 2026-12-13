import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ConnectionStatus } from "./socket";
import { useSession } from "./useSession";

const hub = {
  onState: (_: unknown) => {},
  onStatus: (_: ConnectionStatus) => {},
  onEmote: (_: { id: string; from: string; to: string; emote: string }) => {},
  stopped: 0,
};

vi.mock("./socket", () => ({
  connectSession: ({
    onState,
    onStatus,
    onEmote,
  }: {
    onState: (s: unknown) => void;
    onStatus: (s: ConnectionStatus) => void;
    onEmote: (r: { id: string; from: string; to: string; emote: string }) => void;
  }) => {
    hub.onState = onState;
    hub.onStatus = onStatus;
    hub.onEmote = onEmote;
    return () => {
      hub.stopped += 1;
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

  it.each(["http", "socket"] as const)(
    "marks the first snapshot after a reconnect as catch-up in the same render, %s first",
    async (first) => {
      const seen: [number | undefined, number | undefined][] = [];
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const fetched: unknown[] = [envelope(5)];
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () => ({ status: 200, ok: true, text: async () => JSON.stringify(fetched[fetched.length - 1]) }) as Response,
      );
      const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
      const { result } = renderHook(
        () => {
          const r = useSession("sess-1");
          seen.push([r.data?.version, r.catchUp?.version]);
          return r;
        },
        { wrapper },
      );
      await waitFor(() => expect(result.current.data).toBeTruthy());
      expect(result.current.catchUp).toBeNull();
      act(() => hub.onStatus("reconnecting"));
      fetched.push(envelope(6, "missed"));
      if (first === "socket") act(() => hub.onState(envelope(6, "missed")));
      act(() => hub.onStatus("live"));
      await waitFor(() => expect(result.current.data).toMatchObject({ version: 6 }));
      if (first === "http") act(() => hub.onState(envelope(6, "missed")));
      await qc.refetchQueries({ queryKey: ["session", "sess-1"] });
      // Every render showing the missed snapshot already carries its marker.
      const shown = seen.filter(([v]) => v === 6);
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.every(([, c]) => c === 6)).toBe(true);
      const marker = result.current.catchUp;
      // A later live frame is not catch-up.
      act(() => hub.onState(envelope(7)));
      await waitFor(() => expect(result.current.data).toMatchObject({ version: 7 }));
      expect(result.current.catchUp).toBe(marker);
    },
  );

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
    expect(result.current.reactions.map((r) => r.id)).toEqual(["a1", "a2"]);
  });

  it("drops reactions older than their lifetime, so a late mount never replays them", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const { result } = mount();
      await vi.waitFor(() => expect(result.current.data).toBeTruthy());
      act(() => hub.onEmote({ id: "old", from: "kyle", to: "meghan", emote: "heart" }));
      expect(result.current.reactions).toHaveLength(1);
      act(() => { vi.advanceTimersByTime(3001); });
      expect(result.current.reactions).toEqual([]);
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
    expect(result.current.reactions).toHaveLength(1);
    rerender({ id: "sess-2" });
    expect(result.current.reactions).toEqual([]);
  });
});
