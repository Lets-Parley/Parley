import { useQuery } from "@tanstack/react-query";
import { api, type Envelope } from "./api";
import { orgPluginPanelsApi } from "./paths";

/** One installed plugin that ships UI, as the room's panel list reports it. */
export type Panel = { name: string; display?: string; version: string; bundle?: string; grants: string[]; slots?: string[] };

export function usePluginPanels(slot: string, env?: Envelope, orgSlug?: string) {
  const provider = env?.plugin;
  const sessionId = env?.id;
  const { data } = useQuery({
    queryKey: sessionId ? ["plugin-panels", sessionId, ...(provider ? [provider] : [])] : ["plugin-panels-org", orgSlug],
    queryFn: () =>
      sessionId
        ? api<Panel[]>("GET", `/api/sessions/${encodeURIComponent(sessionId)}/plugins/panels`)
        : api<Panel[]>("GET", orgPluginPanelsApi(orgSlug ?? "")),
    enabled: Boolean(sessionId || orgSlug),
    staleTime: Infinity,
    retry: false,
  });
  return (data ?? []).filter((p) => {
    if (!(p.slots ?? ["panel"]).includes(slot)) return false;
    if (!provider || provider.name !== p.name) return true;
    // The panel list and room snapshot can straddle a re-pin or revocation.
    return p.version === provider.version && p.bundle === provider.bundle &&
      p.grants.every((grant) => provider.grants.includes(grant)) &&
      provider.grants.every((grant) => p.grants.includes(grant));
  });
}
