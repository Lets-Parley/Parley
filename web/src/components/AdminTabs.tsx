import { NavLink } from "react-router-dom";
import { TOUCH_HIT } from "../lib/breakpoints";
import { adminPath, pluginsPath } from "../lib/paths";

// Styled by .tt-tabs in tabletop.css; NavLink sets aria-current on the active tab.
const tab = TOUCH_HIT;

/** The org admin hub's tabs. Plugins keeps its own page and URL. */
export function AdminTabs({ org }: { org: string }) {
  return (
    <nav aria-label="Org admin" className="tt-tabs flex-wrap">
      <NavLink to={adminPath(org, "spaces")} className={tab}>Spaces</NavLink>
      <NavLink to={adminPath(org, "members")} className={tab}>Members</NavLink>
      <NavLink to={pluginsPath(org)} className={tab}>Plugins</NavLink>
      <NavLink to={adminPath(org, "audit")} className={tab}>Audit log</NavLink>
    </nav>
  );
}
