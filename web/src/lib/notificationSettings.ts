import type { QueryClient } from "@tanstack/react-query";
import { api, type Me } from "./api";

const channelName = "parley-notification-settings";
type Setting = "notificationSounds" | "announceThrows";

/**
 * One writer per person and setting: `desired` is the latest choice,
 * `confirmed` what the server last confirmed, `inFlight` the value being sent.
 * There is never more than one PATCH in flight, and none is ever abandoned.
 */
type Slot = {
  user: string;
  field: Setting;
  desired: boolean;
  confirmed: boolean;
  inFlight: boolean | null;
  /** Bumped by every PATCH, so a recovery read older than one is not believed. */
  sends: number;
  /** A failed save is re-sent at most once per choice. */
  retried: boolean;
  waiters: { resolve: (me: Me) => void; reject: (e: unknown) => void }[];
};
const slots = new Map<string, Slot>();
const keyOf = (user: string, field: Setting) => `${user} ${field}`;

/** After this the caller stops waiting, so a control is never held busy; the save itself carries on. */
export const saveDeadlineMs = 10_000;

function tellOtherTabs() {
  if (!("BroadcastChannel" in globalThis)) return;
  const sender = new BroadcastChannel(channelName);
  sender.postMessage("changed");
  sender.close();
}

/**
 * A refetched identity, with every setting whose save is in flight or not yet
 * confirmed kept at the value this tab is showing: the server has not caught up.
 */
export function keepPendingSettings(fresh: Me, shown: Me | null | undefined): Me {
  const kept = { ...fresh };
  for (const s of slots.values()) {
    if (s.user !== fresh.id || !shown || shown.id !== fresh.id) continue;
    if (s.inFlight !== null || s.desired !== s.confirmed) kept[s.field] = shown[s.field];
  }
  return kept;
}

/** Writes one setting into the cache, only while it still holds this person. */
function show(qc: QueryClient, s: Slot, v: boolean) {
  qc.setQueryData<Me | null>(["me"], (m) => (m && m.id === s.user ? { ...m, [s.field]: v } : m));
}

/** False once the signed-in person changed: the slot is dropped and its callers told. */
function stillHere(qc: QueryClient, s: Slot) {
  if (qc.getQueryData<Me | null>(["me"])?.id === s.user) return true;
  slots.delete(keyOf(s.user, s.field));
  for (const w of s.waiters.splice(0)) w.reject(new Error("Signed out before the setting was saved."));
  return false;
}

function send(qc: QueryClient, s: Slot) {
  if (!stillHere(qc, s)) return;
  const sent = s.desired;
  s.inFlight = sent;
  s.sends++;
  api<Me>("PATCH", "/api/me/settings", { [s.field]: sent }).then(
    (me) => {
      s.inFlight = null;
      s.confirmed = sent;
      tellOtherTabs();
      if (!stillHere(qc, s)) return;
      if (s.desired !== s.confirmed) return send(qc, s);
      show(qc, s, s.confirmed);
      for (const w of s.waiters.splice(0)) w.resolve(me);
    },
    (e: unknown) => {
      s.inFlight = null;
      void recover(qc, s, e);
    },
  );
}

/**
 * After a failed PATCH (which may still have committed): one GET, believed
 * only if no PATCH started meanwhile, writing only this setting. Then one
 * re-send if the choice still differs, else the control shows what the
 * server holds and callers hear the failure.
 */
async function recover(qc: QueryClient, s: Slot, e: unknown) {
  const sends = s.sends;
  try {
    const truth = await api<Me>("GET", "/api/me");
    if (s.sends === sends && truth.id === s.user) s.confirmed = truth[s.field] ?? false;
  } catch {
    /* keep the last confirmed value */
  }
  if (!stillHere(qc, s) || s.inFlight !== null) return;
  if (s.desired !== s.confirmed && !s.retried) {
    s.retried = true;
    return send(qc, s);
  }
  show(qc, s, s.confirmed);
  const me = qc.getQueryData<Me | null>(["me"]);
  for (const w of s.waiters.splice(0)) {
    if (s.desired === s.confirmed && me) w.resolve(me);
    else w.reject(e);
  }
}

/**
 * Saves one setting for the signed-in person: shown at once, sent when no
 * other save of it is in flight, and reconciled when that settles. Only this
 * field is ever written from an answer, so the other setting is never undone.
 * The promise settles when the server agrees or the save fails, or at the
 * deadline, whichever is first.
 */
function save(qc: QueryClient, field: Setting, enabled: boolean): Promise<Me> {
  const user = qc.getQueryData<Me | null>(["me"])?.id ?? "";
  const key = keyOf(user, field);
  let s = slots.get(key);
  if (!s) {
    const confirmed = qc.getQueryData<Me | null>(["me"])?.[field] ?? false;
    s = { user, field, desired: enabled, confirmed, inFlight: null, sends: 0, retried: false, waiters: [] };
    slots.set(key, s);
  }
  // An idle slot takes what the cache holds now: another tab may have changed it.
  else if (s.inFlight === null && s.desired === s.confirmed) s.confirmed = qc.getQueryData<Me | null>(["me"])?.[field] ?? false;
  s.desired = enabled;
  s.retried = false;
  show(qc, s, enabled);
  const slot = s;
  const done = new Promise<Me>((resolve, reject) => slot.waiters.push({ resolve, reject }));
  if (s.inFlight === null) send(qc, s);
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Still saving. It will finish in the background.")), saveDeadlineMs);
  });
  return Promise.race([done, late]).finally(() => clearTimeout(timer));
}

export const saveNotificationSounds = (qc: QueryClient, enabled: boolean) => save(qc, "notificationSounds", enabled);
export const saveAnnounceThrows = (qc: QueryClient, enabled: boolean) => save(qc, "announceThrows", enabled);

export function listenForNotificationChanges(refresh: () => void) {
  if (!("BroadcastChannel" in globalThis)) return () => {};
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = refresh;
  return () => channel.close();
}
