import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Me } from "./api";

/** PATCHes wait here to be settled by the test; a GET answers with `server` at once. */
const pending: { body: Partial<Me>; resolve: (me: Me) => void; reject: (e: Error) => void }[] = [];
let server: Me;
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  api: vi.fn((method: string, _p: string, body: Partial<Me>) =>
    method === "GET" ? Promise.resolve({ ...server }) : new Promise<Me>((resolve, reject) => pending.push({ body, resolve, reject }))),
}));
const { listenForNotificationChanges, saveAnnounceThrows, saveNotificationSounds } = await import("./notificationSettings");
const { useMe } = await import("../components/NameGate");
const { api } = await import("./api");

const me: Me = { id: "carrie", name: "Carrie Lawson", avatarHue: 30, notificationSounds: false, announceThrows: false };

describe("overlapping settings saves", () => {
  afterEach(() => void pending.splice(0));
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
});
