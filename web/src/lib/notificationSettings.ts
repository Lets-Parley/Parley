import type { QueryClient } from "@tanstack/react-query";
import { api, type Me } from "./api";

const channelName = "parley-notification-settings";
type Setting = "notificationSounds" | "announceThrows";

/**
 * Saves one setting: shown at once, then only that field is taken from the
 * server's answer, so an overlapping save of the other setting is never undone.
 * Put back if the save fails; other tabs are told to refresh.
 */
async function save(qc: QueryClient, field: Setting, enabled: boolean) {
  const was = qc.getQueryData<Me | null>(["me"])?.[field] ?? false;
  const set = (v: boolean) => qc.setQueryData<Me | null>(["me"], (m) => (m ? { ...m, [field]: v } : m));
  set(enabled);
  let me: Me;
  try {
    me = await api<Me>("PATCH", "/api/me/settings", { [field]: enabled });
  } catch (e) {
    set(was);
    throw e;
  }
  set(me[field] ?? false);
  if ("BroadcastChannel" in globalThis) {
    const sender = new BroadcastChannel(channelName);
    sender.postMessage("changed");
    sender.close();
  }
  return me;
}

export const saveNotificationSounds = (qc: QueryClient, enabled: boolean) => save(qc, "notificationSounds", enabled);
export const saveAnnounceThrows = (qc: QueryClient, enabled: boolean) => save(qc, "announceThrows", enabled);

export function listenForNotificationChanges(refresh: () => void) {
  if (!("BroadcastChannel" in globalThis)) return () => {};
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = refresh;
  return () => channel.close();
}
