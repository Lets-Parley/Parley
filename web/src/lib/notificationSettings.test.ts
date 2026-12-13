import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { Me } from "./api";

const pending: { body: Partial<Me>; resolve: (me: Me) => void }[] = [];
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  api: vi.fn((_m: string, _p: string, body: Partial<Me>) => new Promise<Me>((resolve) => pending.push({ body, resolve }))),
}));
const { saveAnnounceThrows, saveNotificationSounds } = await import("./notificationSettings");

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

  it("tells other tabs when the announce setting changes", async () => {
    const posted = vi.fn();
    vi.stubGlobal("BroadcastChannel", class { postMessage = posted; close() {} });
    const qc = new QueryClient();
    qc.setQueryData(["me"], me);
    const announce = saveAnnounceThrows(qc, true);
    pending[0].resolve({ ...me, announceThrows: true });
    await announce;
    expect(posted).toHaveBeenCalledWith("changed");
    vi.unstubAllGlobals();
  });
});
