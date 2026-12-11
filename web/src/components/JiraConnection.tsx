import { useId, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, errorText, type OrgMembership } from "../lib/api";

export type JiraSite = { id: string; name: string; url: string };
export type JiraStatus = { connected: boolean; cloudId?: string; siteName?: string; sites: JiraSite[]; needsReconnect: boolean };

const BLOCKED = "If Jira will not let you connect, your Jira admin may block apps that people install for themselves. Ask them to allow it.";

/**
 * Your own Jira Cloud connection in one org. Hidden entirely while the
 * instance has Jira off (the routes answer 404).
 */
export function JiraConnection({ orgs }: { orgs: OrgMembership[] }) {
  const qc = useQueryClient();
  const ids = { head: useId(), org: useId(), site: useId() };
  const [org, setOrg] = useState(orgs[0]?.slug ?? "");
  const [running, setBusy] = useState(false);
  const [error, setError] = useState("");
  const base = `/api/orgs/${encodeURIComponent(org)}/jira`;
  const status = useQuery({
    queryKey: ["jira", org],
    queryFn: () => api<JiraStatus>("GET", `${base}/connection`),
    enabled: !!org,
    // Switching orgs keeps the section in place; the controls wait for the new answer.
    placeholderData: keepPreviousData,
    retry: false,
  });
  if (!org || status.isPending) return null;
  if (status.error instanceof ApiError && status.error.status === 404) return null;
  const st = status.data;
  const busy = running || status.isPlaceholderData;

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["jira", org] });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const connect = () =>
    run(async () => {
      const { url } = await api<{ url: string }>("POST", `${base}/connect`);
      window.location.assign(url);
    });

  return (
    <section aria-labelledby={ids.head} data-profile-sec="" data-jira="">
      <h2 id={ids.head}>Jira</h2>
      <div data-profile-prefs="">
        {orgs.length > 1 && (
          <div data-profile-pref="">
            <label data-profile-pref-label="" htmlFor={ids.org}>
              Organization
            </label>
            <select id={ids.org} className="tt-select" value={org} onChange={(e) => {
                setOrg(e.target.value);
                setError("");
              }}>
              {orgs.map((o) => (
                <option key={o.slug} value={o.slug}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {!st ? (
          <div data-profile-pref="">
            <span data-profile-pref-label="">Jira is not available right now.</span>
          </div>
        ) : st.connected && st.needsReconnect ? (
          <div data-profile-pref="">
            <span>
              <span data-profile-pref-label="">Jira needs you to connect again</span>
              <span data-hint="">Your Jira access expired or was removed.</span>
            </span>
            <button type="button" className="tt-btn" disabled={busy} onClick={() => void connect()}>
              Reconnect Jira
            </button>
          </div>
        ) : st.connected ? (
          <>
            <div data-profile-pref="">
              <span>
                <span data-profile-pref-label="">{st.siteName ? `Connected to ${st.siteName}` : "Connected. Choose a site."}</span>
              </span>
              <button type="button" className="tt-btn" data-line="" disabled={busy} onClick={() => void run(() => api("DELETE", `${base}/connection`))}>
                Disconnect
              </button>
            </div>
            {st.sites.length > 1 && (
              <div data-profile-pref="">
                <label data-profile-pref-label="" htmlFor={ids.site}>
                  Jira site
                </label>
                <select
                  id={ids.site}
                  className="tt-select"
                  value={st.cloudId ?? ""}
                  disabled={busy}
                  onChange={(e) => void run(() => api("PUT", `${base}/connection/site`, { cloudId: e.target.value }))}
                >
                  {!st.cloudId && <option value="">Choose a site</option>}
                  {st.sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </>
        ) : (
          <div data-profile-pref="">
            <span>
              <span data-profile-pref-label="">Connect your Jira Cloud account</span>
              <span data-hint="">{BLOCKED}</span>
            </span>
            <button type="button" className="tt-btn" disabled={busy} onClick={() => void connect()}>
              Connect Jira
            </button>
          </div>
        )}
        {error && (
          <p role="alert" data-hint="">
            {error} {BLOCKED}
          </p>
        )}
      </div>
    </section>
  );
}
