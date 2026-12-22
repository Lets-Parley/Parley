import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { api, isLiveRoom, type Me, type OrgMembership, type Person, type SessionSummary, type SpaceView } from "../lib/api";
import { safeDisplayName } from "../lib/displayName";
import type { ConnectionStatus } from "../lib/socket";
import { useDocumentTitle, useMediaQuery } from "../lib/ui";
import { TOUCH_HIT } from "../lib/breakpoints";
import { Avatar } from "./Avatar";
import { TtThemeToggle } from "./TtThemeToggle";
import { ConnectionBanner } from "./ConnectionBanner";
import { MemberCard } from "./MemberCard";
import { adminPath, catalogPath, orgPath, pluginsPath, spacePath, spaceSettingsPath } from "../lib/paths";
import { Logo } from "./Brand";
import { BackCrumb } from "./BackCrumb";
import { OrgSwitcher } from "./OrgSwitcher";
import { TtIcon } from "./TtIcon";
import { KindImage } from "./KindChip";
import { KIND_ICON, KindOptions } from "../lib/kindIcon";

// Re-exported so pages that only want the mark can import it from Brand
// without pulling this shell and its dependencies into their chunk.
export { Logo };


const SIDEBAR_SESSIONS = 8;


const RELEASES = "https://github.com/lets-parley/parley/releases";

/**
 * What this build calls itself. Asked once — a version cannot change without a
 * page load — and deliberately silent on failure: an old server without the
 * endpoint, or a blip, should cost the room nothing.
 */
export function BuildStamp() {
  const { data } = useQuery({
    queryKey: ["version"],
    queryFn: () => api<{ version: string }>("GET", "/version"),
    staleTime: Infinity,
    retry: false,
  });
  if (!data?.version) return null;
  // An unstamped build has no tag to link to, so it gets the releases index.
  // Tags are `v`-prefixed; /version reports the bare number, so re-add it.
  const href =
    data.version === "dev" ? RELEASES : `${RELEASES}/tag/v${data.version.replace(/^v/, "")}`;
  return (
    <a
      href={href}
      target="_blank"
      aria-label={`Parley ${data.version} release notes`}
      rel="noreferrer"
      data-build=""
    >
      Parley {data.version}
    </a>
  );
}

// The wire calls these live/reconnecting/stale/removed/kicked. A room does not.
const STATUS_WORD: Record<ConnectionStatus, string> = {
  live: "Live",
  reconnecting: "Reconnecting",
  stale: "Offline",
  removed: "No access",
  kicked: "Removed",
};

export function ConnectionDot({ status, ended = false }: { status: ConnectionStatus; ended?: boolean }) {
  // An ended room still holds its socket, but "Live" would promise a meeting.
  // A lost connection outranks "Ended": the room cannot update either way.
  const isEnded = ended && status === "live";
  return (
    <span aria-live="polite" data-conn={isEnded ? "ended" : status}>
      <span data-conn-word="">{isEnded ? "Ended" : STATUS_WORD[status]}</span>
    </span>
  );
}

/**
 * The seat tell a roster row wears when it was seated by a signed link. A link
 * carries any display name its holder picks, a member's included (see roster
 * in internal/session/registry.go), so the row has to say where the seat came
 * from rather than trust the name. Table.tsx has always said this on the seat;
 * the header has to as well now it renders the room's roster rather than the
 * space's, which a guest could never appear in. Same wording as the seat's, so
 * the two places do not describe the same person differently.
 */
const GUEST_TELL = "\u00b7 guest";

/**
 * The menu behind your chip: your profile, and for an org's administrators the
 * way to the pages that live above any one space. Plain disclosure, not a
 * roving-focus menu widget: Tab walks the items, Escape closes and returns to
 * the chip. No sign-out lives here — in open mode that revokes an identity
 * irreversibly, and the profile dialog is where each mode says what it means.
 */
