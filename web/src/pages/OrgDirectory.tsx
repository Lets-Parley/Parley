import { useDocumentTitle } from "../lib/ui";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api, ApiError, errorText, type OrgMembership, type OrgSpacePage } from "../lib/api";
import { adminPath, orgSpacesApi, spacePath } from "../lib/paths";
import { AccountMenu } from "../components/AppShell";
import { TtThemeToggle } from "../components/TtThemeToggle";
import { NameGate, useMe } from "../components/NameGate";
import { buttonPrimary, buttonQuiet } from "../components/Modal";
import { OrgSwitcher } from "../components/OrgSwitcher";
import { TtIcon } from "../components/TtIcon";
import { DeadEnd } from "../components/DeadEnd";
import { ProfileDialog } from "../components/ProfileDialog";
import { isFullAccount } from "../lib/links";

/**
 * The org directory: how somebody finds their team's room without being sent
 * a link.
 *
 * It lists what the server decided this caller may see — every org-visible
 * space, plus the ones they already belong to — and nothing more. The page
 * never filters for privacy itself: a private space someone else keeps never
 * arrives here at all, so there is no client-side rule to get wrong.
 *
 * Each row is a link to the space rather than a join button. Being listed is
 * discovery, not entry: an open space admits an org member on arrival, and a
 * passcode-protected one puts them in front of its gate — both of which the
 * space page already knows how to do. The "Passcode" badge is the honest
 * warning that the second is what will happen.
 *
 * It arrives a page at a time, and the rest is asked for by a button rather
 * than by scrolling. An org that has been running for a year has more rooms
 * than anybody wants sent at once, and this is the page a new member is
 * pointed at from the landing page — the first thing they load and the one
 * most likely to be large. A button is the accessible half of that bargain:
 * it is in the tab order, it says what it does, and nothing loads because
 * somebody's finger slipped on a trackpad.
 */
const FILTER_FROM = 8;

