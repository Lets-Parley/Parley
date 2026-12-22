import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { ApiError, api, errorText } from "../lib/api";
import { Modal, buttonPrimary, buttonQuiet, inputClass } from "./Modal";

type Issue = { key: string; summary: string };
type Query = { jql: string } | { keys: string[] };
type Result = { imported: number; skipped: string[]; missing: string[] };

const MAX = 50;
const KEY = /^[A-Z][A-Z0-9_]+-[1-9][0-9]*$/;
const PAUSE_MS = 400;
// Only unmistakable JQL syntax; "bug in login" and "login is broken" are plain words.
const JQL = /[=~<>!]|\border\s+by\b|\b(not\s+)?in\s*\(|\bis\s+(not\s+)?(empty|null)\b/i;
const RESERVED = /[+\-&|!(){}[\]^~*?:\\/"]/g;
const hint = "m-0 text-xs text-(color:--tt-ink-soft)";

/** Typed keys ("PLAT-412, PLAT-413") are looked up as keys, text that reads as JQL runs as typed, plain words search text. Null when nothing searchable is left. */
function queryOf(text: string): Query | null {
  const parts = text.trim().split(/[\s,]+/).map((p) => p.toUpperCase());
  if (parts.length <= MAX && parts.every((p) => KEY.test(p))) return { keys: [...new Set(parts)] };
  const t = text.trim();
  if (JQL.test(t)) return { jql: t };
  const words = t.replace(RESERVED, " ").split(/\s+/).filter(Boolean).join(" ");
  return words ? { jql: `text ~ "${words}*" ORDER BY updated DESC` } : null;
}

/** Half-typed JQL must never fire; only plain words and keys search on a pause. */
const isLive = (text: string) => text.replace(/\s/g, "").length >= 2 && !JQL.test(text) && queryOf(text) !== null;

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
 * queue. The server re-reads the keys on the site used for the selection.
 */
export function JiraImportDialog({ sessionId, onClose, onImported, paused = false }: { sessionId: string; onClose: () => void; onImported?: (text: string) => void; paused?: boolean }) {
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/jira`;
  const id = useId();
  const [text, setText] = useState("");
  const [query, setQuery] = useState<Query | null>(null);
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [notFound, setNotFound] = useState<string[]>([]);
  const [next, setNext] = useState("");
  const [{ siteBinding, chosen }, setSelection] = useState({ siteBinding: "", chosen: new Map<string, string>() });
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState(false);
  const busy = searching || importing;
  const blocked = busy || paused;
  const [error, setError] = useState<{ text: string; reconnect: boolean } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  // Stories the room can still take, from a limit refusal: Import waits until the choice fits.
  const [fit, setFit] = useState<number | null>(null);

  // Newest search wins: each request takes a number, and an older one's answer is dropped.
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const holdLiveSearch = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (paused) {
      clearTimeout(timer.current);
      seq.current++;
      setSearching(false);
    }
  }, [paused]);

  async function run(kind: "search" | "import", fn: () => Promise<void>, stale = () => false) {
    (kind === "search" ? setSearching : setImporting)(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (stale()) return;
      const reconnect = needsReconnect(e);
      if (reconnect || (e instanceof ApiError && (e.body as { siteChanged?: boolean } | undefined)?.siteChanged)) {
        clearTimeout(timer.current);
        holdLiveSearch.current = true;
        setSelection({ siteBinding: "", chosen: new Map() });
        setIssues(null);
        setNext("");
      }
      if (e instanceof ApiError && e.status === 429) holdLiveSearch.current = true;
      setError({ text: jiraError(e), reconnect });
      const f = e instanceof ApiError && e.status === 409 ? (e.body as { fit?: number } | undefined)?.fit : undefined;
      if (typeof f === "number") setFit(f);
    } finally {
      if (!stale()) (kind === "search" ? setSearching : setImporting)(false);
    }
  }

  // Load more reuses the query that produced the page token, not the box.
  const search = (q: Query, more: boolean, live = false) => {
    if (paused) return;
    const n = ++seq.current;
    const stale = () => n !== seq.current;
    return run("search", async () => {
      const r = await api<{ issues: Issue[]; nextPageToken: string; siteBinding: string; missing?: string[] }>("POST", `${base}/search`, {
        ...q,
        nextPageToken: more ? next : "",
        ...(more && { siteBinding }),
      });
      if (stale()) return;
      setQuery(q);
      setIssues((prev) => (more && prev ? [...prev, ...r.issues] : r.issues));
      setNotFound(r.missing ?? []);
      setSelection((prev) => ({
        siteBinding: r.siteBinding,
        chosen: prev.siteBinding !== r.siteBinding || (!more && !live) ? new Map() : prev.chosen,
      }));
      setNext(r.nextPageToken);
    }, stale);
  };

  function onType(value: string) {
    setText(value);
    clearTimeout(timer.current);
    const q = queryOf(value);
    if (!paused && !holdLiveSearch.current && !importing && q && isLive(value)) timer.current = setTimeout(() => void search(q, false, true), PAUSE_MS);
  }

  const importChosen = () => {
    if (blocked || !siteBinding) return;
    clearTimeout(timer.current);
    return run("import", async () => {
      const raw = await api<Partial<Result> & { imported: number }>("POST", `${base}/import`, { keys: [...chosen.keys()], siteBinding });
      const r: Result = { imported: raw.imported, skipped: raw.skipped ?? [], missing: raw.missing ?? [] };
      onImported?.(`Imported ${r.imported} ${r.imported === 1 ? "story" : "stories"}.`);
      if (r.skipped.length === 0 && r.missing.length === 0) onClose();
      else setResult(r);
    });
  };

  const toggle = (i: Issue) => setSelection((prev) => {
    const s = new Map(prev.chosen);
    if (s.has(i.key)) s.delete(i.key);
    else if (s.size < MAX) s.set(i.key, i.summary);
    return { ...prev, chosen: s };
  });

  const atCap = chosen.size >= MAX;
  const shown = new Set((issues ?? []).map((i) => i.key));
  const shownChosen = (issues ?? []).filter((i) => chosen.has(i.key)).length;
  const allShown = !!issues?.length && shownChosen === issues.length;
  const someShown = shownChosen > 0 && !allShown;
  const all = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (all.current) all.current.indeterminate = someShown;
  });
  // Full: nothing listed can be added, so the header box waits and the count below says why.
  const allFull = !allShown && atCap;
  // Select all fills up to the cap in list order, completing a partial choice; only a full list clears.
  const toggleAll = () => {
    if (allFull) return;
    setSelection((prev) => {
      const s = new Map(prev.chosen);
      if (allShown) for (const i of issues ?? []) s.delete(i.key);
      else for (const i of issues ?? []) if (s.size < MAX) s.set(i.key, i.summary);
      return { ...prev, chosen: s };
    });
  };
  const row = (i: Issue) => {
    const capped = atCap && !chosen.has(i.key);
    return (
      <label key={i.key} className={"flex min-h-[44px] items-center gap-2 text-[13px]" + (capped ? " opacity-60" : "")}>
        <input type="checkbox" className="tt-check" checked={chosen.has(i.key)} disabled={capped || paused || importing} onChange={() => toggle(i)} />
        <span className="font-mono text-[12px] text-(color:--tt-ink-mute)">{i.key}</span>
        <span className="min-w-0 flex-1 truncate" title={i.summary}>{i.summary}</span>
      </label>
    );
  };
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
        aria-busy={searching}
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          clearTimeout(timer.current);
          if (blocked) return;
          holdLiveSearch.current = false;
          const q = queryOf(text);
          if (q && !importing) void search(q, false);
        }}
      >
        <div className="tt-field">
          <label htmlFor={`${id}-q`}>Find issues</label>
          <input id={`${id}-q`} className={inputClass} value={text} maxLength={1024} disabled={paused || importing} aria-describedby={`${id}-qh`} onChange={(e) => onType(e.target.value)} placeholder="Search issues, or PLAT-412" data-autofocus autoFocus />
          <span id={`${id}-qh`} className="tt-hint">Type words or issue keys to search. For JQL, press Enter.</span>
        </div>
        <button type="submit" className={buttonQuiet + " self-start"} disabled={blocked || !queryOf(text)}>
          {searching ? "Searching…" : "Search"}
        </button>
      </form>
      {issues && !searching && (
        <p role="status" className="mt-3 mb-0 text-[13px]">
          {issues.length === 0 ? "No issues found" : `${issues.length} ${issues.length === 1 ? "issue" : "issues"} found`}
          {notFound.length > 0 && `. Not found: ${notFound.join(", ")}`}
        </p>
      )}
      {((issues && issues.length > 0) || chosen.size > 0 || next) && (
        <>
          <fieldset className="mt-2 flex max-h-64 flex-col gap-1 overflow-y-auto" aria-describedby={`${id}-sel`}>
            <legend className="sr-only">Issues to import</legend>
            {issues && issues.length > 1 && (
              <label className="flex min-h-[44px] items-center gap-2 border-b border-(--tt-line) text-[13px] font-semibold">
                <input ref={all} type="checkbox" className="tt-check" checked={allShown} disabled={paused || importing} aria-disabled={allFull || undefined} aria-describedby={`${id}-sel`} onChange={toggleAll} />
                Select all
              </label>
            )}
            {[...chosen].filter(([k]) => !shown.has(k)).map(([key, summary]) => row({ key, summary }))}
            {(issues ?? []).map(row)}
            {next && query && <button type="button" className={buttonQuiet + " self-start"} disabled={blocked} onClick={() => void search(query, true)}>Load more</button>}
          </fieldset>
          <p id={`${id}-sel`} className={hint + " mt-2"}>
            {chosen.size} selected (max {MAX}){atCap && ". Import these, then search again for more."}{over > 0 && `. Unselect ${over} to continue.`}
          </p>
        </>
      )}
      {paused && <p role="status" className="tt-hint mt-3">Waiting for the room to reconnect.</p>}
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
        <button type="button" className={buttonQuiet} disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" data-lead="" className={buttonPrimary} disabled={blocked || !siteBinding || chosen.size === 0 || over > 0} onClick={() => void importChosen()}>
          {importing ? "Importing…" : chosen.size ? `Import ${chosen.size}` : "Import"}
        </button>
      </div>
    </Modal>
  );
}
