import { useDocumentTitle } from "../lib/ui";
import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api, ApiError, errorText, type OrgMembership, type OrgSpace, type OrgSpacePage } from "../lib/api";
import { adminPath, catalogPath, orgPath, orgSpacesApi, spacePath } from "../lib/paths";
import { AccountMenu } from "../components/AppShell";
import { KIND_ICON } from "../lib/kindIcon";
import { Avatar } from "../components/Avatar";
import { progressText } from "../lib/derive";
import { TtThemeToggle } from "../components/TtThemeToggle";
import { NameGate, useMe } from "../components/NameGate";
import { buttonLead, buttonQuiet, inputClass } from "../components/Modal";
import { OrgSwitcher } from "../components/OrgSwitcher";
import { TtIcon } from "../components/TtIcon";
import { DeadEnd } from "../components/DeadEnd";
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

type Tab = "yours" | "browse";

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
  // Spaces with a room open lead; the rest keep the server's order.
  const joined = loaded
    .filter((sp) => sp.member)
    .sort((a, b) => Number((b.liveSessions?.length ?? 0) > 0) - Number((a.liveSessions?.length ?? 0) > 0));
  // Your spaces leads when there are any; until then Browse is all there is.
  const [picked, setPicked] = useState<Tab | null>(null);
  const tab: Tab = picked ?? (joined.length > 0 ? "yours" : "browse");
  const tabId = useId();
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

  const browseCount = spaces.hasNextPage ? `${loaded.length}+` : String(loaded.length);
  const tabs: { id: Tab; label: string; count: string }[] = [
    { id: "yours", label: "Your spaces", count: String(joined.length) },
    { id: "browse", label: "Browse", count: browseCount },
  ];
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next: Tab = e.key === "Home" ? "yours" : e.key === "End" ? "browse" : tab === "yours" ? "browse" : "yours";
    setPicked(next);
    document.getElementById(`${tabId}-${next}`)?.focus();
  };
  const shown = tab === "yours" ? joined : rows;
  // Space order, then each space's own newest-first order: the list carries
  // no start time to sort rooms across spaces by.
  const live = joined.flatMap((sp) => (sp.liveSessions ?? []).map((s) => ({ s, sp })));

  return (
    <div data-world="tabletop" data-home="">
      <nav aria-label="Main" data-rail="" data-home-rail="">
        <Link to="/" aria-label="Parley home" data-logo="">
          <TtIcon name="mark" size={20} />
        </Link>
        <Link to={orgPath(org)} aria-current="page">
          <span data-ic="">
            <TtIcon name="spaces" />
          </span>
          Spaces
        </Link>
        <Link to={catalogPath}>
          <span data-ic="">
            <TtIcon name="catalog" />
          </span>
          Catalog
        </Link>
        {isAdmin && (
          <Link to={adminPath(org)}>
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
            <AccountMenu me={me} orgSlug={org} />
          </span>
        )}
        <TtThemeToggle />
      </header>

      <main id="main" data-home-main="">
        <div data-home-head="">
          {/* The crumb shows the org; the heading still names it for a screen reader. */}
          <h1 aria-label={`Spaces in ${orgName}`}>Spaces</h1>
          {loaded.length > 0 && (
            <Link to="/" className={buttonLead + " inline-flex items-center gap-1.5"}>
              <TtIcon name="plus" size={16} />
              Start a space
            </Link>
          )}
        </div>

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
          <section aria-labelledby={`${tabId}-empty`} data-home-empty="">
            <div data-felt="slim" data-home-empty-felt="">
              <span aria-hidden data-home-chairs="">
                <span />
                <span />
                <span />
                <span />
              </span>
              <h2 id={`${tabId}-empty`}>No spaces yet</h2>
            </div>
            <div data-home-empty-cards="">
              <div data-home-card="">
                <h3>Start your own</h3>
                <p data-home-quiet="">Name it, then share the invite link with your team.</p>
                <Link to="/" className={buttonLead + " inline-flex items-center gap-1.5"}>
                  <TtIcon name="plus" size={16} />
                  Start a space
                </Link>
              </div>
              <div data-home-card="">
                <h3>Have a link?</h3>
                <p data-home-quiet="">
                  Nothing is listed here yet. If a teammate sent you a space link, open it and
                  it brings you straight to their table.
                </p>
              </div>
            </div>
          </section>
        )}

        {loaded.length > 0 && (
          <>
            <div role="tablist" aria-label="Spaces" className="tt-tabs" onKeyDown={onTabKey}>
              {tabs.map((t) => (
                <button
                  key={t.id}
                  id={`${tabId}-${t.id}`}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  aria-controls={`${tabId}-panel`}
                  tabIndex={tab === t.id ? 0 : -1}
                  onClick={() => setPicked(t.id)}
                >
                  {t.label} <span className="tt-tab-count">{t.count}</span>
                </button>
              ))}
            </div>
            <section id={`${tabId}-panel`} role="tabpanel" aria-labelledby={`${tabId}-${tab}`} data-home-panel="">
              {tab === "browse" && (
                <>
                  <p data-home-lede="">
                    A space listed here is one the org can find. Finding it is not the same
                    as getting in: a space with a passcode still asks for it, whoever you
                    are.
                  </p>
                  {filterable && (
                    <input
                      type="search"
                      aria-label={spaces.hasNextPage ? "Filter loaded spaces" : "Filter spaces by name"}
                      placeholder={spaces.hasNextPage ? "Filter loaded spaces" : "Filter by name"}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      className={inputClass + " max-w-[320px]"}
                    />
                  )}
                  <div aria-live="polite">
                    {rows.length === 0 && (
                      <p data-home-quiet="" className="flex flex-wrap items-center gap-3">
                        {spaces.hasNextPage ? "No matches in the spaces loaded so far" : `No space named "${query.trim()}"`}
                        <button type="button" className={buttonQuiet} onClick={() => setQuery("")}>
                          Clear
                        </button>
                      </p>
                    )}
                  </div>
                </>
              )}
              <div data-home-cols="">
                {tab === "yours" && live.length > 0 && (
                  <div data-home-col="">
                    <h2 data-home-section="">Live now</h2>
                    <ul aria-label="Live now" data-home-rows="">
                      {live.map(({ s: room, sp }) => (
                        <li key={room.id}>
                          <LiveRow room={room} sp={sp} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div data-home-col="">
                  {tab === "yours" && live.length > 0 && <h2 data-home-section="">Joined spaces</h2>}
                  {tab === "yours" && joined.length === 0 && (
                    <p data-home-quiet="">You have not joined a space in {orgName} yet. Browse finds one.</p>
                  )}
                  {shown.length > 0 && (
                    <ul aria-label={`Spaces in ${org}`} data-home-rows="">
                      {shown.map((sp) => (
                        <li key={sp.slug}>
                          <SpaceRow org={org} sp={sp} inYours={tab === "yours"} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {tab === "browse" && spaces.hasNextPage && (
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
            </section>
          </>
        )}
      </main>
    </div>
  );
}

type Room = NonNullable<OrgSpace["liveSessions"]>[number];

/** "Sprint 34 planning live", "A and B live", "3 rooms live", the last room, or nothing. */
function spaceNow(sp: OrgSpace): string {
  const rooms = sp.liveSessions ?? [];
  if (rooms.length === 1) return `${rooms[0].title} live`;
  if (rooms.length === 2) return `${rooms[0].title} and ${rooms[1].title} live`;
  if (rooms.length > 2) return `${rooms.length} rooms live`;
  if (!sp.lastSession) return "";
  const day = new Date(sp.lastSession.endedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `Last room: ${sp.lastSession.title} · ${day}`;
}

const PHASES: Record<string, string> = { open: "Voting", revealed: "Revealed", gathering: "Gathering", round: "Taking turns" };

/** The room's phase as a word, for a room with nothing to count yet. */
function phaseWord(status: string): string {
  return PHASES[status] ?? (status ? status[0].toUpperCase() + status.slice(1) : "Live");
}

function tileFor(kind: string | undefined) {
  return kind ? (KIND_ICON[kind] ?? "catalog") : undefined;
}

/** One open room the caller can walk into. The whole row is the way in. */
function LiveRow({ room, sp }: { room: Room; sp: OrgSpace }) {
  const progress = progressText(room.progress);
  const space = sp.name;
  const preview = sp.memberPreview ?? [];
  return (
    <Link to={`/session/${room.id}`} data-home-row="" data-home-live="">
      <span className="sr-only">Join </span>
      <span aria-hidden data-home-tile={room.kind === "poker" ? "ink" : ""}>
        <TtIcon name={tileFor(room.kind)!} />
      </span>
      <span className="min-w-0" data-home-body="">
        <span data-home-live-title="">
          <span data-home-name="" title={room.title}>{room.title}</span>
          <span data-home-sub="" title={space}>{space}</span>
        </span>
        <span data-home-meta="">
          <span aria-hidden data-home-dot="" />
          <span>{progress || phaseWord(room.status)}</span>
          {room.here > 0 && <span>· {room.here} here</span>}
        </span>
      </span>
      {/* The space's people: who this room is for. */}
      <span aria-hidden data-home-stack="">
        {preview.map((p) => (
          <Avatar key={p.userId} name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="sm" decorative />
        ))}
      </span>
      <span aria-hidden data-home-join="" className="tt-btn tt-btn-quiet">
        Join
        <TtIcon name="arrow-r" size={16} />
      </span>
    </Link>
  );
}

/** A space: a member row carries its people and its rooms; a listed one only its door. */
function SpaceRow({ org, sp, inYours }: { org: string; sp: OrgSpace; inYours: boolean }) {
  const kind = tileFor(sp.liveSessions?.[0]?.kind);
  const preview = sp.memberPreview ?? [];
  const more = (sp.memberCount ?? 0) - preview.length;
  const now = sp.member ? spaceNow(sp) : sp.protected ? "Asks for the room code" : "Open to the org";
  return (
    <Link to={spacePath(org, sp.slug)} data-home-row="">
      <span aria-hidden data-home-tile={kind ? (sp.liveSessions![0].kind === "poker" ? "ink" : "") : sp.protected ? "locked" : ""}>
        <TtIcon name={kind ?? (sp.protected ? "lock" : "spaces")} />
      </span>
      {/* The name ellipsizes; the status under it wraps, so a long name
          never pushes the badges off a phone. */}
      <span className="min-w-0" data-home-body="">
        <span data-home-name="" title={sp.name}>{sp.name}</span>
        {(sp.member || sp.protected) && (
          <span data-home-status="">
            {sp.member && sp.role === "owner" && <span data-home-badge="">Owner</span>}
            {/* Every row under Your spaces is joined; Browse is where it tells. */}
            {sp.member && sp.role !== "owner" && !inYours && <span data-home-badge="">Joined</span>}
            {sp.protected && (
              <span data-home-badge="outline">
                <TtIcon name="lock" size={16} />
                Needs room code
              </span>
            )}
            {sp.memberCount !== undefined && (
              <span data-home-count-line="">
                {sp.memberCount} {sp.memberCount === 1 ? "member" : "members"}
              </span>
            )}
          </span>
        )}
      </span>
      {/* A listed row's door state is already its badge; only a member's rooms are news. */}
      <span aria-hidden={!sp.member || undefined} data-home-now={(sp.liveSessions?.length ?? 0) > 0 ? "live" : ""}>
        {(sp.liveSessions?.length ?? 0) > 0 && <span aria-hidden data-home-dot="" />}
        {now}
      </span>
      <span aria-hidden data-home-stack="">
        {preview.map((p) => (
          <Avatar key={p.userId} name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="sm" decorative />
        ))}
        {more > 0 && <span data-home-more="">+{more}</span>}
      </span>
      <span aria-hidden data-home-open="" className="tt-btn tt-btn-quiet">
        <TtIcon name={sp.protected ? "lock" : "door"} size={16} />
        Open
      </span>
    </Link>
  );
}
