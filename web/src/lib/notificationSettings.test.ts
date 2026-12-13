import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { Me } from "./api";

const pending: { body: Partial<Me>; resolve: (me: Me) => void }[] = [];
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  api: vi.fn((_m: string, _p: string, body: Partial<Me>) => new Promise<Me>((resolve) => pending.push({ body, resolve }))),
}));
const { listenForNotificationChanges, saveAnnounceThrows, saveNotificationSounds } = await import("./notificationSettings");

const me: Me = { id: "carrie", name: "Carrie Lawson", avatarHue: 30, notificationSounds: false, announceThrows: false };

describe("overlapping settings saves", () => {
  afterEach(() => void pending.splice(0));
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
    const { api } = await import("./api");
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
