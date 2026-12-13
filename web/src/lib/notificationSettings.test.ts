import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Me } from "./api";

/** PATCHes wait here to be settled by the test; a GET answers with `server`, or as `getMode` says. */
const pending: { body: Partial<Me>; resolve: (me: Me) => void; reject: (e: Error) => void }[] = [];
const gets: { resolve: (me: Me) => void; reject: (e: Error) => void }[] = [];
let server: Me;
let getMode: "ok" | "fail" | "held" | "signedOut" = "ok";
vi.mock("./api", async (orig) => ({
  ...(await orig<typeof import("./api")>()),
  api: vi.fn((method: string, _p: string, body: Partial<Me>) =>
    method !== "GET" ? new Promise<Me>((resolve, reject) => pending.push({ body, resolve, reject }))
    : getMode === "ok" ? Promise.resolve({ ...server })
    : getMode === "fail" ? Promise.reject(new Error("still offline"))
    : getMode === "signedOut" ? orig<typeof import("./api")>().then((m) => Promise.reject(new m.ApiError(401, "unauthorized")))
    : new Promise<Me>((resolve, reject) => gets.push({ resolve, reject }))),
}));
const { listenForNotificationChanges, saveAnnounceThrows, saveNotificationSounds, saveDeadlineMs, seenVersions, waitingSaves, watchSignOut, writeMe } = await import("./notificationSettings");
const { useNotificationSoundControls } = await import("./useNotificationSoundControls");
const { notificationAudio } = await import("./notificationAudio");
const { useMe } = await import("../components/NameGate");
const { api, ApiError } = await import("./api");

type Field = "announceThrows" | "notificationSounds";
const saver = { announceThrows: saveAnnounceThrows, notificationSounds: saveNotificationSounds };
const other = (f: Field): Field => (f === "announceThrows" ? "notificationSounds" : "announceThrows");

