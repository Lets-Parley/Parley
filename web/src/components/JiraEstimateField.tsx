import { useId, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../lib/api";
import { spaceApi } from "../lib/paths";
import { TtIcon } from "./TtIcon";

export type JiraEstimateFieldView = {
  cloudId: string | null;
  fieldId: string | null;
  siteId: string;
  savedSiteName?: string;
  /** Set when Jira could not list fields; the saved row still comes back. */
  jiraError?: "" | "reconnect" | "accessChanged" | "busy" | "unavailable";
  fields: { id: string; name: string }[];
};

const JIRA_ERROR_COPY = {
  reconnect: "Reconnect Jira from your profile to change this field. You can still clear it.",
  accessChanged: "Your Jira access to that site changed. Reconnect from your profile to change this field. You can still clear it.",
  busy: "Jira is busy, so the field list did not load. Try again shortly. You can still clear the saved field.",
  unavailable: "Jira did not answer, so the field list did not load. You can still clear the saved field.",
} as const;

/**
 * The Jira number field this space's estimates map to. Owner-only on the
 * server; the list comes from the owner's own Jira connection. Hidden while
 * the instance has Jira off (404). Nothing is written to Jira here.
 */
export function JiraEstimateField({ org, slug }: { org: string; slug: string }) {
  const qc = useQueryClient();
  const key = ["jira-estimate-field", org, slug];
  const url = `${spaceApi(org, slug)}/jira-estimate-field`;
  const q = useQuery({ queryKey: key, queryFn: () => api<JiraEstimateFieldView>("GET", url), retry: false });
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectId = useId();

  if (q.error instanceof ApiError && q.error.status === 404) return null;
  const saved = q.data?.fieldId ?? "";
  const value = draft ?? saved;
  const fields = q.data?.fields ?? [];

  const savedName = fields.find((f) => f.id === saved)?.name;
  const site = q.data?.savedSiteName || q.data?.cloudId || "";
  // Saved on a site the owner's connection is not on now, or no connection.
  const jiraError = q.data?.jiraError ?? "";
  const stale = !!saved && !jiraError && (!q.data?.siteId || q.data.siteId !== q.data.cloudId);

  async function put(fieldId: string) {
    setBusy(true);
    setError("");
    try {
      const out = await api<{ cloudId: string | null; fieldId: string | null }>("PUT", url, { fieldId });
      qc.setQueryData(key, { ...q.data, ...out });
      setDraft(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the estimate field.");
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    void put(value);
  }

  return (
    <div data-row="" data-jira-estimate="">
      <div data-row-head="">
        <h3>Jira estimate field</h3>
        <p className="tt-hint">Saving this field only sets the destination for this space. Parley sends estimates when a facilitator chooses Write to Jira.</p>
      </div>
      <div data-row-body="">
        {q.isLoading ? (
          <p className="tt-hint">Loading…</p>
        ) : q.error ? (
          <p role="alert" className="tt-alert"><TtIcon name="alert" size={16} />{q.error instanceof ApiError ? q.error.message : "Could not load Jira fields."}</p>
        ) : null}
        {saved && (
          <p className="tt-hint wrap-anywhere" data-jira-saved="">
            Saved: <b>{savedName ? `${savedName} (${saved})` : saved}</b> on site {site}.{" "}
            <button type="button" className="tt-btn tt-btn-quiet" disabled={busy} onClick={() => void put("")}>Clear</button>
          </p>
        )}
        {stale && (
          <p role="alert" className="tt-note" data-jira-stale="">
            <TtIcon name="alert" size={16} />
            <span>{q.data?.siteId ? "This field was saved for another Jira site, not the one your connection uses now." : "This field was saved by a Jira account that is no longer connected here."}</span>
          </p>
        )}
        {jiraError && (
          <p role="alert" className="tt-note" data-jira-error={jiraError}>
            <TtIcon name="alert" size={16} />
            <span>{JIRA_ERROR_COPY[jiraError]}</span>
          </p>
        )}
        {q.isLoading || q.error || jiraError ? null : fields.length === 0 ? (
          <p className="tt-hint" data-jira-empty="">Connect Jira from your profile, and choose a site with number fields, to pick one here.</p>
        ) : (
          <form data-rowline="" onSubmit={save}>
            <label className="tt-field" htmlFor={selectId}>
              Number field
              <select id={selectId} className="tt-select touch-hit" value={value} onChange={(e) => setDraft(e.target.value)}>
                <option value="">None</option>
                {fields.map((f) => (
                  <option key={f.id} value={f.id}>{`${f.name} (${f.id})`}</option>
                ))}
              </select>
            </label>
            <button type="submit" className="tt-btn tt-btn-quiet" disabled={busy || value === saved}>Save field</button>
          </form>
        )}
        {error && <p role="alert" className="tt-alert"><TtIcon name="alert" size={16} />{error}</p>}
      </div>
    </div>
  );
}
