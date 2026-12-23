import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, type OrgMembership } from "../lib/api";
import { ConfirmDialog } from "./ConfirmDialog";
import { TtIcon } from "./TtIcon";

export type JiraSite = { id: string; name: string; url: string };
export type JiraStatus = { connected: boolean; cloudId?: string; siteName?: string; sites: JiraSite[]; needsReconnect: boolean; canWrite?: boolean; connectionRevision?: string };

/** The org and requested access, kept across the Atlassian round trip. */
export const JIRA_RETURN_KEY = "parley:jira-connect-org";

export const DIDNT_CONNECT =
  "Jira didn't connect. Your Jira admin may block apps that people install for themselves. Ask them to allow Parley, then try again.";

const WRITE_ACCESS =
  "Atlassian asks for permission to edit issues as you. Parley only changes the estimate field when a facilitator chooses Write to Jira. Jira may notify issue watchers.";

type ConnectionTier = "read" | "write";
type ConnectionReturn = { org: string; tier: ConnectionTier };

function failText(step: "connect" | "disconnect" | "site", err: unknown): string {
  if (step === "connect") return "Couldn't start the Jira connection. Try again.";
  if (step === "disconnect") return "Couldn't disconnect Jira. Try again.";
  if (err instanceof ApiError && err.status === 400) return "That site is no longer on your Jira account. Reconnect to refresh the list.";
  return "Couldn't save the Jira site. Try again.";
}

const RETURN_TTL_MS = 15 * 60_000;

