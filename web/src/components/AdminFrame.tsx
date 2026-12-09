import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { adminPath, catalogPath, orgPath } from "../lib/paths";
import { TtIcon } from "./TtIcon";
import { TtThemeToggle } from "./TtThemeToggle";

/**
 * The Tabletop frame for pages that belong to no space: the catalog and the
 * org admin hub. It borrows the home page's rail and top bar layout. `org`
 * is omitted on the catalog, which is instance-wide, so its crumb names no org.
 */
export function AdminFrame({
  org,
  current,
  crumb,
  children,
}: {
  org?: string;
  current: "catalog" | "admin";
  crumb: string;
  children: ReactNode;
}) {
  return (
    <div data-world="tabletop" data-home="" data-admin="">
      <nav aria-label="Main" data-rail="">
        <Link to="/" aria-label="Parley home" data-logo="">
          <TtIcon name="mark" size={20} />
        </Link>
        {org && (
          <Link to={orgPath(org)}>
            <span data-ic="">
              <TtIcon name="spaces" />
            </span>
            Spaces
          </Link>
        )}
        <Link to={catalogPath} aria-current={current === "catalog" ? "page" : undefined}>
          <span data-ic="">
            <TtIcon name="catalog" />
          </span>
          Catalog
        </Link>
        {org && (
          <Link to={adminPath(org)} aria-current={current === "admin" ? "page" : undefined}>
            <span data-ic="">
              <TtIcon name="admin" />
            </span>
            Admin
          </Link>
        )}
      </nav>
      <header data-top="">
        <Link to="/" aria-label="Parley home" data-home-logo="">
          <TtIcon name="mark" size={20} />
        </Link>
        <nav aria-label="Breadcrumb" data-crumbs="" className="flex min-w-0 items-center gap-1">
          {org && (
            <>
              <Link to={orgPath(org)} data-crumb-text="" className="truncate">
                {org}
              </Link>
              <span aria-hidden data-crumb-sep="">/</span>
            </>
          )}
          <span data-crumb-text="" aria-current="page">{crumb}</span>
        </nav>
        <span className="flex-1" />
        <TtThemeToggle />
      </header>
      <main id="main" data-home-main="">
        {children}
      </main>
    </div>
  );
}
