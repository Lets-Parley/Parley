import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api, errorText, type Story } from "../lib/api";
import { isSettledStory } from "../lib/derive";
import { spaceSettingsPath } from "../lib/paths";
import type { JiraStatus } from "./JiraConnection";

export type JiraWriteResult = {
  storyId: string;
  outcome: "written" | "replaced" | "conflict" | "needs_confirm" | "refused" | "try_again" | "not_applied" | "later";
  current?: number;
  key?: string;
  summary?: string;
  reason?: string;
  ref?: string;
};
type Body = { storyIds?: string[]; all?: true; replace?: string[]; confirm?: { storyId: string; key: string }[] };
/** A result is kept with the estimate it answered: a new estimate clears it. */
type Shown = { r: JiraWriteResult; estimate: string | null };

const small = "tt-btn tt-btn-ghost tt-btn-sm touch-hit";
const note = "text-xs font-medium text-(color:--tt-ink-soft)";
const link = "underline underline-offset-2";

/**
 * The facilitator's write of saved estimates to Jira, live or ended. Quiet:
 * a closed disclosure until opened. The server checks every gate; this only
 * shows what it answered, per story.
 */
export function JiraWrite({ sessionId, orgSlug, spaceSlug, stories }: { sessionId: string; orgSlug?: string; spaceSlug?: string; stories: Story[] }) {
  const jira = useQuery({
    queryKey: ["jira", orgSlug],
    queryFn: () => api<JiraStatus>("GET", `/api/orgs/${encodeURIComponent(orgSlug!)}/jira/connection`),
    enabled: !!orgSlug,
    retry: (n, e) => n < 3 && !(e instanceof ApiError && e.status < 500),
  });
  const [results, setResults] = useState<Record<string, Shown>>({});
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [setup, setSetup] = useState<ReactNode>(null);
  const [said, setSaid] = useState("");
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (focusId) document.getElementById(`jira-result-${focusId}`)?.focus();
  }, [focusId, results]);
  const saved = stories.filter((s) => s.ref && isSettledStory(s));
  if (!jira.data || saved.length === 0) return null;
  if (!jira.data.connected) {
    return (
      <p className={note + " px-1.5"}>
        <Link to="/profile" className={link}>Connect Jira</Link> to write saved estimates to it.
      </p>
    );
  }

  async function send(body: Body, focus?: string) {
    // A ref, not state: a double click lands before the re-render.
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setSetup(null);
    setSaid("Writing…");
    try {
      const r = await api<{ results: JiraWriteResult[] }>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/jira/write`, body);
      const est = new Map(stories.map((s) => [s.id, s.estimate]));
      setResults((prev) => ({ ...prev, ...Object.fromEntries(r.results.map((x) => [x.storyId, { r: x, estimate: est.get(x.storyId) ?? null }])) }));
      const done = r.results.filter((x) => x.outcome === "written" || x.outcome === "replaced").length;
      setSaid(`${done} of ${r.results.length} written to Jira`);
      setFocusId(focus ?? null);
    } catch (e) {
      setSetup(setupText(e));
      setSaid("");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function setupText(e: unknown): ReactNode {
    const reason = e instanceof ApiError ? (e.body as { reason?: string } | undefined)?.reason : undefined;
    if (reason === "noField") {
      return <>No Jira estimate field is chosen for this space. A space owner picks it in {orgSlug && spaceSlug ? <Link to={`${spaceSettingsPath(orgSlug, spaceSlug)}#integrations`} className={link}>Space settings › Integrations</Link> : "Space settings › Integrations"}.</>;
    }
    if (reason === "reconnectWrite") return <>Your Jira connection can only read. Choose <Link to="/profile" className={link}>Allow writing estimates</Link> on your profile.</>;
    if (reason === "wrongSite") return "The Jira site chosen on your profile is not the one this space's estimate field is on. Choose that site on your profile, or ask an owner to pick the field again.";
    return errorText(e);
  }

  function outcome(s: Story, r: JiraWriteResult) {
    switch (r.outcome) {
      case "written":
        return <>Written to {r.key}</>;
      case "replaced":
        return <>Replaced in {r.key}</>;
      case "conflict":
        return (
          <button className={small} onClick={() => void send({ storyIds: [s.id], replace: [s.id] }, s.id)}>
            Replace Jira's {r.current} with {s.estimate}?
          </button>
        );
      case "needs_confirm":
        return (
          <button className={small} onClick={() => void send({ storyIds: [s.id], confirm: [{ storyId: s.id, key: r.ref ?? s.ref }] }, s.id)}>
            Write {s.estimate} to {r.key} '{r.summary}'?
          </button>
        );
      case "refused":
        return <>Not written: {r.reason}</>;
      case "not_applied":
        return <>Jira kept {r.current ?? "nothing"}, not {s.estimate}</>;
      case "later":
        return <>Not written yet</>;
      default:
        return <>Jira is busy. Try again shortly.</>;
    }
  }

  const shown = (s: Story) => (results[s.id] && results[s.id].estimate === s.estimate ? results[s.id].r : undefined);
  const later = saved.filter((s) => shown(s)?.outcome === "later").map((s) => s.id);

  return (
    <details data-jira-write="" className="px-1.5">
      <summary className={small + " inline-flex cursor-pointer"}>Write to Jira</summary>
      <div className="mt-2 flex flex-col gap-2">
        <button className={small + " self-start"} aria-disabled={busy || undefined} onClick={() => void send({ all: true })}>
          Write saved estimates
        </button>
        <p role="status" aria-live="polite" className="sr-only">{said}</p>
        {setup && <p role="alert" className={note}>{setup}</p>}
        <ul className="flex flex-col gap-1.5 text-[13px]">
          {saved.map((s) => {
            const r = shown(s);
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[12px]">{s.ref}</span>
                <span className="font-semibold">{s.estimate}</span>
                <button className={small} aria-label={`Write to Jira: ${s.estimate} for ${s.ref}`} aria-disabled={busy || undefined} onClick={() => void send({ storyIds: [s.id] })}>
                  Write to Jira
                </button>
                {r && <span id={`jira-result-${s.id}`} tabIndex={-1} className={note}>{outcome(s, r)}</span>}
              </li>
            );
          })}
        </ul>
        {later.length > 0 && (
          <button className={small + " self-start"} aria-disabled={busy || undefined} onClick={() => void send({ storyIds: later })}>
            Write the rest
          </button>
        )}
      </div>
    </details>
  );
}