export function AccountMenu({
  me,
  orgSlug,
  current = false,
  compact = false,
}: {
  me: Me;
  orgSlug: string;
  /** On /profile: the menu's link says so. */
  current?: boolean;
  /** Avatar only, for the Tabletop rail: no room there for the name. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const orgs = useQuery({
    queryKey: ["my-orgs"],
    queryFn: () => api<OrgMembership[]>("GET", "/api/orgs"),
    staleTime: 60_000,
    retry: false,
  });
  const isAdmin =
    Array.isArray(orgs.data) && orgs.data.some((o) => o.slug === orgSlug && o.role === "admin");

  useEffect(() => {
    if (!open) return;
    // Into the panel, so a keyboard user lands on "Your profile".
    root.current?.querySelector<HTMLElement>('[role="region"] :is(a, button)')?.focus();
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  return (
    <span
      ref={root}
      className="relative shrink-0"
      onBlur={(e) => {
        if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          chip.current?.focus();
        }
      }}
    >
      <button
        ref={chip}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        /* One name, said once, by the sr-only span below: the Avatar stays
           decorative and the visible name span is not read again. */
        className={`${TOUCH_HIT} tt-btn-ghost flex shrink-0 items-center gap-2 rounded-full py-1 pl-1 lg:pr-3`}
      >
        <Avatar name={me.name} hue={me.avatarHue} icon={me.avatarIcon} size="sm" px={compact ? 38 : undefined} decorative />
        {/* Visible only where there is room for it beside the title: from lg up. */}
        {/* Named by content, not aria-label: axe reads the initials as visible
            text, and a label that omits them fails label-in-name. */}
        <span className="sr-only">{`${safeDisplayName(me.name)} — account menu`}</span>
        {!compact && (
          <span aria-hidden className="hidden max-w-24 truncate text-[13px] font-bold lg:inline lg:max-w-48">
            {safeDisplayName(me.name)}
          </span>
        )}
      </button>
      {open && (
        <div
          role="region"
          aria-label="Account"
          className={`tt-menu absolute z-40 w-48 ${
            compact ? "bottom-0 left-full ml-2" : "right-0 top-full mt-2"
          }`}
        >
          <Link to="/profile" className="tt-menu-item" aria-current={current ? "page" : undefined} onClick={() => setOpen(false)}>
            Your profile
          </Link>
          {isAdmin && (
            <>
              <p className="tt-menu-head">
                Org admin
              </p>
              <Link to={adminPath(orgSlug)} className="tt-menu-item" onClick={() => setOpen(false)}>
                Spaces and members
              </Link>
              <Link to={pluginsPath(orgSlug)} className="tt-menu-item" onClick={() => setOpen(false)}>
                Plugins
              </Link>
              <Link to={catalogPath} className="tt-menu-item" onClick={() => setOpen(false)}>
                Catalog
              </Link>
            </>
          )}
        </div>
      )}
    </span>
  );
}

type Props = {
  orgSlug: string;
  spaceSlug: string;
  spaceName: string;
  title?: string;
  me: Me | null;
  /** Omitted where there is no socket to report on — the dot must not claim
      "live" on a page that never opened one. */
  status?: ConnectionStatus;
  /** The room has ended; the dot says so instead of "live". */
  ended?: boolean;
  onRetry?: () => void;
  members?: Person[];
  presence?: string[];
  sessions?: SessionSummary[];
  kindOptions?: SpaceView["kindOptions"];
  activeSessionId?: string;
  /**
   * A room rather than a space page: the table takes the width, so the space
   * nav starts closed at every width behind its toggle, and its people are the
   * room's.
   */
  room?: boolean;
  /**
   * Whether the viewer owns this space. Only the link to the settings route
   * rides on it — the route gates itself, and so does the server.
   */
  canManage?: boolean;
  /**
   * Whether the viewer holds a guest link rather than an account. Its
   * capability is one room, so the shell drops every way out of that room: the
   * space breadcrumb, the space nav, and the profile dialog it may not write.
   */
  guest?: boolean;
  actions?: ReactNode;
  /** Plugin UI for the space nav. Never shown to a link guest. */
  navExtra?: ReactNode;
  /** Replaces the rooms and people lists in the space nav (the settings index). */
  navContent?: ReactNode;
  /** No space nav and no drawer toggle (a page with nothing to index). */
  noNav?: boolean;
  /** False when the page draws its own h1, so the last crumb is plain text. */
  crumbHeading?: boolean;
  /**
   * Set where a kudos wall is listening — the space page. The member card of
   * anyone but you and a link guest then carries a Thank that hands the wall
   * that person's id.
   */
  onThank?: (userId: string) => void;
  /** Receives the header's actions element, for a room toolbar to render into. */
  actionsSlot?: (el: HTMLElement | null) => void;
  /** Replaces the guest banner's default words: the room says when the link runs out and how to leave. */
  guestNote?: ReactNode;
  /** The Tabletop nav's "New room" button; hidden when absent. */
  onNewRoom?: () => void;
  children: ReactNode;
};

