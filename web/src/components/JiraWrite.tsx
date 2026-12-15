import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api, errorText, type Story } from "../lib/api";
import { isSettledStory } from "../lib/derive";
import type { JiraStatus } from "./JiraConnection";

export type JiraWriteResult = {
  storyId: string;
  outcome: "written" | "replaced" | "conflict" | "needs_confirm" | "refused" | "try_again" | "not_applied";
  current?: number;
  key?: string;
  summary?: string;
  reason?: string;
};
type Body = { storyIds?: string[]; all?: true; replace?: string[]; confirm?: { storyId: string; key: string }[] };

const small = "tt-btn tt-btn-ghost tt-btn-sm touch-hit";
const note = "text-xs font-medium text-(color:--tt-ink-soft)";

/**
 * The facilitator's write of saved estimates to Jira, live or ended. Quiet:
 * a closed disclosure until opened. The server checks every gate; this only
 * shows what it answered, per story.
 */
export function JiraWrite({ sessionId, orgSlug, stories }: { sessionId: string; orgSlug?: string; stories: Story[] }) {
  const jira = useQuery({
    queryKey: ["jira", orgSlug],
    queryFn: () => api<JiraStatus>("GET", `/api/orgs/${encodeURIComponent(orgSlug!)}/jira/connection`),
    enabled: !!orgSlug,
    retry: (n, e) => n < 3 && !(e instanceof ApiError && e.status < 500),
  });
  const [results, setResults] = useState<Record<string, JiraWriteResult>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saved = stories.filter((s) => s.ref && isSettledStory(s));
  if (!jira.data?.connected || saved.length === 0) return null;

  async function send(body: Body) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await api<{ results: JiraWriteResult[] }>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/jira/write`, body);
      setResults((prev) => ({ ...prev, ...Object.fromEntries(r.results.map((x) => [x.storyId, x])) }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function outcome(s: Story, r: JiraWriteResult) {
    switch (r.outcome) {
      case "written":
        return <span className={note}>Written to Jira</span>;
      case "replaced":
        return <span className={note}>Replaced in Jira</span>;
      case "conflict":
        return (
          <button className={small} onClick={() => void send({ storyIds: [s.id], replace: [s.id] })}>
            Replace Jira's {r.current} with {s.estimate}?
          </button>
        );
      case "needs_confirm":
        return (
          <button className={small} onClick={() => void send({ storyIds: [s.id], confirm: [{ storyId: s.id, key: r.key! }] })}>
            Write {s.estimate} to {r.key} '{r.summary}'?
          </button>
        );
      case "refused":
        return <span className={note}>Not written: {r.reason}</span>;
      case "not_applied":
        return <span className={note}>Jira did not keep {s.estimate}</span>;
      default:
        return <span className={note}>Jira is busy. Try again shortly.</span>;
    }
  }

  return (
    <details data-jira-write="" className="px-1.5">
      <summary className={small + " inline-flex cursor-pointer"}>Write to Jira</summary>
      <div className="mt-2 flex flex-col gap-2">
        <button className={small + " self-start"} aria-disabled={busy || undefined} onClick={() => void send({ all: true })}>
          Write saved estimates
        </button>
        {error && <p role="alert" className={note}>{error}</p>}
        <ul aria-live="polite" className="flex flex-col gap-1.5 text-[13px]">
          {saved.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[12px]">{s.ref}</span>
              <span className="font-semibold">{s.estimate}</span>
              <button className={small} aria-label={`Write to Jira: ${s.estimate} for ${s.ref}`} aria-disabled={busy || undefined} onClick={() => void send({ storyIds: [s.id] })}>
                Write to Jira
              </button>
              {results[s.id] && outcome(s, results[s.id])}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
