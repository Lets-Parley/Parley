import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api, errorText, type Story } from "../lib/api";
import { isSettledStory } from "../lib/derive";
import { spaceSettingsPath } from "../lib/paths";
import type { JiraStatus } from "./JiraConnection";
import { TtIcon } from "./TtIcon";

export type JiraWriteResult = {
  storyId: string;
  outcome: "written" | "replaced" | "matched" | "conflict" | "needs_confirm" | "refused" | "try_again" | "not_applied" | "uncertain" | "later";
  current?: number;
  key?: string;
  summary?: string;
  reason?: string;
  site?: string;
  field?: string;
  retryAfter?: number;
  reviewId?: string;
};
type Target = { key: string; site: string; field: string };
type Approval = { confirm: Target } | { replace: Target & { current: number } } | { review: Target & { current: number | null; reviewId: string } };
type Shown = { r: JiraWriteResult; scope: { key: string }; retry?: Target };
const batchSize = 50;

function targetOf(r?: Partial<Target>): Target | undefined {
  if (r?.key && r.site && r.field) return { key: r.key, site: r.site, field: r.field };
}

function completed(r?: JiraWriteResult) {
  return r?.outcome === "written" || r?.outcome === "replaced" || r?.outcome === "matched";
}

function retryable(r?: JiraWriteResult) {
  return r?.outcome === "try_again" || r?.outcome === "not_applied" || r?.outcome === "later";
}

// Every button here is quiet: the room keeps its one lead.
const quiet = "tt-btn tt-btn-quiet tt-btn-sm touch-hit";
const quietWithRef = quiet + " h-auto! min-h-8! max-w-full py-1! wrap-anywhere max-[760px]:min-h-(--tt-tap)!";
// A hairline keeps a quiet button visible on the dark card.
const line = { "data-line": "" };
const note = "text-xs font-medium text-(color:--tt-ink-soft)";
const mute = "text-xs font-medium text-(color:--tt-ink-mute)";
const ok = "text-(color:--tt-go)";
const mono = "font-(family-name:--tt-font-mono)";
/** The server's test (poker.CardValue): ½, or a finite decimal. Go has no 0x/0b/0o integers. */
const numeric = (v: string | null | undefined) => v === "\u00bd" || (!!v && v.trim() === v && !/^[+-]?0[xbo]/i.test(v) && Number.isFinite(Number(v)));
const warn = "text-(color:--tt-stop)";
const link = "underline underline-offset-2";

/**
 * The facilitator's write of saved estimates to Jira, live or ended. Quiet:
 * a closed disclosure until opened. The server checks every gate; this only
 * shows what it answered, per story.
 */
type JiraWriteProps = { sessionId: string; orgSlug?: string; spaceSlug?: string; stories: Story[]; paused?: boolean };

