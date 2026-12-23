import type { DescribedGrant } from "../lib/plugins";

/**
 * One capability per row, as a consequence. Every sentence comes from the
 * server (internal/plugin/describe.go). `tone="add"` is a list of grants a
 * version would newly gain, set on a quiet wash; `tone="kept"` is one already granted, muted; `tone="drop"` is one it
 * gives up. The list's own heading says which, so no row needs a color code.
 */
export function GrantList({ grants, tone }: { grants: DescribedGrant[]; tone?: "add" | "drop" | "kept" }) {
  if (grants.length === 0) return null;
  return (
    <ul className="tt-grants" data-new={tone === "add" || undefined} data-drop={tone === "drop" || undefined} data-kept={tone === "kept" || undefined}>
      {grants.map((g) => (
        <li key={`${g.capability}:${g.scope}`} className="text-pretty">
          <div className="tt-g-name">{g.limits ? <strong>{g.permits}</strong> : g.permits}</div>
          {g.limits && <div className="tt-g-desc">Limits: {g.limits}</div>}
          {g.allows && g.allows.length > 0 && (
            <div className="tt-g-desc">
              For example: {g.allows.join(", ")}
              {g.refuses && g.refuses.length > 0 && <> — but not {g.refuses.join(", ")}.</>}
            </div>
          )}
          <code className="tt-g-cap">
            {g.capability}
            {g.scope ? `: ${g.scope}` : ""}
          </code>
        </li>
      ))}
    </ul>
  );
}
