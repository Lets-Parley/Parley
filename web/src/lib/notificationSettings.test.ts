import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Me } from "./api";

/** PATCHes wait here to be settled by the test; a GET answers with `server` at once, or as `getMode` says. */
const pending: { body: Partial<Me>; resolve: (me: Me) => void; reject: (e: Error) => void }[] = [];
let server: Me;
let getMode: "ok" | "fail" | "stall" = "ok";
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  api: vi.fn((method: string, _p: string, body: Partial<Me>) =>
    method !== "GET" ? new Promise<Me>((resolve, reject) => pending.push({ body, resolve, reject }))
    : getMode === "ok" ? Promise.resolve({ ...server })
    : getMode === "fail" ? Promise.reject(new Error("still offline"))
    : new Promise<Me>(() => {})),
}));
const { notificationAudio } = await import("./notificationAudio");
const { listenForNotificationChanges, saveAnnounceThrows, saveNotificationSounds, saveDeadlineMs } = await import("./notificationSettings");
const { useNotificationSoundControls } = await import("./useNotificationSoundControls");
const { useMe } = await import("../components/NameGate");
const { api } = await import("./api");

const me: Me = { id: "carrie", name: "Carrie Lawson", avatarHue: 30, notificationSounds: false, announceThrows: false };

describe("overlapping settings saves", () => {
  afterEach(() => {
    pending.splice(0);
    getMode = "ok";
    vi.useRealTimers();
  });
  /** Settles a PATCH the way the server would: it commits what it was sent. */
  const commit = (i: number) => {
    server = { ...server, ...pending[i].body };
    pending[i].resolve({ ...server });
  };
  const announced = (qc: QueryClient) => qc.getQueryData<Me>(["me"])?.announceThrows;
  const patches = () => vi.mocked(api).mock.calls.filter((c) => c[0] === "PATCH");

  it("shows the server's value after a failed save, never a guess", async () => {
    vi.mocked(api).mockClear();
    server = { ...me, announceThrows: true };
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const on = saveAnnounceThrows(qc, true);
    const off = saveAnnounceThrows(qc, false);
    pending[0].resolve({ ...me, announceThrows: true });
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1].reject(new Error("offline"));
    await expect(off).rejects.toThrow("offline");
    await expect(on).rejects.toThrow("offline");
    expect(announced(qc)).toBe(true);
    expect(vi.mocked(api)).toHaveBeenLastCalledWith("GET", "/api/me");
  });

  it("stops at the first failure and lets the refetch decide, with a newer choice waiting", async () => {
    vi.mocked(api).mockClear();
    // The failed request still reached the server: only the refetch knows.
    server = { ...me, announceThrows: true };
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const on = saveAnnounceThrows(qc, true);
    const off = saveAnnounceThrows(qc, false);
    pending[0].reject(new Error("offline"));
    await expect(Promise.all([on, off])).rejects.toThrow("offline");
    await vi.waitFor(() => expect(vi.mocked(api)).toHaveBeenLastCalledWith("GET", "/api/me"));
    expect(patches()).toHaveLength(1);
    expect(announced(qc)).toBe(true);
  });

  it("keeps a setting's pending choice when another tab's change refetches me", async () => {
    server = { ...me, announceThrows: false, notificationSounds: true };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useMe(), { wrapper });
    await waitFor(() => expect(result.current.data).toBeTruthy());
    const saving = saveAnnounceThrows(qc, true);
    // Another tab changed sounds; the refetch reads a server that has not seen this save yet.
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(qc.getQueryData(["me"])).toMatchObject({ announceThrows: true, notificationSounds: true });
    await waitFor(() => expect(result.current.data).toMatchObject({ announceThrows: true, notificationSounds: true }));
    pending[0].resolve({ ...server, announceThrows: true });
    await saving;
    server = { ...server, announceThrows: true };
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(result.current.data).toMatchObject({ announceThrows: true });
  });
  it("never lets one save's response flip the other setting back", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const sounds = saveNotificationSounds(qc, true);
    const announce = saveAnnounceThrows(qc, true);
    // The sounds save lands first, written before the announce save reached the server.
    pending[0].resolve({ ...me, notificationSounds: true, announceThrows: false });
    await sounds;
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ notificationSounds: true, announceThrows: true });
    pending[1].resolve({ ...me, notificationSounds: true, announceThrows: true });
    await announce;
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ notificationSounds: true, announceThrows: true });
  });

  it("tells other tabs when the announce setting changes, and they refetch", async () => {
    // A same-process stand-in: every open channel of a name hears the others.
    const open = new Set<{ name: string; onmessage: ((e: { data: unknown }) => void) | null }>();
    vi.stubGlobal("BroadcastChannel", class {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      name: string;
      constructor(name: string) { this.name = name; open.add(this); }
      postMessage(data: unknown) { for (const c of open) if (c !== this && c.name === this.name) c.onmessage?.({ data }); }
      close() { open.delete(this); }
    });
    const refetch = vi.fn();
    const stop = listenForNotificationChanges(refetch);
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const announce = saveAnnounceThrows(qc, true);
    pending[0].resolve({ ...me, announceThrows: true });
    await announce;
    expect(refetch).toHaveBeenCalledTimes(1);
    stop();
    vi.unstubAllGlobals();
  });

  it("sends one save per setting at a time and ends on the last choice", async () => {
    vi.mocked(api).mockClear();
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const on = saveAnnounceThrows(qc, true);
    const off = saveAnnounceThrows(qc, false);
    // Shown at once; nothing more goes out while the first save is in flight.
    expect(qc.getQueryData<Me>(["me"])?.announceThrows).toBe(false);
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
    pending[0].resolve({ ...me, announceThrows: true });
    await vi.waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api).mock.calls[1][2]).toEqual({ announceThrows: false });
    pending[1].resolve({ ...me, announceThrows: false });
    await Promise.all([on, off]);
    expect(qc.getQueryData<Me>(["me"])?.announceThrows).toBe(false);
  });

  it("abandons a stalled save at its deadline, sends the queued choice, and frees the setting", async () => {
    vi.useFakeTimers();
    vi.mocked(api).mockClear();
    server = { ...me };
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const on = saveAnnounceThrows(qc, true);
    const off = saveAnnounceThrows(qc, false);
    await vi.advanceTimersByTimeAsync(saveDeadlineMs);
    vi.useRealTimers();
    expect(patches().map((c) => c[2])).toEqual([{ announceThrows: true }, { announceThrows: false }]);
    pending[1].resolve({ ...me, announceThrows: false });
    await Promise.all([on, off]);
    expect(announced(qc)).toBe(false);
    // The setting is free again: the next save goes straight out.
    const again = saveAnnounceThrows(qc, true);
    expect(patches()).toHaveLength(3);
    pending[2].resolve({ ...me, announceThrows: true });
    await again;
  });

  it("never lets a recovery read older than a newer save undo it", async () => {
    let answer: ((m: Me) => void) | undefined;
    vi.mocked(api).mockImplementationOnce(() => new Promise<Me>((_r, reject) => pending.push({ body: {}, resolve: () => {}, reject })));
    vi.mocked(api).mockImplementationOnce(() => new Promise<Me>((r) => (answer = r)));
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const first = saveAnnounceThrows(qc, true);
    pending[0].reject(new Error("offline"));
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    const second = saveAnnounceThrows(qc, true);
    pending[1].resolve({ ...me, announceThrows: true });
    await second;
    answer!({ ...me, announceThrows: false });
    await expect(first).rejects.toThrow("offline");
    expect(announced(qc)).toBe(true);
  });

  it("keeps the sound control on the server's value when a save loses its answer", async () => {
    server = { ...me, notificationSounds: true };
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useNotificationSoundControls(qc.getQueryData<Me>(["me"]) ?? null, () => {}), { wrapper });
    const toggled = result.current.toggle();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending[0].reject(new Error("offline"));
    await act(() => toggled);
    expect(qc.getQueryData<Me>(["me"])?.notificationSounds).toBe(true);
  });

  it("re-sends the latest choice when a PATCH abandoned at its deadline commits late", async () => {
    vi.useFakeTimers();
    server = { ...me };
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const on = saveAnnounceThrows(qc, true);
    const off = saveAnnounceThrows(qc, false);
    await vi.advanceTimersByTimeAsync(saveDeadlineMs);
    vi.useRealTimers();
    commit(1);
    await Promise.all([on, off]);
    // The stalled On reaches the server after the Off.
    commit(0);
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2].body).toEqual({ announceThrows: false });
    commit(2);
    await vi.waitFor(() => expect(server.announceThrows).toBe(false));
    await vi.waitFor(() => expect(announced(qc)).toBe(false));
  });

  for (const [name, failing, other] of [
    ["announce recovery vs a sounds save", saveAnnounceThrows, saveNotificationSounds],
    ["sounds recovery vs an announce save", saveNotificationSounds, saveAnnounceThrows],
  ] as const) {
    it(`a recovery read writes only its own setting: ${name}`, async () => {
      const otherField = other === saveNotificationSounds ? "notificationSounds" : "announceThrows";
      // The recovery read is stale for the other setting: its save has not reached it.
      server = { ...me };
      const qc = new QueryClient();
      qc.setQueryData(["me"], me);
      const failed = failing(qc, true);
      const saved = other(qc, true);
      pending[1].resolve({ ...me, [otherField]: true });
      await saved;
      pending[0].reject(new Error("offline"));
      await expect(failed).rejects.toThrow("offline");
      expect(qc.getQueryData<Me>(["me"])?.[otherField]).toBe(true);
    });
  }

  const soundControl = (start: Me) => {
    const qc = new QueryClient();
    qc.setQueryData(["me"], start);
    const onBlocked = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const hook = renderHook(() => useNotificationSoundControls(qc.getQueryData<Me>(["me"]) ?? null, onBlocked), { wrapper });
    return { qc, onBlocked, ...hook };
  };

  it("shows the sound control's pre-click value when the save and its recovery both fail", async () => {
    getMode = "fail";
    const { qc, result } = soundControl(me);
    const toggled = result.current.toggle();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending[0].reject(new Error("offline"));
    await act(() => toggled);
    expect(qc.getQueryData<Me>(["me"])?.notificationSounds).toBe(false);
    expect(result.current.saving).toBe(false);
  });

  it("shows the recovered sound value even when it differs from the click", async () => {
    server = { ...me, notificationSounds: false };
    const { qc, result } = soundControl(me);
    const toggled = result.current.toggle();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    expect(qc.getQueryData<Me>(["me"])?.notificationSounds).toBe(true);
    pending[0].reject(new Error("offline"));
    await act(() => toggled);
    expect(qc.getQueryData<Me>(["me"])?.notificationSounds).toBe(false);
  });

  it("frees the sound control when the recovery read stalls", async () => {
    vi.useFakeTimers();
    getMode = "stall";
    const { result } = soundControl(me);
    let toggled!: Promise<void>;
    act(() => void (toggled = result.current.toggle()));
    await vi.advanceTimersByTimeAsync(0);
    pending[0].reject(new Error("offline"));
    await act(() => vi.advanceTimersByTimeAsync(saveDeadlineMs));
    await act(() => toggled);
    expect(result.current.saving).toBe(false);
  });

  it("says nothing about blocked audio after the control unmounts", async () => {
    vi.spyOn(notificationAudio, "activate").mockResolvedValue(true);
    vi.spyOn(notificationAudio, "play").mockResolvedValue(true);
    const { onBlocked, result, unmount } = soundControl(me);
    const toggled = result.current.toggle();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    unmount();
    commit(0);
    await toggled;
    await new Promise((r) => setTimeout(r, 0));
    expect(onBlocked).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
