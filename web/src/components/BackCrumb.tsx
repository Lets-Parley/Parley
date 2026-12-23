import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { TtIcon } from "./TtIcon";

export type Crumb = { label: string; to?: string };

/**
 * The trail from the org down to this page. The last crumb is the page itself
 * and its heading. On a phone the trail folds to "‹ Parent" plus the page: the
 * parent is the nearest earlier crumb that links somewhere else, so a crumb
 * pointing at the page you are on is never offered as the way back.
 *
 * A guest holds one room and nothing above it, so every crumb is plain text
 * and there is no way back. `heading={false}` is for a page that draws its own h1. `lead` (the org switcher) sits before the trail.
 */
// A phone wraps the page name onto a second line (#1183) and clips there; the title attribute keeps the rest.
const wrapPage = "truncate max-[760px]:line-clamp-2 max-[760px]:whitespace-normal max-[760px]:[overflow-wrap:anywhere] max-[760px]:leading-[1.15]";

export function BackCrumb({ items, lead, guest = false, heading = true }: { items: Crumb[]; lead?: ReactNode; guest?: boolean; heading?: boolean }) {
  const { pathname } = useLocation();
  const last = items.length - 1;
  const linked = (c: Crumb) => !guest && c.to !== undefined && c.to !== pathname;
  let back = -1;
  for (let i = last - 1; i >= 0; i--) {
    if (linked(items[i])) {
      back = i;
      break;
    }
  }
  return (
    <nav aria-label="Breadcrumb" data-crumbs="" className="flex min-w-0 items-center">
      <ol className="flex min-w-0 items-center gap-1">
        {lead && !guest && <li data-crumb-lead="">{lead}</li>}
        {items.map((c, i) => (
          <li key={i} data-back={i === back ? "" : undefined} className="flex min-w-0 items-center gap-1">
            {(i > 0 || (lead && !guest)) && <span aria-hidden data-crumb-sep="">/</span>}
            {i === last ? (
              heading ? (
                <h1 aria-current="page" title={c.label} className={wrapPage}>{c.label}</h1>
              ) : (
                <span aria-current="page" title={c.label} data-crumb-page="" className={wrapPage}>{c.label}</span>
              )
            ) : linked(c) ? (
              <Link to={c.to!} aria-label={i === back ? `Back to ${c.label}` : undefined}>
                {i === back && (
                  <span data-back-icon="">
                    <TtIcon name="chev-l" size={16} />
                  </span>
                )}
                <span data-crumb-label="" className="truncate">{c.label}</span>
              </Link>
            ) : (
              <span data-crumb-text="">{c.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
