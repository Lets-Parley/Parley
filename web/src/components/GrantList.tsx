import type { DescribedGrant } from "../lib/plugins";

const key = (g: DescribedGrant) => `${g.capability}:${g.scope}`;

/**
 * One capability, as a consequence. Grant descriptions come from the server.
 * `added` marks the grants in `grants` that a version would newly gain, with a
 * word as well as an edge, so the consent shows one list with the new ones flagged.
 */
export function GrantList({
  grants,
  tone,
  added = [],
}: {
  grants: DescribedGrant[];
  tone?: "add" | "drop";
  added?: DescribedGrant[];
}) {
  if (grants.length === 0) return null;
  const isNew = new Set(added.map(key));
  return (
    <ul className="mt-2 space-y-2">
      {grants.map((g) => (
        <li
          key={key(g)}
          data-grant-new={isNew.has(key(g)) || undefined}
          className={
            "rounded-chip border px-3 py-2 text-[13px] text-pretty " +
            (tone === "add" || isNew.has(key(g))
              ? "border-stop"
              : tone === "drop"
                ? "border-line text-ink-faint"
                : "border-line")
          }
        >
          <p>
            {isNew.has(key(g)) && (
              <span className="mr-2 rounded-chip border border-stop px-1.5 text-[11px] font-bold text-stop">New</span>
            )}
            {g.limits ? <strong>{g.permits}</strong> : g.permits}
          </p>
          {g.limits && <p className="mt-1 text-ink-soft">Limits: {g.limits}</p>}
          {g.allows && g.allows.length > 0 && (
            <p className="mt-1 text-ink-soft">
              For example: {g.allows.join(", ")}
              {g.refuses && g.refuses.length > 0 && <> — but not {g.refuses.join(", ")}.</>}
            </p>
          )}
          <p className="mt-1 font-mono text-[11px] text-ink-faint">
            {g.capability}
            {g.scope ? `: ${g.scope}` : ""}
          </p>
        </li>
      ))}
    </ul>
  );
}