// The room owns the receipts so moving the disclosure between queue and summary keeps the same write in flight.
export function useJiraWrite({ sessionId, orgSlug, spaceSlug, stories, paused = false }: JiraWriteProps) {
  const jira = useQuery({
    queryKey: ["jira", orgSlug],
    queryFn: () => api<JiraStatus>("GET", `/api/orgs/${encodeURIComponent(orgSlug!)}/jira/connection`),
    enabled: !!orgSlug,
    retry: (n, e) => n < 3 && !(e instanceof ApiError && e.status < 500),
  });
  const [results, setResults] = useState<Record<string, Shown>>({});
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [retryUntil, setRetryUntil] = useState(0);
  useEffect(() => {
    if (!retryUntil) return;
    let timer: ReturnType<typeof setTimeout>;
    function resume() {
      const delay = retryUntil - Date.now();
      if (delay <= 0) setRetryUntil(0);
      else timer = setTimeout(resume, Math.min(delay, 2_147_483_647));
    }
    resume();
    return () => clearTimeout(timer);
  }, [retryUntil]);
  const [setup, setSetup] = useState<ReactNode>(null);
  const [said, setSaid] = useState("");
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (focusId) document.getElementById(`jira-result-${focusId}`)?.focus();
  }, [focusId, results]);
  const saved = stories.filter((s) => s.ref && !s.removedAt && isSettledStory(s));
  const writable = saved.filter((s) => numeric(s.estimate));
  const connection = JSON.stringify([sessionId, orgSlug, spaceSlug, jira.data?.cloudId, jira.data?.connected,
    jira.data?.canWrite, jira.data?.needsReconnect, jira.data?.connectionRevision]);
  const scopeKey = (s: Story) => JSON.stringify([connection, s.ref, s.estimate, s.contentRevision, s.scopeRevision]);
  const live = useRef(new Map<string, Shown["scope"]>());
  useLayoutEffect(() => {
    // Keep identity for an unchanged row, even if another row was edited.
    live.current = new Map(writable.map((s) => {
      const key = scopeKey(s);
      const prior = live.current.get(s.id);
      return [s.id, prior?.key === key ? prior : { key }];
    }));
  });
  const activeConnection = useRef(connection);
  useLayoutEffect(() => {
    if (activeConnection.current === connection) return;
    activeConnection.current = connection;
    setResults({});
    setRetryUntil(0);
    setFocusId(null);
    setSetup(null);
    setSaid("");
  }, [connection]);
  const blocked = busy || paused || retryUntil > 0;
  const blockedReason = paused ? "Reconnecting…" : retryUntil > 0 ? "Jira asked Parley to wait before trying again." : "";
  const reasonId = `jira-write-wait-${sessionId}`;
  const controlState = { "aria-disabled": blocked || undefined, "aria-describedby": blockedReason ? reasonId : undefined };
  if (!orgSlug) return null;
  if (jira.isError) {
    if (jira.error instanceof ApiError && jira.error.status === 404) return null;
    return (
      <p role="alert" className={note + " px-1.5"}>
        Couldn’t check Jira.{" "}
        <button type="button" className={quiet} disabled={jira.isFetching || paused} onClick={() => void jira.refetch()}>Retry connection</button>
      </p>
    );
  }
  if (!jira.data || typeof jira.data.connected !== "boolean") return null;
  if (jira.data.needsReconnect) {
    return <p className={note}><Link to="/profile" className={link}>Reconnect Jira</Link> to resume importing and writing estimates.</p>;
  }
  if (!jira.data.connected) {
    return (
      <p className={note + " px-1.5"}>
        <Link to="/profile" className={link}>Connect Jira</Link> to import issues or write estimates.
      </p>
    );
  }

  if (!saved.length) return null;
  if (jira.data.canWrite === false) {
    return <p className={note}>Jira is read-only. <Link to="/profile" className={link}>Allow writing estimates</Link></p>;
  }

  async function send(rows: Story[], focus: string, approval?: Approval) {
    if (sending.current || paused || retryUntil > Date.now()) return;
    const active = document.activeElement;
    const requested = new Map(rows.map((s) => [s.id, live.current.get(s.id)]));
    const items = rows.map((s) => {
      const retry = !approval && shown(s) ? results[s.id].retry : undefined;
      return {
        storyId: s.id, ref: s.ref, estimate: s.estimate,
        contentRevision: s.contentRevision ?? 0, scopeRevision: s.scopeRevision ?? 0, ...approval, retry,
      };
    });
    const reviewed = approval && "review" in approval ? targetOf(approval.review) : undefined;
    const retryTargets = new Map(items.map((item) => [item.storyId, item.retry ?? reviewed]));
    sending.current = true;
    setBusy(true);
    setSetup(null);
    setSaid("Writing…");
    try {
      const response = await api<{ results: JiraWriteResult[] }>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/jira/write`, { items });
      if (connection !== activeConnection.current) return;
      let wait = 0;
      let destination: Pick<Target, "site" | "field"> | undefined;
      const accepted = new Map<string, Shown>();
      for (const r of response.results) {
        if (r.outcome === "try_again") wait = Math.max(wait, r.retryAfter ?? 0);
        const scope = requested.get(r.storyId);
        if (!scope || scope !== live.current.get(r.storyId)) continue;
        const target = targetOf(r);
        if (r.site && r.field) destination ??= { site: r.site, field: r.field };
        const attempted = retryTargets.get(r.storyId);
        // A refusal can name the new field. It cannot redirect an earlier retry.
        let retry: Target | undefined;
        if (retryable(r)) retry = attempted ?? target;
        if (r.outcome === "refused") retry = attempted;
        accepted.set(r.storyId, { r: retry ? { ...r, ...retry } : r, scope, retry });
      }
      if (wait > 0) setRetryUntil(Date.now() + wait * 1000);
      const answered = [...accepted.values()];
      setResults((prev) => {
        const current = Object.entries(prev).flatMap(([id, row]): [string, Shown][] => {
          const { r, scope } = row;
          if (!destination || !r.field || (r.field === destination.field && r.site === destination.site)) return [[id, row]];
          if (completed(r)) return [];
          const retry = r.outcome === "uncertain" || r.outcome === "conflict" || r.outcome === "needs_confirm" ? targetOf(r) : undefined;
          if (!retry) return [[id, row]];
          return [[id, {
            scope, retry,
            r: { storyId: id, outcome: "refused", reason: "the Jira destination changed", ...retry },
          }]];
        });
        return Object.fromEntries([...current, ...accepted]);
      });
      const written = answered.filter(({ r }) => r.outcome === "written" || r.outcome === "replaced").length;
      const matched = answered.filter(({ r }) => r.outcome === "matched").length;
      setSaid(answered.length ? `${written} of ${answered.length} written to Jira${matched ? `, ${matched} already matched` : ""}` : "");
      setFocusId(accepted.has(focus) && document.activeElement === active ? focus : null);
    } catch (e) {
      if (connection !== activeConnection.current) return;
      const scope = requested.get(focus);
      if (reviewed && scope && scope === live.current.get(focus)) {
        const r: JiraWriteResult = { storyId: focus, outcome: "try_again", reason: "Review result unavailable", ...reviewed };
        setResults((prev) => ({ ...prev, [focus]: { r, scope, retry: reviewed } }));
        setFocusId(document.activeElement === active ? focus : null);
      }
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
      return <>Pick an estimate field in {orgSlug && spaceSlug ? <Link to={`${spaceSettingsPath(orgSlug, spaceSlug)}#integrations`} className={link}>Space settings › Integrations</Link> : "Space settings › Integrations"}.</>;
    }
    if (reason === "reconnectWrite") return <><Link to="/profile" className={link}>Allow writing estimates</Link> on your profile.</>;
    if (reason === "wrongSite") return "Your profile's Jira site is not this space's.";
    return errorText(e);
  }

  const shown = (s: Story) => {
    const result = results[s.id];
    return result?.scope === live.current.get(s.id) && result?.scope.key === scopeKey(s) ? result.r : undefined;
  };
  const fresh = writable.filter((s) => {
    const r = shown(s);
    return !r || (r.outcome === "later" && !targetOf(r));
  });
  const retries = writable.filter((s) => {
    const r = shown(s);
    return r?.outcome === "try_again" || (r?.outcome === "later" && targetOf(r));
  });
  const pending = fresh.length + retries.length;
  const batch = (fresh.length ? fresh : retries).slice(0, batchSize);
  const firstCompleted = writable.find((s) => completed(shown(s)));
  const written = writable.filter((s) => {
    const outcome = shown(s)?.outcome;
    return outcome === "written" || outcome === "replaced";
  }).length;
  const many = writable.length > 1;
  const tally = written === 0 ? "" : written === writable.length ? "All written" : `${written} of ${writable.length} written`;

  /** The row's state, right-aligned: a mark and a word or two, or its button. */
  function status(s: Story, r: JiraWriteResult | undefined) {
    const mark = (icon: "check" | "alert", text: ReactNode, tone: string) => (
      <span className={"inline-flex max-w-full items-center gap-1 wrap-anywhere " + tone}>
        <TtIcon name={icon} size={16} />
        {text}
      </span>
    );
    if (!numeric(s.estimate)) return <span className={mute}>Not a number</span>;
    if (!r || r.outcome === "later") {
      return many ? (
        <button {...line} className={quiet} aria-label={`Write ${s.estimate} to ${s.ref}`} {...controlState} onClick={() => void send([s], s.id)}>
          Write
        </button>
      ) : null;
    }
    switch (r.outcome) {
      // The key only when Jira answered with another one: a moved issue.
      case "written":
        return mark("check", r.key && r.key !== s.ref ? `Written to ${r.key}` : "Written", ok);
      case "replaced":
        return mark("check", r.key && r.key !== s.ref ? `Replaced in ${r.key}` : "Replaced", ok);
      case "matched":
        return mark("check", r.key && r.key !== s.ref ? `Already matches in ${r.key}` : "Already matches", ok);
      case "conflict":
        return mark("alert", `Jira has ${r.current}${r.key && r.key !== s.ref ? ` in ${r.key}` : ""}`, warn);
      // A word, not nothing: focus lands here after the batch.
      case "needs_confirm":
        return <span className={mute}>Confirm</span>;
      case "refused":
        return mark("alert", r.reason ? `Not written: ${r.reason}` : "Not written", warn);
      case "not_applied":
        return mark("alert", `Jira kept ${r.current ?? "nothing"}`, warn);
      case "uncertain":
        return mark("alert", "Review required", warn);
      case "try_again":
        return mark("alert", r.reason || "Jira was busy", warn);
    }
  }

  /** A second line, only for a row that needs a decision. */
  function followUp(s: Story, r: JiraWriteResult | undefined) {
    const target = targetOf(r);
    const destination = target && (
      <p className={mute + " break-all"}>
        {(r?.outcome === "uncertain" || ((retryable(r) || r?.outcome === "refused") && target.key !== s.ref)) && `${target.key} · `}
        {jira.data?.cloudId === target.site ? jira.data.siteName || target.site : target.site} · {target.field}
      </p>
    );
    const current = r?.current;
    switch (r?.outcome) {
      case "written":
      case "replaced":
      case "matched":
      case "later":
        return destination;
      case "uncertain": {
        const reviewId = r.reviewId;
        const riskId = `jira-review-${s.id}`;
        const matches = current === (s.estimate === "\u00bd" ? 0.5 : Number(s.estimate));
        return (
          <>
            {destination}
            <div id={riskId} className={note}>
              <p>{current === undefined ? "Jira reported an empty field." : `Jira reported ${current}.`}</p>
              <p>The earlier write may still arrive after you continue and change the field. Check the issue in Jira before continuing.</p>
            </div>
            {target && reviewId && jira.data?.canWrite !== false && !jira.data?.needsReconnect && (
              <button {...line} className={quiet + " self-start"} {...controlState}
                aria-describedby={blockedReason ? `${riskId} ${reasonId}` : riskId}
                onClick={() => void send([s], s.id, { review: { ...target, reviewId, current: current ?? null } })}>
                {matches ? "Confirm matching estimate" : `Write ${s.estimate} after review`}
              </button>
            )}
          </>
        );
      }
      case "conflict":
        return target && current !== undefined && (
          <>
            {destination}
            <button {...line} className={quiet + " self-start"} {...controlState} onClick={() => void send([s], s.id, { replace: { ...target, current } })}>
              Replace with {s.estimate}
            </button>
          </>
        );
      case "needs_confirm":
        // A story from before Parley kept its issue: show the issue, then ask.
        return (
          <>
            <p className="text-[13px] text-(color:--tt-ink) wrap-anywhere">{r.summary}</p>
            {destination}
            {target && (
              <button {...line} className={quietWithRef + " self-start"} {...controlState} onClick={() => void send([s], s.id, { confirm: target })}>
                Write {s.estimate} to {r.key}
              </button>
            )}
          </>
        );
      // A lone story retries from the batch button: no second button for it.
      case "try_again":
        return (
          <>
            {destination}
            {many && (
              <button {...line} className={quiet + " gap-1.5 self-start"} {...controlState} onClick={() => void send([s], s.id)}>
                <TtIcon name="refresh" size={16} />
                Try again
              </button>
            )}
          </>
        );
      case "refused":
      case "not_applied":
        return (
          <>
            {destination}
            <button {...line} className={quiet + " self-start"} {...controlState} onClick={() => void send([s], s.id)}>
              Recheck and write
            </button>
            {r.outcome === "refused" && results[s.id]?.retry && (
              <button {...line} className={quietWithRef + " self-start"} disabled={busy} onClick={() => {
                setResults((prev) => {
                  const next = { ...prev };
                  delete next[s.id];
                  return next;
                });
                setSaid("Retry cleared. A new write uses the current Jira settings.");
                setFocusId(s.id);
              }}>
                Clear retry for {s.ref}
              </button>
            )}
          </>
        );
      default:
        return null;
    }
  }

  return (
    <details data-jira-write="" className="group border-t border-(color:--tt-line) pt-2">
      <summary className="touch-hit flex flex-wrap cursor-pointer list-none items-center gap-2 rounded-(--tt-r-control) px-1.5 hover:bg-(color:--tt-sunken) focus-visible:shadow-(--tt-focus-ring) focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <span className="text-(color:--tt-ink-soft)"><TtIcon name="upload" size={16} /></span>
        <span className="mr-auto text-sm font-semibold text-(color:--tt-ink)">Write to Jira</span>
        {pending > 0 && <span className={mute}>{pending} pending</span>}
        {tally && <span className={mute}>{tally}</span>}
        <span className="shrink-0 text-(color:--tt-ink-soft) group-open:rotate-180"><TtIcon name="chev-d" size={16} /></span>
      </summary>
      <div className="mt-2 flex flex-col gap-3 px-1.5 pb-1">
        <p role="status" aria-live="polite" className="sr-only">{said}</p>
        {blockedReason && <p id={reasonId} role="status" className={note}>{blockedReason}</p>}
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
                  <span className={mono + " min-w-0 text-[12px] break-all text-(color:--tt-ink-soft)"}>{s.ref}</span>
                  <span className="text-sm font-bold text-(color:--tt-ink)">{s.estimate}</span>
                  <span id={`jira-result-${s.id}`} tabIndex={-1} className="ml-auto min-w-0 text-right text-xs font-medium outline-none has-[>button]:shrink-0">{status(s, r)}</span>
                </div>
                {more && <div className="flex flex-col gap-2">{more}</div>}
              </li>
            );
          })}
        </ul>
        {/* One row left with its own button needs no second one. */}
        {(pending > 1 || (pending === 1 && !many)) && (
          // Focus lands on the first row's result, not on body, when this button goes.
          <button {...line} className={(many ? quiet : quietWithRef) + " w-full justify-center"} {...controlState} onClick={() => void send(batch, batch[0].id)}>
            {busy ? "Writing…" : !many ? `Write ${batch[0].ref}` : pending > batch.length ? `Write next ${batch.length}` : pending === writable.length ? `Write all ${pending}` : `Write the other ${pending}`}
          </button>
        )}
        {firstCompleted && (
          <button {...line} className={quiet + " self-start"} disabled={busy} onClick={() => {
            if (sending.current) return;
            setResults((prev) => Object.fromEntries(Object.entries(prev).filter(([, { r }]) => !completed(r))));
            setSaid("Completed Jira results cleared.");
            setFocusId(firstCompleted.id);
          }}>
            Clear completed results
          </button>
        )}
      </div>
    </details>
  );
}