// Settings state is kept per person, so every test takes a seat of its own.
let seat = 0;
let me: Me;
beforeEach(() => {
  me = { id: `carrie-${++seat}`, name: "Carrie Lawson", avatarHue: 30, notificationSounds: false, announceThrows: false, settingsVersion: 0 };
  server = { ...me };
  vi.mocked(api).mockClear();
});
afterEach(() => {
  pending.splice(0);
  gets.splice(0);
  getMode = "ok";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const room = () => {
  const qc = new QueryClient();
  qc.setQueryData(["me"], me);
  return qc;
};
const shown = (qc: QueryClient, f: Field) => qc.getQueryData<Me>(["me"])?.[f];
const patches = () => vi.mocked(api).mock.calls.filter((c) => c[0] === "PATCH");
/** What the server's trigger does: the version rises only when a setting changes. */
const written = (body: Partial<Me>): Me => {
  const next = { ...server, ...body };
  const changed = next.notificationSounds !== server.notificationSounds || next.announceThrows !== server.announceThrows;
  return { ...next, settingsVersion: (server.settingsVersion ?? 0) + (changed ? 1 : 0) };
};
/** Settles a PATCH the way the server would: it commits what it was sent. */
const commit = (i: number) => {
  server = written(pending[i].body);
  pending[i].resolve({ ...server });
};
/** The PATCH reached the server and committed, but its answer was lost. */
const commitLost = (i: number) => {
  server = written(pending[i].body);
  pending[i].reject(new Error("offline"));
};
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("settings saves", () => {
  it("sends one save per setting at a time and ends on the last choice", async () => {
    const qc = room();
    const on = saveAnnounceThrows(qc, true, me.id);
    const off = saveAnnounceThrows(qc, false, me.id);
    expect(shown(qc, "announceThrows")).toBe(false);
    expect(patches()).toHaveLength(1);
    commit(0);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1].body).toMatchObject({ announceThrows: false });
    commit(1);
    await Promise.all([on, off]);
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  for (const field of ["announceThrows", "notificationSounds"] as const) {
    it(`never has two PATCHes of ${field} in flight, even past the deadline, and ends on the last of several toggles`, async () => {
      vi.useFakeTimers();
      const qc = room();
      const saves = [true, false, true, false].map((v) => saver[field](qc, v, me.id).catch(() => {}));
      await vi.advanceTimersByTimeAsync(saveDeadlineMs + 1);
      await Promise.all(saves);
      vi.useRealTimers();
      // The control is free, but the stalled PATCH is still the only one.
      expect(patches()).toHaveLength(1);
      saver[field](qc, true, me.id).catch(() => {});
      saver[field](qc, false, me.id).catch(() => {});
      commit(0);
      await vi.waitFor(() => expect(pending).toHaveLength(2));
      expect(pending[1].body).toMatchObject({ [field]: false });
      commit(1);
      await settle();
      expect(patches()).toHaveLength(2);
      expect(server[field]).toBe(false);
      expect(shown(qc, field)).toBe(false);
    });

    it(`believes the read-back when a ${field} PATCH rejects late after committing`, async () => {
      vi.useFakeTimers();
      const qc = room();
      const on = saver[field](qc, true, me.id).catch((e: Error) => e);
      await vi.advanceTimersByTimeAsync(saveDeadlineMs + 1);
      vi.useRealTimers();
      expect(await on).toBeInstanceOf(Error);
      commitLost(0);
      await vi.waitFor(() => expect(vi.mocked(api)).toHaveBeenLastCalledWith("GET", "/api/me"));
      await settle();
      expect(shown(qc, field)).toBe(true);
      expect(patches()).toHaveLength(1);
    });

    it(`a ${field} recovery read leaves the other setting's completed save alone`, async () => {
      const qc = room();
      const failed = saver[field](qc, true, me.id);
      const saved = saver[other(field)](qc, true, me.id);
      // The read-back is stale for the other setting: its save has not reached it.
      pending[1].resolve({ ...me, [other(field)]: true });
      await saved;
      getMode = "fail";
      pending[0].reject(new Error("offline"));
      await vi.waitFor(() => expect(pending).toHaveLength(3));
      pending[2].reject(new Error("offline"));
      await expect(failed).rejects.toThrow("offline");
      expect(shown(qc, other(field))).toBe(true);
      expect(shown(qc, field)).toBe(false);
    });
  }

  it("never lets a stale recovery read change what the server confirmed", async () => {
    const qc = room();
    getMode = "held";
    const on = saveAnnounceThrows(qc, true, me.id).catch(() => {});
    pending[0].reject(new Error("offline"));
    await vi.waitFor(() => expect(gets).toHaveLength(1));
    // A newer choice goes out and commits while the read is outstanding.
    const off = saveAnnounceThrows(qc, false, me.id);
    commit(1);
    await off;
    gets[0].resolve({ ...me, announceThrows: true });
    await on;
    expect(shown(qc, "announceThrows")).toBe(false);
    // Later both a save and its read-back fail: the display falls back to the confirmed Off.
    getMode = "fail";
    const again = saveAnnounceThrows(qc, true, me.id);
    pending[2].reject(new Error("offline"));
    await vi.waitFor(() => expect(pending).toHaveLength(4));
    pending[3].reject(new Error("offline"));
    await expect(again).rejects.toThrow("offline");
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  it("sends nothing for a person who is no longer signed in", async () => {
    const qc = room();
    const off = saveAnnounceThrows(qc, false, me.id).catch(() => {});
    const on = saveAnnounceThrows(qc, true, me.id).catch(() => {});
    qc.setQueryData(["me"], { ...me, id: "someone-else" });
    pending[0].resolve({ ...me });
    await Promise.all([off, on]);
    expect(patches()).toHaveLength(1);
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  it("re-sends the choice when a save and its read-back both fail, since the server's value is unknown", async () => {
    const qc = room();
    const on = saveAnnounceThrows(qc, true, me.id).catch(() => {});
    const off = saveAnnounceThrows(qc, false, me.id).catch(() => {});
    getMode = "fail";
    commitLost(0);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1].body).toMatchObject({ announceThrows: false });
    commit(1);
    await Promise.all([on, off]);
    expect(server.announceThrows).toBe(false);
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  it("ignores a recovery read once a newer save has started", async () => {
    const qc = room();
    getMode = "held";
    void saveAnnounceThrows(qc, true, me.id).catch(() => {});
    pending[0].reject(new Error("offline"));
    await vi.waitFor(() => expect(gets).toHaveLength(1));
    let settled = false;
    const off = saveAnnounceThrows(qc, false, me.id).finally(() => (settled = true)).catch(() => {});
    pending[1].reject(new Error("offline"));
    await vi.waitFor(() => expect(gets).toHaveLength(2));
    // The first read finishes late: it must not settle, retry, or change anything.
    gets[0].resolve({ ...me, announceThrows: false });
    await settle();
    expect(settled).toBe(false);
    expect(patches()).toHaveLength(2);
    expect(shown(qc, "announceThrows")).toBe(false);
    gets[1].resolve({ ...me, announceThrows: false });
    await off;
    expect(settled).toBe(true);
    expect(patches()).toHaveLength(2);
  });

  const signedIn = async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    watchSignOut(qc);
    const { result } = renderHook(() => useMe(), { wrapper });
    await waitFor(() => expect(result.current.data).toBeTruthy());
    vi.mocked(api).mockClear();
    return qc;
  };
  const getsSent = () => vi.mocked(api).mock.calls.filter((c) => c[0] === "GET").length;

  it("never lets a profile answer older than a confirmed save reset it while the next save is in flight", async () => {
    const qc = await signedIn();
    // An avatar answer read before the first save committed: Off, at version 0.
    const avatarAnswer = { ...server, avatarIcon: "a-0052030" };
    void saveAnnounceThrows(qc, true, me.id);
    const off = saveAnnounceThrows(qc, false, me.id);
    commit(0);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    writeMe(qc, avatarAnswer);
    getMode = "fail";
    pending[1].reject(new ApiError(409, "signed in as someone else"));
    await expect(off).rejects.toThrow("Signed out");
    await settle();
    // The saved value is On; the refused Off must not roll back past it.
    expect(shown(qc, "announceThrows")).toBe(true);
  });

  it("never lets a profile answer older than a fresh read undo it after switching away and back", async () => {
    const qc = await signedIn();
    const ada = me;
    const avatarAnswer = { ...server, avatarIcon: "a-0052030" };
    const on = saveAnnounceThrows(qc, true, ada.id);
    // Mel is signed in before Ada's save answers.
    qc.setQueryData(["me"], { ...ada, id: `${ada.id}-mel`, name: "Mel" });
    commit(0);
    await expect(on).rejects.toThrow("Signed out");
    // Ada is back, and the identity read shows her saved On.
    await vi.waitFor(() => expect(qc.getQueryData<Me>(["me"])?.id).toBe(ada.id));
    expect(shown(qc, "announceThrows")).toBe(true);
    writeMe(qc, avatarAnswer);
    expect(qc.getQueryData<Me>(["me"])?.avatarIcon).toBe("a-0052030");
    expect(shown(qc, "announceThrows")).toBe(true);
  });

  it("stops sending once a response names someone else, and a click before the identity read lands names the old person", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, true, me.id);
    const off = saveAnnounceThrows(qc, false, me.id);
    getMode = "held";
    pending[0].resolve({ ...me, id: "someone-else", announceThrows: true });
    await expect(off).rejects.toThrow("Signed out");
    await expect(on).resolves.toMatchObject({ announceThrows: false });
    await vi.waitFor(() => expect(gets).toHaveLength(1));
    // A click before the identity read lands names the old person, so the server refuses it.
    const click = saveAnnounceThrows(qc, true, me.id);
    expect(pending[1].body).toEqual({ userId: me.id, announceThrows: true });
    pending[1].reject(new ApiError(409, "signed in as someone else"));
    await expect(click).rejects.toThrow("Signed out");
    await vi.waitFor(() => expect(gets.length).toBeGreaterThanOrEqual(2));
    for (const g of gets) g.resolve({ ...me, id: "someone-else" });
    await vi.waitFor(() => expect(qc.getQueryData<Me>(["me"])?.id).toBe("someone-else"));
  });

  it("treats a 409 as a changed identity: no read-back, no retry, and the identity is read again, even after a failed identity read", async () => {
    const qc = await signedIn();
    getMode = "fail";
    const first = saveAnnounceThrows(qc, true, me.id);
    pending[0].resolve({ ...me, id: "someone-else" });
    await expect(first).rejects.toThrow("Signed out");
    // The identity read failed: the cache still holds the old person.
    await vi.waitFor(() => expect(getsSent()).toBeGreaterThan(0));
    await settle();
    expect(qc.getQueryData<Me>(["me"])?.id).toBe(me.id);
    const again = saveAnnounceThrows(qc, true, me.id);
    expect(pending[1].body).toEqual({ userId: me.id, announceThrows: true });
    const before = getsSent();
    pending[1].reject(new ApiError(409, "signed in as someone else"));
    await expect(again).rejects.toThrow("Signed out");
    await vi.waitFor(() => expect(getsSent()).toBeGreaterThan(before));
    await settle();
    // Never re-sent: the server said this tab is saving for the wrong person.
    expect(patches()).toHaveLength(2);
  });

  it("shows the confirmed value again when a save is refused 409 and the identity read fails", async () => {
    const qc = await signedIn();
    getMode = "fail";
    const on = saveAnnounceThrows(qc, true, me.id);
    pending[0].reject(new ApiError(409, "signed in as someone else"));
    await expect(on).rejects.toThrow("Signed out");
    await vi.waitFor(() => expect(getsSent()).toBeGreaterThan(0));
    await settle();
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  it("refuses a click from a control drawn for the previous person, and reads the identity again", async () => {
    const qc = await signedIn();
    qc.setQueryData<Me>(["me"], { ...me, id: "mel" });
    await expect(saveAnnounceThrows(qc, true, me.id)).rejects.toThrow("account changed");
    expect(patches()).toHaveLength(0);
    await vi.waitFor(() => expect(getsSent()).toBeGreaterThan(0));
  });

  it("keeps the current person's saved value when the previous person's save ends late", async () => {
    const qc = await signedIn();
    const ada = me.id;
    const adaSave = saveAnnounceThrows(qc, true, ada).catch(() => {});
    const mel: Me = { ...me, id: `${ada}-mel` };
    qc.setQueryData(["me"], mel);
    const melSave = saveAnnounceThrows(qc, true, mel.id);
    getMode = "held";
    const refetch = qc.refetchQueries({ queryKey: ["me"], exact: true });
    await vi.waitFor(() => expect(gets).toHaveLength(1));
    pending[1].resolve({ ...mel, announceThrows: true, settingsVersion: 1 });
    await melSave;
    // Ada's answer arrives after the cache moved on.
    pending[0].resolve({ ...me, announceThrows: true, settingsVersion: 1 });
    await adaSave;
    // The Mel read left before Mel's save committed and still says Off.
    gets[0].resolve({ ...mel, announceThrows: false });
    await act(() => refetch);
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ id: mel.id, announceThrows: true });
  });

  it("restores the latest server value, not the pre-click one, when a save is refused 409", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, false, me.id).catch(() => {});
    // Another tab turned it On; this tab's read sees that while its Off is in flight.
    server = { ...me, announceThrows: true, settingsVersion: 1 };
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(shown(qc, "announceThrows")).toBe(false);
    getMode = "fail";
    pending[0].reject(new ApiError(409, "signed in as someone else"));
    await on;
    await settle();
    expect(shown(qc, "announceThrows")).toBe(true);
  });

  it("reads the identity again for a stale click once the cache shows nobody", async () => {
    const qc = await signedIn();
    qc.setQueryData(["me"], null);
    await expect(saveAnnounceThrows(qc, true, me.id)).rejects.toThrow("account changed");
    await vi.waitFor(() => expect(getsSent()).toBeGreaterThan(0));
    expect(patches()).toHaveLength(0);
  });

  it("never writes a late profile answer once the cache shows nobody", async () => {
    const qc = await signedIn();
    // Signed out while the avatar or name write was in flight.
    qc.setQueryData(["me"], null);
    writeMe(qc, { ...me, avatarIcon: "a-0052030" });
    expect(qc.getQueryData(["me"])).toBeNull();
  });

  it("stops and reads the identity again when a recovery read names someone else", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, true, me.id);
    server = { ...me, id: "someone-else" };
    pending[0].reject(new Error("offline"));
    await expect(on).rejects.toThrow("Signed out");
    // One recovery read, then the identity refetch.
    await vi.waitFor(() => expect(getsSent()).toBe(2));
    await vi.waitFor(() => expect(qc.getQueryData<Me>(["me"])?.id).toBe("someone-else"));
    expect(patches()).toHaveLength(1);
  });

  for (const ticks of [0, 1, 2, 3, 4, 5, 6]) {
    it(`keeps a save that starts and ends while a read is being written (${ticks} ticks)`, async () => {
      const qc = await signedIn();
      getMode = "held";
      const refetch = qc.refetchQueries({ queryKey: ["me"], exact: true });
      await vi.waitFor(() => expect(gets).toHaveLength(1));
      gets[0].resolve({ ...me, announceThrows: false });
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      const on = saveAnnounceThrows(qc, true, me.id);
      commit(0);
      await on;
      await act(() => refetch);
      expect(shown(qc, "announceThrows")).toBe(true);
    });
  }

  it("never lets a read that started before a save committed undo it once the save ends", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, true, me.id);
    getMode = "held";
    const refetch = qc.refetchQueries({ queryKey: ["me"], exact: true });
    await vi.waitFor(() => expect(gets).toHaveLength(1));
    commit(0);
    await on;
    // The read left before the commit and carries the old Off.
    gets[0].resolve({ ...me, announceThrows: false });
    await act(() => refetch);
    expect(shown(qc, "announceThrows")).toBe(true);
    // A read that starts afterwards is believed.
    getMode = "ok";
    server = { ...server, announceThrows: false, settingsVersion: 2 };
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  it("ignores the settings in an unversioned answer once a version was seen", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, true, me.id);
    commit(0);
    await on;
    // An old pod's avatar reply: no version, and the Off it read before the save.
    writeMe(qc, { ...me, settingsVersion: undefined, avatarIcon: "a-0052030" });
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ avatarIcon: "a-0052030", announceThrows: true, settingsVersion: 1 });
  });

  it("publishes every setting of a newer save reply, not only the saved one", async () => {
    const qc = await signedIn();
    const sounds = saveNotificationSounds(qc, true, me.id);
    // Another tab turned announcements On first (v1); the sounds save lands at v2.
    server = { ...server, announceThrows: true, settingsVersion: 1 };
    commit(0);
    await sounds;
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ notificationSounds: true, announceThrows: true, settingsVersion: 2 });
  });

  it("settles to another tab's later choice after a lost reply instead of sending again", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, true, me.id);
    commitLost(0);
    // Another tab turned it Off (v2) before the recovery read.
    server = { ...server, announceThrows: false, settingsVersion: 2 };
    await expect(on).rejects.toThrow("offline");
    await settle();
    expect(patches()).toHaveLength(1);
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  it("sends the queued click again when an old pod's unversioned read-back says nothing", async () => {
    const qc = await signedIn();
    void saveAnnounceThrows(qc, true, me.id).catch(() => {});
    void saveAnnounceThrows(qc, false, me.id).catch(() => {});
    commitLost(0);
    // The recovery read is answered by a pod from before versions, and happens to match the queued Off.
    server = { ...server, announceThrows: false, settingsVersion: undefined };
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1].body).toMatchObject({ announceThrows: false });    commit(1);
    await vi.waitFor(() => expect(waitingSaves()).toBe(0));
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  it("shows the newest snapshot after a newer reply that was followed by a failed retry", async () => {
    // No identity read of its own, so only the save path can show the other tab's sounds.
    const qc = room();
    void saveAnnounceThrows(qc, true, me.id).catch(() => {});
    void saveAnnounceThrows(qc, false, me.id).catch(() => {});
    // Another tab turns sounds On (v1); this tab's On lands at v2, and its queued Off then fails twice.
    server = { ...server, notificationSounds: true, settingsVersion: 1 };
    commit(0);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    getMode = "fail";
    pending[1].reject(new Error("offline"));
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    pending[2].reject(new Error("offline"));
    await vi.waitFor(() => expect(waitingSaves()).toBe(0));
    await settle();
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ announceThrows: true, notificationSounds: true, settingsVersion: 2 });
  });

  it("keeps the current version when a superseded read answers 401", async () => {
    const qc = await signedIn();
    getMode = "held";
    const first = qc.refetchQueries({ queryKey: ["me"], exact: true });
    await vi.waitFor(() => expect(gets).toHaveLength(1));
    const second = qc.refetchQueries({ queryKey: ["me"], exact: true });
    await vi.waitFor(() => expect(gets).toHaveLength(2));
    gets[1].resolve({ ...me, announceThrows: true, settingsVersion: 2 });
    await act(() => second);
    const { ApiError: E } = await import("./api");
    gets[0].reject(new E(401, "unauthorized"));
    await act(() => first.catch(() => {}));
    expect(seenVersions()).toBe(1);
    writeMe(qc, { ...me, announceThrows: false, settingsVersion: 1 });
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ announceThrows: true, settingsVersion: 2 });
  });

  it("shows the pre-click value after both attempts fail, before any versioned reply", async () => {
    const qc = room();
    const announce = saveAnnounceThrows(qc, true, me.id);
    const sounds = saveNotificationSounds(qc, true, me.id);
    // An old pod answers the sounds save without a version.
    pending[1].resolve({ ...me, notificationSounds: true, settingsVersion: undefined });
    await sounds;
    getMode = "fail";
    pending[0].reject(new Error("offline"));
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    pending[2].reject(new Error("offline"));
    await expect(announce).rejects.toThrow("offline");
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  it("re-reads after a save reply without a version once one was seen, so the cache and the promise agree", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, true, me.id);
    // Another tab's Off is read at v2 while this On is still held.
    server = { ...server, announceThrows: false, settingsVersion: 2 };
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    // An old pod answers the On without a version.
    pending[0].resolve({ ...me, announceThrows: true, settingsVersion: undefined });
    await expect(on).rejects.toThrow();
    await settle();
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ announceThrows: false, settingsVersion: 2 });
  });

  it("drops every version when a read that finds nobody is written, with no identity hook mounted", async () => {
    const qc = room();
    watchSignOut(qc);
    writeMe(qc, { ...me, settingsVersion: 1 });
    expect(seenVersions()).toBe(1);
    await qc.fetchQuery({ queryKey: ["me"], queryFn: async () => null, staleTime: 0 });
    expect(seenVersions()).toBe(0);
  });

  it("forgets the versions of everyone the cache no longer shows", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, true, me.id);
    commit(0);
    await on;
    expect(seenVersions()).toBe(1);
    getMode = "signedOut";
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(seenVersions()).toBe(0);
  });

  it("never publishes an equal version with a different value over the one seen", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, true, me.id);
    commit(0);
    await on;
    server = { ...server, announceThrows: false };
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(shown(qc, "announceThrows")).toBe(true);
  });

  it("sends a queued choice when another setting's newer answer lands first", async () => {
    const qc = await signedIn();
    void saveAnnounceThrows(qc, true, me.id);
    const off = saveAnnounceThrows(qc, false, me.id);
    const sounds = saveNotificationSounds(qc, true, me.id);
    // The server commits announcements On (v1), then sounds (v2); the v2 answer arrives first.
    server = { ...server, announceThrows: true, settingsVersion: 1 };
    const v1 = { ...server };
    commit(1);
    await sounds;
    pending[0].resolve(v1);
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2].body).toMatchObject({ announceThrows: false });
    commit(2);
    await off;
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  it("settles to another tab's later choice instead of sending an answered click again", async () => {
    const qc = await signedIn();
    const on = saveAnnounceThrows(qc, true, me.id);
    server = { ...server, announceThrows: true, settingsVersion: 1 };
    const v1 = { ...server };
    // Another tab turns it Off (v2), and this tab reads that.
    server = { ...server, announceThrows: false, settingsVersion: 2 };
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    pending[0].resolve(v1);
    void on.catch(() => {});
    await settle();
    await settle();
    expect(patches()).toHaveLength(1);
    expect(shown(qc, "announceThrows")).toBe(false);
  });

  for (const cache of ["nobody", "someone else"] as const) {
    it(`never publishes an older answer for a person while the cache shows ${cache}`, async () => {
      const qc = await signedIn();
      const stale = { ...server };
      const on = saveAnnounceThrows(qc, true, me.id);
      commit(0);
      await on;
      qc.setQueryData(["me"], cache === "nobody" ? null : { ...me, id: `${me.id}-mel`, name: "Mel" });
      getMode = "held";
      const refetch = qc.refetchQueries({ queryKey: ["me"], exact: true });
      await vi.waitFor(() => expect(gets).toHaveLength(1));
      gets[0].resolve(stale);
      await act(() => refetch);
      expect(qc.getQueryData<Me>(["me"])).toMatchObject({ id: me.id, announceThrows: true, settingsVersion: 1 });
    });
  }

  it("never sends for a link guest, who has no settings", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["me"], { id: "guest", name: "Guest", avatarHue: 1, linkSessionId: "s1" });
    // Rendered for the guest itself, so only the no-settings guard can refuse.
    await expect(saveAnnounceThrows(qc, true, "guest")).rejects.toThrow("can't be changed here");
    await expect(saveNotificationSounds(qc, true, "guest")).rejects.toThrow("can't be changed here");
    expect(patches()).toHaveLength(0);
  });

  it("trusts the next server read after a save finally fails", async () => {
    server = { ...me };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useMe(), { wrapper });
    await waitFor(() => expect(result.current.data).toBeTruthy());
    getMode = "fail";
    const on = saveAnnounceThrows(qc, true, me.id);
    pending[0].reject(new Error("offline"));
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1].reject(new Error("offline"));
    await expect(on).rejects.toThrow("offline");
    expect(shown(qc, "announceThrows")).toBe(false);
    // Another tab turns it on; this tab's focus refetch must show it.
    getMode = "ok";
    server = { ...me, announceThrows: true, settingsVersion: 1 };
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(shown(qc, "announceThrows")).toBe(true);
    expect(result.current.data?.announceThrows).toBe(true);
  });

  it("keeps waiting callers bounded while a PATCH never answers", async () => {
    vi.useFakeTimers();
    const qc = room();
    const first = saveAnnounceThrows(qc, true, me.id);
    for (let i = 1; i < 50; i++) void saveAnnounceThrows(qc, i % 2 === 0, me.id).catch(() => {});
    expect(waitingSaves()).toBe(1);
    expect(patches()).toHaveLength(1);
    // Replaced at once, without waiting on the stalled PATCH, and told the newer choice (49 is odd: Off).
    await vi.advanceTimersByTimeAsync(0);
    await expect(first).resolves.toMatchObject({ announceThrows: false });
    await vi.advanceTimersByTimeAsync(saveDeadlineMs + 1);
    expect(waitingSaves()).toBe(0);
  });

  it("a stale read-back for one setting leaves the other setting's pending choice alone", async () => {
    const qc = room();
    const sounds = saveNotificationSounds(qc, true, me.id).catch(() => {});
    void saveAnnounceThrows(qc, true, me.id).catch(() => {});
    // The sounds read-back still carries announce Off: that save has not landed.
    server = { ...me, notificationSounds: true, announceThrows: false };
    pending[0].reject(new Error("offline"));
    await sounds;
    expect(shown(qc, "announceThrows")).toBe(true);
    expect(shown(qc, "notificationSounds")).toBe(true);
  });

  it("keeps a setting's pending choice when another tab's change refetches me", async () => {
    server = { ...me, notificationSounds: true };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useMe(), { wrapper });
    await waitFor(() => expect(result.current.data).toBeTruthy());
    const saving = saveAnnounceThrows(qc, true, me.id);
    // Another tab turned sounds Off.
    server = { ...server, notificationSounds: false, settingsVersion: 1 };
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    expect(qc.getQueryData(["me"])).toMatchObject({ announceThrows: true, notificationSounds: false });
    commit(0);
    await saving;
    await act(() => qc.refetchQueries({ queryKey: ["me"], exact: true }));
    // The other-tab broadcast's own refetch can leave the render a tick behind the cache.
    await waitFor(() => expect(result.current.data).toMatchObject({ announceThrows: true }));
  });

  it("never lets one save's response flip the other setting back", async () => {
    const qc = room();
    const sounds = saveNotificationSounds(qc, true, me.id);
    const announce = saveAnnounceThrows(qc, true, me.id);
    pending[0].resolve({ ...me, notificationSounds: true, announceThrows: false, settingsVersion: 1 });
    await sounds;
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ notificationSounds: true, announceThrows: true });
    pending[1].resolve({ ...me, notificationSounds: true, announceThrows: true, settingsVersion: 2 });
    await announce;
    expect(qc.getQueryData<Me>(["me"])).toMatchObject({ notificationSounds: true, announceThrows: true });
  });

  it("tells other tabs when the announce setting changes, and they refetch", async () => {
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
    const qc = room();
    const announce = saveAnnounceThrows(qc, true, me.id);
    commit(0);
    await announce;
    expect(refetch).toHaveBeenCalledTimes(1);
    stop();
    vi.unstubAllGlobals();
  });
});