export function OrgDirectory() {
  const { org = "" } = useParams();
  const spaces = useInfiniteQuery({
    queryKey: ["org-spaces", org],
    queryFn: ({ pageParam }) => api<OrgSpacePage>("GET", orgSpacesApi(org, pageParam)),
    initialPageParam: "",
    // The cursor is opaque and absent at the end of the list, which is what
    // tells react-query there is no further page to offer.
    getNextPageParam: (last: OrgSpacePage) => last.next || undefined,
    retry: false,
  });

  // The same query, and the same rule, as the account menu's admin links.
  const orgs = useQuery({
    queryKey: ["my-orgs"],
    queryFn: () => api<OrgMembership[]>("GET", "/api/orgs"),
    staleTime: 60_000,
    retry: false,
  });
  const membership = Array.isArray(orgs.data) ? orgs.data.find((o) => o.slug === org) : undefined;
  const orgName = membership?.name || org;
  const isAdmin = membership?.role === "admin";
  useDocumentTitle(`Spaces in ${orgName} - Parley`);

  // This URL is the advertised address of the directory, so it is opened from
  // a bookmark or a pasted link by somebody with no session at all. A 401 is
  // not a failure to report — it is a missing identity, and "Try again" cannot
  // produce one. The rest of the app answers that with the gate, which either
  // asks for a name or hands over to the identity provider, so this does too.
  const needsIdentity = spaces.error instanceof ApiError && spaces.error.status === 401;
  const meQuery = useMe(spaces.isSuccess);
  const me = spaces.isSuccess ? meQuery.data : null;
  const [profileOpen, setProfileOpen] = useState(false);

  // Rooms the caller is already in first: this page exists to get somebody
  // back to their table, and only then to show them what else is out there.
  // The server's order is by name, and this sort is stable, so a page loaded
  // later is appended inside its group rather than shuffling what is already
  // on screen.
  const [query, setQuery] = useState("");
  const loaded = useMemo(() => {
    const all = (spaces.data?.pages ?? []).flatMap((page) => page.spaces);
    return [...all].sort((a, b) => Number(b.member) - Number(a.member));
  }, [spaces.data]);
  // A filter is clutter on a short list; past a screenful it earns its place.
  const filterable = loaded.length > FILTER_FROM;
  const needle = query.trim().toLowerCase();
  const rows = filterable && needle
    ? loaded.filter((sp) => sp.name.toLowerCase().includes(needle))
    : loaded;

  // A 404 is an org that is not there; retrying cannot change that, so it
  // gets a dead end of its own and Try again is kept for 5xx and network.
  if (spaces.error instanceof ApiError && spaces.error.status === 404) {
    return <DeadEnd title={`No org called ${org}.`} why="Check the address with your team." />;
  }

  return (
    <div data-world="tabletop" data-home="">
      <header data-top="">
        <Link to="/" aria-label="Parley home" data-home-logo="">
          <TtIcon name="mark" size={20} />
        </Link>
        <nav aria-label="Breadcrumb" data-crumbs="" className="flex min-w-0 items-center gap-1">
          {Array.isArray(orgs.data) && orgs.data.length > 0 ? (
            <span data-crumb-lead="">
              <OrgSwitcher orgs={orgs.data} current={org} />
            </span>
          ) : (
            <span data-crumb-text="" className="truncate">{orgName}</span>
          )}
          <span aria-hidden data-crumb-sep="">/</span>
          <span data-crumb-text="" aria-current="page">Spaces</span>
        </nav>
        <span className="flex-1" />
        {me && isFullAccount(me) && (
          <span data-home-me="">
            <AccountMenu me={me} orgSlug={org} onProfile={() => setProfileOpen(true)} />
          </span>
        )}
        <TtThemeToggle />
      </header>
      {me && isFullAccount(me) && profileOpen && <ProfileDialog me={me} onClose={() => setProfileOpen(false)} />}

      <main id="main" data-home-main="">
        <h1>Spaces in {orgName}</h1>
        <p data-home-lede="">
          A space listed here is one the org can find. Finding it is not the same
          as getting in: a space with a passcode still asks for it, whoever you
          are.
        </p>
        {(isAdmin || loaded.length > 0) && (
          <div className="flex flex-wrap items-center gap-2">
            {loaded.length > 0 && (
              <Link to="/" className={buttonPrimary + " inline-flex items-center gap-1.5"}>
                <TtIcon name="plus" size={16} />
                Start a new space
              </Link>
            )}
            {isAdmin && (
              <Link to={adminPath(org)} className={buttonQuiet + " inline-flex items-center gap-1.5"}>
                <TtIcon name="admin" size={16} />
                Org admin
              </Link>
            )}
          </div>
        )}
        {filterable && (
          <input
            type="search"
            aria-label={spaces.hasNextPage ? "Filter loaded spaces" : "Filter spaces by name"}
            placeholder={spaces.hasNextPage ? "Filter loaded spaces" : "Filter by name"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-home-filter=""
          />
        )}

        {spaces.isLoading && (
          <div aria-hidden data-home-rows="" data-home-skeleton="">
            <span />
            <span />
          </div>
        )}

        {needsIdentity && (
          <>
            <p data-home-quiet="">Sign in to see what {org} keeps here.</p>
            <NameGate
              because={`Pick a name to see the spaces in ${org}`}
              onDone={() => void spaces.refetch()}
            />
          </>
        )}

        {spaces.isError && !needsIdentity && (
          <p role="alert" data-home-error="" className="flex flex-wrap items-center gap-3">
            <span>{errorText(spaces.error)}</span>
            <button type="button" className={buttonQuiet} onClick={() => spaces.refetch()}>
              Try again
            </button>
          </p>
        )}

        {spaces.isSuccess && loaded.length === 0 && (
          <div className="flex flex-col items-start gap-3">
            <p data-home-quiet="">
              Nothing here yet. Ask a teammate for a space link, or return to your spaces.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Link to="/" className={buttonPrimary + " inline-flex items-center gap-1.5"}>
                <TtIcon name="plus" size={16} />
                Start a space
              </Link>
              <Link to="/" className={buttonQuiet}>
                Back to your spaces
              </Link>
            </div>
          </div>
        )}

        <div aria-live="polite">
          {loaded.length > 0 && rows.length === 0 && (
            <p data-home-quiet="" className="flex flex-wrap items-center gap-3">
              {spaces.hasNextPage ? "No matches in the spaces loaded so far" : `No space named "${query.trim()}"`}
              <button type="button" className={buttonQuiet} onClick={() => setQuery("")}>
                Clear
              </button>
            </p>
          )}
        </div>

        {rows.length > 0 && (
          <ul aria-label={`Spaces in ${org}`} data-home-rows="">
            {rows.map((sp) => (
              <li key={sp.slug}>
                <Link to={spacePath(org, sp.slug)} data-home-row="">
                  <span aria-hidden data-home-tile="">
                    <TtIcon name="spaces" />
                  </span>
                  {/* The name ellipsizes; the status under it wraps, so a
                      long name never pushes the badges off a phone. */}
                  <span className="min-w-0">
                    <span data-home-name="" title={sp.name}>{sp.name}</span>
                    {(sp.member || sp.protected) && (
                      <span data-home-status="">
                        {sp.member && <span data-home-badge="">Joined</span>}
                        {sp.protected && (
                          <span data-home-badge="outline">
                            <TtIcon name="lock" size={16} />
                            Needs room code
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                  <span aria-hidden data-home-open="" className="tt-btn tt-btn-quiet">
                    <TtIcon name={sp.protected ? "lock" : "door"} size={16} />
                    Open
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}

        {spaces.hasNextPage && (
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={buttonQuiet}
              disabled={spaces.isFetchingNextPage}
              onClick={() => void spaces.fetchNextPage()}
            >
              {spaces.isFetchingNextPage ? "Loading more…" : "Show more spaces"}
            </button>
            {/* Said out loud, because appending rows below the fold is silent
                to somebody who cannot see the list grow. */}
            <span role="status" data-home-quiet="">
              Showing {loaded.length} so far
            </span>
          </div>
        )}
      </main>
    </div>
  );
}
