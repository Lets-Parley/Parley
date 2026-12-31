import { TOUCH_HIT } from "../lib/breakpoints";
import { progressText } from "../lib/derive";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  ApiError,
  errorCode,
  errorText,
  isLiveRoom,
  type Deck,
  type Person,
  type SessionSummary,
  type SpaceView,
} from "../lib/api";
import { useAuthMode, useMe, NameGate, FACE_NOT_SAVED } from "../components/NameGate";
import { isFullAccount } from "../lib/links";
import { openSessionLapsed } from "../lib/sessionMemory";
import { AppShell, Logo } from "../components/AppShell";
import { PluginChrome } from "../components/PluginChrome";
import { KindChip, KindImage } from "../components/KindChip";
import { Avatar } from "../components/Avatar";
import { listNames, safeDisplayName } from "../lib/displayName";
import { Kudos, type ThankRequest } from "../components/Kudos";
import { StandupTrend } from "../components/StandupTrend";
import { EmptyTable } from "../components/EmptyTable";
import {
  Modal,
  buttonLead,
  buttonPrimary,
  buttonQuiet,
  inputClass,
  labelClass,
} from "../components/Modal";
import { useCopy, useTheme, useToast } from "../lib/ui";
import { decksApi, spaceApi, spacePath } from "../lib/paths";
import { scrubSpaceAfterRemint } from "../lib/spaceCache";
import { dropParkedInvite, invitedRoom, inviteLink, parkInviteHandle, pendingInviteKey } from "../lib/invite";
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
import { EnrollDeadEnd, EnrollOffer } from "../components/EnrollOffer";
import { CodeInput, type CodeInputHandle } from "../components/CodeInput";
import { joinRefusal } from "../lib/joinRefusal";
import { ActionMenu, MenuDivider, menuItem } from "../components/ActionMenu";
import { KIND_ICON } from "../lib/kindIcon";
import { TtIcon } from "../components/TtIcon";
import { ConfirmDialog, Impact } from "../components/ConfirmDialog";
import { Pending } from "../components/Pending";

/**
 * The credential an invite arrived with: a passcode read out of the URL
 * fragment, or a handle that waited out a sign-in round trip. Exactly one of
 * them is ever set, and the join door takes either.
 */
// typed: entered in the gate, not carried by a link, so a mismatch is a typo.
type Invite = { passcode?: string; handle?: string; typed?: boolean; problem?: string };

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
  const fragment = window.location.hash.slice(1);
  if (!/(?:^|&)c=/.test(fragment)) return takeParkedInvite(org, slug);
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  dropParkedInvite(org, slug);
  const passcode = new URLSearchParams(fragment).get("c");
  if (!passcode || passcode.includes("\uFFFD")) return { problem: "Check the invite link or ask for a new one." };
  return { passcode };
}

// Matches store.InviteHandleLifetime. Reading a handle never renews it.
const pendingInviteMaxAgeMs = 5 * 60 * 1000;

/** Reads the parked handle and leaves it there, so a reload of the sign-in gate
 *  keeps it. The join that presents it drops it. */
function takeParkedInvite(org: string, slug: string): Invite {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(pendingInviteKey);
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
    if (!handle || !Number.isFinite(at) || at > Date.now()) return {};
    if (Date.now() - at >= pendingInviteMaxAgeMs) {
      dropParkedInvite(org, slug, handle);
      return { problem: "This invite timed out. Open the original invite link again." };
    }
    return { handle };
  } catch {
    return {};
  }
}

/** The server's own page size for a space's sessions (internal/store/sessions.go). */
const SESSION_CAP = 50;

/** Whole calendar days from an instant to today, on the viewer's own clock. */
function daysAgo(iso: string): number {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.max(0, Math.round((start(new Date()) - start(new Date(iso))) / 86_400_000));
}


/** The day a session was made: the time if that was today, the date otherwise. */
function sessionDate(iso: string): string {
  const d = new Date(iso);
  if (daysAgo(iso) === 0) {
    return `Today · ${d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`;
  }
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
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
  return `${listNames(all)} ${all.length === 1 ? "is" : "are"} in`;
}

export function SpacePage() {
  const { org, slug } = useParams();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const reopen = () => {
      if (/(?:^|&)c=/.test(window.location.hash.slice(1))) setRevision(n => n + 1);
    };
    window.addEventListener("hashchange", reopen);
    return () => window.removeEventListener("hashchange", reopen);
  }, []);
  return <SpaceVisit key={JSON.stringify([org, slug, revision])} />;
}

