import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { ApiError, api, errorText } from "../lib/api";
import { Modal, buttonPrimary, buttonQuiet, inputClass } from "./Modal";

type Issue = { key: string; summary: string };
type Query = { jql: string } | { keys: string[] };
type Result = { imported: number; skipped: string[]; missing: string[] };

const MAX = 50;
const KEY = /^[A-Z][A-Z0-9_]+-[1-9][0-9]*$/;
const PAUSE_MS = 400;
const JQL = /[=~]|\s(in|is)\s|order\s+by/i;
const hint = "m-0 text-xs text-(color:--tt-ink-soft)";

/** Typed keys ("PLAT-412, PLAT-413") are looked up as keys, text that reads as JQL runs as typed, plain words search text. */
function queryOf(text: string): Query {
  const parts = text.trim().split(/[\s,]+/).map((p) => p.toUpperCase());
  if (parts.length <= MAX && parts.every((p) => KEY.test(p))) return { keys: [...new Set(parts)] };
  const t = text.trim();
  return JQL.test(t) ? { jql: t } : { jql: `text ~ "${t.replace(/[\\"]/g, "\\$&")}*" ORDER BY updated DESC` };
}

/** Half-typed JQL must never fire; only plain words and keys search on a pause. */
const isLive = (text: string) => text.replace(/\s/g, "").length >= 2 && !JQL.test(text);

function needsReconnect(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 401 || (e.body as { reconnect?: boolean } | undefined)?.reconnect === true);
}

/** Readable text for a Jira refusal; the server never forwards Jira's own. */
function jiraError(e: unknown): string {
  if (e instanceof ApiError && e.status === 429) {
    return e.retryAfter ? `Jira is busy. Try again in ${e.retryAfter} seconds.` : "Jira is busy. Try again shortly.";
  }
  const fit = e instanceof ApiError && e.status === 409 ? (e.body as { fit?: number } | undefined)?.fit : undefined;
  if (typeof fit === "number") {
    return fit === 0 ? "This room is full. Remove stories before importing more." : `Only ${fit} more ${fit === 1 ? "story fits" : "stories fit"} in this room. Choose fewer issues.`;
  }
  if (e instanceof ApiError && (e.body as { accessChanged?: boolean } | undefined)?.accessChanged) {
    return "Jira says you no longer have access to that site or issue. Check your access in Jira.";
  }
  if (needsReconnect(e)) return "Your Jira connection expired.";
  return errorText(e);
}

/**
 * Searches the facilitator's own Jira and copies the chosen issues into the
 * queue. The server re-reads every chosen key; only keys leave this dialog.
 */
