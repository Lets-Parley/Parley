import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, type OrgMembership } from "../lib/api";
import { adminPath, catalogPath, orgPath } from "../lib/paths";
import { isFullAccount } from "../lib/links";
import { AccountMenu } from "./AppShell";
import { useMe } from "./NameGate";
import { OrgSwitcher } from "./OrgSwitcher";
import { Logo } from "./Brand";
import { TtIcon } from "./TtIcon";
import { TtThemeToggle } from "./TtThemeToggle";

export type Crumb = { label: string; to?: string };

/**
 * The Tabletop frame for pages that belong to no space: the catalog and the
 * org admin hub, laid out like home (rail, top bar, main). The catalog is
 * instance-wide, so it passes no `org` and its trail names none; its rail
 * still reaches the first org the caller belongs to.
 *
 * The trail folds on a phone to "‹ Parent" plus the page, like BackCrumb. It
 * is not BackCrumb itself because these pages carry their own h1 ("Admin",
 * "Catalog") and BackCrumb makes the last crumb the page's heading.
 */
export function AdminFrame({
  org,
  current,
  crumbs,
  children,
}: {
  org?: string;
  current: "catalog" | "admin" | "profile";
  crumbs: Crumb[];
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const me = useMe().data;
  const full = !!me?.name && isFullAccount(me);
  const orgs = useQuery({
    queryKey: ["my-orgs"],
    queryFn: () => api<OrgMembership[]>("GET", "/api/orgs"),
    staleTime: 60_000,
    retry: false,
  });
  const list = Array.isArray(orgs.data) ? orgs.data : [];
  const railOrg = org ?? list[0]?.slug;
  const railAdmin = org ? true : list.some((o) => o.slug === railOrg && o.role === "admin");
  const showCatalog = list.some((o) => (!org || o.slug === org) && o.role === "admin");
  const lead = !!org && list.length > 0;
  const last = crumbs.length - 1;
  let back = -1;
  for (let i = last - 1; i >= 0; i--) {
    if (crumbs[i].to && crumbs[i].to !== pathname) {
      back = i;
      break;
    }
  }
  return (
    <div data-world="tabletop" data-home="" data-admin="" data-page={current}>
      <nav aria-label="Main" data-rail="">
        <Link to="/" aria-label="Parley home" data-logo="">
          <Logo size={36} />
        </Link>
        {railOrg && (
          <Link to={orgPath(railOrg)}>
            <span data-ic="">
              <TtIcon name="spaces" />
            </span>
            Spaces
          </Link>
        )}
        {showCatalog && (
          <Link to={catalogPath} aria-current={current === "catalog" ? "page" : undefined}>
            <span data-ic="">
              <TtIcon name="catalog" />
            </span>
            Catalog
          </Link>
        )}
        {railOrg && railAdmin && (
          <Link to={adminPath(railOrg)} aria-current={current === "admin" ? "page" : undefined}>
            <span data-ic="">
              <TtIcon name="admin" />
            </span>
            Admin
          </Link>
        )}
      </nav>
      <header data-top="">
        <Link to="/" aria-label="Parley home" data-home-logo="">
          <Logo size={36} />
        </Link>
        <nav aria-label="Breadcrumb" data-crumbs="" className="flex min-w-0 items-center">
          <ol className="flex min-w-0 items-center gap-1">
            {lead && (
              <li data-crumb-lead="">
                <OrgSwitcher orgs={list} current={org} />
              </li>
            )}
            {crumbs.map((c, i) => (
              <li key={i} data-back={i === back ? "" : undefined} className="flex min-w-0 items-center gap-1">
                {(i > 0 || lead) && <span aria-hidden data-crumb-sep="">/</span>}
                {i === last ? (
                  <span aria-current="page" data-crumb-text="" className="truncate">{c.label}</span>
                ) : c.to ? (
                  <Link to={c.to} aria-label={i === back ? `Back to ${c.label}` : undefined} data-crumb-text="">
                    {i === back && (
                      <span data-back-icon="">
                        <TtIcon name="chev-l" size={16} />
                      </span>
                    )}
                    <span data-crumb-label="">{c.label}</span>
                  </Link>
                ) : (
                  <span data-crumb-text="">{c.label}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
        <span className="flex-1" />
        {me && full && (
          <span data-home-me="">
            <AccountMenu me={me} orgSlug={railOrg ?? ""} current={current === "profile"} />
          </span>
        )}
        <TtThemeToggle />
      </header>
      <main id="main" data-home-main="">
        {children}
      </main>
      <nav aria-label="Main" data-tabbar="">
        {railOrg && (
          <Link to={orgPath(railOrg)}>
            <TtIcon name="spaces" />
            Spaces
          </Link>
        )}
        {showCatalog && (
          <Link to={catalogPath} aria-current={current === "catalog" ? "page" : undefined}>
            <TtIcon name="catalog" />
            Catalog
          </Link>
        )}
        {railOrg && railAdmin && (
          <Link to={adminPath(railOrg)} aria-current={current === "admin" ? "page" : undefined}>
            <TtIcon name="admin" />
            Admin
          </Link>
        )}
        {me && full && (
          <Link to="/profile" aria-current={current === "profile" ? "page" : undefined}>
            <TtIcon name="user" />
            You
          </Link>
        )}
      </nav>
    </div>
  );
}
