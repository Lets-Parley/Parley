import { Link } from "react-router-dom";
import type { OrgMembership } from "../lib/api";
import { adminPath, orgPath } from "../lib/paths";
import { ActionMenu, MenuDivider, menuItem } from "./ActionMenu";
import { TtIcon } from "./TtIcon";

/**
 * The org crumb: the org you are in, and a list of the others you belong to.
 * Links, so a disclosure rather than an ARIA menu. An admin of the current org
 * also gets the way to its admin hub. Never shown to a guest.
 */
export function OrgSwitcher({ orgs, current }: { orgs: OrgMembership[]; current: string }) {
  const here = orgs.find((o) => o.slug === current);
  const name = here?.name ?? current;
  return (
    <ActionMenu
      label={`${name}, switch organization`}
      triggerClassName="flex items-center gap-1"
      trigger={
        <span data-org-switch="" className="flex items-center gap-1">
          {name}
          <TtIcon name="chev-d" size={16} />
        </span>
      }
    >
      {(close) => (
        <>
          {orgs.map((o) => (
            <Link
              key={o.slug}
              to={orgPath(o.slug)}
              aria-current={o.slug === current ? "page" : undefined}
              className={menuItem}
              onClick={close}
            >
              <span className="flex w-5 justify-center">{o.slug === current && <TtIcon name="check" size={16} />}</span>
              {o.name}
            </Link>
          ))}
          {here?.role === "admin" && (
            <>
              <MenuDivider />
              <Link to={adminPath(current)} className={menuItem} onClick={close}>
                Org admin
              </Link>
            </>
          )}
        </>
      )}
    </ActionMenu>
  );
}
