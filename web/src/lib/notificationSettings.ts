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
  /** A click in this tab since the PATCH in flight began: only that is sent again. */
  clicked: boolean;
  /** A failed save is re-sent at most once per choice. */
  retried: boolean;
  waiters: { resolve: (me: Me) => void; reject: (e: unknown) => void }[];
};
const slots = new Map<string, Slot>();
const keyOf = (user: string, field: Setting) => `${user} ${field}`;
type Settings = Pick<Me, "settingsVersion" | "notificationSounds" | "announceThrows">;
/**
 * The newest server settings for each person. Only server answers are ever
 * recorded here, never the cache. Once a version is seen for a person, only a
 * higher version replaces it.
 */
const newest = new Map<string, Settings>();
export const seenVersions = () => newest.size;
/** Versions are kept only for the person the cache shows; any other identity, or nobody, drops them. */
export function keepVersionsFor(id: string | undefined) {
  for (const k of newest.keys()) if (k !== id) newest.delete(k);
}

const watched = new WeakSet<QueryClient>();
/**
 * Call once with each QueryClient. A read that finds nobody drops every
 * version, but only once its null is written to the cache: a superseded read
 * never is, and a local write of null is not a read.
 */
export function watchSignOut(qc: QueryClient) {
  if (watched.has(qc)) return;
  watched.add(qc);
  qc.getQueryCache().subscribe((e) => {
    if (e.type === "updated" && e.action.type === "success" && !e.action.manual && e.query.queryKey[0] === "me" && e.query.state.data === null) keepVersionsFor(undefined);
  });
}

/**
 * Records a server answer. "new": it is now the newest, and the confirmed
 * baseline of each of that person's slots. "known": the version is not above
 * the newest, which stands. "unknown": it has no version although one was
 * seen (a server from before versions), so it says nothing about settings.
 */
function observe(me: Me): "new" | "known" | "unknown" {
  const seen = newest.get(me.id)?.settingsVersion;
  if (seen !== undefined) {
    if (me.settingsVersion === undefined) return "unknown";
    if (me.settingsVersion <= seen) return "known";
  }
  const kept: Settings = {};
  for (const k of ["settingsVersion", "notificationSounds", "announceThrows"] as const) if (me[k] !== undefined) Object.assign(kept, { [k]: me[k] });
  newest.set(me.id, kept);
  for (const s of slots.values()) if (s.user === me.id) s.confirmed = me[s.field] ?? false;
  return "new";
}

/**
 * The one rule for settings in the cache: the newest server settings for the
 * person, with each live save's latest choice over them.
 */
function view(base: Me): Me {
  const out = { ...base, ...newest.get(base.id) };
  for (const s of slots.values()) if (s.user === base.id) out[s.field] = s.desired;
  return out;
}

/** After this the caller stops waiting, so a control is never held busy; the save itself carries on. */
export const saveDeadlineMs = 10_000;

function tellOtherTabs() {
  if (!("BroadcastChannel" in globalThis)) return;
  const sender = new BroadcastChannel(channelName);
  sender.postMessage("changed");
  sender.close();
}

/** A server identity answer as the cache should hold it. */
export function keepPendingSettings(fresh: Me): Me {
  keepVersionsFor(fresh.id);
  observe(fresh);
  return view(fresh);
}

/**
 * Writes a profile answer into ["me"]. An answer for someone other than the
 * cached person is never written: the identity is read again instead.
 */
export function writeMe(qc: QueryClient, fresh: Me) {
  const shown = qc.getQueryData<Me | null>(["me"]);
  // Signed out (null) counts as someone else.
  if (shown?.id !== fresh.id) return void qc.refetchQueries({ queryKey: ["me"], exact: true });
  qc.setQueryData<Me | null>(["me"], keepPendingSettings(fresh));
}

/** Writes the cache by the one rule, only while it still holds this person. */
function render(qc: QueryClient, user: string) {
  qc.setQueryData<Me | null>(["me"], (m) => (m && m.id === user ? view(m) : m));
}