describe("the sound control", () => {
  const control = (start: Me) => {
    const qc = new QueryClient();
    qc.setQueryData(["me"], start);
    const onBlocked = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const hook = renderHook(() => useNotificationSoundControls(qc.getQueryData<Me>(["me"]) ?? null, onBlocked), { wrapper });
    return { qc, onBlocked, ...hook };
  };

  it("shows On when the save committed but lost its answer", async () => {
    const { qc, result } = control(me);
    const toggled = result.current.toggle();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    commitLost(0);
    await act(() => toggled);
    expect(qc.getQueryData<Me>(["me"])?.notificationSounds).toBe(true);
  });

  it("shows the pre-click value when every request fails", async () => {
    getMode = "fail";
    const { qc, result } = control(me);
    const toggled = result.current.toggle();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending[0].reject(new Error("offline"));
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1].reject(new Error("offline"));
    await act(() => toggled);
    expect(qc.getQueryData<Me>(["me"])?.notificationSounds).toBe(false);
    expect(result.current.saving).toBe(false);
  });

  it("is free again at the deadline when the save stalls", async () => {
    vi.useFakeTimers();
    const { result } = control(me);
    let toggled!: Promise<void>;
    act(() => void (toggled = result.current.toggle()));
    await act(() => vi.advanceTimersByTimeAsync(saveDeadlineMs + 1));
    await act(() => toggled);
    expect(result.current.saving).toBe(false);
  });

  it("does not preview an enable that a newer save has already replaced", async () => {
    vi.spyOn(notificationAudio, "activate").mockResolvedValue(true);
    const play = vi.spyOn(notificationAudio, "play").mockResolvedValue(true);
    const { qc, onBlocked, result } = control(me);
    const toggled = result.current.toggle();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    const off = saveNotificationSounds(qc, false, me.id);
    await act(() => toggled);
    await settle();
    expect(play).not.toHaveBeenCalled();
    expect(onBlocked).not.toHaveBeenCalled();
    commit(0);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    commit(1);
    await off;
  });

  it("neither previews nor reports when sounds turn Off while audio is still starting", async () => {
    let ready!: (v: boolean) => void;
    vi.spyOn(notificationAudio, "activate").mockReturnValue(new Promise<boolean>((r) => (ready = r)));
    const play = vi.spyOn(notificationAudio, "play").mockResolvedValue(true);
    const { qc, onBlocked, result } = control(me);
    const toggled = result.current.toggle();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    commit(0);
    await act(() => toggled);
    // Another tab turns sounds Off; this tab refetches before audio is ready.
    qc.setQueryData<Me>(["me"], (m) => ({ ...m!, notificationSounds: false }));
    ready(false);
    await settle();
    expect(onBlocked).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });

  it("does not preview from Enable audio once sounds turned Off while audio was starting", async () => {
    let ready!: (v: boolean) => void;
    vi.spyOn(notificationAudio, "activate").mockReturnValue(new Promise<boolean>((r) => (ready = r)));
    const play = vi.spyOn(notificationAudio, "play").mockResolvedValue(true);
    const { qc, onBlocked, result } = control({ ...me, notificationSounds: true });
    const recovering = result.current.recover();
    qc.setQueryData<Me>(["me"], (m) => ({ ...m!, notificationSounds: false }));
    ready(true);
    await act(() => recovering);
    expect(play).not.toHaveBeenCalled();
    expect(onBlocked).not.toHaveBeenCalled();
  });

  it("does not preview from Enable audio after the account changed", async () => {
    let ready!: (v: boolean) => void;
    vi.spyOn(notificationAudio, "activate").mockReturnValue(new Promise<boolean>((r) => (ready = r)));
    const play = vi.spyOn(notificationAudio, "play").mockResolvedValue(true);
    const { qc, result } = control({ ...me, notificationSounds: true });
    const recovering = result.current.recover();
    qc.setQueryData<Me>(["me"], { ...me, id: "mel", notificationSounds: true });
    ready(true);
    await act(() => recovering);
    expect(play).not.toHaveBeenCalled();
  });

  it("says nothing about blocked audio after the control unmounts", async () => {
    vi.spyOn(notificationAudio, "activate").mockResolvedValue(true);
    vi.spyOn(notificationAudio, "play").mockResolvedValue(true);
    const { onBlocked, result, unmount } = control(me);
    const toggled = result.current.toggle();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    unmount();
    commit(0);
    await toggled;
    await settle();
    expect(onBlocked).not.toHaveBeenCalled();
  });

  it("neither reports nor previews when Enable audio finishes after the control unmounts", async () => {
    let ready!: (v: boolean) => void;
    vi.spyOn(notificationAudio, "activate").mockReturnValue(new Promise<boolean>((r) => (ready = r)));
    const play = vi.spyOn(notificationAudio, "play").mockResolvedValue(true);
    const { onBlocked, result, unmount } = control(me);
    const recovering = result.current.recover();
    unmount();
    ready(true);
    await recovering;
    expect(onBlocked).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });
});