export function JiraImportDialog({ sessionId, onClose, onImported }: { sessionId: string; onClose: () => void; onImported?: (text: string) => void }) {
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/jira`;
  const id = useId();
  const [text, setText] = useState("");
  const [query, setQuery] = useState<Query | null>(null);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [notFound, setNotFound] = useState<string[]>([]);
  const [next, setNext] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"search" | "import" | null>(null);
  const [error, setError] = useState<{ text: string; reconnect: boolean } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  // Stories the room can still take, from a limit refusal: Import waits until the choice fits.
  const [fit, setFit] = useState<number | null>(null);

  // Newest search wins: each request takes a number, and an older one's answer is dropped.
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A 429 stops live search until the next submit.
  const paused = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function run(kind: "search" | "import", fn: () => Promise<void>, stale = () => false) {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (stale()) return;
      if (e instanceof ApiError && e.status === 429) paused.current = true;
      setError({ text: jiraError(e), reconnect: needsReconnect(e) });
      const f = e instanceof ApiError && e.status === 409 ? (e.body as { fit?: number } | undefined)?.fit : undefined;
      if (typeof f === "number") setFit(f);
    } finally {
      if (!stale()) setBusy(null);
    }
  }

  // Load more reuses the query that produced the page token, not the box.
  const search = (q: Query, more: boolean, live = false) => {
    const n = ++seq.current;
    const stale = () => n !== seq.current;
    return run("search", async () => {
    const r = await api<{ issues: Issue[]; nextPageToken: string; missing?: string[] }>("POST", `${base}/search`, { ...q, nextPageToken: more ? next : "" });
    if (stale()) return;
    setQuery(q);
    setIssues((prev) => (more && prev ? [...prev, ...r.issues] : r.issues));
    setNotFound(r.missing ?? []);
    if (!more && !live) setChosen(new Set());
    setNext(r.nextPageToken);
    }, stale);
  };

  function onType(value: string) {
    setText(value);
    clearTimeout(timer.current);
    seq.current++;
    setBusy((b) => (b === "search" ? null : b));
    if (!paused.current && isLive(value)) timer.current = setTimeout(() => void search(queryOf(value), false, true), PAUSE_MS);
  }

  const importChosen = () => run("import", async () => {
    const raw = await api<Partial<Result> & { imported: number }>("POST", `${base}/import`, { keys: [...chosen] });
    const r: Result = { imported: raw.imported, skipped: raw.skipped ?? [], missing: raw.missing ?? [] };
    onImported?.(`Imported ${r.imported} ${r.imported === 1 ? "story" : "stories"}.`);
    if (r.skipped.length === 0 && r.missing.length === 0) onClose();
    else setResult(r);
  });

  const toggle = (key: string) => setChosen((prev) => {
    const s = new Set(prev);
    if (s.has(key)) s.delete(key);
    else if (s.size < MAX) s.add(key);
    return s;
  });

  const atCap = chosen.size >= MAX;
  const over = fit === null ? 0 : chosen.size - fit;

  if (result) {
    return (
      <Modal title="Import from Jira" onClose={onClose} width="32rem">
        <div role="status" className="flex flex-col gap-2 pt-3 text-[13px]">
          <p className="m-0 font-semibold">Imported {result.imported} {result.imported === 1 ? "story" : "stories"}.</p>
          {result.skipped.length > 0 && <p className="m-0">Already in the queue, not added again: <span className="font-mono">{result.skipped.join(", ")}</span></p>}
          {result.missing.length > 0 && <p className="m-0">Not found, or not visible to you in Jira: <span className="font-mono">{result.missing.join(", ")}</span></p>}
        </div>
        <div className="mt-4 flex justify-end">
          <button type="button" data-lead="" className={buttonPrimary} onClick={onClose}>Done</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Import from Jira" onClose={busy ? undefined : onClose} width="32rem">
      <form
        className="flex flex-col gap-2 pt-3"
        aria-busy={busy === "search"}
        onSubmit={(e: FormEvent) => { e.preventDefault(); clearTimeout(timer.current); paused.current = false; if (text.trim()) void search(queryOf(text), false); }}
      >
        <div className="tt-field">
          <label htmlFor={`${id}-q`}>Find issues</label>
          <input id={`${id}-q`} className={inputClass} value={text} maxLength={1024} aria-describedby={`${id}-qh`} onChange={(e) => onType(e.target.value)} placeholder="project = PLAT AND sprint in openSprints()" data-autofocus autoFocus />
          <span id={`${id}-qh`} className="tt-hint">Type words to search as you type, or paste issue keys like PLAT-412. A Jira query (JQL) runs when you press Enter or Search.</span>
        </div>
        <button type="submit" className={buttonQuiet + " self-start"} disabled={!!busy || !text.trim()}>
          {busy === "search" ? "Searching…" : "Search"}
        </button>
      </form>
      {issues && (
        <p role="status" className="mt-3 mb-0 text-[13px]">
          {issues.length === 0 ? "No issues found" : `${issues.length} ${issues.length === 1 ? "issue" : "issues"} found`}
          {notFound.length > 0 && `. Not found: ${notFound.join(", ")}`}
        </p>
      )}
      {issues && issues.length > 0 && (
        <>
          <fieldset className="mt-2 flex max-h-64 flex-col gap-1 overflow-y-auto" aria-describedby={`${id}-sel`}>
            <legend className="sr-only">Issues to import</legend>
            {issues.map((i) => {
              const capped = atCap && !chosen.has(i.key);
              return (
                <label key={i.key} className={"flex min-h-[44px] items-center gap-2 text-[13px]" + (capped ? " opacity-60" : "")}>
                  <input type="checkbox" className="tt-check" checked={chosen.has(i.key)} disabled={capped || busy === "import"} onChange={() => toggle(i.key)} />
                  <span className="font-mono text-[12px] text-(color:--tt-ink-mute)">{i.key}</span>
                  <span className="min-w-0 flex-1 truncate" title={i.summary}>{i.summary}</span>
                </label>
              );
            })}
            {next && query && <button type="button" className={buttonQuiet + " self-start"} disabled={!!busy} onClick={() => void search(query, true)}>Load more</button>}
          </fieldset>
          <p id={`${id}-sel`} className={hint + " mt-2"}>
            {chosen.size} selected (max {MAX}){atCap && ". Import these, then search again for more."}{over > 0 && `. Unselect ${over} to continue.`}
          </p>
        </>
      )}
      {error && (
        <p role="alert" className="tt-alert mt-3">
          {error.text}
          {error.reconnect && <> Reconnect it in your <a href="/profile" target="_blank" rel="noopener" className="tt-link">profile (opens a new tab)</a>, then search again.</>}
        </p>
      )}
      <p className={hint + " mt-3"}>
        Imported keys and titles become stored copies in this room. Everyone in it can read them, guests included. Disconnecting Jira does not delete them; remove a story to remove its copy.
      </p>
      <div data-dialog-foot="" className="mt-3 flex justify-end gap-2.5">
        <button type="button" className={buttonQuiet} disabled={!!busy} onClick={onClose}>Cancel</button>
        <button type="button" data-lead="" className={buttonPrimary} disabled={!!busy || chosen.size === 0 || over > 0} onClick={() => void importChosen()}>
          {busy === "import" ? "Importing…" : chosen.size ? `Import ${chosen.size}` : "Import"}
        </button>
      </div>
    </Modal>
  );
}