/** Ends a slot: its callers are told, and later reads of the server are no longer masked. */
function finish(s: Slot, outcome: { me: Me } | { error: unknown }) {
  if (slots.get(keyOf(s.user, s.field)) === s) slots.delete(keyOf(s.user, s.field));
  for (const w of s.waiters.splice(0)) {
    if ("me" in outcome) w.resolve(outcome.me);
    else w.reject(outcome.error);
  }
}

/** Ends a slot on the newest server value. It is unregistered first, so the view never lays it over the snapshot. */
function settle(qc: QueryClient, s: Slot, outcome: { me: Me } | { error: unknown }) {
  s.desired = s.confirmed;
  if (slots.get(keyOf(s.user, s.field)) === s) slots.delete(keyOf(s.user, s.field));
  render(qc, s.user);
  // With no server value recorded for this setting, the confirmed value is the only one this tab knows.
  if (newest.get(s.user)?.[s.field] === undefined) qc.setQueryData<Me | null>(["me"], (m) => (m && m.id === s.user ? { ...m, [s.field]: s.confirmed } : m));
  finish(s, outcome);
}

/** The slot's person is gone: nothing more is sent for them, and the identity is read again. */
function lost(qc: QueryClient, s: Slot, reread: boolean) {
  // The refused choice is not left showing: a failed identity read must not make it the next baseline.
  settle(qc, s, { error: new Error("Signed out before the setting was saved.") });
  if (reread) void qc.refetchQueries({ queryKey: ["me"], exact: true });
}

/** False once the signed-in person changed. */
function stillHere(qc: QueryClient, s: Slot) {
  if (qc.getQueryData<Me | null>(["me"])?.id === s.user) return true;
  lost(qc, s, false);
  return false;
}

/** The newest server settings for the slot's person, as an answer for its waiters. */
const answer = (s: Slot, me: Me) => ({ ...me, ...newest.get(s.user) });

function send(qc: QueryClient, s: Slot) {
  if (!stillHere(qc, s)) return;
  const sent = s.desired;
  s.inFlight = sent;
  s.clicked = false;
  s.sends++;
  // The server refuses (409) a save for anyone but the signed-in person, so a tab that has not caught up never writes there.
  api<Me>("PATCH", "/api/me/settings", { userId: s.user, [s.field]: sent }).then(
    (me) => {
      s.inFlight = null;
      tellOtherTabs();
      if (me?.id && me.id !== s.user) return lost(qc, s, true);
      // Recorded even when the person is gone, so their older answers stay older.
      const seen = me ? observe(me) : "unknown";
      if (!stillHere(qc, s)) return;
      // A success without a version, once one was seen, proves the commit but not its order: read the server again.
      if (seen === "unknown" && newest.get(s.user)?.settingsVersion !== undefined) {
        return void recover(qc, s, new Error("Could not confirm the setting was saved."));
      }
      if (seen === "unknown") s.confirmed = sent;
      if (s.clicked && s.desired !== s.confirmed) return send(qc, s);
      settle(qc, s, { me: answer(s, me) });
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
 * entirely if a PATCH started since. When the server's value is unknown, or a
 * click came since the PATCH began and differs from it, the choice is sent
 * once more (a PATCH is idempotent). Otherwise the slot ends on the newest
 * server value, and resolves only if that is the choice.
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
  const known = !!truth && observe(truth) !== "unknown";
  if ((!known || (s.clicked && s.desired !== s.confirmed)) && !s.retried) {
    s.retried = true;
    return send(qc, s);
  }
  settle(qc, s, known && truth && s.desired === s.confirmed ? { me: answer(s, truth) } : { error: e });
}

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
    s = { user, field, desired: enabled, confirmed: current[field] ?? false, inFlight: null, clicked: false, sends: 0, retried: false, waiters: [] };
    slots.set(key, s);
  }
  // A replaced caller is told the newer choice, so it never acts as if its own was saved.
  for (const w of s.waiters.splice(0)) w.resolve({ ...current, [field]: enabled });
  s.desired = enabled;
  s.clicked = true;
  s.retried = false;
  render(qc, user);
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
