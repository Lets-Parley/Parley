import { type FormEvent, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, api, errorText } from "../lib/api";
import { Modal, buttonPrimary, buttonQuiet, inputClass, labelText } from "./Modal";

type Issue = { key: string; summary: string };

/** Readable text for a Jira refusal; the server never forwards Jira's own. */
function jiraError(e: unknown): string {
  if (e instanceof ApiError && e.status === 429) {
    return e.retryAfter ? `Jira is busy. Try again in ${e.retryAfter} seconds.` : "Jira is busy. Try again shortly.";
  }
  if (e instanceof ApiError && e.status === 401) return "Jira asked you to sign in again.";
  return errorText(e);
}

/**
 * Searches the facilitator's own Jira and copies the chosen issues into the
 * queue. The server re-reads every chosen key; only keys leave this dialog.
 */
export function JiraImportDialog({ sessionId, onClose, onImported }: { sessionId: string; onClose: () => void; onImported?: (text: string) => void }) {
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/jira`;
  const [jql, setJql] = useState("");
  const [issues, setIssues] = useState<Issue[]>([]);
  const [next, setNext] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reconnect, setReconnect] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setReconnect(e instanceof ApiError && e.status === 401);
      setError(jiraError(e));
    } finally {
      setBusy(false);
    }
  }

  const search = (more: boolean) => run(async () => {
    const r = await api<{ issues: Issue[]; nextPageToken: string }>("POST", `${base}/search`, { jql, nextPageToken: more ? next : "" });
    setIssues((prev) => (more ? [...prev, ...r.issues] : r.issues));
    if (!more) setChosen(new Set());
    setNext(r.nextPageToken);
  });

  const importChosen = () => run(async () => {
    const r = await api<{ imported: number; skipped: string[] }>("POST", `${base}/import`, { keys: [...chosen] });
    const skipped = r.skipped.length ? ` ${r.skipped.length} already in the queue: ${r.skipped.join(", ")}.` : "";
    onImported?.(`Imported ${r.imported} ${r.imported === 1 ? "story" : "stories"}.${skipped}`);
    onClose();
  });

  const toggle = (key: string) => setChosen((prev) => {
    const s = new Set(prev);
    if (s.has(key)) s.delete(key);
    else if (s.size < 50) s.add(key);
    return s;
  });

  return (
    <Modal title="Import from Jira" onClose={busy ? undefined : onClose} width="32rem">
      <form
        className="flex flex-col gap-3 pt-3"
        aria-busy={busy}
        onSubmit={(e: FormEvent) => { e.preventDefault(); if (jql.trim()) void search(false); }}
      >
        <label className={"flex flex-col gap-1 " + labelText}>
          JQL search
          <input className={inputClass} value={jql} maxLength={1024} onChange={(e) => setJql(e.target.value)} placeholder="project = PAR AND sprint in openSprints()" data-autofocus autoFocus />
        </label>
        <button type="submit" className={buttonQuiet + " self-start"} disabled={busy || !jql.trim()}>Search</button>
      </form>
      {issues.length > 0 && (
        <fieldset className="mt-3 flex max-h-64 flex-col gap-1 overflow-y-auto">
          <legend className={labelText}>Choose up to 50 issues</legend>
          {issues.map((i) => (
            <label key={i.key} className="flex min-h-[44px] items-center gap-2 text-[13px]">
              <input type="checkbox" checked={chosen.has(i.key)} onChange={() => toggle(i.key)} />
              <span className="font-mono text-[11px] text-(color:--tt-ink-mute)">{i.key}</span>
              <span className="min-w-0 flex-1 truncate">{i.summary}</span>
            </label>
          ))}
          {next && <button type="button" className={buttonQuiet + " self-start"} disabled={busy} onClick={() => void search(true)}>Load more</button>}
        </fieldset>
      )}
      <p className="tt-hint mt-3">
        Imported keys and titles become stored copies in this room. Everyone in it can read them, guests included. Disconnecting Jira does not delete them; remove a story to remove its copy.
      </p>
      {error && (
        <p role="alert" className="tt-alert">
          {error}
          {reconnect && <> <Link to="/profile" className="tt-link">Reconnect Jira</Link></>}
        </p>
      )}
      <div data-dialog-foot="" className="mt-3 flex justify-end gap-2.5">
        <button type="button" className={buttonQuiet} disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className={buttonPrimary} disabled={busy || chosen.size === 0} onClick={() => void importChosen()}>
          {chosen.size ? `Import ${chosen.size}` : "Import"}
        </button>
      </div>
    </Modal>
  );
}