/** Reads and clears the round-trip marker; a stale or foreign one is ignored. */
function takeReturn(orgs: OrgMembership[]): ConnectionReturn | undefined {
  const raw = sessionStorage.getItem(JIRA_RETURN_KEY);
  sessionStorage.removeItem(JIRA_RETURN_KEY);
  try {
    const { org, at, tier } = JSON.parse(raw ?? "null") as { org: string; at: number; tier?: string };
    return Date.now() - at < RETURN_TTL_MS && orgs.some((o) => o.slug === org) ? { org, tier: tier === "write" ? "write" : "read" } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Your own Jira Cloud connection in one org. Hidden entirely while the
 * instance has Jira off (the routes answer 404). `announce` speaks through
 * the page's status region. `blocked` names why a Connect, which leaves the
 * page for Atlassian, must wait: unsaved edits would be lost on the way out.
 */
export function JiraConnection({ orgs, announce = () => {}, blocked }: { orgs: OrgMembership[]; announce?: (text: string) => void; blocked?: string }) {
  const qc = useQueryClient();
  const ids = { head: useId(), org: useId(), orgHint: useId(), site: useId(), hint: useId(), blocked: useId() };
  const back = useRef<ConnectionReturn | undefined | null>(null);
  if (back.current === null) back.current = takeReturn(orgs);
  const [org, setOrg] = useState(() => back.current?.org ?? orgs[0]?.slug ?? "");
  const [running, setRunning] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Scoped to the org it came from: switching orgs hides it.
  const [error, setError] = useState<{ org: string; text: string } | null>(null);
  const [pick, setPick] = useState<{ org: string; id: string } | null>(null);
  const box = useRef<HTMLElement>(null);
  const disconnect = useRef<HTMLButtonElement>(null);
  const autoPicked = useRef(new Set<string>());
  const base = `/api/orgs/${encodeURIComponent(org)}/jira`;
  const status = useQuery({
    queryKey: ["jira", org],
    queryFn: () => api<JiraStatus>("GET", `${base}/connection`),
    enabled: !!org,
    // Switching orgs keeps the section in place; the controls wait for the new answer.
    placeholderData: keepPreviousData,
    retry: false,
  });
  const st = status.isPlaceholderData ? undefined : status.data;
  const busy = running || connecting || status.isPlaceholderData;

  const restoreFocus = (disconnected: boolean) =>
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body || box.current?.dataset.jira !== org) return;
      const target = disconnected ? box.current.querySelector<HTMLElement>("[data-jira-primary]") : disconnect.current;
      target?.focus();
    });

  async function run(step: "disconnect" | "site", fn: () => Promise<unknown>, done: string): Promise<boolean> {
    setRunning(true);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["jira", org] });
      announce(done);
      return true;
    } catch (err) {
      const text = failText(step, err);
      setError({ org, text });
      return false;
    } finally {
      setRunning(false);
    }
  }

  async function connect(tier: ConnectionTier = "read") {
    if (connecting) return;
    setConnecting(true);
    setError(null);
    try {
      const { url } = await api<{ url: string }>("POST", `${base}/connect${tier === "write" ? "?tier=write" : ""}`);
      sessionStorage.setItem(JIRA_RETURN_KEY, JSON.stringify({ org, at: Date.now(), tier }));
      // Stays "Connecting…": the page is leaving.
      window.location.assign(url);
    } catch (err) {
      const text = failText("connect", err);
      setError({ org, text });
      setConnecting(false);
    }
  }

  function chooseSite(site: JiraSite) {
    setPick({ org, id: site.id });
    void run("site", () => api("PUT", `${base}/connection/site`, { cloudId: site.id }), `Jira site set to ${site.name}`).then(() => setPick(null));
  }

  // Back from Atlassian: say how it went, once.
  useEffect(() => {
    const result = back.current;
    if (!result || result.org !== org || !st) return;
    back.current = undefined;
    if (!st.connected || st.needsReconnect) {
      setError({ org, text: DIDNT_CONNECT });
    } else if (result.tier === "write") {
      if (st.canWrite) announce("Writing estimates to Jira is enabled.");
      else setError({ org, text: "Writing estimates is still off." });
    } else {
      announce(st.siteName ? `Connected to Jira site ${st.siteName}` : "Connected to Jira");
    }
  }, [st, org, announce]);

  // One site and none chosen: choose it, with one request.
  const only = st?.connected && !st.cloudId && st.sites.length === 1 ? st.sites[0] : undefined;
  useEffect(() => {
    if (!only || autoPicked.current.has(org)) return;
    autoPicked.current.add(org);
    chooseSite(only);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per org
  }, [only, org]);

  if (!org || status.isPending) return null;
  if (status.error instanceof ApiError && status.error.status === 404) return null;

  const row = (label: ReactNode, hint: string | null, controls: ReactNode, connects = true) => (
    <div data-profile-pref="">
      <span>
        <span data-profile-pref-label="">
          <TtIcon name="plug" />
          {label}
        </span>
        {hint && (
          <span data-hint="" id={ids.hint}>
            {hint}
          </span>
        )}
        {blocked && connects && (
          <span data-hint="" id={ids.blocked} data-jira-blocked="">
            {blocked}
          </span>
        )}
      </span>
      <span style={{ display: "flex", flexWrap: "wrap", gap: "var(--tt-s2)" }}>{controls}</span>
    </div>
  );
  // Held, a Connect stays focusable and keeps its own hint; the reason it waits is read after it.
  const described = blocked ? `${ids.hint} ${ids.blocked}` : ids.hint;
  const connectBtn = (label: string, tier: ConnectionTier = "read") => (
    <button type="button" className="tt-btn tt-btn-go" data-lead={blocked ? undefined : ""} data-jira-primary="" disabled={busy} aria-disabled={blocked ? true : undefined} aria-describedby={described} onClick={() => blocked || void connect(tier)}>
      {connecting ? "Connecting…" : label}
    </button>
  );
  const disconnectBtn = (primary = false) => (
    <button ref={disconnect} type="button" className="tt-btn" data-line="" data-jira-primary={primary ? "" : undefined} disabled={busy} onClick={() => setConfirming(true)}>
      Disconnect
    </button>
  );

  let body: ReactNode = null;
  if (!st) {
    if (!status.isPlaceholderData)
      body = (
        <div data-profile-pref="">
          <p role="alert" className="tt-alert" style={{ margin: 0 }}>
            Jira is not available right now.
          </p>
          <button type="button" className="tt-btn tt-btn-go" data-lead="" data-jira-primary="" onClick={() => void status.refetch()}>
            Try again
          </button>
        </div>
      );
  } else if (st.connected && st.needsReconnect) {
    body = row(
      st.siteName ? `Reconnect to ${st.siteName}` : "Jira needs you to connect again",
      st.canWrite ? `Your Jira access expired or was removed. ${WRITE_ACCESS}` : "Your Jira access expired or was removed.",
      <>
        {connectBtn("Reconnect Jira", st.canWrite ? "write" : "read")}
        {disconnectBtn()}
      </>,
    );
  } else if (st.connected && st.sites.length === 0) {
    body = row(
      "No Jira site found on that account",
      st.canWrite ? `Reconnect with an Atlassian account that can use Jira. ${WRITE_ACCESS}` : "Reconnect with an Atlassian account that can use Jira.",
      <>
        {connectBtn("Reconnect Jira", st.canWrite ? "write" : "read")}
        {disconnectBtn()}
      </>,
    );
  } else if (st.connected) {
    const chosen = pick?.org === org ? pick.id : st.cloudId;
    const name = st.sites.find((s) => s.id === chosen)?.name ?? st.siteName;
    body = (
      <>
        {(st.sites.length > 1 || !chosen) && (
          <div data-profile-pref="">
            <label data-profile-pref-label="" htmlFor={ids.site}>
              <TtIcon name="link" />
              Jira site
            </label>
            <select
              id={ids.site}
              className="tt-select touch-hit max-w-full"
              value={chosen ?? ""}
              aria-disabled={busy || undefined}
              onChange={(e) => {
                const site = st.sites.find((s) => s.id === e.target.value);
                if (busy || !site || site.id === chosen) return;
                chooseSite(site);
              }}
            >
              {!chosen && (
                <option value="" disabled>
                  Choose a site
                </option>
              )}
              {st.sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {row(
          name ? `Connected to Jira site ${name}` : "Connected. Choose a Jira site above.",
          st.canWrite ? "Parley can set the estimate field on Jira issues as you." : null,
          disconnectBtn(true),
          false,
        )}
        {!st.canWrite &&
          row(
            "Estimates stay in Parley",
            WRITE_ACCESS,
            // Optional, so it never leads a healthy profile; it is not the
            // section's focus target either.
            <button type="button" className="tt-btn" data-line="" disabled={busy} aria-disabled={blocked ? true : undefined} aria-describedby={described} onClick={() => blocked || void connect("write")}>
              {connecting ? "Connecting…" : "Allow writing estimates"}
            </button>,
          )}
      </>
    );
  } else {
    body = row("Not connected", "Connect your own Jira Cloud account to this organization, so you can import Jira issues into a poker room as its facilitator.", connectBtn("Connect Jira"));
  }

  return (
    <section aria-labelledby={ids.head} data-profile-sec="" data-jira={org} ref={box}>
      <h2 id={ids.head}>Jira</h2>
      <div data-profile-prefs="">
        {orgs.length > 1 && (
          <div data-profile-pref="">
            <span>
              <label data-profile-pref-label="" htmlFor={ids.org}>
                <TtIcon name="users" />
                Organization
              </label>
              <span data-hint="" id={ids.orgHint}>
                Each organization has its own Jira connection.
              </span>
            </span>
            <select id={ids.org} className="tt-select touch-hit max-w-full" value={org} aria-describedby={ids.orgHint} onChange={(e) => setOrg(e.target.value)}>
              {orgs.map((o) => (
                <option key={o.slug} value={o.slug}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {body}
        {error?.org === org && (
          <div data-profile-pref="">
            <p role="alert" className="tt-alert" style={{ margin: 0 }}>
              {error.text}
            </p>
          </div>
        )}
      </div>
      {confirming && (
        <ConfirmDialog
          title="Disconnect Jira?"
          action="Disconnect"
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            void run("disconnect", () => api("DELETE", `${base}/connection`), "Jira disconnected").then(restoreFocus);
          }}
        >
          Parley deletes its stored Jira tokens for this organization. You can also remove Parley from the connected apps in your Atlassian account settings.
        </ConfirmDialog>
      )}
    </section>
  );
}
