import type { QueryClient } from "@tanstack/react-query";
import { api, ApiError, type Me } from "./api";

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
/** Ticks when a save ends; a read of the server that started before the tick may predate that save. */
let clock = 0;
const endedAt = new Map<string, number>();
/** Take before reading the server, and pass to keepPendingSettings with the answer. */
export const readStamp = () => clock;
/** Completion stamps are kept only for the person the cache shows; any other identity drops them. */
export function keepStampsFor(id: string | undefined) {
  for (const k of endedAt.keys()) if (!id || !k.startsWith(`${id} `)) endedAt.delete(k);
}
export const stampCount = () => endedAt.size;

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
export function keepPendingSettings(fresh: Me, shown: Me | null | undefined, since: number): Me {
  const kept = { ...fresh };
  keepStampsFor(shown?.id === fresh.id ? fresh.id : undefined);
  if (!shown || shown.id !== fresh.id) return kept;
  for (const s of slots.values()) {
    if (s.user !== fresh.id) continue;
    // No save of this setting ended after the read began, so its value is the server's latest baseline.
    if ((endedAt.get(keyOf(s.user, s.field)) ?? -1) <= since) s.confirmed = fresh[s.field] ?? false;
    if (s.inFlight !== null || s.desired !== s.confirmed) kept[s.field] = shown[s.field];
  }
  for (const field of ["notificationSounds", "announceThrows"] as const) {
    if ((endedAt.get(keyOf(fresh.id, field)) ?? -1) > since) kept[field] = shown[field];
  }
  return kept;
}

/**
 * Writes a profile answer into ["me"]. An answer for someone other than the
 * cached person is never written: the identity is read again instead.
 */
export function writeMe(qc: QueryClient, fresh: Me, since: number) {
  const shown = qc.getQueryData<Me | null>(["me"]);
  // Signed out (null) counts as someone else.
  if (shown?.id !== fresh.id) return void qc.refetchQueries({ queryKey: ["me"], exact: true });
  qc.setQueryData<Me | null>(["me"], keepPendingSettings(fresh, shown, since));
}

/** Writes one setting into the cache, only while it still holds this person. */
function show(qc: QueryClient, s: Slot, v: boolean) {
  qc.setQueryData<Me | null>(["me"], (m) => (m && m.id === s.user ? { ...m, [s.field]: v } : m));
}

/** Ends a slot: its callers are told, and later reads of the server are no longer masked. */
function finish(qc: QueryClient, s: Slot, outcome: { me: Me } | { error: unknown }) {
  if (slots.get(keyOf(s.user, s.field)) === s) slots.delete(keyOf(s.user, s.field));
  // Pruned against whoever the cache shows now, never the slot's owner: a late save for someone gone must not erase theirs.
  const cached = qc.getQueryData<Me | null>(["me"])?.id;
  keepStampsFor(cached);
  if (cached === s.user) endedAt.set(keyOf(s.user, s.field), ++clock);
  for (const w of s.waiters.splice(0)) {
    if ("me" in outcome) w.resolve(outcome.me);
    else w.reject(outcome.error);
  }
}

/** The slot's person is gone: nothing more is sent for them, and the identity is read again. */
function lost(qc: QueryClient, s: Slot, reread: boolean) {
  // The refused choice is not left showing: a failed identity read must not make it the next baseline.
  show(qc, s, s.confirmed);
  finish(qc, s, { error: new Error("Signed out before the setting was saved.") });
  if (reread) void qc.refetchQueries({ queryKey: ["me"], exact: true });
}

/** False once the signed-in person changed. */
function stillHere(qc: QueryClient, s: Slot) {
  if (qc.getQueryData<Me | null>(["me"])?.id === s.user) return true;
  lost(qc, s, false);
  return false;
}

function send(qc: QueryClient, s: Slot) {
  if (!stillHere(qc, s)) return;
  const sent = s.desired;
  s.inFlight = sent;
  s.sends++;
  // The server refuses (409) a save for anyone but the signed-in person, so a tab that has not caught up never writes there.
  api<Me>("PATCH", "/api/me/settings", { userId: s.user, [s.field]: sent }).then(
    (me) => {
      s.inFlight = null;
      tellOtherTabs();
      if (me?.id && me.id !== s.user) return lost(qc, s, true);
      if (!stillHere(qc, s)) return;
      s.confirmed = sent;
      if (s.desired !== s.confirmed) return send(qc, s);
      show(qc, s, s.confirmed);
      finish(qc, s, { me });
    },
    (e: unknown) => {
      s.inFlight = null;
      if (e instanceof ApiError && e.status === 409) return lost(qc, s, true);
      void recover(qc, s, e);
    },
  );
}

