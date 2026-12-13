import type { QueryClient } from "@tanstack/react-query";
import { api, type Me } from "./api";

const channelName = "parley-notification-settings";
type Setting = "notificationSounds" | "announceThrows";

/** Per setting: the save in flight, and the value the person last chose. */
const saving: Partial<Record<Setting, Promise<Me>>> = {};
const wanted: Partial<Record<Setting, boolean>> = {};

/**
 * Saves one setting: shown at once, then only that field is taken from the
 * server's answer, so an overlapping save of the other setting is never undone.
 * One save per setting is in flight; when it settles, the latest choice is sent
 * if it differs, so a quick On then Off ends Off on the server. Put back if a
 * save fails; other tabs are told to refresh.
 */
function save(qc: QueryClient, field: Setting, enabled: boolean): Promise<Me> {
  const set = (v: boolean) => qc.setQueryData<Me | null>(["me"], (m) => (m ? { ...m, [field]: v } : m));
  const was = qc.getQueryData<Me | null>(["me"])?.[field] ?? false;
  set(enabled);
  wanted[field] = enabled;
  return (saving[field] ??= (async () => {
    try {
      let me: Me, sent: boolean;
      do {
        sent = wanted[field]!;
        me = await api<Me>("PATCH", "/api/me/settings", { [field]: sent });
      } while (wanted[field] !== sent);
      set(me[field] ?? false);
      if ("BroadcastChannel" in globalThis) {
        const sender = new BroadcastChannel(channelName);
        sender.postMessage("changed");
        sender.close();
      }
      return me;
    } catch (e) {
      set(was);
      throw e;
    } finally {
      delete saving[field];
    }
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