function SpaceVisit() {
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const [phase, setPhase] = useState<"idle" | "manual" | "retry" | "preparing" | "joining" | "checking" | "unconfirmed" | "outside">("idle");
  const [arrived, setArrived] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const confirmation = useRef<string>("");
  const { org = "", slug = "" } = useParams();
  const qc = useQueryClient();
  const me = useMe();
  const authMode = useAuthMode();
  const say = useToast();
  const [needName, setNeedName] = useState(false);
  // Each refusal, with the code it refused (none for a handle) and the code
  // entered while that join was in flight.
  const [refusals, setRefusals] = useState<{ n: number; code?: string; next?: string }>({ n: 0 });
  // One join at a time: a full code entered while one is in flight waits for a
  // refusal.
  const joining = useRef(false);
  const unsent = useRef<string>(undefined);
  const [creating, setCreating] = useState(false);
  // The kind a first-run button asked for; the header button leaves it unset.
  const [startKind, setStartKind] = useState<string>();
  // Run again from History names the room it repeats.
  const [startTitle, setStartTitle] = useState<string>();
  const [params] = useSearchParams();
  const showHistory = params.get("state") === "history";
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // Held across the name prompt so a joiner presents the invite exactly once.
  const [pending, setPending] = useState<Invite>({});
  // Read on the first render, before anything can navigate: an invite link
  // carries its passcode in the fragment, and this is the only chance to see
  // it. Empty for a link pasted without one, which is the ordinary case.
  const [invited] = useState<Invite>(() => takeInviteCode(org, slug));
  /** The room whose manage dialog is open, if any. */
  const [managing, setManaging] = useState<{ room: SessionSummary } | null>(null);
  // A dismissed editor can be reopened before its write settles.
  const roomWrites = useRef(new Set<string>());
  const [writingRooms, setWritingRooms] = useState<ReadonlySet<string>>(() => new Set());

  function openRoomManager(room: SessionSummary) {
    setManaging({ room });
  }

  function writeRoom(roomId: string, write: () => Promise<unknown>) {
    if (roomWrites.current.has(roomId)) return;
    roomWrites.current.add(roomId);
    setWritingRooms(new Set(roomWrites.current));
    return Promise.resolve().then(write).finally(() => {
      roomWrites.current.delete(roomId);
      setWritingRooms(new Set(roomWrites.current));
    });
  }
  // A Thank pressed on a sidebar row, handed to the kudos wall. A new object
  // per press, so thanking the same person twice opens the form twice.
  const [thank, setThank] = useState<ThankRequest | null>(null);
  // One attempt only. A refused passcode must land on the gate with the error
  // showing, not retry itself forever against a code that will never work.
  const [autoJoined, setAutoJoined] = useState(false);
  const started = useRef(false);
  // A signed-in person outside the org, holding an invite: asked before they
  // are added to it, never enrolled on load. The org's name comes from the
  // server's preview, which answers only once the invite checks out; the
  // strings are the dead ends.
  const [enrollOffer, setEnrollOffer] = useState<
    { invite: Invite; orgName: string } | "refused" | "stale" | "expired" | null
  >(null);
  const [enrollError, setEnrollError] = useState("");
  const [enrolling, setEnrolling] = useState(false);
  const navigate = useNavigate();
  // A room invite names its room; once in, that is where they land.
  const room = invitedRoom(`?${params.toString()}`);

  const hasInvite = !!(room || invited.passcode || invited.handle);
  const space = useQuery({
    refetchOnMount: hasInvite ? "always" : true,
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
  // A cached roster may belong to an earlier visit, before removal or joining.
  const [verified, setVerified] = useState(false);
  const freshVisit = !hasInvite || verified || (space.isFetchedAfterMount && space.isSuccess);
  useEffect(() => {
    if (hasInvite && space.isFetchedAfterMount && space.isSuccess) setVerified(true);
  }, [hasInvite, space.isFetchedAfterMount, space.isSuccess]);
  const isMember = freshVisit && space.data?.members !== undefined;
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
    if (invited.handle) dropParkedInvite(org, slug, invited.handle);
    api("POST", `${spaceApi(org, slug)}/seen`).catch(() => {});
  }, [org, slug, isMember, invited.handle]);
  useEffect(() => {
    if (isMember && room && isFullAccount(me.data)) void navigate(`/session/${room}`, { replace: true });
  }, [isMember, room, navigate, me.data]);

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
    if (!active.current || !me.isSuccess || me.data?.linkSessionId || !space.data || isMember) return;
    if (!me.data) {
      if (invite.passcode && (!invite.typed || authMode.data?.mode !== "open")) {
        setPhase("preparing");
        try {
          const { handle } = await api<{ handle: string }>("POST", `${spaceApi(org, slug)}/invite`, { passcode: invite.passcode });
          if (!active.current) return;
          if (!handle || typeof handle !== "string") throw new Error("Invalid invite");
          setStorageFailed(!parkInviteHandle(org, slug, handle));
          invite = { handle, typed: invite.typed };
        } catch (e) {
          if (!active.current) return;
          if (e instanceof ApiError && e.status < 500) {
            setPending({});
            setPhase("idle");
            if (errorCode(e) === "join_code_mismatch" && !invite.typed) setEnrollOffer("stale");
            else {
              setError(joinRefusal(e));
              setRefusals(r => ({ n: r.n + 1, code: invite.passcode }));
            }
            return;
          }
          setPending(invite);
          setPhase("retry");
          return;
        }
        setPhase("idle");
      }
      setPending(invite);
      setNeedName(true);
      return;
    }
    void doJoin(invite);
  }

  const startInvite = useEffectEvent(() => { void attemptJoin(invited); });
  // An invite link seats you without a second step. It runs at most once — a
  // refused code leaves the gate up with the error on it rather than looping.
  useEffect(() => {
    // The initial space read can still identify an existing member.
    if (!freshVisit || space.isError || (!invited.passcode && !invited.handle) || started.current || isMember || !space.data || !me.isSuccess || authMode.isLoading) return;
    started.current = true;
    setAutoJoined(true);
    startInvite();
  }, [invited, freshVisit, isMember, space.data, space.isError, me.isSuccess, authMode.isLoading]);

  async function confirmMembership() {
    if (!active.current) return;
    setPhase("checking");
    const result = await space.refetch();
    if (!active.current) return;
    if (!result.isSuccess || !result.data.members) {
      setPhase("unconfirmed");
      return;
    }
    setArrived(true);
    setPhase("idle");
    if (confirmation.current || result.data.sessions?.length || room) {
      say(confirmation.current || `You joined ${result.data.name}`);
    }
  }

  async function doJoin(invite: Invite = {}, note?: string) {
    if (!active.current) return;
    if (joining.current) {
      unsent.current = invite.passcode;
      return;
    }
    joining.current = true;
    confirmation.current = note ?? "";
    setPending({});
    setPhase(invite.typed ? "manual" : "joining");
    unsent.current = undefined;
    try {
      // A handle if one survived the round trip, the typed passcode otherwise.
      // Never both: the join door spends whichever it is handed.
      const credential = invite.handle ? { handle: invite.handle } : invite.passcode ? { passcode: invite.passcode } : {};
      // One attempt per handle: a refused invite lands on the gate.
      if (invite.handle) dropParkedInvite(org, slug, invite.handle);
      await api("POST", `${spaceApi(org, slug)}/join`, credential);
      setError("");
      await confirmMembership();
    } catch (e) {
      if (!active.current) return;
      if (!(e instanceof ApiError) || e.status >= 500) {
        await confirmMembership();
        return;
      }
      setPhase("idle");
      // Outside the org: the join door refuses before it looks at the code.
      // Under a provider (or a mode that could not be read) an invite may add
      // them, so check the invite and ask first; the server refuses the rest. A missing space is a different 404 and never offers anything.
      if (errorCode(e) === "not_org_member" && authMode.data?.mode !== "open" && (invite.handle || invite.passcode)) {
        setPending({});
        setPhase("joining");
        await previewEnroll(invite);
        setPhase("idle");
        return;
      }
      if (errorCode(e) === "not_org_member") {
        setPhase("outside");
        return;
      }
      if (errorCode(e) === "join_code_mismatch" && invite.passcode && !invite.typed) {
        setEnrollOffer("stale");
        return;
      }
      setError(invite.handle && e.status === 403 ? "Open the original invite link again, or paste it below." : joinRefusal(e, !!invite.handle));
      // The Gate empties its cells and focuses the first, unless they already hold a newer code.
      const next = unsent.current;
      setRefusals((r) => ({ n: r.n + 1, code: invite.handle ? undefined : invite.passcode, next }));
      setPending({});
    } finally {
      joining.current = false;
    }
  }

  if (me.data?.linkSessionId || errorCode(space.error) === "link_guest") {
    return <DeadEnd title="You’re visiting as a room guest" why="Leave your guest room before reopening this invite." home={false} />;
  }
  if ((me.isError && !isMember) || (authMode.isError && !me.data && (needName || sessionLapsed)) || ((space.isLoadingError || !freshVisit) && space.isError && (!(space.error instanceof ApiError) || space.error.status >= 500))) {
    return <DeadEnd title="Couldn’t open this invite" why={<>Check your connection and try again{space.data && <> to open <span>{space.data.name}</span></>}.</>}>
      <button className={buttonLead} onClick={() => {
        if (me.isError) void me.refetch();
        if (authMode.isError) void authMode.refetch();
        if (space.isError) void space.refetch();
      }}>Try again</button>
    </DeadEnd>;
  }
  if (phase === "retry" && !isMember) {
    return (
      <DeadEnd title="Couldn’t prepare your invite" why="Check your connection and try again.">
        <button className={buttonQuiet} onClick={() => void attemptJoin(pending)}>Retry invite</button>
      </DeadEnd>
    );
  }
  if (phase === "outside") return <DeadEnd title="Organization access required" why="Ask the sender for an organization invitation, then open this link again." />;
  if (phase === "unconfirmed" && !isMember) return <DeadEnd title="We couldn’t confirm your membership" why={<>Check whether you joined <span>{space.data?.name}</span> before trying again.</>}>
    <button className={buttonQuiet} onClick={() => void confirmMembership()}>Check membership</button>
    {space.isSuccess && <button className={buttonQuiet} onClick={() => setPhase("idle")}>Back to join</button>}
  </DeadEnd>;
  if (!freshVisit && space.isError) {
    return <DeadEnd title="No space here, or it isn't open to you." why="Check the link with your team." />;
  }
  if (!freshVisit || (!isMember && me.isLoading) || space.isLoading || (authMode.isLoading && (needName || sessionLapsed))) {
    return <Pending>Finding the space…</Pending>;
  }
  // Only the *first* read failing means there is no table. With a poll
  // running, a background refetch failure sets isError while the cached space
  // is still perfectly good — showing the dead end there would replace a
  // working page with an error on one flaky response.
  if (!space.data) {
    return (
      <DeadEnd title="No space here, or it isn't open to you." why="Check the link with your team." />
    );
  }

  const sp = space.data;

  // The dead end a refused invite lands on, by the server's code; anything
  // else (a throttle, a session that cannot use invites) is only reported.
  function enrollDeadEnd(e: unknown): "refused" | "stale" | "expired" | null {
    const code = errorCode(e);
    if (code === "enroll_refused") return "refused";
    if (code === "join_code_mismatch") return "stale";
    if (code === "invite_expired") return "expired";
    return null;
  }

  async function previewEnroll(invite: Invite) {
    const credential = invite.handle ? { handle: invite.handle } : { passcode: invite.passcode };
    try {
      const r = await api<{ org: { name: string } }>("POST", `${spaceApi(org, slug)}/enroll`, { ...credential, preview: true });
      setEnrollOffer({ invite, orgName: r.org.name });
    } catch (e) {
      const end = enrollDeadEnd(e);
      if (end === "stale" && invite.typed) {
        // A typo, not a changed code: back to the gate with the join refusal.
        setError(joinRefusal(e, false));
        setRefusals((r) => ({ n: r.n + 1, code: invite.passcode }));
      } else if (end) setEnrollOffer(end);
      else setError(errorText(e));
    }
  }

  async function enroll(invite: Invite, orgName: string) {
    if (enrolling) return;
    setEnrolling(true);
    try {
      const credential = invite.handle ? { handle: invite.handle } : { passcode: invite.passcode };
      await api("POST", `${spaceApi(org, slug)}/enroll`, { ...credential, room: !!room });
      if (!active.current) return;
      setEnrollOffer(null);
      confirmation.current = `You joined ${sp.name} in ${orgName}`;
      await confirmMembership();
    } catch (e) {
      if (!(e instanceof ApiError) || e.status >= 500) {
        setEnrollOffer(null);
        await confirmMembership();
        return;
      }
      const end = enrollDeadEnd(e);
      if (end) setEnrollOffer(end);
      else setEnrollError(errorText(e));
    } finally {
      setEnrolling(false);
    }
  }

  if (typeof enrollOffer === "string") {
    return <EnrollDeadEnd kind={enrollOffer} spaceName={sp.name} />;
  }
  if (enrollOffer && !isMember) {
    const { invite: offer, orgName } = enrollOffer;
    return (
      <EnrollOffer
        orgName={orgName}
        spaceName={sp.name}
        error={enrollError}
        busy={enrolling}
        onJoin={() => void enroll(offer, orgName)}
      />
    );
  }

  // Members-only spaces don't leak their contents — the gate says so plainly
  // and points at the one way in.
  if (!isMember && ((phase !== "idle" && phase !== "manual") || (!autoJoined && (invited.handle || invited.passcode)))) {
    return <Pending>{phase === "joining" || phase === "checking" ? "Joining" : "Opening"} <span>{sp.name}</span>…</Pending>;
  }
  if (!isMember) {
    const showIdentity = needName && !me.data;
    return (
      <>
        <Gate
          name={sp.name}
          org={org}
          slug={sp.slug}
          locked={sp.protected}
          authMode={authMode.data?.mode}
          error={error || (!needName ? invited.problem ?? "" : "")}
          submitting={phase === "manual"}
          held={!pending.typed && !!(pending.handle || pending.passcode)}
          onReplace={() => {
            if (pending.handle) dropParkedInvite(org, slug, pending.handle);
            setStorageFailed(false);
            setPending({});
          }}
          onJoin={(passcode) => { void attemptJoin(passcode ? { passcode, typed: true } : {}); }}
          refusals={refusals}
          named={isFullAccount(me.data)}
          // A code found on Home or carried by a link is held, never shown: after the
          // name dialog is canceled, this is the way back in.
          onResume={(pending.handle || pending.passcode) && !showIdentity ? () => void attemptJoin(pending) : undefined}
        />
        {sessionLapsed && !needName && !pending.handle && !pending.passcode ? (
          <NameGate beforePublish={() => scrubSpaceAfterRemint(qc, org, slug)} />
        ) : (
          showIdentity && (
            <NameGate
              spaceName={sp.name}
              signIn={{ title: `Sign in to join ${sp.name}`, body: storageFailed
                ? "We couldn’t save this invite. Open the original link again after signing in."
                : "Use your team account. You’ll return here after signing in." }}
              beforePublish={sessionLapsed ? () => scrubSpaceAfterRemint(qc, org, slug) : undefined}
              opaque={sessionLapsed}
              onCancel={() => {
                setNeedName(false);
                // Back to where the visitor was, once: the resume button (which
                // autofocuses), else the last cell they filled. Never after they
                // have started typing in the cells.
                requestAnimationFrame(() => {
                  const at = document.activeElement;
                  if (at?.closest("[data-code-cells], [data-gate-resume]")) return;
                  const filled = document.querySelectorAll<HTMLElement>("[data-code-cells] input[data-filled]");
                  (filled[filled.length - 1] ?? document.querySelector<HTMLElement>("[data-code-cells] input"))?.focus();
                });
              }}
              onDone={(_me, faceSaved) => {
                setNeedName(false);
                // The seat toast would replace the face warning, so the warning rides on it.
                void doJoin(pending, faceSaved ? undefined : FACE_NOT_SAVED);
              }}
            />
          )
        )}
      </>
    );
  }

  const all = sp.sessions ?? [];
  const welcoming = arrived && all.length === 0;
  // Find a room narrows the rooms still open; the logbook keeps ended ones.
  const q = query.trim().toLowerCase();
  const open = all.filter((s) => !s.endedAt && (!q || s.title.toLowerCase().includes(q)));
  // Ended beats any count: a room that has ended is never live.
  const live = open.filter(isLiveRoom);
  const idle = open.filter((s) => !isLiveRoom(s));
  const ended = all.filter((s) => s.endedAt);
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
  const canStart = (k: string) => offered.some((o) => o.id === k);
  const runAgain = (s: SessionSummary) => {
    setStartKind(s.kind);
    setStartTitle(s.title);
    setCreating(true);
  };

  return (
    <>
    <AppShell
      // The one invite, in the header: the link with the join code built in.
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
      kindOptions={sp.kindOptions}
      canManage={canManage}
      navExtra={<PluginChrome slot="nav" orgSlug={org} />}
      onThank={(userId) => setThank({ userId })}
    >
      {showHistory ? (
        <History
          name={sp.name}
          back={spacePath(org, sp.slug)}
          sessions={ended}
          canStart={canStart}
          onRunAgain={runAgain}
          onManage={canManage ? openRoomManager : undefined}
        />
      ) : (
      <div data-space="">
        <div data-space-col="">
          <div data-space-head="">
            <h1>{sp.name}</h1>
            {all.some((s) => !s.endedAt) && (
              <label data-find="">
                <span className="sr-only">Find a room</span>
                <TtIcon name="search" size={16} />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Find a room"
                  aria-keyshortcuts="/"
                />
              </label>
            )}
            {offered.length > 0 && (
              <button
                type="button"
                // A populated space leads with New room, unless a room is live: then its Join leads (#1376).
                // An empty space leads with its own start (#1183).
                data-lead={((welcoming || all.length > 0) && live.length === 0) || undefined}
                className={(welcoming || all.length > 0) && live.length === 0 ? buttonLead : "tt-btn tt-btn-quiet"}
                onClick={() => {
                  setStartKind(undefined);
                  setStartTitle(undefined);
                  setCreating(true);
                }}
              >
                <TtIcon name="plus" size={16} />
                New room
              </button>
            )}
          </div>

          {welcoming ? (
            <EmptyTable heading="You’re in" body="No rooms yet. When someone starts a room, it will appear here." />
          ) : all.length === 0 ? (
            <EmptyTable
              heading="No rooms yet"
              body={`Share the link from Invite above, then start a room. Everyone in ${sp.name} can pull up a chair.`}
              actions={
                <>
                  {offered.some((k) => k.id === "poker") && (
                    <button type="button" className="tt-btn tt-btn-piece" onClick={() => { setStartKind("poker"); setStartTitle(undefined); setCreating(true); }}>
                      Start a poker room
                    </button>
                  )}
                  {offered.some((k) => k.id === "standup") && (
                    <button type="button" className="tt-btn tt-btn-quiet" onClick={() => { setStartKind("standup"); setStartTitle(undefined); setCreating(true); }}>
                      Start a standup
                    </button>
                  )}
                  {offered.some((k) => k.id === "core.retro") && (
                    <button type="button" className="tt-btn tt-btn-quiet" onClick={() => { setStartKind("core.retro"); setStartTitle(undefined); setCreating(true); }}>
                      Start a retrospective
                    </button>
                  )}
                  {offered.some((k) => k.id === "core.board") && (
                    <button type="button" className="tt-btn tt-btn-quiet" onClick={() => { setStartKind("core.board"); setStartTitle(undefined); setCreating(true); }}>
                      Start a whiteboard
                    </button>
                  )}
                </>
              }
            />
          ) : (
            <>
              <div data-space-open="">
              {live.length > 0 && (
                <section aria-labelledby="live-now" data-space-section="">
                  <h2 id="live-now">Live now</h2>
                  <ul data-live-grid="">
                    {live.map((s, i) => <LiveRoom key={s.id} s={s} lead={i === 0} members={sp.members ?? []} onManage={canManage ? openRoomManager : undefined} />)}
                  </ul>
                </section>
              )}
              {idle.length > 0 && (
                <ul aria-label="Open rooms" data-idle-rows="">
                  {idle.map((s) => <IdleRow key={s.id} s={s} onManage={canManage ? openRoomManager : undefined} />)}
                </ul>
              )}
              {q && open.length === 0 && (
                <p data-space-quiet="">No room here matches. The logbook below keeps ended rooms.</p>
              )}
              </div>
              {/* Sighted viewers see the rooms narrow; this says how far. */}
              <p role="status" aria-live="polite" className="sr-only">
                {q ? `${open.length} ${open.length === 1 ? "room matches" : "rooms match"}` : ""}
              </p>
              {ended.length > 0 && (
                <section aria-labelledby="logbook" data-space-section="">
                  <div data-section-head="">
                    <h2 id="logbook">Logbook</h2>
                    <span>What each room produced</span>
                  </div>
                  <Logbook
                    caption="Recently ended rooms"
                    rows={ended.slice(0, LOGBOOK_ROWS)}
                    canStart={canStart}
                    onRunAgain={runAgain}
                    onManage={canManage ? openRoomManager : undefined}
                    foot={
                      <Link to="?state=history" data-logbook-all="" className={TOUCH_HIT}>
                        <TtIcon name="clock" size={16} />
                        {`All ${ended.length} ended rooms`}
                        <TtIcon name="chev" size={16} />
                      </Link>
                    }
                  />
                </section>
              )}
              {/* The server sends the newest 50 and no more. */}
              {all.length >= SESSION_CAP && <p data-space-quiet="">{`Showing the latest ${SESSION_CAP} rooms`}</p>}
            </>
          )}
        </div>

        {/* The space's own things: standup rhythm, then kudos. Below the rooms
            on narrower screens, in the same reading order. */}
        <aside aria-label="Team" data-space-aside="">
          {all.some((s) => s.kind === "standup") && <StandupTrend org={org} slug={sp.slug} />}
          <Kudos org={org} slug={sp.slug} members={sp.members} meId={me.data?.id ?? ""} thank={thank} />
        </aside>
      </div>
      )}

      {managing && (
        <RoomManageModal
          org={org}
          slug={sp.slug}
          room={managing.room}
          busy={writingRooms.has(managing.room.id)}
          runWrite={(write) => writeRoom(managing.room.id, write)}
          onClose={() => setManaging((current) => current === managing ? null : current)}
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

/** Ended rooms the space page shows before "All N ended rooms". */
const LOGBOOK_ROWS = 4;

/** The owner's ⋯ on an open room: the same Rename or delete the logbook has. */
function OpenRoomMenu({ s, onManage }: { s: SessionSummary; onManage?: (s: SessionSummary) => void }) {
  if (!onManage) return null;
  return (
    <span data-room-menu="">
      <ActionMenu label={`Actions for ${s.title}`} triggerTip="Room actions" trigger={<TtIcon name="more" />} triggerClassName="tt-btn tt-btn-icon" menu>
        {(close) => (
          <button type="button" role="menuitem" className={menuItem} onClick={() => (close(), onManage(s))}>Rename or delete…</button>
        )}
      </ActionMenu>
    </span>
  );
}

function KindGlyph({ s }: { s: SessionSummary }) {
  return <KindImage kind={s.kind}><TtIcon name={KIND_ICON[s.kind] ?? "catalog"} /></KindImage>;
}

/**
 * A live room: a felt card the whole of which is the link in, with what is
 * happening, who is there and a signal Join.
 */
function LiveRoom({ s, members, lead, onManage }: { s: SessionSummary; members: Person[]; lead: boolean; onManage?: (s: SessionSummary) => void }) {
  const progress = progressText(s.progress);
  const who = whoIsIn(s);
  const more = s.here - s.present.length;
  return (
    <li>
      <Link to={`/session/${s.id}`} data-felt="slim" data-live-room="">
        <span data-live-title="">
          <KindGlyph s={s} />
          {s.title}
        </span>
        <span data-live-meta="">
          {[kindLabel(s.kind, s.kindDisplay), progress, `${s.here} here`].filter(Boolean).join(" · ")}
        </span>
        <span data-live-foot="">
          <span data-live-stack="" aria-hidden="true">
            {s.present.map((p) => {
              const m = members.find((x) => x.userId === p.id);
              return <Avatar key={p.id} name={p.name} hue={m?.avatarHue ?? 0} icon={m?.avatarIcon} size="sm" facilitator={p.facilitator} decorative />;
            })}
            {more > 0 && <span data-live-more="">{`+${more}`}</span>}
          </span>
          {who && <span className="sr-only">{who}</span>}
          <span className={lead ? "tt-btn tt-btn-piece" : "tt-btn tt-btn-quiet"} data-live-join="" data-lead={lead || undefined}>
            Join
            <TtIcon name="arrow-r" size={16} />
          </span>
        </span>
      </Link>
      <OpenRoomMenu s={s} onManage={onManage} />
    </li>
  );
}

/** A room still open with nobody in it: one quiet row, Join at its end. */
function IdleRow({ s, onManage }: { s: SessionSummary; onManage?: (s: SessionSummary) => void }) {
  const meta = [kindLabel(s.kind, s.kindDisplay), progressText(s.progress), "nobody here"].filter(Boolean).join(" · ");
  return (
    <li>
      <Link to={`/session/${s.id}`} data-idle-row="">
        <KindGlyph s={s} />
        <span data-idle-title="">{s.title}</span>
        <span data-idle-meta="">{meta}</span>
        <span className="tt-btn tt-btn-quiet" data-idle-join="">
          Join
          <TtIcon name="arrow-r" size={16} />
        </span>
      </Link>
      <OpenRoomMenu s={s} onManage={onManage} />
    </li>
  );
}

/** "7 of 9 settled" as text, with the same proportion drawn beside it. */
function Agreement({ text, part, of }: { text: string; part: number; of: number }) {
  return (
    <span data-agree="">
      <span>{text}</span>
      <span data-ratio="" aria-hidden="true">
        <i style={{ width: `${of ? Math.min(100, Math.round((part / of) * 100)) : 0}%` }} />
      </span>
    </span>
  );
}

/** What a room produced, as a big number and its unit. */
function Outcome({ s }: { s: SessionSummary }) {
  const p = s.progress;
  if (p?.kind === "core.retro") return <span>{progressText(p)}</span>;
  if (p?.kind === "poker" && p.total > 0)
    return <span><b data-outcome="">{p.total}</b> <span>{p.total === 1 ? "story" : "stories"}</span></span>;
  if (p?.kind === "standup" && p.answered > 0) return <span><b data-outcome="">{p.answered}</b> <span>spoke</span></span>;
  return <span data-outcome-none="">–</span>;
}

function Details({ s }: { s: SessionSummary }) {
  const p = s.progress;
  return p?.kind === "poker" && p.total > 0 ? <Agreement text={progressText(p)} part={p.settled} of={p.total} /> : null;
}

/** How long a room ran, from its creation to its close: minutes, then hours, then days. */
function ranFor(s: SessionSummary): string {
  const min = Math.max(1, Math.round((Date.parse(s.endedAt!) - Date.parse(s.createdAt)) / 60000));
  if (min < 60) return `${min} min`;
  if (min < 180) return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}

/**
 * The logbook: one table, on the space page (latest few) and in History
 * (every ended room). Each row's actions sit behind its ⋯ menu.
 */
function Logbook({
  caption,
  rows,
  canStart,
  onRunAgain,
  onManage,
  foot,
}: {
  caption: string;
  rows: SessionSummary[];
  canStart: (kind: string) => boolean;
  onRunAgain: (s: SessionSummary) => void;
  onManage?: (s: SessionSummary) => void;
  foot?: ReactNode;
}) {
  return (
    <div data-logbook="">
      <table>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th><span className="sr-only">Kind</span></th>
            <th>Room</th>
            <th>Outcome</th>
            <th data-hide-sm="">Details</th>
            <th><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const label = kindLabel(s.kind, s.kindDisplay);
            return (
              <tr key={s.id}>
                <td><span role="img" aria-label={label}><KindGlyph s={s} /></span></td>
                <td>
                  <Link to={`/session/${s.id}`} data-logbook-room="" className={TOUCH_HIT}>{s.title}</Link>
                  <div data-logbook-sub=""><span>{sessionDate(s.endedAt!)}</span>{" · "}<span>{ranFor(s)}</span></div>
                </td>
                <td>
                  <Outcome s={s} />
                  <div data-show-sm=""><Details s={s} /></div>
                </td>
                <td data-hide-sm=""><Details s={s} /></td>
                <td data-logbook-act="">
                  <ActionMenu
                    label={`Actions for ${s.title}, ${sessionDate(s.endedAt!)}`}
                    triggerTip="Room actions"
                    trigger={<TtIcon name="more" />}
                    triggerClassName="tt-btn tt-btn-icon"
                    menu
                  >
                    {(close) => (
                      <>
                        <Link role="menuitem" to={`/session/${s.id}`} className={menuItem} onClick={close}>View summary</Link>
                        {s.canExport && (
                          <a role="menuitem" href={`/api/sessions/${s.id}/export.csv`} className={menuItem} onClick={close}>Download CSV</a>
                        )}
                        {canStart(s.kind) && (
                          <button type="button" role="menuitem" className={menuItem} onClick={() => (close(), onRunAgain(s))}>Run again</button>
                        )}
                        {onManage && (
                          <>
                            <MenuDivider />
                            <button type="button" role="menuitem" className={menuItem} onClick={() => (close(), onManage(s))}>Rename or delete…</button>
                          </>
                        )}
                      </>
                    )}
                  </ActionMenu>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {foot && <div data-logbook-foot="">{foot}</div>}
    </div>
  );
}

/**
 * Every ended room, newest first, with a kind filter and a search
 * (`?state=history`).
 */
function History({
  name,
  back,
  sessions,
  canStart,
  onRunAgain,
  onManage,
}: {
  name: string;
  /** The space page this History belongs to. */
  back: string;
  sessions: SessionSummary[];
  canStart: (kind: string) => boolean;
  onRunAgain: (s: SessionSummary) => void;
  onManage?: (s: SessionSummary) => void;
}) {
  const [kind, setKind] = useState("");
  const [query, setQuery] = useState("");
  const kinds = [...new Map(sessions.map((s) => [s.kind, kindLabel(s.kind, s.kindDisplay)])).entries()];
  const q = query.trim().toLowerCase();
  const shown = sessions.filter((s) => (!kind || s.kind === kind) && (!q || s.title.toLowerCase().includes(q)));
  const count = shown.length === sessions.length ? `${sessions.length} ended rooms` : `${shown.length} of ${sessions.length} ended rooms`;
  return (
    <div data-space="" data-history="">
      <div data-space-col="">
        <Link to={back} data-history-back="" className={TOUCH_HIT}>
          <TtIcon name="chev-l" size={16} />
          {name}
        </Link>
        <div data-space-head="">
          <h1>History</h1>
          <span data-space-quiet="" aria-live="polite">{count}</span>
        </div>
        <div data-history-tools="">
          <div role="group" aria-label="Kind" data-btn-group="">
            {[["", "All"] as [string, string], ...kinds].map(([id, label]) => (
              <button key={id} type="button" className="tt-btn" aria-pressed={kind === id} onClick={() => setKind(id)}>
                <KindImage kind={id} size={16} />{label}
              </button>
            ))}
          </div>
          <label data-find="">
            <span className="sr-only">Search ended rooms</span>
            <TtIcon name="search" size={16} />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search ended rooms" />
          </label>
        </div>
        {shown.length === 0 ? (
          <div data-history-empty="">
            <b>{sessions.length === 0 ? "No room has ended yet" : q ? `No ended rooms match “${query.trim()}”` : "No ended rooms of this kind"}</b>
            {sessions.length > 0 && (
              <button type="button" className="tt-btn tt-btn-quiet" onClick={() => { setKind(""); setQuery(""); }}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <Logbook caption="Ended rooms" rows={shown} canStart={canStart} onRunAgain={onRunAgain} onManage={onManage} />
        )}
      </div>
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
  onResume,
  submitting,
  held,
  onReplace,
  refusals,
  named,
}: {
  name: string;
  org: string;
  slug: string;
  locked: boolean;
  authMode?: "open" | "oidc";
  error: string;
  onJoin: (passcode?: string) => void;
  submitting: boolean;
  held: boolean;
  onReplace: () => void;
  onResume?: () => void;
  refusals: { n: number; code?: string; next?: string };
  named: boolean;
}) {
  const joinErrorId = useId();
  // Resume submits the held credential only while the cells still show it.
  const [edited, setEdited] = useState(false);
  // A refused code is cleared, so retyping cannot fire a join per keystroke.
  const cells = useRef<CodeInputHandle>(null);
  useEffect(() => {
    if (!refusals.n) return;
    // A late refusal for a code the visitor has already typed over keeps their
    // typing, and sends the code that could not go while the join was in flight.
    const shown = cells.current?.value() ?? "";
    if (refusals.next && refusals.next !== refusals.code && shown === refusals.next) onJoin(shown);
    else if (!refusals.code || shown === refusals.code) cells.current?.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per refusal, read at that moment
  }, [refusals.n]);
  function edit() {
    if (onResume) onReplace();
    setEdited(true);
  }
  const resumable = !!onResume;
  useEffect(() => {
    if (resumable) setEdited(false);
  }, [resumable]);

  // A standalone page: no shell mounts the theme, so apply the saved one.
  useTheme();

  return (
    <main data-world="tabletop" data-join className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4 sm:p-8">
      <div className="flex items-center gap-2 opacity-80">
        <Logo />
        <span className="font-display text-base font-bold">Parley</span>
      </div>
      <div className="tt-card w-full max-w-[420px] px-5 py-9 text-center sm:px-10">
        <h1 className="font-display text-2xl font-bold tracking-tight wrap-anywhere">{name}</h1>
        <p className="tt-mono mt-2 inline-block max-w-full rounded-(--tt-r-control) bg-(--tt-sunken) px-2.5 py-1 text-(color:--tt-ink-soft) [overflow-wrap:anywhere]">
          {spacePath(org, slug)}
        </p>
        <div className="my-6 h-px bg-(--tt-line)" />

        {held && onResume ? (
          <div className="flex flex-col gap-3">
            <button autoFocus data-gate-resume="" className="tt-btn tt-btn-signal touch-hit" onClick={onResume}>Continue with your invite</button>
            <button className="tt-btn tt-btn-quiet touch-hit" onClick={onReplace}>Use a different join code</button>
          </div>
        ) : locked ? (
          <>
            <p className="text-sm text-(color:--tt-ink-soft) text-pretty">
              Enter the join code from your teammate.
              {authMode === "oidc"
                ? " Your team account is required to join."
                : authMode === "open" && !named ? " You'll pick a display name next — no account needed." : ""}
            </p>
            {onResume && !edited && (
              <button data-gate-resume="" data-lead="" autoFocus className="tt-btn tt-btn-signal touch-hit mt-4" onClick={onResume}>
                Take a seat
              </button>
            )}
            {submitting && <p role="status" className="mt-3 wrap-anywhere">Joining {name}…</p>}
            <div className="mt-4 text-left" onInputCapture={edit} onPasteCapture={edit}>
              {/* The same cells as the join-code box: auto-submit on the last one, legacy 6 on Enter or paste. */}
              <CodeInput hint="Or paste the original invite link here." ref={cells} label="Join code" acceptLengths={[8, 6]} onComplete={(c) => onJoin(c)} error={error || undefined} errorKey={refusals.n} autoFocus={!onResume} />
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-(color:--tt-ink-soft) text-pretty">
              This space has no join code.
              {authMode === "oidc"
                ? " Your team account is required to join."
                : authMode === "open" && !named ? " You'll pick a display name next — no account needed." : ""}
            </p>
            <button data-lead="" className="tt-btn tt-btn-signal touch-hit mt-5" onClick={() => onJoin()}>
              Take a seat
            </button>
            {error && <p id={joinErrorId} role="alert" className="tt-alert mt-3">{error}</p>}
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
export function InviteStrip({ url, passcode, onCopyInvite, copied }: { url: string; passcode: string; onCopyInvite: () => void; copied: boolean }) {
  const copyText = useCopy();
  const linkId = useId();
  const codeId = useId();

  return (
    <div data-testid="invite-strip" data-invite="">
      <label htmlFor={linkId}>
        Invite link
        <span>{passcode ? "The join code is built in; nothing to type." : "Open: anyone with the link can take a seat."}</span>
      </label>
      <div data-invite-row="">
        <input id={linkId} readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
        <button
          type="button"
          data-lead=""
          className="tt-btn tt-btn-piece"
          title={passcode ? "Copies the link with the join code inside, so one click seats them" : "Copies the link to this space"}
          onClick={onCopyInvite}
        >
          {copied ? "Copied" : "Copy invite link"}
        </button>
      </div>
      {passcode && (
        <div data-invite-code="">
          <span id={codeId}>Join code</span>
          {/* Never break the code itself — it is read out loud. */}
          <button type="button" className="tt-btn tt-btn-quiet" aria-describedby={codeId} aria-label={`Copy join code ${passcode}`} onClick={() => void copyText(passcode, "Join code copied")}>
            {passcode}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Renaming and deleting one room. Owners only — closing a room is the
 * facilitator's call because it ends a meeting, while deleting discards one.
 */
export function RoomManageModal({
  org,
  slug,
  room,
  busy,
  runWrite,
  onClose,
  onChanged,
  onError,
}: {
  org: string;
  slug: string;
  room: SessionSummary;
  busy: boolean;
  runWrite: (write: () => Promise<unknown>) => Promise<unknown> | undefined;
  onClose: () => void;
  onChanged: () => void;
  onError: (msg: string) => void;
}) {
  const say = useToast();
  const [title, setTitle] = useState(room.title);
  const [confirming, setConfirming] = useState(false);
  const [renameError, setRenameError] = useState("");
  const titleFieldId = useId();

  const trimmed = title.trim();

  function rename(e: FormEvent) {
    e.preventDefault();
    if (busy || !trimmed || trimmed === room.title) return;
    setRenameError("");
    runWrite(() => api("PATCH", `${spaceApi(org, slug)}/sessions/${room.id}`, { title: trimmed }))?.then(
      () => {
        onChanged();
        say("Room renamed");
        onClose();
      },
      (err: unknown) => {
        const message = err instanceof Error ? err.message : "Could not rename this room.";
        setRenameError(message);
        onError(message);
      },
    );
  }

  function destroy() {
    if (busy) return;
    runWrite(() => api("DELETE", `${spaceApi(org, slug)}/sessions/${room.id}`))?.then(
      () => {
        onChanged();
        say(`${room.title} is gone`);
        onClose();
      },
      (err: unknown) => {
        onError(err instanceof Error ? err.message : "Could not delete this room.");
        setConfirming(false);
      },
    );
  }

  return (
    <Modal title={`Rename or delete ${room.title}`} onClose={onClose} width="26rem">
      <form onSubmit={rename} aria-busy={busy} className="mt-2">
        <label htmlFor={titleFieldId} className={labelClass}>
          Room name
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
        {renameError && <p role="alert" className="mt-2 text-sm text-(color:--tt-stop)">{renameError}</p>}
        <div className="mt-3 flex justify-end">
          <button
            type="submit"
            data-lead={!confirming || undefined}
            className={buttonPrimary}
            disabled={busy || !trimmed || trimmed === room.title}
          >
            Rename
          </button>
        </div>
      </form>

      <div className="my-4 h-px bg-(--tt-line)" />

      <button className={buttonQuiet} disabled={busy} onClick={() => setConfirming(true)}>
        Delete this room…
      </button>
      {confirming && (
        <ConfirmDialog
          title={`Delete ${room.title}?`}
          action="Delete for everyone"
          blocked={busy}
          onConfirm={destroy}
          onCancel={() => setConfirming(false)}
        >
          <Impact rows={[{ icon: "trash", tone: "warn", text: `This deletes ${room.title} and everything estimated or said in it, for everyone. It cannot be undone.` }]} />
        </ConfirmDialog>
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

export function NewSessionModal({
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
            elsewhere in this form: one tab stop, arrow keys,
            the group's name and the selected state all come from the
            platform. The input is only visually hidden, so it keeps its place
            in the tab order and its focus ring lands on the chip. */}
        {/* A legend's own top margin is not laid out inside its fieldset, so
            the fieldset carries the mt-4 the old "Kind" span had. */}
        {/* Arriving from "Start a poker room", the kind is already the
            answer; asking again is a click spent confirming it. */}
        {!isKindChosen && (
        <fieldset className="mt-4 min-w-0 border-0 p-0">
          <legend className={labelClass}>Kind</legend>
          <div className="flex flex-wrap gap-2">
            {kinds.map((k) => (
              <label
                key={k.id}
                className={
                  "group flex max-w-full flex-1 basis-32 cursor-pointer items-center justify-center rounded-(--tt-r-control) px-2.5 py-2.5 text-sm has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-(--tt-focus) " +
                  (kind.id === k.id
                    ? "border border-transparent bg-(--tt-sunken) font-bold text-(color:--tt-ink) shadow-[inset_0_0_0_2px_var(--tt-ink)]"
                    : "border border-(--tt-line-strong) font-semibold text-(color:--tt-ink-soft) hover:bg-(--tt-sunken)")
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
        <p id="session-title-hint" className="mb-4 mt-1 text-[13px] text-(color:--tt-ink-mute)">
          Optional. Left blank, it's called “{defaultTitle}”.
        </p>

        {/* Real radios in a real fieldset: the grouping, the keyboard path and
            the "Deck, House deck, selected" announcement all come from the
            platform. The input is only visually hidden, never display:none,
            so it keeps its place in the tab order. */}
        {(kind.fields ?? []).map((f) => (
          <fieldset key={f.key} className="mt-4 border-0 p-0">
            <legend className={labelClass}>{f.label}</legend>
            {f.source === "decks" && decks.isError && (
              <p role="alert" className="mb-2 text-sm">
                Couldn’t load custom decks.{" "}
                <button type="button" className={buttonQuiet} disabled={decks.isFetching} onClick={() => void decks.refetch()}>Retry decks</button>
              </p>
            )}
            <div className="grid grid-cols-2 gap-2">
              {fieldOptions(f, decks.data ?? []).map((d) => (
                <label
                  key={d.id}
                  className={
                    "cursor-pointer rounded-(--tt-r-control) px-3.5 py-3 text-left has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-(--tt-focus) " +
                    (isChosen(config[f.key], d)
                      ? "border border-transparent bg-(--tt-sunken) shadow-[inset_0_0_0_2px_var(--tt-ink)]"
                      : "border border-(--tt-line-strong) hover:bg-(--tt-sunken)")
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
                    <span className="mt-1 block text-[13px] text-(color:--tt-ink-soft)">{d.caption}</span>
                  ) : (
                  /* The chips size to their words and wrap: a custom deck may
                      hold 8-character ordinals ("smallest", "largerly"), which
                      a fixed-width chip on a nowrap row ran together into an
                      unreadable smear at 375px. */
                  <span className="mt-2 flex flex-wrap gap-0.5">
                    {d.sample.map((v) => (
                      <span
                        key={v}
                        className="flex h-7 min-w-5 items-center justify-center rounded-[4px] border border-(--tt-line) bg-(--tt-surface) px-[3px] font-mono text-xs"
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
                <p id={`${groupName}-${spec.key}-hint`} className="mt-1 text-[13px] text-(color:--tt-ink-mute) text-pretty">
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
                <p id={`${groupName}-${spec.key}-hint`} className="mt-1 text-[13px] text-(color:--tt-ink-mute) text-pretty">
                  {spec.hint}
                </p>
              )}
            </div>
          ))}

        {(kind.toggles ?? []).map((t) => (
          <label key={t.key} className="mt-4 flex items-start gap-3 text-sm text-(color:--tt-ink-soft)">
            <input
              type="checkbox"
              className="tt-check mt-0.5"
              checked={config[t.key] === true}
              onChange={(e) => setConfig({ ...config, [t.key]: e.target.checked })}
            />
            <span>
              <span className="block font-semibold text-(color:--tt-ink)">{t.label}</span>
              {t.hint && <span className="mt-0.5 block text-[13px] text-(color:--tt-ink-mute)">{t.hint}</span>}
            </span>
          </label>
        ))}

        {error && (
          <p id={`${groupName}-error`} role="alert" className="tt-alert mt-4 text-pretty">
            {error}
          </p>
        )}

        {/* Pinned: the body scrolls under it, so Start room is always in reach. */}
        <div data-modal-foot="" className="sticky -bottom-6 -mx-6 -mb-6 mt-6 flex justify-end gap-2.5 border-t border-(--tt-line) bg-(--tt-surface) px-6 py-4">
          <button type="button" className={buttonQuiet} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" data-lead="" className={buttonPrimary} disabled={busy}>
            {busy ? "Starting…" : "Start room"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