/**
 * After a failed PATCH (which may still have committed): one GET, ignored
 * entirely if a PATCH started since, writing only this setting. If the choice
 * still differs, or the read failed and the server's value is unknown, the
 * choice is sent once more (a PATCH is idempotent). Otherwise the slot ends:
 * the control shows the last confirmed value and the next server read is
 * trusted.
 */
async function recover(qc: QueryClient, s: Slot, e: unknown) {
  const tag = s.sends;
  let truth: Me | null = null;
  try {
    truth = await api<Me>("GET", "/api/me");
  } catch {
    /* the server's value is unknown */
  }
  if (s.sends !== tag || s.inFlight !== null || slots.get(keyOf(s.user, s.field)) !== s) return;
  if (truth && truth.id !== s.user) return lost(qc, s, true);
  if (!stillHere(qc, s)) return;
  if (truth) s.confirmed = truth[s.field] ?? false;
  if ((!truth || s.desired !== s.confirmed) && !s.retried) {
    s.retried = true;
    return send(qc, s);
  }
  show(qc, s, s.confirmed);
  const me = qc.getQueryData<Me | null>(["me"]);
  finish(qc, s, truth && s.desired === s.confirmed && me ? { me } : { error: e });
}

/** Callers still waiting on a save, across every setting: at most one each. */
export const waitingSaves = () => [...slots.values()].reduce((n, s) => n + s.waiters.length, 0);

/**
 * Saves one setting for the signed-in person: shown at once, sent when no
 * other save of it is in flight, and reconciled when that settles. Only this
 * field is ever written from an answer, so the other setting is never undone.
 * The promise settles when the server agrees or the save fails, or at the
 * deadline, whichever is first; a newer choice settles an older caller at
 * once. A link guest (no announceThrows) has no settings and sends nothing.
 */
function save(qc: QueryClient, field: Setting, enabled: boolean, rendered: string | undefined): Promise<Me> {
  const current = qc.getQueryData<Me | null>(["me"]);
  // The control was drawn for someone the cache no longer holds: its click is theirs, not the new person's.
  if (rendered !== current?.id) {
    void qc.refetchQueries({ queryKey: ["me"], exact: true });
    return Promise.reject(new Error("Your account changed. Try again."));
  }
  if (!current || !("announceThrows" in current)) return Promise.reject(new Error("Settings can't be changed here."));
  const user = current.id;
  const key = keyOf(user, field);
  let s = slots.get(key);
  if (!s) {
    s = { user, field, desired: enabled, confirmed: current[field] ?? false, inFlight: null, sends: 0, retried: false, waiters: [] };
    slots.set(key, s);
  }
  // A replaced caller is told the newer choice, so it never acts as if its own was saved.
  for (const w of s.waiters.splice(0)) w.resolve({ ...current, [field]: enabled });
  s.desired = enabled;
  s.retried = false;
  show(qc, s, enabled);
  const slot = s;
  return new Promise<Me>((resolve, reject) => {
    const timer = setTimeout(() => {
      slot.waiters = slot.waiters.filter((x) => x !== w);
      reject(new Error("Still saving. It will finish in the background."));
    }, saveDeadlineMs);
    const w = {
      resolve: (me: Me) => { clearTimeout(timer); resolve(me); },
      reject: (err: unknown) => { clearTimeout(timer); reject(err); },
    };
    slot.waiters.push(w);
    if (slot.inFlight === null) send(qc, slot);
  });
}

/** `user` is the id of the person the control was rendered for. */
export const saveNotificationSounds = (qc: QueryClient, enabled: boolean, user: string | undefined) => save(qc, "notificationSounds", enabled, user);
export const saveAnnounceThrows = (qc: QueryClient, enabled: boolean, user: string | undefined) => save(qc, "announceThrows", enabled, user);

export function listenForNotificationChanges(refresh: () => void) {
  if (!("BroadcastChannel" in globalThis)) return () => {};
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = refresh;
  return () => channel.close();
}
