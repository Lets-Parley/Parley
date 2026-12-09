import { progressText } from "../lib/derive";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  errorText,
  type Deck,
  type Person,
  type SessionSummary,
  type SpaceView,
} from "../lib/api";
import { useAuthMode, useMe, NameGate } from "../components/NameGate";
import { isFullAccount } from "../lib/links";
import { openSessionLapsed } from "../lib/sessionMemory";
import { AppShell, Logo } from "../components/AppShell";
import { PluginChrome } from "../components/PluginChrome";
import { KindChip } from "../components/KindChip";
import { Avatar } from "../components/Avatar";
import { safeDisplayName } from "../lib/displayName";
import { Kudos, type ThankRequest } from "../components/Kudos";
import { StandupTrend } from "../components/StandupTrend";
import { EmptyTable } from "../components/EmptyTable";
import {
  Modal,
  buttonDanger,
  buttonGo,
  buttonPrimary,
  buttonQuiet,
  inputClass,
  labelClass,
  labelText,
} from "../components/Modal";
import { useCopy, useToast } from "../lib/ui";
import { TOUCH_HIT } from "../lib/breakpoints";
import { decksApi, spaceApi, spacePath } from "../lib/paths";
import { scrubSpaceAfterRemint } from "../lib/spaceCache";
import { inviteLink, parkInviteHandle, pendingInviteKey } from "../lib/invite";
import {
  KINDS,
  defaultConfig,
  fieldOptions,
  instantShown,
  stepperShown,
  isChosen,
  kindLabel,
  getKind,
  type KindChoice,
} from "../lib/kinds";
import { DeadEnd } from "../components/DeadEnd";
import { ActionMenu } from "../components/ActionMenu";
import { TtIcon } from "../components/TtIcon";
import { Pending } from "../components/Pending";

/**
 * The credential an invite arrived with: a passcode read out of the URL
 * fragment, or a handle that waited out a sign-in round trip. Exactly one of
 * them is ever set, and the join door takes either.
 */
type Invite = { passcode?: string; handle?: string };

/**
 * The passcode an invite link carried, taken from the URL fragment.
 *
 * A fragment, not a query string: the fragment is never sent to the server and
 * never appears in a Referer header, so a one-click invite does not scatter the
 * passcode through access logs and proxy history the way `?c=` would. It is
 * read once and wiped from the address bar immediately, so it does not survive
 * into a bookmark or a screenshot either.
 */
function takeInviteCode(org: string, slug: string): Invite {
  const match = /(?:^|&)c=([^&]+)/.exec(window.location.hash.replace(/^#/, ""));
  if (!match) {
    // Nothing in the fragment. There may still be a handle parked from before
    // a sign-in round trip, which is the only other place an invite lives.
    return takeParkedInvite(org, slug);
  }
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  return { passcode: decodeURIComponent(match[1]) };
}

/**
 * Where an invite handle waits out a sign-in round trip.
 *
 * Under an identity provider, taking a seat is a full-page navigation to the
 * provider and back. The fragment does not survive it — `next` is built from
 * the path and query alone, deliberately, because putting the passcode in a
 * query string is the exposure the fragment exists to avoid. Without somewhere
 * to park something the invite is simply lost, and worse than lost: the
 * fragment has already been wiped, so the link the visitor clicked no longer
 * carries the code either and they are stranded at the passcode gate with
 * nothing to type.
 *
 * What waits here is never the passcode. The code is traded first, at the mint
 * door, for an opaque handle the server issues only to a caller who already
 * presented the right code: a capability on this one space that expires in
 * five minutes and is spent by the first join that uses it. So the door code —
 * the one every member of the space shares and reads off the space page —
 * never goes into storage at all, and what does is worth nothing a moment
 * later.
 *
 * sessionStorage, not localStorage, and stamped: an abandoned invite should die
 * with the tab rather than seat someone next week, and the stamp narrows it
 * further to roughly one sign-in trip. Same shape as the pending space name on
 * the landing page, for the same reason.
 */
// A sign-in round trip takes seconds. Five minutes is already generous, and it
// is the server's own limit on the handle too — expiring it here first only
// saves a call that would be refused anyway.
const pendingInviteMaxAgeMs = 5 * 60 * 1000;

/** Reads the parked handle and drops it: one attempt, so a refused invite
 *  lands on the gate rather than being retried on every mount. */
function takeParkedInvite(org: string, slug: string): Invite {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(pendingInviteKey);
    sessionStorage.removeItem(pendingInviteKey);
  } catch {
    // Storage can be unavailable — a locked-down browser, or a test runner
    // started with webstorage off. An invite that cannot be parked still
    // works; it just asks for the passcode.
    return {};
  }
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const {
      handle,
      at,
      org: forOrg,
      slug: forSlug,
    } = parsed as { handle?: unknown; at?: unknown; org?: unknown; slug?: unknown };
    if (typeof handle !== "string" || typeof at !== "number") return {};
    // A handle belongs to one space. Landing on a different one must not spend
    // it there — the server refuses it, and the real invite is gone. Both
    // halves of the address, because a slug is only unique inside an org: two
    // orgs can each have a "platform-team", and matching on the slug alone
    // would burn a live invite against the wrong one.
    if (forOrg !== org || forSlug !== slug) return {};
    if (!Number.isFinite(at) || Date.now() - at > pendingInviteMaxAgeMs) return {};
    return { handle };
  } catch {
    return {};
  }
}

/** Trades the invite passcode for a handle and parks that instead. The mint
 *  door checks the code exactly as the join door does, so a wrong one gets
 *  nothing to park — and a right one is left in memory only, where the page
 *  already had it. */
async function parkInvite(org: string, slug: string, code: string): Promise<void> {
  if (!code) return;
  try {
    const { handle } = await api<{ handle: string }>("POST", `${spaceApi(org, slug)}/invite`, { passcode: code });
    parkInviteHandle(org, slug, handle);
  } catch {
    // See takeParkedInvite: parking is a convenience, never a requirement. A
    // visitor whose handle could not be minted or stored is asked for the
    // passcode on the way back, which is where they started.
  }
}

/** The server's own page size for a space's sessions (internal/store/sessions.go). */
const SESSION_CAP = 50;

/** Whole calendar days from an instant to today, on the viewer's own clock. */
function daysAgo(iso: string): number {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.max(0, Math.round((start(new Date()) - start(new Date(iso))) / 86_400_000));
}

// English, like every other word on the page. `auto` is what says "today" and
// "yesterday" rather than "0 days ago" and "1 day ago".
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "today", "yesterday", "6 days ago", "3 weeks ago": the page's one way of
 *  saying how long ago something was. */
function ago(iso: string): string {
  const days = daysAgo(iso);
  if (days < 14) return relative.format(-days, "day");
  if (days < 60) return relative.format(-Math.round(days / 7), "week");
  return relative.format(-Math.round(days / 30), "month");
}

// British English only for the serial comma: "Dana, Bojan and Jalynn", which
// is how the page has always joined a list of names.
const names = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

