import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { api, type Me, type OrgMembership, type Person, type SessionSummary } from "../lib/api";
import { safeDisplayName } from "../lib/displayName";
import { getKind, kindLabel } from "../lib/kinds";
import type { ConnectionStatus } from "../lib/socket";
import { useDocumentTitle, useMediaQuery } from "../lib/ui";
import { SIDEBAR_RAIL_QUERY, TOUCH_HIT } from "../lib/breakpoints";
import { Avatar } from "./Avatar";
import { ProfileDialog } from "./ProfileDialog";
import { TtThemeToggle } from "./TtThemeToggle";
import { ConnectionBanner } from "./ConnectionBanner";
import { KindChip } from "./KindChip";
import { MemberCard } from "./MemberCard";
import { Modal } from "./Modal";
import { adminPath, catalogPath, orgPath, pluginsPath, spacePath, spaceSettingsPath } from "../lib/paths";
import { Logo, ThemeToggle } from "./Brand";
import { BackCrumb } from "./BackCrumb";
import { OrgSwitcher } from "./OrgSwitcher";
import { TtIcon } from "./TtIcon";
import { KIND_ICON } from "../lib/kindIcon";

// Re-exported so pages that only want the mark and the switch can import them
// from Brand without pulling this shell and its dependencies into their chunk.
export { Logo, ThemeToggle };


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
      className="mt-auto border-t border-line pt-3 text-[12px] font-semibold text-ink-soft hover:text-ink"
    >
      Parley {data.version}
    </a>
  );
}

// The wire calls these live/reconnecting/stale/removed/kicked. A room does not.
const STATUS_WORD: Record<ConnectionStatus, string> = {
  live: "live",
  reconnecting: "reconnecting",
  stale: "offline",
  removed: "no access",
  kicked: "removed",
};

