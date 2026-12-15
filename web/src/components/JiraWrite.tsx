import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api, errorText, type Story } from "../lib/api";
import { isSettledStory } from "../lib/derive";
import { spaceSettingsPath } from "../lib/paths";
import type { JiraStatus } from "./JiraConnection";
import { TtIcon } from "./TtIcon";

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

// Every button here is flat: the room keeps its one edged lead.
const piece = "tt-btn tt-btn-piece tt-btn-flat tt-btn-sm touch-hit";
const quiet = "tt-btn tt-btn-quiet tt-btn-sm touch-hit";
// A hairline keeps a quiet button visible on the dark card.
const line = { "data-line": "" };
const note = "text-xs font-medium text-(color:--tt-ink-soft)";
const mute = "text-xs font-medium text-(color:--tt-ink-mute)";
const ok = "text-(color:--tt-go)";
const warn = "text-(color:--tt-stop)";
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

  const shown = (s: Story) => (results[s.id] && results[s.id].estimate === s.estimate ? results[s.id].r : undefined);
  const done = (r?: JiraWriteResult) => r?.outcome === "written" || r?.outcome === "replaced";
  // Rows the batch still covers: never sent, or sent and told to come back.
  // A conflict or a confirm waits on its own row's button.
  const pending = saved.filter((s) => {
    const o = shown(s)?.outcome;
    return o === undefined || o === "later" || o === "try_again";
  });
  const written = saved.filter((s) => done(shown(s))).length;
  const untouched = pending.length === saved.length && saved.every((s) => !shown(s));
  const many = saved.length > 1;
  const count = (n: number) => `${n} ${n === 1 ? "estimate" : "estimates"}`;
  const tally = written === saved.length ? "All written" : written > 0 ? `${written} of ${saved.length} written` : count(saved.length);

  /** The row's state, right-aligned: a mark and a word or two. */
  function status(s: Story, r: JiraWriteResult | undefined) {
    const mark = (icon: "check" | "alert", text: ReactNode, tone: string) => (
      <span className={"inline-flex items-center gap-1 " + tone}>
        <TtIcon name={icon} size={16} />
        {text}
      </span>
    );
    if (!r) {
      return many ? (
        <button {...line} className={quiet} aria-label={`Write ${s.estimate} to ${s.ref}`} aria-disabled={busy || undefined} onClick={() => void send({ storyIds: [s.id] }, s.id)}>
          Write
        </button>
      ) : (
        <span className={mute}>Not written</span>
      );
    }
    switch (r.outcome) {
      // The key only when Jira answered with another one: a moved issue.
      case "written":
        return mark("check", r.key && r.key !== s.ref ? `Written to ${r.key}` : "Written", ok);
      case "replaced":
        return mark("check", r.key && r.key !== s.ref ? `Replaced in ${r.key}` : "Replaced", ok);
      case "conflict":
        return mark("alert", `Jira has ${r.current}`, warn);
      case "needs_confirm":
        return <span className={mute}>Check the issue</span>;
      case "refused":
        return mark("alert", "Not written", warn);
      case "not_applied":
        return mark("alert", `Jira kept ${r.current ?? "nothing"}`, warn);
      case "later":
        return <span className={mute}>Not written yet</span>;
      default:
        return mark("alert", "Jira was busy", warn);
    }
  }

  /** A second line for a row that needs a decision or an explanation. */
  function followUp(s: Story, r: JiraWriteResult | undefined) {
    if (!r) return null;
    switch (r.outcome) {
      case "conflict":
        return (
          <>
            <p className={note}>Jira already has {r.current} on this issue.</p>
            <button {...line} className={quiet + " self-start"} aria-disabled={busy || undefined} onClick={() => void send({ storyIds: [s.id], replace: [s.id] }, s.id)}>
              Replace with {s.estimate}
            </button>
          </>
        );
      case "needs_confirm":
        return (
          <>
            <p className={note}>
              This story was added before Parley kept track of the issue it came from. Is this the issue?
              <span className="mt-1 block text-(color:--tt-ink)">
                <span className="font-mono text-[12px]">{r.key}</span> {r.summary}
              </span>
            </p>
            <button className={piece + " self-start"} aria-disabled={busy || undefined} onClick={() => void send({ storyIds: [s.id], confirm: [{ storyId: s.id, key: r.ref ?? s.ref }] }, s.id)}>
              Write {s.estimate} to {r.key}
            </button>
          </>
        );
      case "refused":
        return r.reason ? <p className={note}>{r.reason}</p> : null;
      case "not_applied":
        return <p className={note}>Jira accepted the write but the field still reads {r.current ?? "empty"}. The field may be read-only or calculated.</p>;
      case "try_again":
        return (
          <button {...line} className={quiet + " gap-1.5 self-start"} aria-disabled={busy || undefined} onClick={() => void send({ storyIds: [s.id] }, s.id)}>
            <TtIcon name="refresh" size={16} />
            Try again
          </button>
        );
      default:
        return null;
    }
  }

  return (
    <details data-jira-write="" className="group border-t border-(color:--tt-line) pt-2">
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-(--tt-r-control) px-1.5 hover:bg-(color:--tt-sunken) focus-visible:shadow-(--tt-focus-ring) focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <span className="text-(color:--tt-ink-soft)"><TtIcon name="upload" size={16} /></span>
        <span className="text-sm font-semibold text-(color:--tt-ink)">Write to Jira</span>
        <span className={mute + " ml-auto"}>{tally}</span>
        <span className="shrink-0 text-(color:--tt-ink-soft) group-open:rotate-180"><TtIcon name="chev-d" size={16} /></span>
      </summary>
      <div className="mt-2 flex flex-col gap-3 px-1.5 pb-1">
        <p role="status" aria-live="polite" className="sr-only">{said}</p>
        {setup && (
          <p role="alert" className={note + " flex gap-1.5"}>
            <span className="shrink-0 text-(color:--tt-stop)"><TtIcon name="alert" size={16} /></span>
            <span>{setup}</span>
          </p>
        )}
        <ul className="flex flex-col divide-y divide-(color:--tt-line)">
          {saved.map((s) => {
            const r = shown(s);
            const more = followUp(s, r);
            return (
              <li key={s.id} className="flex flex-col gap-2 py-2 first:pt-0 last:pb-0">
                <div className="flex min-h-8 items-center gap-3">
                  <span className="font-mono text-[12px] text-(color:--tt-ink-soft)">{s.ref}</span>
                  <span className="text-sm font-bold text-(color:--tt-ink)">{s.estimate}</span>
                  <span id={`jira-result-${s.id}`} tabIndex={-1} className="ml-auto text-xs font-medium outline-none">{status(s, r)}</span>
                </div>
                {more && <div className="flex flex-col gap-2">{more}</div>}
              </li>
            );
          })}
        </ul>
        {/* One row left with its own button needs no second one. */}
        {(pending.length > 1 || (pending.length === 1 && !many)) && (
          <button className={piece + " w-full justify-center"} aria-disabled={busy || undefined} onClick={() => void send(untouched ? { all: true } : { storyIds: pending.map((s) => s.id) })}>
            {busy ? "Writing…" : pending.length === saved.length ? `Write ${count(pending.length)}` : `Write the other ${pending.length}`}
          </button>
        )}
      </div>
    </details>
  );
}