/** The day a session was made: the time if that was today, the date otherwise. */
function sessionDate(iso: string): string {
  const d = new Date(iso);
  if (daysAgo(iso) === 0) {
    return `Today · ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  }
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}


/**
 * Who is in a live room, as a sentence. Only `present` is named, and it holds
 * members only, so anyone else `here` counts — a link guest, or a sixth
 * member — is "N more" and never a name. With nobody named the card's count
 * already says it all.
 */
function whoIsIn(s: SessionSummary): string {
  const named = s.present.map((p) => safeDisplayName(p.name));
  if (named.length === 0) return "";
  const more = s.here - named.length;
  const all = more > 0 ? [...named, `${more} more`] : named;
  return `${names.format(all)} ${all.length === 1 ? "is" : "are"} in`;
}

/** The viewer's own memory of one space's Logbook. Storage can refuse, and
 *  closed is where the Logbook starts anyway. */
function logbookRemembered(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function SpacePage() {
  const { org = "", slug = "" } = useParams();
  const qc = useQueryClient();
  const me = useMe();
  const authMode = useAuthMode();
  const say = useToast();
  const [needName, setNeedName] = useState(false);
  const [creating, setCreating] = useState(false);
  // The kind a first-run button asked for; the header button leaves it unset.
  const [startKind, setStartKind] = useState<string>();
  // Run again from History names the room it repeats.
  const [startTitle, setStartTitle] = useState<string>();
  const [params] = useSearchParams();
  const showHistory = params.get("state") === "history";
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setKind] = useState("");
  // Per space: a logbook opened in one space says nothing about another's.
  // Held by key, not as one flag, because moving between spaces keeps this
  // component mounted.
  const logbookKey = `parley:logbook-open:${org}/${slug}`;
  const [logbookToggled, setLogbookToggled] = useState<Record<string, boolean>>({});
  const logbookOpen = logbookToggled[logbookKey] ?? logbookRemembered(logbookKey);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchHintId = useId();
  const searchHint = "Press / to focus search";
  // Held across the name prompt so a joiner presents the invite exactly once.
  const [pending, setPending] = useState<Invite>({});
  // Read on the first render, before anything can navigate: an invite link
  // carries its passcode in the fragment, and this is the only chance to see
  // it. Empty for a link pasted without one, which is the ordinary case.
  const [invited] = useState<Invite>(() => takeInviteCode(org, slug));
  /** The room whose manage dialog is open, if any. */
  const [managing, setManaging] = useState<SessionSummary | null>(null);
  // A Thank pressed on a sidebar row, handed to the kudos wall. A new object
  // per press, so thanking the same person twice opens the form twice.
  const [thank, setThank] = useState<ThankRequest | null>(null);
  // One attempt only. A refused passcode must land on the gate with the error
  // showing, not retry itself forever against a code that will never work.
  const [autoJoined, setAutoJoined] = useState(false);

  const space = useQuery({
    queryKey: ["space", org, slug],
    queryFn: () => api<SpaceView>("GET", spaceApi(org, slug)),
    retry: false,
    // Presence ages out after ~100s (2 × the socket pong deadline), so a page
    // read once shows a headcount that is quietly wrong within two minutes.
    refetchInterval: 30_000,
  });

  // Opening a space you already belong to is what the landing list means by
  // "recently active" — join only fires for someone who is not a member yet.
  // The read above is a GET and must stay read-only, so the stamp goes out as
  // its own POST. A failed stamp is a slightly stale sort order, nothing to
  // interrupt anyone about.
  const isMember = space.data?.members !== undefined;
  const inviteURL = isMember && space.data
    ? inviteLink(org, space.data.slug, space.data.passcode ?? "")
    : null;
  const [copied, setCopied] = useState<{ url: string; lifetime: AbortSignal } | null>(null);
  const copiedInvite = copied !== null && copied.url === inviteURL && !copied.lifetime.aborted;
  // A completion from before passcode rotation cannot confirm the new invite.
  const inviteLifetime = useRef<AbortSignal | null>(null);
  const inviteTimer = useRef<number | undefined>(undefined);
  const copyingInvite = useRef(false);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    inviteLifetime.current = lifetime.signal;
    return () => {
      lifetime.abort();
      window.clearTimeout(inviteTimer.current);
    };
  }, [inviteURL]);

  async function copyInvite() {
    const lifetime = inviteLifetime.current;
    if (!inviteURL || !lifetime || copyingInvite.current) return;
    copyingInvite.current = true;
    try {
      await navigator.clipboard.writeText(inviteURL);
      if (!lifetime.aborted) {
        say("Invite link copied — it seats them in one click");
        setCopied({ url: inviteURL, lifetime });
        window.clearTimeout(inviteTimer.current);
        inviteTimer.current = window.setTimeout(() => setCopied(null), 1500);
      }
    } catch {
      if (!lifetime.aborted) say("Could not copy — copy it by hand.");
    } finally {
      copyingInvite.current = false;
    }
  }
  // Cookie Max-Age (and mid-view 401) look like a first visit on the wire —
  // stranger space JSON, no members. Key on remembered open-mode seat, not on
  // a cached roster, so cold reload still gets "Your seat expired". When
  // members *were* cached, the same flag overlays so half-typed fields stay.
  const sessionLapsed =
    !me.isLoading && me.data === null && openSessionLapsed().lapsed;
  useEffect(() => {
    if (!isMember) return;
    api("POST", `${spaceApi(org, slug)}/seen`).catch(() => {});
  }, [org, slug, isMember]);

  // "/" jumps to search, the way it does on most list pages — but only when
  // the viewer is not already typing somewhere, and never out from under an
  // open dialog.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      const typing =
        t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
      if (typing || document.querySelector("dialog[open]")) return;
      const field = searchRef.current;
      if (!field) return;
      e.preventDefault();
      field.focus();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // The one join path, whether the passcode was typed at the gate or carried
  // in by an invite link. Identity comes first: a visitor with no name is sent
  // through the gate, and the code is held so they only present it once.
  async function attemptJoin(invite: Invite = {}) {
    // Still loading is not the same as "has no identity": asking a member to
    // pick a name again because their session hadn't arrived yet is worse than
    // a moment's wait.
    if (me.isLoading) return;
    // A link guest is bound to one other room, not to this space — treated as
    // "no identity here" the same as a signed-out visitor, so joining goes
    // through the name gate rather than silently reusing that identity.
    if (!isFullAccount(me.data)) {
      setPending(invite);
      // Open mode's gate is a modal: this component stays mounted and the
      // state above survives, so nothing is written anywhere and no handle is
      // minted. Only the provider gate leaves the page, and only that case
      // needs something that survives the trip.
      if (authMode.data?.mode === "oidc") {
        await parkInvite(org, slug, invite.passcode ?? "");
      }
      setNeedName(true);
      return;
    }
    doJoin(invite);
  }

  // An invite link seats you without a second step. It runs at most once — a
  // refused code leaves the gate up with the error on it rather than looping.
  useEffect(() => {
    if ((!invited.passcode && !invited.handle) || autoJoined || isMember || me.isLoading) return;
    setAutoJoined(true);
    // attemptJoin closes over this render's state; the guards above are what
    // keep it to a single run, not the dependency list.
    attemptJoin(invited);
  }, [invited, autoJoined, isMember, me.isLoading]);

  async function doJoin(invite: Invite = {}) {
    try {
      // A handle if one survived the round trip, the typed passcode otherwise.
      // Never both: the join door spends whichever it is handed.
      const credential = invite.handle ? { handle: invite.handle } : invite.passcode ? { passcode: invite.passcode } : {};
      await api("POST", `${spaceApi(org, slug)}/join`, credential);
      setError("");
      qc.invalidateQueries({ queryKey: ["space", org, slug] });
      say("You're seated — pull up a chair");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not join.");
    }
  }

  if (space.isLoading) {
    return <Pending>Finding the table…</Pending>;
  }
  // Only the *first* read failing means there is no table. With a poll
  // running, a background refetch failure sets isError while the cached space
  // is still perfectly good — showing the dead end there would replace a
  // working page with an error on one flaky response.
  if (!space.data) {
    return (
      <DeadEnd title="No table here, or it isn't open to you." why="Check the link with your team." />
    );
  }

  const sp = space.data;

  // Members-only spaces don't leak their contents — the gate says so plainly
  // and points at the one way in.
  if (!isMember) {
    return (
      <>
        <Gate
          name={sp.name}
          org={org}
          slug={sp.slug}
          locked={sp.protected}
          authMode={authMode.data?.mode}
          error={error}
          onJoin={(passcode) => attemptJoin(passcode ? { passcode } : {})}
        />
        {sessionLapsed ? (
          <NameGate beforePublish={() => scrubSpaceAfterRemint(qc, org, slug)} />
        ) : (
          needName && (
            <NameGate
              onDone={() => {
                setNeedName(false);
                doJoin(pending);
              }}
            />
          )
        )}
      </>
    );
  }

  const all = sp.sessions ?? [];
  const kindTabs = [{ id: "", label: "All" }];
  for (const { kind: id, kindDisplay } of all)
    if (!kindTabs.some((t) => t.id === id)) kindTabs.push({ id, label: kindLabel(id, kindDisplay) });
  const hasFilters = all.length >= 5 || all.some((s) => s.endedAt !== null);
  const kind = hasFilters && kindTabs.some((t) => t.id === picked) ? picked : "";
  // A kind's name only tells rows apart when the list mixes kinds.
  const mixedKinds = !kind && all.some((o) => o.kind !== all[0].kind);
  const q = hasFilters ? query.trim().toLowerCase() : "";
  const filtered = all
    // Kinds compare by exact wire id — a namespaced id like "acme.retro" has
    // no label to lowercase, and "pokerful" is not "poker".
    // Newest first, as the server returns it; the groups below already put
    // live rooms first and ended ones last.
    .filter((s) => (!kind || s.kind === kind) && (!q || s.title.toLowerCase().includes(q)));
  // Ended beats any count: a room that has ended is never "on the table".
  const live = filtered.filter((s) => !s.endedAt && s.here > 0);
  const open = filtered.filter((s) => !s.endedAt && s.here === 0);
  const latestStandup = all.reduce<SessionSummary | undefined>((latest, session) => (
    session.kind === "standup" && session.endedAt &&
      (!latest || Date.parse(session.endedAt) > Date.parse(latest.endedAt!))
      ? session : latest
  ), undefined);
  const inlineStandup = latestStandup && filtered.includes(latestStandup) ? latestStandup : undefined;
  const ended = filtered.filter((s) => s.endedAt && s !== inlineStandup);
  const narrowed = !!q || !!kind;
  const matchCount =
    filtered.length === 0
      ? "No sessions match"
      : filtered.length === 1
        ? "1 session matches"
        : `${filtered.length} sessions match`;
  // What a new session may be: the server omits any kind retired in place.
  // An older server sends no list at all, and offers everything as before.
  // Plugin kinds follow the built-ins, offered by the server's display name.
  const offered: KindChoice[] = [
    ...KINDS.filter((k) => sp.kinds?.includes(k.id) ?? true),
    ...(sp.kindOptions ?? [])
      .filter((o) => o.plugin && !getKind(o.kind))
      .map((o) => ({ id: o.kind, label: o.display })),
  ];
  // Hiding a control is a courtesy; the server enforces the same rule and
  // answers 403 to a member who reaches the route another way.
  const canManage = (sp.members ?? []).find((m) => m.userId === me.data?.id)?.role === "owner";

  return (
    <>
    <AppShell
      tabletop
      // The one invite, in the header: the link with the room code built in.
      actions={
        <ActionMenu label="Invite" trigger={<><TtIcon name="link" /><span>Invite</span></>} triggerClassName={buttonQuiet + " inline-flex items-center gap-1.5"}>
          {() => <InviteStrip url={inviteURL ?? ""} passcode={sp.passcode ?? ""} onCopyInvite={() => void copyInvite()} copied={copiedInvite} />}
        </ActionMenu>
      }
      orgSlug={org}
      spaceSlug={sp.slug}
      spaceName={sp.name}
      me={me.data ?? null}
      members={sp.members}
      // This page holds no socket of its own, so the only honest presence it
      // has is who the server says is sitting in a live session right now.
      presence={(sp.members ?? []).filter((m) => m.at).map((m) => m.userId)}
      sessions={all}
      canManage={canManage}
      navExtra={<PluginChrome slot="nav" orgSlug={org} />}
      onThank={(userId) => setThank({ userId })}
    >
      {/* Two columns from xl: the sessions, and beside them the space's own
          things — kudos, then standup participation. Narrower, the same
          order stacks, so the source order is the reading order at every
          width. */}
      {showHistory ? (
        <History
          name={sp.name}
          sessions={all.filter((s) => s.endedAt)}
          canStart={(k) => offered.some((o) => o.id === k)}
          onRunAgain={(s) => {
            setStartKind(s.kind);
            setStartTitle(s.title);
            setCreating(true);
          }}
        />
      ) : (
      <div data-space className="mx-auto max-w-[760px] py-9 pl-[max(1.5rem,var(--safe-left))] pr-[max(1.5rem,var(--safe-right))] sm:pl-[max(2rem,var(--safe-left))] sm:pr-[max(2rem,var(--safe-right))] xl:grid xl:max-w-[1180px] xl:grid-cols-[minmax(0,1fr)_320px] xl:items-start xl:gap-10">
        <div className="min-w-0">

        <div className="mb-5 flex items-center justify-between gap-4">
          <h2 className="text-[22px] font-bold tracking-tight">
            Sessions
          </h2>
          {offered.length > 0 && (
            <button
              className={buttonPrimary}
              onClick={() => {
                setStartKind(undefined);
                setStartTitle(undefined);
                setCreating(true);
              }}
            >
              New room
            </button>
          )}
        </div>

        {hasFilters && (
          <div className="mb-5 flex flex-wrap items-center gap-2.5">
            <label className="flex min-h-[50px] min-w-[180px] flex-1 items-center gap-2 rounded-full border border-line-strong bg-surface px-3.5 py-2 text-ink-faint focus-within:border-accent">
              <svg
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                className="shrink-0"
              >
                <circle cx="7" cy="7" r="4.6" />
                <path d="M10.4 10.4 14 14" />
              </svg>
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search sessions"
                aria-label="Search sessions"
                aria-keyshortcuts="/"
                aria-describedby={searchHintId}
                className="-my-2 w-full bg-transparent py-2 text-[13px] text-ink"
              />
              <kbd
                aria-hidden="true"
                title={searchHint}
                className="hidden shrink-0 cursor-help rounded-[6px] border border-line-strong px-1.5 font-mono text-[11px] leading-[18px] text-ink-faint sm:inline-block"
              >
                /
              </kbd>
              <span id={searchHintId} className="sr-only">{searchHint}</span>
            </label>
            <div role="group" aria-label="Filter by kind" className="flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-felt-deep p-[3px]">
              {kindTabs.map((k) => (
                <button
                  key={k.id}
                  onClick={() => setKind(k.id)}
                  aria-pressed={kind === k.id}
                  className={
                    `${TOUCH_HIT} inline-flex max-w-[11rem] shrink-0 items-center rounded-full px-4 text-xs font-bold ` +
                    (kind === k.id ? "bg-surface text-ink shadow-rest" : "text-ink-soft")
                  }
                >
                  <span className="truncate" title={k.label}>
                    {k.label}
                  </span>
                </button>
              ))}
            </div>
            {narrowed && (
              <button
                onClick={() => {
                  setQuery("");
                  setKind("");
                }}
                className={`${TOUCH_HIT} inline-flex items-center px-3 text-xs font-bold text-accent`}
              >
                Clear
              </button>
            )}
          </div>
        )}

        {/* Sighted viewers see the list change; this says how much it did. */}
        <p role="status" aria-live="polite" className="sr-only">
          {narrowed ? matchCount : ""}
        </p>

        {all.length === 0 ? (
          <EmptyTable
            heading="Nothing on the table yet"
            body={`Share the invite, then start a round. Everyone in ${sp.name} can pull up a chair.`}
            actions={
              <>
                <button
                  className={buttonQuiet}
                  onClick={() => void copyInvite()}
                >
                  {copiedInvite ? "Copied" : "Copy invite link"}
                </button>
                {offered.some((k) => k.id === "poker") && (
                  <button
                    className={buttonPrimary}
                    onClick={() => {
                      setStartKind("poker");
                      setStartTitle(undefined);
                      setCreating(true);
                    }}
                  >
                    Start a poker round
                  </button>
                )}
                {offered.some((k) => k.id === "standup") && (
                  <button
                    className={buttonQuiet}
                    onClick={() => {
                      setStartKind("standup");
                      setStartTitle(undefined);
                      setCreating(true);
                    }}
                  >
                    Start a standup
                  </button>
                )}
              </>
            }
          />
        ) : filtered.length === 0 ? (
          <p className="px-2 py-9 text-center text-sm text-ink-soft">
            Nothing matches {q ? `“${query}”` : "these filters"}
            {kind ? ` in ${kindTabs.find((t) => t.id === kind)!.label} sessions` : ""}.
          </p>
        ) : (
          <div className="flex flex-col gap-5">
            {live.length > 0 && (
              <ul aria-label="On the table now" className="flex flex-col gap-3">
                {live.map((s) => (
                  <LiveCard
                    key={s.id}
                    s={s}
                    members={sp.members ?? []}
                    showKind={mixedKinds}
                    onManage={canManage ? () => setManaging(s) : undefined}
                  />
                ))}
              </ul>
            )}

            {open.length > 0 && (
              <ul
                aria-label="Open rooms"
                className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface"
              >
                {open.map((s) => (
                  <SessionRow key={s.id} s={s} showKind={mixedKinds} onManage={canManage ? () => setManaging(s) : undefined} />
                ))}
              </ul>
            )}

            {inlineStandup && (
              <ul aria-label="Latest ended standup" className="overflow-hidden rounded-card border border-line bg-surface">
                <SessionRow s={inlineStandup} showKind={mixedKinds} onManage={canManage ? () => setManaging(inlineStandup) : undefined} />
              </ul>
            )}

            {ended.length > 0 && (
              <details
                open={logbookOpen}
                onToggle={(e) => {
                  const next = e.currentTarget.open;
                  setLogbookToggled((t) => ({ ...t, [logbookKey]: next }));
                  try {
                    localStorage.setItem(logbookKey, next ? "1" : "0");
                  } catch {
                    // Remembering is a convenience; the logbook still opens and closes.
                  }
                }}
                className="group overflow-hidden rounded-card border border-line bg-surface"
              >
                <summary className="flex min-h-11 list-none items-center gap-2 px-5 py-2.5 text-[13px] font-bold text-ink-soft hover:bg-surface-hi [&::-webkit-details-marker]:hidden">
                  <svg
                    aria-hidden="true"
                    width="12"
                    height="12"
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    className="shrink-0 transition-transform group-open:rotate-90"
                  >
                    <path d="M4.5 2.5 8 6l-3.5 3.5" />
                  </svg>
                  {`Logbook · ${ended.length} ended`}
                </summary>
                <ul aria-label="Ended sessions" className="divide-y divide-line border-t border-line">
                  {ended.map((s) => (
                    <SessionRow key={s.id} s={s} showKind={mixedKinds} onManage={canManage ? () => setManaging(s) : undefined} />
                  ))}
                </ul>
                <Link to="?state=history" data-logbook-all className="flex min-h-11 items-center border-t border-line px-5 text-[13px] font-bold">
                  {`All ${all.filter((s) => s.endedAt).length} ended rooms`}
                </Link>
              </details>
            )}
          </div>
        )}

        {/* The server sends the newest 50 and no more, so a search that finds
            nothing at the cap has not proven the session never existed. */}
        {all.length >= SESSION_CAP && (
          <p className="mt-3 px-1 text-xs text-ink-faint">{`Showing the latest ${SESSION_CAP} sessions`}</p>
        )}

        </div>

        {/* Sticky only where a viewport is tall enough to hold the column
            whole; a shorter one scrolls it with the page rather than hiding
            its foot. */}
        <div className="mt-8 flex flex-col gap-6 xl:mt-0 [@media(min-width:80rem)_and_(min-height:56rem)]:sticky [@media(min-width:80rem)_and_(min-height:56rem)]:top-6">
          {/* Ceremony-independent on purpose: the wall sits on the space
              itself, so thanking somebody never waits for a session to be
              open. */}
          <Kudos
            org={org}
            slug={sp.slug}
            members={sp.members}
            meId={me.data?.id ?? ""}
            thank={thank}
          />
          {all.some((s) => s.kind === "standup") && <StandupTrend org={org} slug={sp.slug} />}
        </div>
      </div>
      )}

      {managing && (
        <RoomManageModal
          org={org}
          slug={sp.slug}
          room={managing}
          onClose={() => setManaging(null)}
          onChanged={() => qc.invalidateQueries({ queryKey: ["space", org, slug] })}
          onError={say}
        />
      )}

      {creating && (
        <NewSessionModal
          org={org}
          slug={sp.slug}
          kinds={offered}
          initialKind={startKind}
          initialTitle={startTitle}
          onClose={() => setCreating(false)}
        />
      )}
    </AppShell>
    {sessionLapsed && (
      <NameGate beforePublish={() => scrubSpaceAfterRemint(qc, org, slug)} />
    )}
    </>
  );
}

/**
 * A room with people in it right now, lifted above the list. The Rejoin link
 * is the card's one way in and names the room it opens, so a screen reader
 * hears "Rejoin Sprint 12 grooming" rather than a row of bare "Rejoin"s.
 */
function LiveCard({
  s,
  members,
  showKind,
  onManage,
}: {
  s: SessionSummary;
  /** The roster, for each named person's face: `present` carries names only. */
  members: Person[];
  showKind: boolean;
  onManage?: () => void;
}) {
  const progress = progressText(s.progress);
  const who = whoIsIn(s);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card border border-line border-l-[3px] border-l-go bg-surface-hi py-4 pl-5 pr-4 shadow-lift">
      {/* A 14rem basis, so on a phone the buttons wrap under the title
          rather than squeezing it down to an ellipsis. */}
      <div className="min-w-0 flex-[1_1_14rem]">
        <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-ink-soft">
          On the table now
        </p>
        <p className="mt-1 truncate text-[19px] font-bold tracking-tight">{s.title}</p>
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-soft">
          <KindChip kind={s.kind} display={s.kindDisplay} label={showKind} />
          <span className="font-mono text-[12px] font-semibold">{`${s.here} here`}</span>
          {progress && <span className="tabular-nums">{progress}</span>}
          <span>{sessionDate(s.createdAt)}</span>
        </p>
        {who && (
          <p className="mt-2.5 flex items-center gap-2.5 text-[13px] text-ink-soft">
            {/* Decoration beside the sentence that names them. Each face sits
                over the one after it, so the facilitator's brass dot, first
                in line, is never covered by its neighbor. */}
            <span data-faces aria-hidden="true" className="flex shrink-0">
              {s.present.map((p, i) => {
                const m = members.find((x) => x.userId === p.id);
                return (
                  <span key={p.id} className={"relative flex" + (i > 0 ? " -ml-[7px]" : "")} style={{ zIndex: s.present.length - i }}>
                    <Avatar
                      name={p.name}
                      hue={m?.avatarHue ?? 0}
                      icon={m?.avatarIcon}
                      size="sm"
                      facilitator={p.facilitator}
                      decorative
                    />
                  </span>
                );
              })}
            </span>
            <span className="min-w-0 text-pretty">{who}</span>
          </p>
        )}
      </div>
      {/* Its own line on a phone, with Rejoin taking the width. */}
      <div className="flex shrink-0 items-center gap-2 max-sm:w-full">
        <Link
          to={`/session/${s.id}`}
          aria-label={`Rejoin ${s.title}`}
          className={`${buttonGo} ${TOUCH_HIT} inline-flex items-center justify-center whitespace-nowrap max-sm:flex-1`}
        >
          Rejoin
        </Link>
        {onManage && (
          <button onClick={onManage} aria-label={`Manage ${s.title}`} className={`${buttonQuiet} ${TOUCH_HIT} shrink-0`}>
            Manage
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * One row of the open list or the logbook. The link is named outright, kind
 * first, the way the sidebar names it, and Manage follows it as a sibling:
 * a control nested in an anchor is neither reliably clickable nor announced
 * as its own thing, and after the link is the order the eye reads them in.
 */
function SessionRow({ s, showKind, onManage }: { s: SessionSummary; showKind: boolean; onManage?: () => void }) {
  const ended = !!s.endedAt;
  const age = `active ${ago(s.lastActivityAt)}`;
  // Labeled as a count of a total, never a bare number.
  const outcome = ended ? progressText(s.progress) : "";
  const exportable = ended && s.canExport === true;
  return (
    // With Manage beside it the row must be taller than the 44px button, or
    // neighboring buttons meet across the divider.
    <li className={"flex items-center gap-2 " + (onManage || exportable ? "py-1.5 pr-3" : "")}>
      <Link
        to={`/session/${s.id}`}
        aria-label={[kindLabel(s.kind, s.kindDisplay), s.title, ended ? "ended" : age, outcome].filter(Boolean).join(" · ")}
        // On a phone the chip sits above the title, so the title keeps the
        // row's width instead of truncating beside it.
        className={
          "flex min-w-0 flex-1 items-center gap-3.5 px-5 hover:bg-surface-hi max-sm:flex-col max-sm:items-start max-sm:gap-1.5 max-sm:pr-2 " +
          (ended ? "py-2.5" : "py-3.5")
        }
      >
        {/* A fixed column, so titles line up whether the kind reads "Poker"
            or "Standup" — or shows its object alone. */}
        <span
          className={
            "flex min-w-0 shrink-0 max-sm:w-auto max-sm:max-w-full " +
            (showKind || !getKind(s.kind) ? "w-24" : "w-6 justify-center")
          }
        >
          <KindChip kind={s.kind} display={s.kindDisplay} label={showKind} />
        </span>
        {ended ? (
          <>
            <span className="min-w-0 flex-1 truncate text-[13px] text-ink-soft max-sm:w-full">
              <span className="font-semibold">{s.title}</span>
              {` · ${sessionDate(s.createdAt)}`}
            </span>
            {/* What the room came to. Settled estimates are the agreed
                outcome, so plum; a standup's answers are a count, not a
                decision, so they stay quiet ink. */}
            {outcome && s.progress && <Agreement text={outcome} part={s.progress.kind === "poker" ? s.progress.settled : s.progress.answered} of={s.progress.total} />}
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 max-sm:w-full">
              <span className="block truncate text-[15px] font-bold">{s.title}</span>
              <span className="mt-0.5 block truncate text-xs text-ink-faint">
                {sessionDate(s.createdAt)}
                {/* No room for a second column on a phone: the age joins
                    the date line instead. */}
                <span className="sm:hidden">{` · ${age}`}</span>
              </span>
            </span>
            <span className="hidden shrink-0 text-xs text-ink-faint sm:inline">
              {age}
            </span>
          </>
        )}
      </Link>
      {exportable && (
        <a
          href={`/api/sessions/${s.id}/export.csv`}
          aria-label={`Export CSV for ${s.title}`}
          className={`${TOUCH_HIT} flex shrink-0 items-center px-2 text-xs font-bold text-accent hover:underline`}
        >
          Export CSV
        </a>
      )}
      {onManage && (
        <button onClick={onManage} aria-label={`Manage ${s.title}`} className={`${buttonQuiet} ${TOUCH_HIT} shrink-0`}>
          Manage
        </button>
      )}
    </li>
  );
}

/** "7 of 9 settled" as text, with the same proportion drawn beside it. */
function Agreement({ text, part, of }: { text: string; part: number; of: number }) {
  return (
    <span data-agree className="shrink-0">
      <span className="tabular-nums">{text}</span>
      <span data-ratio aria-hidden="true">
        <i style={{ width: `${of ? Math.round((part / of) * 100) : 0}%` }} />
      </span>
    </span>
  );
}

/**
 * Every ended room, newest first, with a kind filter and a search
 * (`?state=history`). Run again opens New room on the same kind and title.
 */
function History({
  name,
  sessions,
  canStart,
  onRunAgain,
}: {
  name: string;
  sessions: SessionSummary[];
  canStart: (kind: string) => boolean;
  onRunAgain: (s: SessionSummary) => void;
}) {
  const [kind, setKind] = useState("");
  const [query, setQuery] = useState("");
  const kinds = [...new Map(sessions.map((s) => [s.kind, kindLabel(s.kind, s.kindDisplay)])).entries()];
  const q = query.trim().toLowerCase();
  const shown = sessions.filter((s) => (!kind || s.kind === kind) && (!q || s.title.toLowerCase().includes(q)));
  return (
    <div data-space data-history className="mx-auto max-w-[1180px] py-9 pl-[max(1.5rem,var(--safe-left))] pr-[max(1.5rem,var(--safe-right))]">
      <Link to="?" data-history-back className="text-[13px] font-bold">{`‹ ${name}`}</Link>
      <h1 className="mt-2 text-[26px] font-bold tracking-tight">History</h1>
      <div data-history-tools className="mt-4 flex flex-wrap items-center gap-3">
        <label className="flex flex-col gap-1">
          <span className={labelText}>Kind</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={inputClass}>
            <option value="">All kinds</option>
            {kinds.map(([id, label]) => (
              <option key={id} value={id}>{label}</option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className={labelText}>Search</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Room name" className={inputClass} />
        </label>
      </div>
      {shown.length === 0 ? (
        <p data-history-empty className="mt-6 text-sm text-ink-soft">
          {sessions.length === 0 ? "No room has ended yet." : "No ended room matches."}
        </p>
      ) : (
        <div data-history-card className="mt-5 overflow-x-auto">
          <table data-logbook-table>
            <caption className="sr-only">Ended rooms</caption>
            <thead>
              <tr><th>Room</th><th>Kind</th><th>Agreement</th><th>Ended</th><th><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {shown.map((s) => {
                const outcome = progressText(s.progress);
                return (
                  <tr key={s.id}>
                    <td><Link to={`/session/${s.id}`} className="font-semibold">{s.title}</Link></td>
                    <td><KindChip kind={s.kind} display={s.kindDisplay} label /></td>
                    <td>{outcome && s.progress ? <Agreement text={outcome} part={s.progress.kind === "poker" ? s.progress.settled : s.progress.answered} of={s.progress.total} /> : "–"}</td>
                    <td className="whitespace-nowrap">{sessionDate(s.endedAt!)}</td>
                    <td>
                      {canStart(s.kind) && (
                        <button type="button" className={buttonQuiet} onClick={() => onRunAgain(s)} aria-label={`Run ${s.title} again`}>
                          Run again
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Gate({
  name,
  org,
  slug,
  locked,
  authMode,
  error,
  onJoin,
}: {
  name: string;
  org: string;
  slug: string;
  locked: boolean;
  authMode?: "open" | "oidc";
  error: string;
  onJoin: (passcode?: string) => void;
}) {
  const [code, setCode] = useState("");
  const joinErrorId = useId();
  const codeFieldId = useId();

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-8">
      <div className="flex items-center gap-2 opacity-80">
        <Logo />
        <span className="text-base font-bold">Parley</span>
      </div>
      <div className="w-full max-w-[420px] rounded-panel border border-line bg-surface px-10 py-9 text-center shadow-rest">
        <h1 className="text-2xl font-bold tracking-tight">{name}</h1>
        <p className="mt-2 inline-block rounded-chip bg-felt-deep px-2.5 py-1 font-mono text-[11px] text-ink-faint">
          {spacePath(org, slug)}
        </p>
        <div className="my-6 h-px bg-line" />

        {locked ? (
          <>
            <p className="text-sm text-ink-soft text-pretty">
              Enter the room code from your teammate.
              {authMode === "oidc"
                ? " Your team account is required to join."
                : authMode === "open" ? " You'll pick a display name next — no account needed." : ""}
            </p>
            <label htmlFor={codeFieldId} className={labelText + " mb-1.5 mt-4 block text-left"}>
              Room code
            </label>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (code.trim()) onJoin(code.trim());
              }}
            >
              <input
                id={codeFieldId}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Room code"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? joinErrorId : undefined}
                maxLength={12}
                autoFocus
                className="min-w-0 flex-1 rounded-chip border bg-surface-hi px-3.5 py-2.5 text-center font-mono text-sm tracking-[0.16em] uppercase"
                style={{ borderColor: error ? "var(--color-stop)" : "var(--color-line-strong)" }}
              />
              <button
                type="submit"
                disabled={!code.trim()}
                className="shrink-0 rounded-chip bg-accent px-4 py-2.5 text-[13px] font-bold text-accent-ink disabled:opacity-50"
              >
                Join
              </button>
            </form>
            {error && <p id={joinErrorId} role="alert" className="mt-2 text-left text-xs font-semibold text-stop text-pretty">{error}</p>}
          </>
        ) : (
          <>
            <p className="text-sm text-ink-soft text-pretty">
              This space is open — the link is the invite.
              {authMode === "oidc"
                ? " Your team account is required to join."
                : authMode === "open" ? " You'll pick a display name next — no account needed." : ""}
            </p>
            <button className={buttonPrimary + " mt-5"} onClick={() => onJoin()}>
              Take a seat
            </button>
            {error && <p id={joinErrorId} role="alert" className="mt-3 text-sm font-bold text-stop">{error}</p>}
          </>
        )}
      </div>
    </main>
  );
}

/**
 * The invite, in one line, above the session list.
 *
 * Read-only on purpose: rotating a passcode locks out everyone still holding
 * the old one, so every control that changes the door lives on the settings page
 * instead. An open space has no code to show, so the strip says so in the same
 * one line rather than rendering a bordered panel around the word "Open".
 */
function InviteStrip({ url, passcode, onCopyInvite, copied }: { url: string; passcode: string; onCopyInvite: () => void; copied: boolean }) {
  const copyText = useCopy();
  const linkId = useId();

  return (
    <div
      data-testid="invite-strip"
      data-invite
      className="flex w-[340px] max-w-full flex-wrap items-end gap-x-3 gap-y-2 p-2"
    >
      {/* The one link, with the room code built in. */}
      <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1">
        <label htmlFor={linkId} className={labelText}>Invite link</label>
        <input id={linkId} readOnly value={url} className={inputClass + " font-mono text-[13px]"} onFocus={(e) => e.currentTarget.select()} />
      </div>
      <button
        className={buttonQuiet}
        title={
          passcode
            ? "Copies the link with the room code inside, so one click seats them"
            : "Copies the link to this space"
        }
        onClick={onCopyInvite}
      >
        {copied ? "Copied" : "Copy invite link"}
      </button>
      <p className="basis-full text-[13px] text-ink-soft">
        {passcode ? (
          <>
            {"Room code "}
            {/* Never break the code itself — it is read out loud. */}
            <span className="whitespace-nowrap font-mono text-[15px] font-semibold tracking-[0.16em] text-ink">{passcode}</span>{" "}
            <button className="font-bold underline" onClick={() => void copyText(passcode, "Room code copied")}>
              Copy room code
            </button>
          </>
        ) : (
          "Open — anyone with the link can take a seat."
        )}
      </p>
    </div>
  );
}

/**
 * Renaming and deleting one room. Owners only — closing a room is the
 * facilitator's call because it ends a meeting, while deleting discards one.
 */
function RoomManageModal({
  org,
  slug,
  room,
  onClose,
  onChanged,
  onError,
}: {
  org: string;
  slug: string;
  room: SessionSummary;
  onClose: () => void;
  onChanged: () => void;
  onError: (msg: string) => void;
}) {
  const say = useToast();
  const [title, setTitle] = useState(room.title);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const titleFieldId = useId();

  const trimmed = title.trim();

  async function rename(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("PATCH", `${spaceApi(org, slug)}/sessions/${room.id}`, { title: trimmed });
      onChanged();
      say("Session renamed");
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not rename this session.");
      setBusy(false);
    }
  }

  async function destroy() {
    setBusy(true);
    try {
      await api("DELETE", `${spaceApi(org, slug)}/sessions/${room.id}`);
      onChanged();
      say(`${room.title} is gone`);
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not delete this session.");
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <Modal title={`Manage ${room.title}`} onClose={onClose} width="26rem">
      <form onSubmit={rename} className="mt-2">
        <label htmlFor={titleFieldId} className={labelText + " mb-2 block"}>
          Session title
        </label>
        <input
          id={titleFieldId}
          className={inputClass}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          autoFocus
          data-autofocus
        />
        <div className="mt-3 flex justify-end">
          <button
            type="submit"
            className={buttonPrimary}
            disabled={busy || !trimmed || trimmed === room.title}
          >
            Rename
          </button>
        </div>
      </form>

      <div className="my-4 h-px bg-line" />

      {confirming ? (
        <div>
          <p className="text-[13px] text-ink-soft text-pretty">
            This deletes {room.title} and everything estimated or said in it,
            for everyone. It cannot be undone.
          </p>
          <div className="mt-3 flex justify-end gap-3">
            <button className={buttonQuiet} disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button
              className={buttonDanger + " disabled:opacity-50"}
              disabled={busy}
              onClick={() => void destroy()}
            >
              {busy ? "Deleting…" : "Delete for everyone"}
            </button>
          </div>
        </div>
      ) : (
        <button className={buttonQuiet} onClick={() => setConfirming(true)}>
          Delete this session
        </button>
      )}
    </Modal>
  );
}

/**
 * "Now" in the viewer's own local time, to minute precision, in the same
 * "YYYY-MM-DDTHH:MM" shape a datetime-local input reads and writes. Used as
 * the field's `min` so the browser's own picker refuses the past before the
 * submit check ever runs.
 */
function localNowMinute(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function NewSessionModal({
  org,
  slug,
  kinds,
  initialKind,
  initialTitle,
  onClose,
}: {
  org: string;
  slug: string;
  /** The kinds this space may start, built-ins first. Never empty. */
  kinds: KindChoice[];
  /** Preselects a kind; absent or not offered, the first one is chosen. */
  initialKind?: string;
  /** Prefills the title, for Run again. */
  initialTitle?: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const first = kinds.find((k) => k.id === initialKind) ?? kinds[0];
  const isKindChosen = Boolean(initialKind && kinds.some((k) => k.id === initialKind));
  const [kind, setKind] = useState(first);
  const [title, setTitle] = useState(initialTitle ?? "");
  const [config, setConfig] = useState(() => defaultConfig(first));
  // Instants as typed, "YYYY-MM-DDTHH:MM" in the viewer's own zone. Converted
  // only on submit, so switching a mode away and back keeps what was typed.
  const [instants, setInstants] = useState<Record<string, string>>({});
  // Steppers as typed, in their own unit; converted and range-checked on submit.
  const [steppers, setSteppers] = useState<Record<string, string>>({});
  const [badStepper, setBadStepper] = useState<string | null>(null);
  const stepperRefs = useRef<Record<string, HTMLInputElement | null>>({});
  // A refusal is shown here, beside what was typed, and the dialog stays open
  // so it can be corrected rather than retyped from nothing.
  const [error, setError] = useState("");
  // Keyed by instant spec, so submit() can read validity.badInput straight
  // off the element — React state never sees a half-typed value, since the
  // browser reports its text back as "".
  const instantRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [busy, setBusy] = useState(false);
  const groupName = useId();
  // Its own id, so no kind field key can ever share the radio group name.
  const kindGroup = useId();
  // The space's own decks, fetched only for a kind that has a space-scoped
  // field: a standup has none, and must not cost a request to say so. Failing
  // to load them leaves the built-ins, which is the whole dialog still working.
  const wantsDecks = (kind.fields ?? []).some((f) => f.source === "decks");
  const decks = useQuery({
    queryKey: ["decks", org, slug],
    queryFn: () => api<Deck[]>("GET", decksApi(org, slug)),
    enabled: wantsDecks,
    retry: false,
  });

  // What a session is called when nobody typed anything: the kind and the day.
  const defaultTitle = `${kind.label} ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || e.currentTarget.dataset.submitting) return;
    setError("");
    setBadStepper(null);
    const body = { ...config };
    for (const spec of kind.steppers ?? []) {
      if (!stepperShown(spec, config)) continue;
      const typed = steppers[spec.key] ?? String(spec.default);
      const n = typed.trim() === "" ? NaN : Number(typed);
      const onStep = Math.abs(n / spec.step - Math.round(n / spec.step)) < 1e-9;
      if (!Number.isFinite(n) || n < spec.min || n > spec.max || !onStep) {
        setError(`${spec.label} has to be between ${spec.min} and ${spec.max}, in steps of ${spec.step}.`);
        setBadStepper(spec.key);
        stepperRefs.current[spec.key]?.focus();
        return;
      }
      body[spec.key] = Math.round(n * spec.perUnit);
    }
    for (const spec of kind.instants ?? []) {
      if (!instantShown(spec, config)) continue;
      const typed = instants[spec.key] ?? "";
      // noValidate turns off the browser's own bubble, so a half-typed value
      // — "2026-09-23T" with no time, say — reads back as "" here and would
      // otherwise fall straight through the empty check below and be sent as
      // though nothing had been typed at all. validity.badInput is the only
      // signal that distinguishes "half-typed" from "genuinely empty".
      const input = instantRefs.current[spec.key];
      if (input?.validity.badInput) {
        setError(`The ${spec.label.toLowerCase()} is not a complete date and time.`);
        return;
      }
      // A hidden instant is never sent: it means nothing in the mode chosen,
      // and the server refuses it there rather than ignoring it.
      if (!typed) continue;
      // A datetime-local value carries no offset, so Date reads it as local
      // time — the viewer's own clock, which is what they typed against.
      const at = new Date(typed);
      if (Number.isNaN(at.getTime())) {
        setError(`${spec.label} is not a date and time.`);
        return;
      }
      // Compared against the start of the current minute, matching the
      // field's own `min` (localNowMinute, minute precision): otherwise the
      // exact minute the picker still offers is refused the instant it is
      // chosen, whenever "now" has run past :00 seconds.
      if (at.getTime() < Math.floor(Date.now() / 60000) * 60000) {
        setError(`The ${spec.label.toLowerCase()} has to be in the future.`);
        return;
      }
      body[spec.key] = at.toISOString();
    }
    const form = e.currentTarget;
    form.dataset.submitting = "true";
    setBusy(true);
    try {
      // The create answers the bare session, not a summary: only the id is read.
      const sess = await api<{ id: string }>("POST", `${spaceApi(org, slug)}/sessions`, {
        kind: kind.id,
        title: title.trim() || defaultTitle,
        config: body,
      });
      navigate(`/session/${sess.id}`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      delete form.dataset.submitting;
    }
  }

  return (
    <Modal title={isKindChosen ? `New ${first.label.toLowerCase()} room` : "New room"} onClose={onClose} width="480px" anchor="top">
      {/* noValidate: the cutoff's min is a hint for the picker, not a native
          gate — the past check runs in submit() so its message lands in the
          dialog's own alert line instead of a browser validation bubble. */}
      <form onSubmit={submit} aria-busy={busy} noValidate>
        {/* A native radio group in a fieldset, the same pattern as Mode below
            and the avatar picker in ProfileDialog: one tab stop, arrow keys,
            the group's name and the selected state all come from the
            platform. The input is only visually hidden, so it keeps its place
            in the tab order and its focus ring lands on the chip. */}
        {/* A legend's own top margin is not laid out inside its fieldset, so
            the fieldset carries the mt-4 the old "Kind" span had. */}
        {/* Arriving from "Start a poker round", the kind is already the
            answer; asking again is a click spent confirming it. */}
        {!isKindChosen && (
        <fieldset className="mt-4 min-w-0 border-0 p-0">
          <legend className={labelClass}>Kind</legend>
          <div className="flex flex-wrap gap-2">
            {kinds.map((k) => (
              <label
                key={k.id}
                className={
                  "group flex max-w-full flex-1 basis-32 cursor-pointer items-center justify-center rounded-chip px-2.5 py-2.5 text-sm has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent " +
                  (kind.id === k.id
                    ? "border-2 border-accent bg-accent-soft font-bold"
                    : "border border-line-strong font-semibold text-ink-soft hover:bg-felt-deep")
                }
              >
                <input
                  type="radio"
                  className="sr-only"
                  name={kindGroup}
                  checked={kind.id === k.id}
                  onChange={() => {
                    setKind(k);
                    setConfig(defaultConfig(k));
                    setInstants({});
                    setError("");
                  }}
                />
                <KindChip kind={k.id} display={k.label} size="lg" />
              </label>
            ))}
          </div>
        </fieldset>
        )}

        <label className={labelClass} htmlFor="session-title">
          Title
        </label>
        <input
          id="session-title"
          className={inputClass}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={kind.titlePlaceholder ?? defaultTitle}
          maxLength={200}
          aria-describedby="session-title-hint"
          autoFocus
          data-autofocus
        />
        <p id="session-title-hint" className="mb-4 mt-1 text-[13px] text-ink-faint">
          Optional. Left blank, it's called “{defaultTitle}”.
        </p>

        {/* Real radios in a real fieldset: the grouping, the keyboard path and
            the "Deck, House deck, selected" announcement all come from the
            platform. The input is only visually hidden, never display:none,
            so it keeps its place in the tab order. */}
        {(kind.fields ?? []).map((f) => (
          <fieldset key={f.key} className="mt-4 border-0 p-0">
            <legend className={labelClass}>{f.label}</legend>
            <div className="grid grid-cols-2 gap-2">
              {fieldOptions(f, decks.data ?? []).map((d) => (
                <label
                  key={d.id}
                  className={
                    "cursor-pointer rounded-chip px-3.5 py-3 text-left has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent " +
                    (isChosen(config[f.key], d)
                      ? "border-2 border-accent bg-accent-soft"
                      : "border border-line-strong hover:bg-felt-deep")
                  }
                >
                  <input
                    type="radio"
                    className="sr-only"
                    name={`${groupName}-${f.key}`}
                    checked={isChosen(config[f.key], d)}
                    onChange={() => setConfig({ ...config, [f.key]: d.value })}
                  />
                  <span className="block text-[13px] font-bold">{d.name}</span>
                  {d.caption ? (
                    <span className="mt-1 block text-[13px] text-ink-soft">{d.caption}</span>
                  ) : (
                  /* The chips size to their words and wrap: a custom deck may
                      hold 8-character ordinals ("smallest", "largerly"), which
                      a fixed-width chip on a nowrap row ran together into an
                      unreadable smear at 375px. */
                  <span className="mt-2 flex flex-wrap gap-1">
                    {d.sample.map((v) => (
                      <span
                        key={v}
                        className="flex h-7 min-w-5 items-center justify-center rounded-[4px] border border-line bg-surface px-1 font-mono text-[0.65rem]"
                      >
                        {v}
                      </span>
                    ))}
                  </span>
                  )}
                </label>
              ))}
            </div>
          </fieldset>
        ))}

        {(kind.steppers ?? [])
          .filter((spec) => stepperShown(spec, config))
          .map((spec) => (
            <div key={spec.key}>
              <label className={labelClass} htmlFor={`${groupName}-${spec.key}`}>
                {spec.label}
              </label>
              <input
                id={`${groupName}-${spec.key}`}
                ref={(el) => {
                  stepperRefs.current[spec.key] = el;
                }}
                aria-invalid={badStepper === spec.key || undefined}
                type="number"
                inputMode="decimal"
                className={inputClass}
                min={spec.min}
                max={spec.max}
                step={spec.step}
                value={steppers[spec.key] ?? String(spec.default)}
                onChange={(e) => {
                  setSteppers({ ...steppers, [spec.key]: e.target.value });
                  if (badStepper === spec.key) setBadStepper(null);
                }}
                aria-describedby={
                  [spec.hint ? `${groupName}-${spec.key}-hint` : "", badStepper === spec.key ? `${groupName}-error` : ""]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
              />
              {spec.hint && (
                <p id={`${groupName}-${spec.key}-hint`} className="mt-1 text-[13px] text-ink-faint text-pretty">
                  {spec.hint}
                </p>
              )}
            </div>
          ))}

        {(kind.instants ?? [])
          .filter((spec) => instantShown(spec, config))
          .map((spec) => (
            <div key={spec.key}>
              <label className={labelClass} htmlFor={`${groupName}-${spec.key}`}>
                {spec.label}
              </label>
              <input
                id={`${groupName}-${spec.key}`}
                ref={(el) => {
                  instantRefs.current[spec.key] = el;
                }}
                type="datetime-local"
                className={inputClass}
                value={instants[spec.key] ?? ""}
                onChange={(e) => setInstants({ ...instants, [spec.key]: e.target.value })}
                min={localNowMinute()}
                aria-describedby={spec.hint ? `${groupName}-${spec.key}-hint` : undefined}
              />
              {spec.hint && (
                <p id={`${groupName}-${spec.key}-hint`} className="mt-1 text-[13px] text-ink-faint text-pretty">
                  {spec.hint}
                </p>
              )}
            </div>
          ))}

        {(kind.toggles ?? []).map((t) => (
          <label key={t.key} className="mt-4 flex items-start gap-3 text-sm text-ink-soft">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={config[t.key] === true}
              onChange={(e) => setConfig({ ...config, [t.key]: e.target.checked })}
            />
            <span>
              <span className="block font-semibold text-ink">{t.label}</span>
              {t.hint && <span className="mt-0.5 block text-[13px] text-ink-faint">{t.hint}</span>}
            </span>
          </label>
        ))}

        {error && (
          <p id={`${groupName}-error`} role="alert" className="mt-4 text-sm font-bold text-stop text-pretty">
            {error}
          </p>
        )}

        <div className="mt-6 flex justify-end gap-2.5">
          <button type="button" className={buttonQuiet} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={buttonPrimary} disabled={busy}>
            {busy ? "Starting…" : "Start room"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
