import type { QueryClient } from "@tanstack/react-query";
import { api, type Me } from "./api";

const channelName = "parley-notification-settings";
let sender: BroadcastChannel | undefined;

export async function saveNotificationSounds(qc: QueryClient, enabled: boolean) {
  const me = await api<Me>("PATCH", "/api/me/settings", { notificationSounds: enabled });
  qc.setQueryData(["me"], me);
  if ("BroadcastChannel" in globalThis) {
    sender ??= new BroadcastChannel(channelName);
    sender.postMessage("changed");
  }
  return me;
}

/** Saves the announce-others setting, shown at once and put back if the save fails. */
export async function saveAnnounceThrows(qc: QueryClient, enabled: boolean) {
  const was = qc.getQueryData<Me | null>(["me"])?.announceThrows ?? false;
  qc.setQueryData<Me | null>(["me"], (m) => (m ? { ...m, announceThrows: enabled } : m));
  try {
    qc.setQueryData(["me"], await api<Me>("PATCH", "/api/me/settings", { announceThrows: enabled }));
  } catch (e) {
    qc.setQueryData<Me | null>(["me"], (m) => (m ? { ...m, announceThrows: was } : m));
    throw e;
  }
}

export function listenForNotificationChanges(refresh: () => void) {
  if (!("BroadcastChannel" in globalThis)) return () => {};
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = refresh;
  return () => channel.close();
}