/** The Tabletop phone breakpoint, matching tabletop.css. */
const TT_WIDE_QUERY = "(min-width: 761px)";
/** From here a room has width to spare beside the table for its people. */
const ROOM_NAV_QUERY = "(min-width: 1800px)";


export function AppShell({
  orgSlug,
  spaceSlug,
  spaceName,
  title,
  me,
  status,
  ended,
  onRetry,
  members,
  presence,
  sessions,
  kindOptions,
  activeSessionId,
  room = false,
  canManage = false,
  guest = false,
  actions,
  navExtra,
  navContent,
  noNav = false,
  crumbHeading = true,
  onThank,
  guestNote,
  actionsSlot,
  onNewRoom,
  children,
}: Props) {
  const wide = useMediaQuery(TT_WIDE_QUERY);
  const roomNavWide = useMediaQuery(ROOM_NAV_QUERY);
  const [sideOpen, setSideOpen] = useState(false);
  const [who, setWho] = useState<string | null>(null);
  // No presence feed means presence is unknown, which is not the same as
  // everyone being here: falling back to the whole roster lit a green dot
  // beside people who were nowhere near the space.
  const online = new Set(presence ?? []);
  useDocumentTitle([title, spaceName, "Parley"].filter(Boolean).join(" - "));
  const whoMember = who ? members?.find((m) => m.userId === who) : undefined;
  const { pathname, search } = useLocation();
  const navTrigger = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  const myOrgs = useQuery({
    queryKey: ["my-orgs"],
    queryFn: () => api<OrgMembership[]>("GET", "/api/orgs"),
    staleTime: 60_000,
    retry: false,
    enabled: !guest,
  });
  const orgList = Array.isArray(myOrgs.data) ? myOrgs.data : null;
  const orgAdmin = !!orgList?.some((o) => o.slug === orgSlug && o.role === "admin");
  // The phone drawer takes focus when it opens and gives it back to its
  // trigger when it closes; closed, it is inert. Only a real open or close
  // moves focus: narrowing the window closes it without touching focus.
  const drawerOpen = !wide && sideOpen;
  // The phone drawer starts where the header ends; a long title wraps it taller.
  useEffect(() => {
    const h = header.current, d = drawer.current;
    if (!h || !d || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => d.style.setProperty("--tt-drawer-top", `${h.getBoundingClientRect().bottom}px`));
    ro.observe(h);
    return () => ro.disconnect();
  }, []);
  const wasOpen = useRef(sideOpen);
  const wasWide = useRef(wide);
  // Runs before the width effect below, so a narrowing that closes the
  // drawer is never mistaken for the user opening or closing it.
  useEffect(() => {
    if (wasOpen.current === sideOpen) return;
    wasOpen.current = sideOpen;
    if (wide) return;
    if (sideOpen) drawer.current?.querySelector<HTMLElement>("a[href], button:not(:disabled)")?.focus();
    else navTrigger.current?.focus();
  }, [sideOpen, wide]);
  useEffect(() => {
    if (wasWide.current && !wide) {
      wasOpen.current = false;
      setSideOpen(false);
    }
    wasWide.current = wide;
  }, [wide]);

  // A space page always shows the nav on desktop (there is no toggle
  // there); a room keeps it behind the toggle at every width.
  // On a room the toggle flips the nav from whatever its width defaults to.
  const navShown = !guest && !noNav && (wide ? !room || roomNavWide !== sideOpen : sideOpen);
  const here: "spaces" | "catalog" | "admin" = pathname.startsWith(catalogPath)
    ? "catalog"
    : pathname.startsWith(adminPath(orgSlug))
      ? "admin"
      : "spaces";
  // The nav lists open rooms, the live ones first under the space page's own
  // "Live now"; an ended one is reached through History, which is also where
  // you are while looking at one. The room's own `ended` outranks the cached
  // list, and the room you are sitting in is live whatever the list last heard.
  const isOver = (s: SessionSummary) => !!s.endedAt || (ended && s.id === activeSessionId);
  const endedRooms = sessions?.filter(isOver) ?? [];
  const openRooms = sessions?.filter((s) => !isOver(s)) ?? [];
  const isLive = (s: SessionSummary) => isLiveRoom(s) || s.id === activeSessionId;
  const shownRooms = [...openRooms.filter(isLive), ...openRooms.filter((s) => !isLive(s))]
    .filter((s, i) => i < SIDEBAR_SESSIONS || s.id === activeSessionId);
  const inHistory = activeSessionId
    ? !!ended || endedRooms.some((s) => s.id === activeSessionId)
    : new URLSearchParams(search).get("state") === "history";
  const roomRow = (s: SessionSummary) => (
    <Link key={s.id} to={`/session/${s.id}`} data-nav-row="" aria-current={s.id === activeSessionId ? "page" : undefined}>
      <KindImage kind={s.kind}><TtIcon name={KIND_ICON[s.kind] ?? "catalog"} /></KindImage>
      <span>{s.title}</span>
      {isLive(s) && (
        <>
          <span data-live-dot="" aria-hidden />
          <span className="sr-only">, live</span>
        </>
      )}
    </Link>
  );
  const places: { id: typeof here; to: string; label: string }[] = [
    { id: "spaces", to: orgPath(orgSlug), label: "Spaces" },
    ...(orgAdmin ? [
      { id: "catalog" as const, to: catalogPath, label: "Catalog" },
      { id: "admin" as const, to: adminPath(orgSlug), label: "Admin" },
    ] : []),
  ];
  const shell = (
    <div
      data-world="tabletop"
      data-shell=""
      data-guest={guest ? "" : undefined}
      data-room={room ? "" : undefined}
      data-nav={navShown ? "open" : "closed"}
      onKeyDown={(e) => {
        // Only from inside the drawer or the top bar: an Escape bubbling up
        // from a dialog portal belongs to the dialog.
        const t = e.target as Node;
        if (e.key !== "Escape" || !drawerOpen) return;
        if (!drawer.current?.contains(t) && !header.current?.contains(t)) return;
        e.stopPropagation();
        setSideOpen(false);
      }}
    >
      <a href="#main" data-skip="" className="sr-only focus:not-sr-only">
        Skip to the table
      </a>
      {!guest && (
        <nav aria-label="Main" data-rail="" inert={drawerOpen}>
          <Link to="/" aria-label="Parley home" data-logo="">
            <Logo size={36} />
          </Link>
          {places.map((p) => (
            <Link key={p.id} to={p.to} aria-current={here === p.id ? "page" : undefined}>
              <span data-ic="">
                <TtIcon name={p.id} />
              </span>
              {p.label}
            </Link>
          ))}
          {me && (
            <span data-rail-me="">
              <AccountMenu compact me={me} orgSlug={orgSlug} />
            </span>
          )}
        </nav>
      )}
      <header ref={header} data-top="">
        {!guest && !noNav && (
          <button
            ref={navTrigger}
            type="button"
            data-nav-toggle=""
            data-tip="Rooms and people"
            onClick={() => setSideOpen((v) => !v)}
            aria-label="Rooms and people"
            aria-expanded={navShown}
            aria-controls="space-nav"
          >
            <TtIcon name="panel" />
          </button>
        )}
        <BackCrumb
          guest={guest}
          heading={crumbHeading}
          lead={orgList && <OrgSwitcher orgs={orgList} current={orgSlug} />}
          items={[
            title ? { label: spaceName, to: spacePath(orgSlug, spaceSlug) } : { label: spaceName },
            ...(title ? [{ label: title }] : []),
            // A link guest's envelope names no space: no empty crumb for it.
          ].filter((c) => c.label)}
        />
        {status && <ConnectionDot status={status} ended={ended} />}
        <span className="flex-1" />
        <span ref={actionsSlot} data-room-actions="" className="flex items-center gap-2 empty:hidden">{actions}</span>
        {/* A room puts the theme in its own toolbar, before the room menu. */}
        {!room && <TtThemeToggle />}
      </header>
      {status && (
        <div data-banner="">
          <ConnectionBanner status={status} onRetry={onRetry} />
        </div>
      )}
      {!guest && !noNav && (
        <nav
          ref={drawer}
          id="space-nav"
          aria-label="Space"
          data-space-nav=""
          inert={!navShown}
          onClick={(e) => {
            // A row on the phone drawer is a destination: get out of its way.
            if (!wide && (e.target as Element).closest("a[href], button")) setSideOpen(false);
          }}
        >
          {navContent}
          {!navContent && shownRooms.some(isLive) && <div data-nav-head="">Live now</div>}
          {!navContent && shownRooms.filter(isLive).map(roomRow)}
          {!navContent && (onNewRoom || inHistory || endedRooms.length > 0 || shownRooms.some((s) => !isLive(s))) && <div data-nav-head="">
            Rooms
            {onNewRoom && (
              <button type="button" aria-label="New room" data-tip="New room" onClick={onNewRoom}>
                <TtIcon name="plus" size={16} />
              </button>
            )}
          </div>}
          {!navContent && shownRooms.filter((s) => !isLive(s)).map(roomRow)}
          {!navContent && openRooms.length > SIDEBAR_SESSIONS && (
            <Link to={spacePath(orgSlug, spaceSlug)} data-nav-row="">
              <TtIcon name="spaces" />
              <span>All {openRooms.length} open rooms</span>
            </Link>
          )}
          {!navContent && (endedRooms.length > 0 || inHistory) && (
            <Link to={`${spacePath(orgSlug, spaceSlug)}?state=history`} data-nav-row="" aria-current={inHistory ? "page" : undefined}>
              <TtIcon name="clock" />
              <span>History</span>
              {endedRooms.length > 0 && <span data-end="">{endedRooms.length}</span>}
            </Link>
          )}
          {!navContent && members && (
            <>
              <div data-nav-head="">{room ? "In this room" : "People"} · {members.length}</div>
              {members.map((m) => (
                <div key={m.userId} data-nav-person="">
                <button type="button" data-nav-row="" onClick={() => setWho(m.userId)}>
                  <span data-presence={online.has(m.userId) || m.at ? "on" : "unknown"}>
                    <Avatar name={m.name} hue={m.avatarHue} icon={m.avatarIcon} size="sm" decorative />
                  </span>
                  <span data-nav-who="">
                    <span data-nav-line="">
                      <span data-nav-name="" title={safeDisplayName(m.name)}>
                        {safeDisplayName(m.name)}
                      </span>
                      {m.guest && <span data-nav-guest="">{GUEST_TELL}</span>}
                      {(online.has(m.userId) || m.at) && <span className="sr-only">, online</span>}
                    </span>
                    {(() => {
                      const where = m.at
                        ? `in ${sessions?.find((x) => x.id === m.at?.sessionId)?.title ?? "a room"}`
                        : me?.id === m.userId ? "you" : "";
                      return (where || m.role === "owner") && (
                        <span data-nav-tells="">
                          {where && (
                            <span data-nav-where="">{where}</span>
                          )}
                          {m.role === "owner" && <span data-nav-owner="">Owner</span>}
                        </span>
                      );
                    })()}
                  </span>
                </button>
                </div>
              ))}
            </>
          )}
          {navExtra}
          <div data-nav-foot="">
            {canManage && !navContent && (
              <Link to={spaceSettingsPath(orgSlug, spaceSlug)} data-nav-row="">
                <TtIcon name="sliders" />
                <span>Space settings</span>
              </Link>
            )}
            <BuildStamp />
          </div>
        </nav>
      )}
      <main id="main" data-main="" inert={drawerOpen}>
        {guest && (
          <p data-guest-banner="">
            {guestNote ?? (
              <>
                <strong>Guest link</strong>
                <span>·</span>
                <span>this room only</span>
              </>
            )}
          </p>
        )}
        {children}
      </main>
      {!guest && (
        <nav aria-label="Main" data-tabbar="" inert={drawerOpen}>
          {places.map((p) => (
            <Link key={p.id} to={p.to} aria-current={here === p.id ? "page" : undefined}>
              <TtIcon name={p.id} />
              {p.label}
            </Link>
          ))}
          {me && (
            <Link to="/profile">
              <TtIcon name="user" />
              You
            </Link>
          )}
        </nav>
      )}
      {whoMember && (
        <MemberCard
          member={whoMember}
          isYou={me?.id === whoMember.userId}
          activeSessionId={activeSessionId}
          // Not you, and not a link guest, who may neither send nor receive.
          onThank={onThank && me && !guest && whoMember.userId !== me.id && !whoMember.guest ? () => onThank(whoMember.userId) : undefined}
          onClose={() => setWho(null)}
        />
      )}
    </div>
  );
  return <KindOptions.Provider value={kindOptions}>{shell}</KindOptions.Provider>;
}