export function ConnectionDot({ status, ended = false }: { status: ConnectionStatus; ended?: boolean }) {
  // An ended room still holds its socket, but "live" would promise a meeting.
  const isEnded = ended && status === "live";
  const color = isEnded
    ? "bg-ink-faint"
    : status === "live" ? "bg-go" : status === "reconnecting" ? "bg-accent" : "bg-stop";
  return (
    <span
      aria-live="polite"
      className="flex items-center gap-1.5 text-[13px] text-ink-soft"
    >
      <span className={"h-2 w-2 rounded-full " + color} />
      {isEnded ? "ended" : STATUS_WORD[status]}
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

/** GUEST_TELL for a label, where a nested element cannot carry it. */
function rosterLabel(m: Person) {
  return m.guest ? `${safeDisplayName(m.name)} ${GUEST_TELL}` : safeDisplayName(m.name);
}

const menuItem =
  "block w-full rounded-chip px-3 py-2 text-left text-[13px] font-semibold hover:bg-felt-deep focus-visible:bg-felt-deep";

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
  onProfile,
  compact = false,
}: {
  me: Me;
  orgSlug: string;
  onProfile: () => void;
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
        className={`${TOUCH_HIT} flex shrink-0 items-center gap-2 rounded-full border border-line bg-felt-deep py-1 pl-1 hover:bg-surface-hi lg:pr-3`}
      >
        <Avatar name={me.name} hue={me.avatarHue} icon={me.avatarIcon} size="sm" decorative />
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
          className={`absolute z-40 w-48 rounded-card border border-line-strong bg-surface p-1 shadow-lg ${
            compact ? "bottom-0 left-full ml-2" : "right-0 top-full mt-2"
          }`}
        >
          <button
            className={menuItem}
            onClick={() => {
              // The button unmounts with the panel; the dialog hands focus
              // back to whoever held it when it opened, so that is the chip.
              chip.current?.focus();
              setOpen(false);
              onProfile();
            }}
          >
            Your profile
          </button>
          {isAdmin && (
            <>
              <p className="mt-1 border-t border-line px-3 pb-1 pt-2 text-[12px] font-semibold text-ink-faint">
                Org admin
              </p>
              <Link to={adminPath(orgSlug)} className={menuItem} onClick={() => setOpen(false)}>
                Spaces and members
              </Link>
              <Link to={pluginsPath(orgSlug)} className={menuItem} onClick={() => setOpen(false)}>
                Plugins
              </Link>
              <Link to={catalogPath} className={menuItem} onClick={() => setOpen(false)}>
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
  activeSessionId?: string;
  /* Sidebar starts closed in a session — the table wants the width. */
  sidebarDefault?: boolean;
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
  /** Tabletop only: replaces the rooms and people lists in the space nav (the settings index). */
  navContent?: ReactNode;
  /** Tabletop only: no space nav and no drawer toggle (a page with nothing to index). */
  noNav?: boolean;
  /** Tabletop only: false when the page draws its own h1, so the last crumb is plain text. */
  crumbHeading?: boolean;
  /**
   * Set where a kudos wall is listening — the space page. Each member row
   * other than yours and a link guest's then carries a Thank that hands the
   * wall that person's id.
   */
  onThank?: (userId: string) => void;
  /**
   * Set by the page that already holds every session — the space page. There
   * the "all sessions" entry would link to the page it is on and do nothing,
   * so it becomes a button and the page reveals the rest itself.
   */
  onShowAllSessions?: () => void;
  hideSessionList?: boolean;
  /**
   * Render the Tabletop frame: rail, breadcrumb with org switcher, phone tab
   * bar and drawer. Pages opt in as they migrate; the rest keep the header.
   */
  tabletop?: boolean;
  /** The Tabletop nav's "New room" button; hidden when absent. */
  onNewRoom?: () => void;
  children: ReactNode;
};

/** The Tabletop phone breakpoint, matching tabletop.css. */
const TT_WIDE_QUERY = "(min-width: 761px)";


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
  activeSessionId,
  sidebarDefault = true,
  canManage = false,
  guest = false,
  actions,
  navExtra,
  navContent,
  noNav = false,
  crumbHeading = true,
  onThank,
  onShowAllSessions,
  hideSessionList = false,
  tabletop = false,
  onNewRoom,
  children,
}: Props) {
  // Below md there is no room for a rail, so the same nav arrives as a sheet.
  // ponytail: one open flag for both presentations — resizing across the
  // breakpoint while it is open swaps rail for sheet, which is a shrug.
  const wide = useMediaQuery(tabletop ? TT_WIDE_QUERY : SIDEBAR_RAIL_QUERY);
  const [sideOpen, setSideOpen] = useState(() => !tabletop && sidebarDefault && wide);
  const [who, setWho] = useState<string | null>(null);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  // No presence feed means presence is unknown, which is not the same as
  // everyone being here: falling back to the whole roster lit a green dot
  // beside people who were nowhere near the space.
  const online = new Set(presence ?? []);
  // The chip is the only "you"; the stack is everyone else.
  const others = (members ?? []).filter((m) => m.userId !== me?.id);
  const stack = others.slice(0, 5);
  const overflow = others.length - stack.length;
  useDocumentTitle([title, spaceName, "Parley"].filter(Boolean).join(" - "));
  const whoMember = who ? members?.find((m) => m.userId === who) : undefined;
  const { pathname } = useLocation();
  const navTrigger = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  const myOrgs = useQuery({
    queryKey: ["my-orgs"],
    queryFn: () => api<OrgMembership[]>("GET", "/api/orgs"),
    staleTime: 60_000,
    retry: false,
    enabled: tabletop && !guest,
  });
  const orgList = Array.isArray(myOrgs.data) ? myOrgs.data : null;
  const orgAdmin = !!orgList?.some((o) => o.slug === orgSlug && o.role === "admin");
  // The phone drawer takes focus when it opens and gives it back to its
  // trigger when it closes; closed, it is inert. Only a real open or close
  // moves focus: narrowing the window closes it without touching focus.
  const drawerOpen = tabletop && !wide && sideOpen;
  const wasOpen = useRef(sideOpen);
  const wasWide = useRef(wide);
  // Runs before the width effect below, so a narrowing that closes the
  // drawer is never mistaken for the user opening or closing it.
  useEffect(() => {
    if (!tabletop || wasOpen.current === sideOpen) return;
    wasOpen.current = sideOpen;
    if (wide) return;
    if (sideOpen) drawer.current?.querySelector<HTMLElement>("a[href], button:not(:disabled)")?.focus();
    else navTrigger.current?.focus();
  }, [sideOpen, tabletop, wide]);
  useEffect(() => {
    if (!tabletop) return;
    if (wasWide.current && !wide) {
      wasOpen.current = false;
      setSideOpen(false);
    }
    wasWide.current = wide;
  }, [tabletop, wide]);

  /* One nav, two presentations: a rail where there is width for it, and the
     same content as a sheet where there is not. The hamburger must never
     report an expansion that cannot appear. */
  const navBody = (
    <>
          {sessions && !hideSessionList && (
            <section>
              <h2 className="mb-2.5 text-[12px] font-semibold text-ink-faint">
                Sessions
              </h2>
              <ul className="flex flex-col gap-0.5">
                {sessions.slice(0, SIDEBAR_SESSIONS).map((s) => (
                  <li key={s.id}>
                    <Link
                      to={`/session/${s.id}`}
                      /* Spelled out so the kind reaches the accessible name
                         separated from the title, rather than run together
                         with it as concatenated text would be. */
                      aria-label={`${kindLabel(s.kind, s.kindDisplay)} · ${s.title}${s.endedAt ? " · ended" : ""}`}
                      className={
                        "flex items-center gap-2 rounded-chip px-2.5 py-1.5 hover:bg-felt-deep " +
                        (s.id === activeSessionId ? "bg-felt-deep" : "")
                      }
                    >
                      {/* A fixed slot, centered: the card and the seat ring
                          differ in width, and the titles should still start
                          in one column. */}
                      <span
                        className={
                          getKind(s.kind) ? "flex w-6 shrink-0 justify-center" : "flex min-w-0 max-w-[6.5rem] shrink-0"
                        }
                      >
                        <KindChip kind={s.kind} display={s.kindDisplay} label={false} />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{s.title}</span>
                      {s.endedAt && (
                        <span className="shrink-0 text-[12px] font-semibold text-ink-faint">ended</span>
                      )}
                    </Link>
                  </li>
                ))}
                {sessions.length === 0 && (
                  <li className="px-2.5 py-1.5 text-[13px] text-ink-faint">No sessions yet.</li>
                )}
                {sessions.length > SIDEBAR_SESSIONS && (
                  /* Silent truncation reads as "that is all there is", and a
                     facilitator hunting yesterday's round concludes it is gone. */
                  <li>
                    {onShowAllSessions ? (
                      <button
                        type="button"
                        onClick={() => {
                          // The sheet covers the list this is about to reveal.
                          if (!wide) setSideOpen(false);
                          onShowAllSessions();
                        }}
                        className="block w-full rounded-chip px-2.5 py-1.5 text-left text-[13px] font-semibold text-accent hover:bg-felt-deep"
                      >
                        Show all {sessions.length} sessions
                      </button>
                    ) : (
                      <Link
                        to={spacePath(orgSlug, spaceSlug)}
                        className="block rounded-chip px-2.5 py-1.5 text-[13px] font-semibold text-accent hover:bg-felt-deep"
                      >
                        All {sessions.length} sessions
                      </Link>
                    )}
                  </li>
                )}
              </ul>
            </section>
          )}

          {members && (
            <section>
              <h2 className="mb-2.5 text-[12px] font-semibold text-ink-faint">
                Members · {members.length}
              </h2>
              <ul className="flex flex-col gap-0.5">
                {members.map((m) => (
                  /* Two controls side by side, never one inside the other: a
                     button may not hold a button. */
                  <li key={m.userId} className="group flex items-center gap-1">
                    <button
                      onClick={() => setWho(m.userId)}
                      className="-mx-1 flex min-h-9 min-w-0 flex-1 items-center gap-2.5 rounded-chip px-1 py-0.5 text-left hover:bg-felt-deep"
                    >
                    <span className="relative">
                      <Avatar
                        name={m.name}
                        hue={m.avatarHue}
                        icon={m.avatarIcon}
                        size="sm"
                        dim={!online.has(m.userId)}
                        decorative
                      />
                      <span
                        className={
                          "absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full ring-2 ring-surface " +
                          (online.has(m.userId) ? "bg-go" : "bg-ink-faint")
                        }
                      />
                    </span>
                    {/* Two lines: the name keeps the whole width, and the
                        tells (you, owner, where they are) sit beneath it
                        instead of squeezing it to "Carrie …". */}
                    <span className="flex min-w-0 flex-1 flex-col leading-tight">
                      <span className="flex min-w-0 items-baseline gap-1">
                        <span className="truncate text-[14px] font-semibold text-ink">
                          {safeDisplayName(m.name)}
                        </span>
                        {m.guest && (
                          <span className="shrink-0 text-[13px] font-normal text-ink-faint">
                            {GUEST_TELL}
                          </span>
                        )}
                      </span>
                      {(me?.id === m.userId || m.role === "owner" || m.at) && (
                        <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-soft">
                          {me?.id === m.userId && <span className="shrink-0">you</span>}
                          {/* Roles ride on the space payload only; a session
                              roster carries none. Only owners are marked:
                              "Member" is what being listed here already means. */}
                          {m.role === "owner" && <span className="shrink-0 font-semibold text-ink">Owner</span>}
                          {m.at && (
                            <span className="truncate text-go">
                              {m.at.sessionId === activeSessionId
                                ? "here"
                                : `in ${sessions?.find((x) => x.id === m.at?.sessionId)?.title ?? "session"}`}
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                    <span className="sr-only">
                      {online.has(m.userId) ? "online" : "offline"}
                    </span>
                    </button>
                    {/* The same people the wall's picker offers: not you, and
                        not a link guest, who may neither send nor receive. On
                        a pointer it waits for the row to be hovered or
                        focused; on touch, where there is no hover, it is
                        simply there. */}
                    {onThank && me && !guest && m.userId !== me.id && !m.guest && (
                      <button
                        type="button"
                        aria-label={`Thank ${safeDisplayName(m.name)}`}
                        onClick={() => {
                          // The sheet covers the page; the form it opens has
                          // to be seen.
                          if (!wide) setSideOpen(false);
                          onThank(m.userId);
                        }}
                        className={`${TOUCH_HIT} inline-flex shrink-0 items-center justify-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100 [@media(hover:none)]:opacity-100`}
                      >
                        <span className="rounded-full border border-line-strong px-2.5 py-0.5 text-[11px] font-bold text-ink-soft hover:bg-felt-deep">
                          Thank
                        </span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
      {canManage && (
        <section className="border-t border-line pt-3">
          <Link
            to={spaceSettingsPath(orgSlug, spaceSlug)}
            className={`${TOUCH_HIT} flex items-center gap-2 rounded-chip px-2.5 py-1.5 text-[13px] font-semibold text-ink-soft hover:bg-felt-deep`}
          >
            <span aria-hidden>⚙</span>
            Settings
          </Link>
        </section>
      )}

      {!guest && navExtra}

      <BuildStamp />
    </>
  );

  if (tabletop) {
    // Desktop always shows the nav (there is no toggle there); sideOpen is
    // the phone drawer only.
    const navShown = !guest && !noNav && (wide || sideOpen);
    const here: "spaces" | "catalog" | "admin" = pathname.startsWith(catalogPath)
      ? "catalog"
      : pathname.startsWith(adminPath(orgSlug))
        ? "admin"
        : "spaces";
    const places: { id: typeof here; to: string; label: string }[] = [
      { id: "spaces", to: orgPath(orgSlug), label: "Spaces" },
      { id: "catalog", to: catalogPath, label: "Catalog" },
      ...(orgAdmin ? [{ id: "admin" as const, to: adminPath(orgSlug), label: "Admin" }] : []),
    ];
    return (
      <div
        data-world="tabletop"
        data-shell=""
        data-guest={guest ? "" : undefined}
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
              <TtIcon name="mark" size={20} />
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
                <AccountMenu compact me={me} orgSlug={orgSlug} onProfile={() => setProfileOpen(true)} />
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
              aria-expanded={sideOpen}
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
            ]}
          />
          <span className="flex-1" />
          {status && <ConnectionDot status={status} ended={ended} />}
          <span data-room-actions="" className="flex items-center gap-2 empty:hidden">{actions}</span>
          <TtThemeToggle />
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
            {!navContent && <div data-nav-head="">
              Rooms
              {onNewRoom && (
                <button type="button" aria-label="New room" data-tip="New room" onClick={onNewRoom}>
                  <TtIcon name="plus" size={16} />
                </button>
              )}
            </div>}
            {!navContent && sessions?.slice(0, SIDEBAR_SESSIONS).map((s) => (
              <Link
                key={s.id}
                to={`/session/${s.id}`}
                data-nav-row=""
                data-ended={s.endedAt ? "" : undefined}
                aria-current={s.id === activeSessionId ? "page" : undefined}
              >
                <TtIcon name={KIND_ICON[s.kind] ?? "catalog"} />
                <span>{s.title}</span>
                {!s.endedAt && (
                  <>
                    <span data-live-dot="" aria-hidden />
                    <span className="sr-only">, live</span>
                  </>
                )}
              </Link>
            ))}
            {!navContent && sessions?.some((s) => s.endedAt) && (
              <Link to={`${spacePath(orgSlug, spaceSlug)}?state=history`} data-nav-row="">
                <TtIcon name="clock" />
                <span>History</span>
                <span data-end="">{sessions.filter((s) => s.endedAt).length}</span>
              </Link>
            )}
            {!navContent && members && (
              <>
                <div data-nav-head="">People · {members.length}</div>
                {members.map((m) => (
                  <div key={m.userId} data-nav-person="">
                  <button type="button" data-nav-row="" onClick={() => setWho(m.userId)}>
                    <span data-presence={online.has(m.userId) ? "on" : "away"}>
                      <Avatar name={m.name} hue={m.avatarHue} icon={m.avatarIcon} size="sm" decorative />
                    </span>
                    <span data-nav-who="">
                      <span data-nav-line="">
                        <span data-nav-name="" title={safeDisplayName(m.name)}>
                          {safeDisplayName(m.name)}
                        </span>
                        {m.guest && <span data-nav-guest="">{GUEST_TELL}</span>}
                        <span className="sr-only">{online.has(m.userId) ? ", online" : ", offline"}</span>
                      </span>
                      {(() => {
                        const where = m.at
                          ? `in ${sessions?.find((x) => x.id === m.at?.sessionId)?.title ?? "a room"}`
                          : me?.id === m.userId ? "you" : online.has(m.userId) ? "" : "away";
                        return (where || m.role === "owner") && (
                          <span data-nav-tells="">
                            {where && (
                              <span data-nav-where="" aria-hidden={where === "away" || undefined}>
                                {where}
                              </span>
                            )}
                            {m.role === "owner" && <span data-nav-owner="">Owner</span>}
                          </span>
                        );
                      })()}
                    </span>
                  </button>
                  {/* Not you, and not a link guest, who may neither send nor receive. */}
                  {onThank && me && !guest && m.userId !== me.id && !m.guest && (
                    <button
                      type="button"
                      data-nav-thank=""
                      className={TOUCH_HIT}
                      aria-label={`Thank ${safeDisplayName(m.name)}`}
                      onClick={() => {
                        // The drawer covers the page; the form it opens has to be seen.
                        if (!wide) setSideOpen(false);
                        onThank(m.userId);
                      }}
                    >
                      Thank
                    </button>
                  )}
                  </div>
                ))}
              </>
            )}
            {navExtra}
            {canManage && !navContent && (
              <div data-nav-foot="">
                <Link to={spaceSettingsPath(orgSlug, spaceSlug)} data-nav-row="">
                  <TtIcon name="sliders" />
                  <span>Space settings</span>
                </Link>
              </div>
            )}
          </nav>
        )}
        <main id="main" data-main="" inert={drawerOpen}>
          {guest && (
            <p role="status" data-guest-banner="">
              <strong>Guest link</strong>
              <span>·</span>
              <span>this room only</span>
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
              <button type="button" onClick={() => setProfileOpen(true)}>
                <TtIcon name="user" />
                You
              </button>
            )}
          </nav>
        )}
        {me && profileOpen && <ProfileDialog me={me} onClose={() => setProfileOpen(false)} />}
        {whoMember && (
          <MemberCard
            member={whoMember}
            isYou={me?.id === whoMember.userId}
            activeSessionId={activeSessionId}
            onClose={() => setWho(null)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      {/* First focusable thing on the page. Without it a keyboard voter walks
          the whole header and sidebar before reaching their hand, every round,
          against a 90-second turn. */}
      <a
        href="#main"
        className="sr-only rounded-full bg-accent px-4 py-2 text-[13px] font-bold text-accent-ink focus:not-sr-only focus:absolute focus:left-3 focus:top-[max(0.75rem,var(--safe-top))] focus:z-50"
      >
        Skip to the table
      </a>
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b border-line bg-surface pt-[var(--safe-top)] pl-[max(0.75rem,var(--safe-left))] pr-[max(0.75rem,var(--safe-right))] sm:gap-4 sm:pl-[max(1.25rem,var(--safe-left))] sm:pr-[max(1.25rem,var(--safe-right))] md:flex-nowrap">
        {!guest && (
        <button
          onClick={() => setSideOpen((v) => !v)}
          aria-expanded={sideOpen}
          aria-label={sideOpen ? "Hide sidebar" : "Show sidebar"}
          /* Where the rail is pinned open the icon alone was a mystery; a word
             beside it says what it does, but only from xl: below that the
             facilitator's header cannot afford the word, and the session
             title was squeezed to nothing. A narrower screen keeps the icon. */
          className={`${TOUCH_HIT} flex shrink-0 items-center justify-center gap-2 rounded-chip border border-line hover:bg-felt-deep ${wide ? "xl:px-3" : ""}`}
        >
          <span aria-hidden className="flex flex-col gap-[3px]">
            <span className="block h-0.5 w-3.5 rounded-full bg-ink-soft" />
            <span className="block h-0.5 w-3.5 rounded-full bg-ink-soft" />
            <span className="block h-0.5 w-3.5 rounded-full bg-ink-soft" />
          </span>
          {wide && (
            <span className="hidden text-[13px] font-semibold text-ink-soft xl:inline">
              {sideOpen ? "Hide sidebar" : "Show sidebar"}
            </span>
          )}
        </button>
        )}

        {/* The room is the loudest thing in the header, because on a shared
            screen the header's job is to say which round the room is in — not
            whose software it is. The wordmark keeps the way home as a mark. */}
        <Link to="/" aria-label="Parley home" className="flex shrink-0 items-center">
          <Logo size={44} />
        </Link>

        <span className="hidden h-5 w-px bg-line sm:block" />

        <span className="flex min-w-0 flex-col justify-center leading-tight max-md:flex-1">
          <h1 title={title ?? spaceName} className="line-clamp-2 wrap-anywhere text-[17px] font-bold tracking-tight sm:line-clamp-1 sm:text-[19px]">
            {title ?? spaceName}
          </h1>
          {title && !guest && (
            <Link
              to={spacePath(orgSlug, spaceSlug)}
              className="block min-h-6 truncate text-[12px] font-semibold leading-6 text-ink-soft hover:text-ink"
            >
              {spaceName}
            </Link>
          )}
        </span>

        <span className="flex-1 max-md:hidden" />

        {status && (
          <span className="hidden sm:block">
            <ConnectionDot status={status} ended={ended} />
          </span>
        )}
        {/* The dot is hidden below sm; an ended room still says so there. */}
        {ended && <span className="text-[12px] font-semibold text-ink-faint sm:hidden">ended</span>}

        {/* Only you in the room is not a roster, and the chip beside it says so. */}
        {stack.length > 0 && (
          <span role="group" aria-label="In this room" className="hidden items-center gap-1 lg:flex">
            {stack.map((m) => (
              <button
                key={m.userId}
                title={rosterLabel(m)}
                aria-label={rosterLabel(m)}
                onClick={() => setWho(m.userId)}
                className="rounded-full ring-2 ring-surface"
              >
                <Avatar
                  name={m.name}
                  hue={m.avatarHue}
                  icon={m.avatarIcon}
                  size="sm"
                  dim={!online.has(m.userId)}
                  decorative
                />
              </button>
            ))}
            {overflow > 0 && (
              /* A count that raises "who else?" has to be able to answer it. */
              <button
                onClick={() => setRosterOpen(true)}
                aria-label={`Show all ${members?.length ?? 0} members`}
                className={`${TOUCH_HIT} flex items-center justify-center rounded-full bg-felt-deep text-[11px] font-bold text-ink-soft ring-2 ring-surface hover:bg-surface-hi`}
              >
                +{overflow}
              </button>
            )}
          </span>
        )}

        {/* The room's own controls, then your profile and the theme, as one
            group in the order the desktop row reads them. Below md, when a
            room passes controls, the whole group takes a second row: on one
            row a facilitator's header (sounds, guest links, profile, theme)
            ran ~70px past a 360px phone and squeezed the room's name to
            nothing at 200% zoom. Moving the controls down with an order
            utility instead left Tab visiting the second row before the end
            of the first (WCAG 2.4.3), so nothing here is reordered: the
            visual order is the source order at every width. At md and up the
            group is display:contents, so the desktop header is exactly the
            one row it always was. */}
        <span className="flex min-w-0 flex-wrap items-center justify-end gap-3 sm:gap-4 max-md:has-[>[data-room-actions]:not(:empty)]:basis-full max-md:has-[>[data-room-actions]:not(:empty)]:pb-2 md:contents">
          <span data-room-actions="" className="flex flex-wrap items-center justify-end gap-2 empty:hidden md:contents">
            {actions}
          </span>

          {me && !guest && (
            <AccountMenu me={me} orgSlug={orgSlug} onProfile={() => setProfileOpen(true)} />
          )}

          <ThemeToggle />
        </span>
      </header>

      {status && <ConnectionBanner status={status} onRetry={onRetry} />}

      <div className="flex flex-1 items-stretch">
        {sideOpen && wide && !guest && (
          <nav
            aria-label="Space"
            className="flex w-[310px] shrink-0 flex-col gap-6 border-r border-line bg-surface p-4"
          >
            {navBody}
          </nav>
        )}

        <main id="main" className="relative min-w-0 flex-1 pl-[max(0px,var(--safe-left))] pr-[max(0px,var(--safe-right))]">{children}</main>
      </div>

      {sideOpen && !wide && !guest && (
        <Modal title={spaceName} onClose={() => setSideOpen(false)} width="20rem">
          <nav aria-label="Space" className="mt-4 flex flex-col gap-6">
            {navBody}
          </nav>
        </Modal>
      )}

      {rosterOpen && (
        <Modal title="Members" onClose={() => setRosterOpen(false)} width="20rem">
          <ul className="mt-4 flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
            {(members ?? []).map((m) => (
              <li key={m.userId} className="flex items-center gap-2.5">
                <Avatar
                  name={m.name}
                  hue={m.avatarHue}
                  icon={m.avatarIcon}
                  size="sm"
                  dim={!online.has(m.userId)}
                  decorative
                />
                <span className="truncate text-[13px] font-semibold">{safeDisplayName(m.name)}</span>
                {m.guest && (
                  <span className="shrink-0 text-[13px] font-normal text-ink-faint">
                    {GUEST_TELL}
                  </span>
                )}
                <span className="ml-auto shrink-0 text-[12px] font-semibold text-ink-faint">
                  {online.has(m.userId) ? "online" : "offline"}
                </span>
              </li>
            ))}
          </ul>
        </Modal>
      )}

      {me && profileOpen && <ProfileDialog me={me} onClose={() => setProfileOpen(false)} />}

      {/* Looked up rather than asserted: a roster refresh can drop the member
          whose card is open, and a stale id must close the card, not crash. */}
      {whoMember && (
        <MemberCard
          member={whoMember}
          isYou={me?.id === whoMember.userId}
          activeSessionId={activeSessionId}
          onClose={() => setWho(null)}
        />
      )}
    </div>
  );
}


