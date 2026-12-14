import { useId, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../lib/api";
import { spaceApi } from "../lib/paths";
import { TtIcon } from "./TtIcon";

export type JiraEstimateFieldView = {
  cloudId: string | null;
  fieldId: string | null;
  siteId: string;
  fields: { id: string; name: string }[];
};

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

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const out = await api<{ cloudId: string | null; fieldId: string | null }>("PUT", url, { fieldId: value });
      qc.setQueryData(key, { ...q.data, ...out });
      setDraft(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the estimate field.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-row="" data-jira-estimate="">
      <div data-row-head="">
        <h3>Jira estimate field</h3>
        <p className="tt-hint">The Jira number field this space's saved estimates belong in. Parley does not write to Jira yet.</p>
      </div>
      <div data-row-body="">
        {q.isLoading ? (
          <p className="tt-hint">Loading…</p>
        ) : q.error ? (
          <p role="alert" className="tt-alert"><TtIcon name="alert" size={16} />{q.error instanceof ApiError ? q.error.message : "Could not load Jira fields."}</p>
        ) : fields.length === 0 ? (
          <p className="tt-hint" data-jira-empty="">Connect Jira from your profile, and choose a site with number fields, to pick one here.</p>
        ) : (
          <form data-rowline="" onSubmit={(e) => void save(e)}>
            <label className="tt-field" htmlFor={selectId}>
              Number field
              <select id={selectId} className="tt-select" value={value} onChange={(e) => setDraft(e.target.value)}>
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
