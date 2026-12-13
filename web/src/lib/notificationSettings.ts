import type { QueryClient } from "@tanstack/react-query";
import { api, type Me } from "./api";

const channelName = "parley-notification-settings";
type Setting = "notificationSounds" | "announceThrows";

/** Per setting: the save in flight, and the value the person last chose. */
const saving: Partial<Record<Setting, Promise<Me>>> = {};
const wanted: Partial<Record<Setting, boolean>> = {};

function tellOtherTabs() {
  if (!("BroadcastChannel" in globalThis)) return;
  const sender = new BroadcastChannel(channelName);
  sender.postMessage("changed");
  sender.close();
}

/**
 * A refetched identity, with every setting that has a save in flight or queued
 * kept at the value this tab is showing: the server has not caught up yet.
 */
export function keepPendingSettings(fresh: Me, shown: Me | null | undefined): Me {
  const kept = { ...fresh };
  for (const field of Object.keys(saving) as Setting[]) if (shown && field in shown) kept[field] = shown[field];
  return kept;
}

/**
 * Saves one setting: shown at once, then only that field is taken from the
 * server's answer, so an overlapping save of the other setting is never undone.
 * One save per setting is in flight; when it settles, the latest choice is sent
 * if it differs, so a quick On then Off ends Off on the server. Other tabs are
 * told after every write. A failure stops the run and shows what the server
 * holds, read back from GET /api/me, rather than a guess; nothing is retried.
 */
function save(qc: QueryClient, field: Setting, enabled: boolean): Promise<Me> {
  const set = (v: boolean) => qc.setQueryData<Me | null>(["me"], (m) => (m ? { ...m, [field]: v } : m));
  set(enabled);
  wanted[field] = enabled;
  return (saving[field] ??= (async () => {
    let me: Me, sent: boolean;
    try {
      do {
        sent = wanted[field]!;
        me = await api<Me>("PATCH", "/api/me/settings", { [field]: sent });
        tellOtherTabs();
      } while (wanted[field] !== sent);
    } catch (e) {
      delete saving[field];
      try {
        const truth = await api<Me>("GET", "/api/me");
        qc.setQueryData<Me | null>(["me"], (m) => keepPendingSettings(truth, m));
      } catch {
        /* the next focus or tab refresh reads it again */
      }
      throw e;
    }
    delete saving[field];
    set(me[field] ?? false);
    return me;
  })());
}

export const saveNotificationSounds = (qc: QueryClient, enabled: boolean) => save(qc, "notificationSounds", enabled);
export const saveAnnounceThrows = (qc: QueryClient, enabled: boolean) => save(qc, "announceThrows", enabled);

export function listenForNotificationChanges(refresh: () => void) {
  if (!("BroadcastChannel" in globalThis)) return () => {};
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = refresh;
  return () => channel.close();
}
