import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import { Link, matchPath, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  ApiError,
  ApiProtocolError,
  errorText,
  NetworkError,
  type Membership,
  type OrgMembership,
  type Person,
  type SessionSummary,
  type SpaceView,
} from "../lib/api";
import { catalogPath, orgPath, pluginsPath, spaceApi, spacePath } from "../lib/paths";
import { kindLabel } from "../lib/kinds";
import { useMe, useAuthMode, NameGate, clearSessionMemory } from "../components/NameGate";
import { isFullAccount } from "../lib/links";
import { CreateOrgDialog } from "../components/CreateOrgDialog";
import { Logo } from "../components/Brand";
import { TtThemeToggle } from "../components/TtThemeToggle";
// Only an org with plugins renders anything here; keep it off the entry chunk.
const PluginChrome = lazy(() =>
  import("../components/PluginChrome").then((m) => ({ default: m.PluginChrome })),
);
import { Avatar } from "../components/Avatar";
import { Felt } from "../components/Felt";
import { VoteDistribution } from "../components/VoteDistribution";
import { JoinCodeBox } from "../components/JoinCodeBox";
import { TtIcon } from "../components/TtIcon";
import { KindChip } from "../components/KindChip";
import { buttonLead, buttonPrimary, buttonQuiet, inputClass } from "../components/Modal";
import { safeDisplayName } from "../lib/displayName";
import {
  CARD_DEAL_MS,
  CARD_HOP_MS,
  DEAL_STAGGER_MS,
  flipStartsAt,
  resultStampsAt,
} from "../lib/motion";
import { resultStats, tally } from "../lib/tally";
import { useMotionPreference } from "../lib/motionPreference";

// Deliberately sessionStorage, not localStorage: an abandoned space name should
// die with the tab rather than greet someone next week. The stamp narrows it
// further, to roughly one sign-in round trip, so a name abandoned at the login
// screen cannot resurface as a space hours later.
const pendingSpaceKey = "parley:pending-space";
const pendingMaxAgeMs = 15 * 60 * 1000;

function readPending(): string | null {
  const raw = sessionStorage.getItem(pendingSpaceKey);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { name, at } = parsed as { name?: unknown; at?: unknown };
    if (typeof name !== "string" || typeof at !== "number") return null;
    if (!Number.isFinite(at) || Date.now() - at > pendingMaxAgeMs) return null;
    return name;
  } catch {
    return null;
  }
}

// Read once and drop it, before anything is sent: a pending name gets exactly
// one attempt, so a failure surfaces as an error to retry by hand rather than
// as a create that fires again on the next mount.
function takePending(): string | null {
  const name = readPending();
  sessionStorage.removeItem(pendingSpaceKey);
  return name;
}

/**
 * One round of planning poker on a small felt, as Carrie sees it: five cards
 * slide out from her end of the table to the seats, turn over in a stagger,
 * and the result names the split. It plays once and rests on the result;
 * Pause holds it mid-move, Replay plays it again.
 *
 * Under reduced motion or Calm it is drawn at rest from the first frame, with
 * no control: there is nothing to pause.
 */
const DEMO_DECK = ["1", "2", "3", "5", "8", "13"];
const DEMO_SEATS = [
  { id: "kyle", name: "Kyle", last: "Brennan", icon: "a-4113030", hue: 200, x: 20, y: 22, yp: 19, side: "r", vote: "5", tilt: -4 },
  { id: "yolanda", name: "Yolanda", last: "Pierce", icon: "a-7060352", hue: 120, x: 80, y: 22, yp: 19, side: "l", vote: "8", tilt: 3 },
  { id: "derek", name: "Derek", last: "Holt", icon: "a-4053021", hue: 280, x: 84, y: 64, yp: 70, side: "l", vote: "5", tilt: -2 },
  { id: "meghan", name: "Meghan", last: "Fischer", icon: "a-8200342", hue: 340, x: 16, y: 64, yp: 70, side: "r", vote: "3", tilt: 5 },
  { id: "carrie", name: "Carrie", last: "Lawson", icon: "a-5220052", hue: 30, x: 50, y: 80, yp: 86, side: "r", vote: "5", tilt: -3 },
] as const;
const DEMO_VOTES = Object.fromEntries(DEMO_SEATS.map((s) => [s.id, s.vote]));
/** The honest result of that hand, in the room's own words. */
const DEMO_RESULT = resultStats(tally(DEMO_VOTES, DEMO_SEATS.map((s) => s.id), DEMO_DECK));
/** Deal order around the table. */
const DEAL_ORDER = ["kyle", "meghan", "carrie", "yolanda", "derek"];
const DEMO_DEAL_STAGGER_MS = DEAL_STAGGER_MS * 2;
const TURN_OFF_MS = 170;
/** Where the cards leave from: Carrie's end of the table, in felt percent. */
const DEAL_FROM = { x: 50, y: 96 };
/**
 * A card slid across cloth slows at a constant rate, so the time to stop
 * grows with the square root of the distance: t = k * sqrt(d), d in felt
 * percent. Carrie's own card leaves her hand (32 away) and takes 453ms; a far corner
 * (about 80) takes about 715.
 */
const DEAL_K = 80;
/** Carrie's own card leaves from her hand, docked under the felt's edge. */
const HAND_FROM_Y = 112;
function dealMs(x: number, y: number, fromY = DEAL_FROM.y): number {
  return Math.round(DEAL_K * Math.sqrt(Math.hypot(x - DEAL_FROM.x, y - fromY)));
}
/** Constant deceleration: position is quadratic in time (ease-out quad). */
const SLIDE_EASE = "cubic-bezier(0.5, 1, 0.89, 1)";
const DEALS = DEMO_SEATS.map((seat) => {
  // Carrie's card waits for her hand 5 to turn edge-on before it lifts.
  const start = DEAL_ORDER.indexOf(seat.id) * DEMO_DEAL_STAGGER_MS + (seat.id === "carrie" ? TURN_OFF_MS : 0);
  const ms = seat.id === "carrie" ? dealMs(seat.x, seat.y, HAND_FROM_Y) : dealMs(seat.x, seat.y);
  return { id: seat.id, start, ms, lands: start + ms };
});
const LANDINGS = DEALS.map((d) => d.lands).sort((a, b) => a - b);
const HAND = ["1", "2", "3", "5", "8", "13"];

function FeltDemo() {
  const { calm } = useMotionPreference();
  const [paused, setPaused] = useState(false);
  const [done, setDone] = useState(false);
  const [run, setRun] = useState(0);
  const playState = paused ? "paused" : "running";
  const flipBase = LANDINGS[LANDINGS.length - 1] + CARD_HOP_MS;
  const revealAt = flipBase;
  // The status line, one state at a time: 0..5 cards down, then revealed.
  const statuses = [
    ...LANDINGS.map((_, k) => ({ text: `Voting · ${k} of 5 down`, from: k === 0 ? 0 : LANDINGS[k - 1], to: LANDINGS[k] })),
    { text: "Voting · 5 of 5 down", from: LANDINGS[LANDINGS.length - 1], to: revealAt },
  ];
  const carrie = DEALS.find((d) => d.id === "carrie")!;
  const anim = (value: string): CSSProperties | undefined => (calm ? undefined : { animation: value, animationPlayState: playState });
  // Carrie's card starts on the hand card's rect, so the 5 travels from her hand
  // into the deal instead of swapping in place.
  const carrieDeal = useRef<HTMLSpanElement>(null);
  const handFive = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const deal = carrieDeal.current;
    const five = handFive.current;
    if (!deal || !five) return;
    const slot = deal.parentElement!.getBoundingClientRect();
    const hand = five.getBoundingClientRect();
    deal.style.setProperty("--fx", `${hand.left + hand.width / 2 - (slot.left + slot.width / 2)}px`);
    deal.style.setProperty("--fy", `${hand.top + hand.height / 2 - (slot.top + slot.height / 2)}px`);
    deal.style.setProperty("--fs", `${five.offsetWidth / deal.offsetWidth}`);
  }, [run]);

  return (
    <div data-demo-wrap className="flex w-full max-w-[640px] flex-col gap-3">
      <div data-demo-cap className="flex min-h-11 items-center gap-3 text-sm text-(color:--tt-ink-soft)">
        <TtIcon name="k-poker" size={16} />
        <span>A planning poker round, as Carrie sees it</span>
        {!calm && (
          <button
            type="button"
            data-demo-toggle
            onClick={() => {
              if (!done) return setPaused((p) => !p);
              setDone(false);
              setPaused(false);
              setRun((r) => r + 1);
            }}
            className={buttonQuiet + " ml-auto inline-flex items-center gap-2"}
          >
            <TtIcon name={done ? "replay" : paused ? "play" : "pause"} size={16} />
            {done ? "Replay" : paused ? "Play" : "Pause"}
          </button>
        )}
      </div>
      <div
        key={run}
        data-demo=""
        data-felt="table"
        role="img"
        aria-label={`A planning poker round on PLAT-412: five teammates play their cards face down, the cards turn over, and the result lands: ${DEMO_RESULT.sentence}`}
      >
        {DEMO_SEATS.map((seat) => {
          const order = DEAL_ORDER.indexOf(seat.id);
          const deal = DEALS[DEMO_SEATS.indexOf(seat)];
          const turn = flipBase + flipStartsAt(order);
          return (
            <div
              key={seat.id}
              data-dseat={seat.side}
              data-you={seat.id === "carrie" ? "" : undefined}
              style={{ "--x": seat.x, "--y": seat.y, "--yp": seat.yp } as CSSProperties}
            >
              <Avatar name={seat.name} hue={seat.hue} icon={seat.icon} size="lg" decorative />
              <span data-dname>{seat.name}</span>
              <span data-dslot style={{ "--tilt": `${seat.tilt}deg` } as CSSProperties}>
                <span
                  data-deal
                  ref={seat.id === "carrie" ? carrieDeal : undefined}
                  style={anim(`${seat.id === "carrie" ? "tt-demo-hand-deal" : "tt-demo-deal"} ${deal.ms}ms ${SLIDE_EASE} ${deal.start}ms both`)}
                >
                  <span data-pcard="face" data-demo-face style={anim(`flip-in var(--dur-flip) linear ${turn + TURN_OFF_MS}ms both`)}>
                    {seat.vote}
                  </span>
                  {!calm && <span data-pcard="back" data-demo-back style={anim(`tt-demo-turn-off ${TURN_OFF_MS}ms cubic-bezier(.55,0,1,.45) ${turn}ms forwards`)} />}
                </span>
              </span>
            </div>
          );
        })}
        <div data-dmid>
          <p data-dstory>
            <span data-ref>PLAT-412</span> Retry failed webhook deliveries
          </p>
          <p data-dstatus>
            {!calm &&
              statuses.map((st, k) => (
                <span key={k} data-status-step style={anim(`tt-window ${Math.max(1, st.to - st.from)}ms linear ${st.from}ms`)}>
                  {st.text}
                </span>
              ))}
          </p>
        </div>
      </div>
      {/* Carrie's hand, docked under the table like the real room; her 5 goes down with her deal. */}
      <div key={`hand-${run}`} data-dhand aria-hidden>
        {HAND.map((v, i) => {
          const fan = { "--r": `${(i - 2.5) * 5}deg`, "--dy": `${Math.abs(i - 2.5) ** 2 * 1.2}px` } as CSSProperties;
          if (v !== "5")
            return (
              <span key={v} data-pcard="face" style={fan}>
                {v}
              </span>
            );
          // The 5 turns edge-on in place; the dashed slot it leaves stays put.
          return (
            <span key={v} data-hand-slot style={fan}>
              <span
                ref={handFive}
                data-pcard="face"
                data-mine=""
                data-played={calm ? "" : undefined}
                style={anim(`tt-hand-play ${TURN_OFF_MS}ms cubic-bezier(.55,0,1,.45) ${carrie.start - TURN_OFF_MS}ms forwards`)}
              >
                {v}
              </span>
            </span>
          );
        })}
      </div>
      {/* The same people strip the room shows, dropping in once the result lands. */}
      <Felt key={`dist-${run}`} variant="slim" aria-hidden style={{ padding: "20px clamp(14px, 3vw, 24px)" }}>
        <VoteDistribution
          votes={DEMO_VOTES}
          voterIds={DEMO_SEATS.map((s) => s.id)}
          deck={DEMO_DECK}
          person={(id) => { const p = DEMO_SEATS.find((s) => s.id === id)!; return { ...p, name: `${p.name} ${p.last}` }; }}
          me="carrie"
          still={calm}
          paused={paused}
          onSettled={() => setDone(true)}
          delay={flipBase + TURN_OFF_MS + resultStampsAt(DEAL_ORDER.length)}
        />
      </Felt>
    </div>
  );
}

/** "From a link to a seat": the three real pieces a newcomer meets, in order. */
function LinkToSeat() {
  const arrow = (
    <li data-step-arrow aria-hidden className="flex text-(color:--tt-ink-mute)">
      <TtIcon name="chev" />
    </li>
  );
  return (
    <section data-steps aria-labelledby="link-to-seat" className="mx-auto flex w-full max-w-[1240px] flex-col gap-4 px-4 pb-10 sm:px-6">
      <h2 id="link-to-seat" className="font-display text-lg font-bold">
        From a link to a seat
      </h2>
      <ol data-steps-card className="tt-card grid gap-4 p-4 sm:p-6">
        <li data-step>
          <span data-lnk className="font-mono text-[13px]">
            <TtIcon name="link" size={16} />
            <span>parley.example/o/acme/s/platform-team#c=K7QM4PXY</span>
          </span>
          <p>Someone shares the invite link. The code is built in.</p>
        </li>
        {arrow}
        <li data-step>
          <span className="flex items-center gap-2.5">
            <Avatar name="Levi" hue={170} icon="a-2601050" size="lg" decorative />
            <span data-mini-name>Levi</span>
          </span>
          <p>You pick a face and type a name.</p>
        </li>
        {arrow}
        <li data-step>
          <Felt variant="flat" className="flex items-center gap-2.5 px-3 py-2">
            <span className="flex">
              <Avatar name="Yolanda" hue={120} icon="a-7060352" size="sm" decorative />
              <Avatar name="Kyle" hue={200} icon="a-4113030" size="sm" decorative />
              <span data-you-ring>
                <Avatar name="Levi" hue={170} icon="a-2601050" size="sm" decorative />
              </span>
            </span>
            <span data-mini-in>You’re in</span>
          </Felt>
          <p>You’re at the table. No account in open mode.</p>
        </li>
      </ol>
    </section>
  );
}

/** Drawn, not typed: a padlock in the KindChip line weight. */
function LockGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
      aria-hidden
    >
      <rect x="2.6" y="6.2" width="8.8" height="6.2" rx="1.2" />
      <path d="M4.6 6.2V4.4a2.4 2.4 0 0 1 4.8 0v1.8" />
    </svg>
  );
}

/**
 * Who is at one open table, in a sentence. Names come from the roster's seat
 * refs; `here` also counts link guests, who are not on the roster, so the
 * remainder is "others" rather than being dropped.
 */
function whoIsHere(session: SessionSummary, members: Person[], meId?: string): string {
  const named = members
    .filter((m) => m.at?.sessionId === session.id)
    .sort((a, b) => Number(b.userId === meId) - Number(a.userId === meId))
    .map((m) => (m.userId === meId ? "You" : safeDisplayName(m.name)));
  const others = Math.max(0, session.here - named.length);
  if (named.length === 0) {
    if (others === 0) return "Nobody at the table yet";
    return `${others} at the table`;
  }
  const shown = named.slice(0, 2);
  const rest = named.length - shown.length + others;
  if (rest === 0) {
    if (shown.length === 1) return shown[0] === "You" ? "You are at the table" : `${shown[0]} at the table`;
    return `${shown[0]} and ${shown[1]} at the table`;
  }
  return `${shown.join(", ")} and ${rest} other${rest === 1 ? "" : "s"} at the table`;
}

/**
 * One face-down card per person with a socket open on the round, dealt in with
 * the table's own deal. A card arriving after load is somebody sitting down:
 * the list refetches, the count grows, and only the new card is dealt, because
 * the ones already on the table keep their keys. Nobody here is drawn as an
 * empty seat — absence as an outline, the same as the table.
 */
const handCap = 6;
function SeatedCards({ here }: { here: number }) {
  if (here === 0) {
    // line-strong, not the `line` DESIGN.md gives an empty seat: at this size
    // a dashed `line` edge is 1.17:1 on the dark surface and all but vanishes.
    // rounded-sm rather than rounded-chip, because 8px on a 22px card rounds
    // it into a lozenge.
    return <span aria-hidden className="h-[30px] w-[22px] shrink-0 rounded-sm border-2 border-dashed border-(--tt-line-strong)" />;
  }
  const shown = Math.min(here, handCap);
  return (
    <span aria-hidden className="flex shrink-0 items-end">
      {Array.from({ length: shown }, (_, i) => (
        <span
          key={i}
          className="-ml-2 flex h-[30px] w-[22px] items-center justify-center rounded-sm border border-(--tt-line-strong) bg-(--tt-card-back) shadow-(--tt-shadow-card-play) first:ml-0"
          style={
            {
              "--rot": `${((i - (shown - 1) / 2) * 5).toFixed(1)}deg`,
              animation: `deal-in ${CARD_DEAL_MS}ms linear ${i * DEAL_STAGGER_MS}ms both`,
            } as CSSProperties
          }
        >
          <span className="h-1.5 w-1.5 rotate-45 border border-(--tt-signal) opacity-55" />
        </span>
      ))}
      {here > handCap && (
        <span className="ml-1.5 font-mono text-[11px] tabular-nums text-(color:--tt-ink-mute)">+{here - handCap}</span>
      )}
    </span>
  );
}

/**
 * A thank-you waiting in a space, said on the landing page: the signed note's
 * paper and its to-you pip edge, upright like the note's own sign-off. Yes or
 * no, never how many. One line always — a slip that folds on a phone is a
 * lump, not a note — so it truncates rather than wraps. The comma is for a
 * screen reader, so the row reads "Platform Team, A thank-you is waiting".
 * The hero has no preceding name to join, so `lead` is false there and the
 * comma is dropped.
 */
function KudoWaitingCue({ className = "", lead = true }: { className?: string; lead?: boolean }) {
  return (
    <span className={"block basis-full " + className}>
      {lead && <span className="sr-only">, </span>}
      <span
        className="block w-fit max-w-full truncate rounded-r-(--tt-r-control) border-l-2 border-(--tt-signal) bg-(--tt-raised) py-px pr-2 pl-1.5 text-[13px] leading-[18px] font-semibold text-(color:--tt-ink-soft) shadow-(--tt-edge-card)"
      >
        A thank-you is waiting
      </span>
    </span>
  );
}

/**
 * The first thing a returning account sees: the table they last sat at, and
 * what is happening on it right now. The list is ordered by the server's
 * last_seen_at, so the first membership is that table — no new endpoint.
 *
 * It reads the space through the same query key the space page uses, so
 * following the link lands on a warm cache. It refetches on a short interval
 * because "two at the table" is a claim about now; a stale count is exactly the
 * disguised state PRODUCT.md rules out. If the read fails the heading and the
 * door still work — the live line is the only thing lost.
 */
function ReturnTable({ space, orgName, meId }: { space: Membership; orgName: string | null; meId?: string }) {
  const headingId = useId();
  const detail = useQuery({
    queryKey: ["space", space.orgSlug, space.slug],
    queryFn: () => api<SpaceView>("GET", spaceApi(space.orgSlug, space.slug)),
    retry: false,
    // A read that failed stops asking: polling a room that 404s or refuses
    // every 15s would only fill the server log. Reloading the page tries again.
    refetchInterval: (q) => (q.state.status === "error" ? false : 15_000),
  });
  // Occupied tables first: a round people are sitting at is the one worth
  // joining. Stable sort, so equal counts keep the server's order.
  const open = (detail.data?.sessions ?? [])
    .filter((s) => s.endedAt === null)
    .sort((a, b) => b.here - a.here)
    .slice(0, 3);
  const members = detail.data?.members ?? [];

  return (
    <section
      aria-labelledby={headingId}
      className="tt-card w-full px-6 py-6 sm:px-8"
    >
      <h1
        id={headingId}
        className="text-balance font-display text-[clamp(1.75rem,5vw,2.4rem)] font-bold leading-[1.1] tracking-[-0.02em] [overflow-wrap:anywhere]"
      >
        {space.name}
      </h1>
      <p className="mt-1.5 text-sm text-(color:--tt-ink-soft)">
        The table you sat at last{orgName ? `, in ${orgName}` : ""}.
      </p>
      {space.kudoWaiting && <KudoWaitingCue className="mt-3" lead={false} />}

      {open.length > 0 && (
        <ul aria-label="Rounds open now" className="mt-5 flex flex-col gap-2">
          {open.map((s, i) => (
            <li key={s.id}>
              <Link
                to={`/session/${s.id}`}
                className="tt-card tt-card-link tt-card-row px-4 py-3"
              >
                <SeatedCards here={s.here} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 font-bold">{s.title || kindLabel(s.kind, s.kindDisplay)}</span>
                  <span className="block text-sm text-(color:--tt-ink-soft)">{whoIsHere(s, members, meId)}</span>
                </span>
                {/* Below sm there is no room for the word, but poker and
                    standup still have to be told apart: the kind's object
                    alone, which names itself to a screen reader. */}
                <span className="shrink-0 sm:hidden">
                  <KindChip kind={s.kind} display={s.kindDisplay} label={false} />
                </span>
                <span className="hidden sm:inline-flex">
                  <KindChip kind={s.kind} display={s.kindDisplay} />
                </span>
                {/* An empty round is a door, not an invitation: nobody is
                    waiting on you, so it does not get the accent's weight. */}
                {/* The first open round is the view's one edged lead (#1183). */}
                <span className={i === 0 ? "tt-btn tt-btn-piece shrink-0 pointer-events-none" : "shrink-0 text-sm font-bold " + (s.here > 0 ? "text-(color:--tt-ink)" : "text-(color:--tt-ink-soft)")}>
                  {s.here > 0 ? "Join" : "Open"}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {detail.isSuccess && open.length === 0 && (
        <p className="mt-5 flex items-center gap-3 text-sm text-(color:--tt-ink-soft)">
          <SeatedCards here={0} />
          No round open. The table is quiet until someone deals.
        </p>
      )}

      <Link to={spacePath(space.orgSlug, space.slug)} className={(open.length > 0 ? buttonQuiet : buttonLead) + " mt-6 inline-flex items-center justify-center max-w-full [overflow-wrap:anywhere]"}>
        Go to {space.name}
      </Link>
    </section>
  );
}

// The App.tsx routes a shared link can name, plus /s/:slug, which the server
// redirects. Anything else on this origin (a bare origin, /api/*) is not one.
const SHARED_LINK_ROUTES = ["/o/:org/s/:slug", "/s/:slug", "/session/:id", "/link"];

function sameOriginPath(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.origin !== window.location.origin) return null;
    if (!SHARED_LINK_ROUTES.some((r) => matchPath(r, u.pathname))) return null;
    return u.pathname + u.search + u.hash;
  } catch {
    return null;
  }
}

type PendingCreate = { name: string; org?: string; accountId?: string; conflict?: boolean };

export function Landing() {
  const navigate = useNavigate();
  const me = useMe();
  const mode = useAuthMode();
  // Signing in leaves the page entirely, so the half-finished thought has to
  // outlive the round trip or the name typed here is gone on the way back.
  const [name, setName] = useState(() => readPending() ?? "");
  const [needName, setNeedName] = useState(false);
  // Only ever asked for once there is a full account to ask about: a
  // signed-out visitor has no memberships and the route would only answer
  // 401, and a link guest is refused it too — that identity belongs to one
  // room, not to a list of spaces.
  const fullAccount = isFullAccount(me.data);
  const mine = useQuery({
    queryKey: ["my-spaces"],
    queryFn: async ({ signal }) => {
      // The oldest supported browsers cannot combine signals with AbortSignal.any.
      const controller = new AbortController();
      const cancelRead = () => controller.abort(signal.reason);
      if (signal.aborted) cancelRead();
      else signal.addEventListener("abort", cancelRead, { once: true });

      const deadline = setTimeout(() => controller.abort(), 10_000);
      try {
        return await api<Membership[]>("GET", "/api/spaces", undefined, undefined, controller.signal);
      } finally {
        clearTimeout(deadline);
        signal.removeEventListener("abort", cancelRead);
      }
    },
    enabled: fullAccount,
    retry: false,
  });
  const spaces = mine.data ?? [];
  // The orgs the caller belongs to, asked alongside the spaces. An empty array
  // is a real answer and a different screen: someone whose identity provider
  // handed them no claim any org here registered has nowhere to put a space,
  // so offering them the create form would only produce a refusal.
  const myOrgs = useQuery({
    queryKey: ["my-orgs"],
    queryFn: () => api<OrgMembership[]>("GET", "/api/orgs"),
    enabled: fullAccount,
    retry: false,
  });
  const orgs = myOrgs.data ?? [];
  const noOrg = fullAccount && myOrgs.isSuccess && orgs.length === 0;
  const [creatingOrg, setCreatingOrg] = useState(false);
  // Which org the list is showing. Null is "all of them", which is what a
  // single-org instance always shows — there is nothing to switch between.
  const [orgFilter, setOrgFilter] = useState<string | null>(null);
  // Where a new space goes, when somebody picked. Left unpicked, it follows
  // the switcher — a create should land in the org on screen — and the picker
  // shows that, so a filter never silently retargets a create.
  // "Start a space" from an org's directory arrives as ?create=<org>: the form
  // is the point of the visit, aimed at the org the person came from.
  // Derived from the URL each render, and only honored for an org the person
  // belongs to: anything else is the ordinary page.
  const [createOrg, setCreateOrg] = useState("");
  const [find, setFind] = useState("");
  const qc = useQueryClient();
  const [error, setError] = useState("");
  // The create is a round trip to somebody's own server, which may be a
  // Raspberry Pi. A control that stays live and silent through it reads as
  // broken even though the latch below makes a second press harmless.
  const [busy, setBusy] = useState(false);
  // A stranger's create is a quiet second path behind "Start a space".
  const [createOpen, setCreateOpen] = useState(false);
  const [canRetry, setCanRetry] = useState(false);
  const [createUncertain, setCreateUncertain] = useState<PendingCreate | null>(null);
  const [checkedSpaces, setCheckedSpaces] = useState(false);
  const pendingCreate = useRef<PendingCreate | null>(null);
  const refreshSpaces = mine.refetch;
  const checkCreatedSpace = useCallback(async (attempt: PendingCreate) => {
    setCheckedSpaces(false);
    // A resumed create may finish while the initial list is still loading.
    await qc.cancelQueries({ queryKey: ["my-spaces"], exact: true });
    if (pendingCreate.current !== attempt) return;
    const result = await refreshSpaces();
    if (pendingCreate.current === attempt) setCheckedSpaces(result.isSuccess);
  }, [qc, refreshSpaces]);
  const fieldId = useId();
  const inviteHelpId = useId();
  const orgFieldId = useId();
  const errorId = useId();
  const findId = useId();
  const panelIdBase = useId();

  // The org a create is sent to. Omitted when the page cannot say — the
  // server then uses the instance's default org, which is what it always did.
  const [searchParams] = useSearchParams();
  const createParam = searchParams.get("create");
  const arrivedFrom = orgs.find((o) => !!createParam && o.slug === createParam) ?? null;
  const soleOrg = orgs.length === 1 ? orgs[0].slug : undefined;
  const targetOrg = createOrg || arrivedFrom?.slug || orgFilter || orgs[0]?.slug;

  // Both the resume effect and the gate can finish the same pending name, and
  // either can win the race. One shared latch makes the loser a no-op while a
  // create is in flight. The gate's onDone creates only from a pending value
  // it consumed — never from the typed name — so releasing the latch after a
  // success cannot reopen a duplicate through that path.
  //
  // Past a successful POST the space exists: if navigate then fails, the latch
  // stays shut so a second press cannot buy another. A clean success releases
  // it (and busy), which is the ordinary in-flight-guard behavior.
  const creating = useRef(false);
  const doCreate = useCallback(
    async (spaceName: string, org?: string, retry?: PendingCreate) => {
      if (creating.current || (pendingCreate.current && pendingCreate.current !== retry)) return;
      creating.current = true;
      setBusy(true);
      setError("");
      setCanRetry(false);
      let address: string;
      try {
        const sp = await api<SpaceView>("POST", "/api/spaces", org ? { name: spaceName, org } : { name: spaceName });
        const slug = /^[a-z0-9-]+$/;
        if (typeof sp?.slug !== "string" || !slug.test(sp.slug) ||
            typeof sp.orgSlug !== "string" || !slug.test(sp.orgSlug)) {
          throw new ApiProtocolError();
        }
        address = spacePath(sp.orgSlug, sp.slug);
      } catch (e) {
        setBusy(false);
        if (retry || e instanceof ApiProtocolError || e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
          const conflict = e instanceof ApiError && e.status === 409 && e.message === "that space name is taken — pick another";
          const attempt = { name: spaceName, org, accountId: me.data?.id, conflict };
          pendingCreate.current = attempt;
          setCreateUncertain(attempt);
          setFind("");
          setOrgFilter("");
          if (retry && e instanceof ApiError && e.status < 500 && !conflict) setError(errorText(e));
          void checkCreatedSpace(attempt);
          creating.current = false;
          return;
        }
        creating.current = false;
        setCanRetry(true);
        setError(errorText(e));
        return;
      }
      // A valid create receipt settles the attempt even if navigation fails.
      pendingCreate.current = null;
      setCreateUncertain(null);
      try {
        navigate(address);
      } catch (e) {
        // The space is real but we could not go there. Refresh the list so it
        // shows up as a link rather than leaving the visitor on a dead page
        // with an error and an inert button.
        //
        // Nothing past a successful POST is the server talking, so there is no
        // authored message to pass on — only one of our own exceptions, whose
        // text names a field rather than a problem. The reader gets the
        // sentence that is true for them; the stack goes to the console for
        // whoever runs the server.
        console.error(e);
        void qc.invalidateQueries({ queryKey: ["my-spaces"] });
        setName("");
        setError("The space was created, but we couldn't open it. Check your spaces for it.");
      }
      creating.current = false;
      setBusy(false);
    },
    [checkCreatedSpace, me.data?.id, navigate, qc],
  );

  function finishChecking(attempt: PendingCreate) {
    if (creating.current || !checkedSpaces || pendingCreate.current !== attempt) return;
    pendingCreate.current = null;
    setCreateUncertain(null);
    setCheckedSpaces(false);
    setError("");
    setName("");
  }

  // Signing in is a full page navigation, so the submit that triggered it never
  // ran. Coming back with a name still pending finishes that create instead of
  // asking for the same click a second time.
  useEffect(() => {
    if (!fullAccount) return;
    // The create lands in an org, and every call against the space afterwards
    // is org-gated — so resuming for an account in no org would silently make
    // them a space they cannot use. Wait for the org answer, then stand down
    // and leave the dead end below to explain it; the name stays in the field
    // to send once somebody has added them.
    if (myOrgs.isPending || noOrg) return;
    const pending = takePending();
    if (pending === null) return;
    // A resumed create has no switcher choice behind it; a single-org account
    // still names its one org, so a member of only a non-default org can
    // finish what they started.
    doCreate(pending, soleOrg);
  }, [fullAccount, myOrgs.isPending, noOrg, doCreate, soleOrg]);

  // A pasted invite is not a space name. One from this instance is opened as
  // typed, fragment and all, since the passcode rides in it; one from anywhere
  // else is refused rather than minted into a space called "https://…".
  const typedLink = /^https?:\/\//i.test(name.trim());
  const ownPath = typedLink ? sameOriginPath(name.trim()) : null;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (typedLink) {
      if (ownPath) navigate(ownPath);
      else setError("That's not a Parley space link. To join a teammate's space, open the link they sent you.");
      return;
    }
    if (!fullAccount) {
      sessionStorage.setItem(
        pendingSpaceKey,
        JSON.stringify({ name: name.trim(), at: Date.now() }),
      );
      setNeedName(true);
      return;
    }
    doCreate(name.trim(), targetOrg);
  }

  // Until both answers are in, the page cannot know which of its two faces is
  // true. `data ?? []` used to read "still loading" as "no spaces", so every
  // signed-in load dealt the stranger's hand, printed the pitch, and then tore
  // both down a round trip later.
  const settling =
    me.isPending || (fullAccount && (mine.isPending || myOrgs.isPending));

  // Grouped by org, in the switcher's order, because a slug is only unique
  // inside one org: two orgs can each have a "platform-team", and a flat list
  // would show the same name twice with nothing to tell them apart.
  const needle = find.trim().toLowerCase();
  const shown = spaces.filter(
    (sp) =>
      (!orgFilter || sp.orgSlug === orgFilter) &&
      (!needle || sp.name.toLowerCase().includes(needle)),
  );
  const orgName = (slug: string) => orgs.find((o) => o.slug === slug)?.name ?? slug;
  // One panel per org the page is showing — hung off the org memberships, so
  // an org with no spaces of yours still has a panel to carry its directory
  // door. Orgs a space names that the org list did not (a failed org read)
  // still get a panel under their slug rather than hiding the space.
  const panelSlugs = [
    ...new Set([
      ...orgs.map((o) => o.slug),
      ...spaces.map((sp) => sp.orgSlug),
    ]),
  ].filter((slug) => !orgFilter || slug === orgFilter);
  const known = spaces.length > 0;
  // The stranger's page is for someone deciding: signed out, or an account
  // whose list answered and was empty. Everyone else — a full account still
  // loading, one whose list failed, one with tables — gets the signed-in
  // shell from the first paint, because swapping the narrow centered column
  // for the wide top-aligned one once the list lands was the page's biggest
  // layout shift, and a failed read is not evidence of having no tables.
  const stranger = !fullAccount || (mine.isSuccess && !known);
  const wide = !stranger;
  const multiOrg = orgs.length > 1;
  const guestRoomId = me.data?.linkSessionId;
  const oidc = mode.data?.mode === "oidc";
  // Past a handful the list outgrows a glance, and typing four letters beats
  // scrolling for the one you want.
  const findable = spaces.length > 6;

  return (
    <div data-world="tabletop" data-landing className="flex min-h-dvh flex-col">
      {/* One header row: the brand, the outside links and the theme. In the
          flow, so nothing on the page can sit under it at any width. */}
      <header data-lp-top className="flex min-h-14 items-center gap-2 px-4">
        <Link to="/" data-brand className="inline-flex min-h-11 items-center gap-2.5 font-display text-lg font-bold tracking-[-0.02em]">
          <Logo size={26} />
          Parley
        </Link>
        <span className="flex-1" />
        <a className="tt-btn tt-btn-ghost max-sm:hidden! text-(color:--tt-ink-soft)" href="https://www.letsparley.io">
          Docs
        </a>
        <a className="tt-btn tt-btn-ghost max-sm:hidden! text-(color:--tt-ink-soft)" href="https://github.com/lets-parley/parley">
          Source
        </a>
        <TtThemeToggle />
      </header>

      {/* text-center used to cascade from here into every paragraph. Prose
          reads left; only the lockup and the CTA row are centered. A returning
          account's page is a list to act on, so it is top-aligned: a centered
          column re-centered itself on every filter click. */}
      <main
        data-hero={!settling && stranger && !guestRoomId && !arrivedFrom ? "" : undefined}
        className={
          "mx-auto flex w-full flex-1 flex-col items-center gap-7 px-4 py-6 sm:px-6 " +
          (wide ? "max-w-6xl justify-start pt-16 sm:pt-20" : "max-w-2xl justify-center")
        }
      >

        {/* The wordmark lives in the header row; this is the pitch. */}
        <div className={"flex flex-col gap-3 " + (wide ? "items-start self-stretch" : "items-center")}>
          {!settling && arrivedFrom && !guestRoomId && (
            <>
              <Link to={orgPath(arrivedFrom.slug)} className="tt-link self-center text-sm">
                Back to {arrivedFrom.name} spaces
              </Link>
              <h1 className="text-balance font-display text-[clamp(1.75rem,5vw,2.5rem)] font-bold leading-[1.1] tracking-[-0.02em]">
                Start a space in {arrivedFrom.name}
              </h1>
            </>
          )}
          {!settling && stranger && !guestRoomId && !arrivedFrom && (
            <h1 className="max-w-[18ch] text-balance text-center font-display text-[clamp(2rem,6vw,3.25rem)] font-bold leading-[1.05] tracking-[-0.02em]">
              Name a table. Share the link. Start the round.
            </h1>
          )}
        </div>

        {/* A link guest is not deciding whether to sign up — they already have a
            seat somewhere. Naming that, with the way back, beats leaving them to
            guess why the space list and the pitch below don't apply to them. */}
        {guestRoomId && (
          <p className="max-w-md text-(color:--tt-ink-soft) text-pretty">
            You're here as a guest, from a link — this page is for accounts, not
            your table.{" "}
            <Link to={`/session/${guestRoomId}`} className="tt-link">
              Back to your room
            </Link>
          </p>
        )}

        {/* The pitch is for someone deciding. Someone with spaces already decided,
            and their list should not sit below an advertisement for it. */}
        {!settling && stranger && !guestRoomId && !arrivedFrom && (
          <p className="max-w-[68ch] text-pretty text-center text-(color:--tt-ink-soft)">
            Planning poker, daily standups and kudos for your team, at your table.
          </p>
        )}

        {!settling && stranger && !guestRoomId && !arrivedFrom && <JoinCodeBox />}

        {/* Who the server thinks you are, and the way out. Without it a shared
            machine, or a second account, has no door on this page — the space
            list just silently belongs to somebody else. */}
        {fullAccount && me.data && !guestRoomId && (
          <p
            className={
              "flex items-center gap-3 text-sm text-(color:--tt-ink-soft) " + (wide ? "self-stretch" : "")
            }
          >
            <Avatar name={me.data.name} hue={me.data.avatarHue} icon={me.data.avatarIcon} size="sm" decorative />
            <span>
              {oidc ? "Signed in as " : "Seated as "}
              <span className="font-bold text-(color:--tt-ink)">{safeDisplayName(me.data.name)}</span>
            </span>
            {/* Open mode has no sign-out: ending the seat there strands its spaces. */}
            {oidc && (
              <button
                type="button"
                className={buttonQuiet + ""}
                onClick={async () => {
                  // The cookie and its token row go; the identity provider's own
                  // session is untouched, so this is "Sign out", not "everywhere".
                  try {
                    await api("DELETE", "/api/me");
                  } finally {
                    clearSessionMemory();
                    window.location.href = "/";
                  }
                }}
              >
                Sign out
              </button>
            )}
          </p>
        )}

        {/* Signing in is the only way to a space list, and until now the only
            door to it was the create form — so someone who already has spaces
            had to pretend to make a new one to reach their own. */}
        {mode.data?.mode === "oidc" && !fullAccount && !guestRoomId && !me.isLoading && (
          <a href="/auth/login?next=%2F" className={buttonPrimary + " inline-flex items-center justify-center text-center"}>
            Sign in
          </a>
        )}

        {!guestRoomId && noOrg && (
          <section
            aria-label="No org yet"
            className="tt-card w-full max-w-md px-5 py-4"
          >
            <h2 className="font-display text-xl">You're signed in, but not in an org yet</h2>
            {mode.data?.mode === "oidc" ? (
              <>
                <p className="mt-2 text-sm text-(color:--tt-ink-soft) text-pretty">
                  Spaces live inside an org, and your account isn't in one. Create
                  your own to start on your own, or wait for someone to add you.
                </p>
                <button type="button" className={buttonPrimary + " mt-3"} onClick={() => setCreatingOrg(true)}>
                  Create an org
                </button>
              </>
            ) : (
              <p className="mt-2 text-sm text-(color:--tt-ink-soft) text-pretty">
                Spaces live inside an org, and your account isn't in one. Ask an
                administrator to add you — they map your identity provider's groups
                onto the orgs on this instance.
              </p>
            )}
            {creatingOrg && <CreateOrgDialog onClose={() => setCreatingOrg(false)} />}
            <p className="mt-3 text-sm text-(color:--tt-ink-soft) text-pretty">
              Signed in as <span className="font-bold">{me.data?.name}</span>.
            </p>
          </section>
        )}

        {!guestRoomId && !noOrg && (
          <>
            {mine.isError && (
              <p className="flex items-center gap-3 text-sm text-(color:--tt-ink-soft)">
                Couldn't load your spaces.
                <button type="button" className={buttonQuiet} onClick={() => mine.refetch()}>
                  Try again
                </button>
              </p>
            )}

            {/* Past lg the page is two columns: the table you are going back
                to and the create form on the left, every space you have on the
                right. One column there left most of a wide screen empty. The
                list is placed on the grid explicitly, so the DOM can run hero,
                form, list — the order the left column is read and tabbed in —
                without the list moving. Below lg there is one column and no
                order-* reshuffling: what is read first, tabbed first and seen
                first stay the same thing (WCAG 1.3.2), at the cost of the list
                sitting under the form on a phone. The base template is
                minmax(0,1fr), not auto, so one long unbroken space name wraps
                instead of widening the page past the viewport (1.4.10). For a
                stranger the wrapper is `contents` and changes nothing. */}
            <div
              className={
                wide
                  ? "grid w-full grid-cols-[minmax(0,1fr)] items-start gap-7 lg:grid-cols-[minmax(0,7fr)_minmax(0,6fr)] lg:grid-rows-[auto_1fr]"
                  : "contents"
              }
            >
              {known && (
                <ReturnTable space={spaces[0]} orgName={multiOrg ? orgName(spaces[0].orgSlug) : null} meId={me.data?.id} />
              )}

              {/* The same two blocks the answer will fill, where it will fill
                  them, so nothing moves when it lands. */}
              {fullAccount && settling && (
                <>
                  <div aria-hidden className="tt-card flex h-56 flex-col gap-3 p-6 lg:col-start-1 lg:row-start-1">
                    <span className="h-9 w-2/3 rounded-(--tt-r-control) bg-(--tt-sunken)" />
                    <span className="h-4 w-1/2 rounded-(--tt-r-control) bg-(--tt-sunken)" />
                  </div>
                  <div aria-hidden className="tt-card flex flex-col gap-2 p-3 lg:col-start-2 lg:row-span-2 lg:row-start-1">
                    <span className="h-9 rounded-(--tt-r-control) bg-(--tt-sunken)" />
                    <span className="h-9 rounded-(--tt-r-control) bg-(--tt-sunken)" />
                    <span className="h-9 w-2/3 rounded-(--tt-r-control) bg-(--tt-sunken)" />
                  </div>
                </>
              )}

              <div className={wide ? "flex flex-col gap-4 lg:col-start-1 lg:row-start-2" : "contents"}>
                {/* Worth saying until the list says it for them: once someone has
                    a few tables they know how they got there. Above the form,
                    because a joiner reads down to the first field and stops. */}
                {!settling && !arrivedFrom && spaces.length <= 1 && (
                  <p className={"text-pretty text-sm text-(color:--tt-ink-soft) " + (wide ? "self-stretch px-1" : "max-w-md self-center text-center")}>
                    Joining a teammate? Open the link they sent you.
                  </p>
                )}

                {!settling && stranger && !createOpen && !arrivedFrom && !name && !error && (
                  <p data-second className="flex flex-wrap items-center gap-3">
                    <span className="text-sm font-semibold text-(color:--tt-ink-soft)">Setting one up?</span>
                    <button
                      type="button"
                      aria-expanded={false}
                      onClick={() => setCreateOpen(true)}
                      className={buttonQuiet + " inline-flex items-center gap-2"}
                    >
                      <TtIcon name="plus" size={16} />
                      Start a space
                    </button>
                  </p>
                )}
                {!settling && (!stranger || createOpen || !!arrivedFrom || !!name || !!error) && (
                  <form
                    onSubmit={submit}
                    data-create={stranger && !arrivedFrom ? "inline" : "panel"}
                    className={
                      "flex w-full flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end " +
                      (stranger && !arrivedFrom ? "max-w-[440px]" : "tt-card self-center p-5")
                    }
                  >
                    <div className="min-w-0 flex-1 sm:min-w-48">
                      <label htmlFor={fieldId} className="mb-2 block text-sm font-bold text-(color:--tt-ink)">
                        {known ? "New space" : "Name your space"}
                      </label>
                      <input
                        id={fieldId}
                        autoFocus={createOpen || !!arrivedFrom}
                        name="space-name"
                        autoComplete="off"
                        className={inputClass}
                        value={name}
                        onChange={(e) => {
                          setName(e.target.value);
                          setError("");
                        }}
                        placeholder="e.g. Platform Team"
                        maxLength={64}
                        aria-invalid={error && canRetry ? true : undefined}
                        aria-describedby={error ? errorId : stranger && !ownPath ? inviteHelpId : undefined}
                      />
                    </div>
                    {/* Which org it lands in, always in view with several:
                        a sentence under the form was easy to miss, and a
                        switcher click changed the answer without a word. */}
                    {fullAccount && multiOrg && (
                      <div className="sm:w-40">
                        <label htmlFor={orgFieldId} className="mb-2 block text-sm font-bold text-(color:--tt-ink)">
                          Org
                        </label>
                        <select
                          id={orgFieldId}
                          className={inputClass}
                          value={targetOrg}
                          onChange={(e) => setCreateOrg(e.target.value)}
                        >
                          {orgs.map((o) => (
                            <option key={o.slug} value={o.slug}>
                              {o.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <button
                      type="submit"
                      className={buttonPrimary + " shrink-0"}
                      disabled={!name.trim() || busy || (createUncertain !== null && !ownPath)}
                    >
                      {busy ? "Creating…" : ownPath ? "Open that space" : "Create a space"}
                    </button>
                    {stranger && !ownPath && (
                      <p id={inviteHelpId} className="text-sm text-(color:--tt-ink-soft) sm:basis-full">
                        You’ll get a link and a passcode to share.
                      </p>
                    )}
                  </form>
                )}

                {createUncertain && (
                  <div className="tt-alert flex flex-wrap items-center gap-3">
                    <p role="alert">
                      {createUncertain.conflict
                        ? "That name is already in use in the same org. Check your spaces for it."
                        : "Your space may have been created. Check your spaces for it."}
                    </p>
                    <button type="button" className={buttonQuiet + " font-bold"} onClick={() => void checkCreatedSpace(createUncertain)} disabled={mine.isFetching || busy}>
                      Refresh your spaces
                    </button>
                    {checkedSpaces && createUncertain.org && createUncertain.accountId && createUncertain.accountId === me.data?.id && !createUncertain.conflict && (
                      <button type="button" className={buttonQuiet + " font-bold"} disabled={busy || mine.isFetching}
                        onClick={() => void doCreate(createUncertain.name, createUncertain.org, createUncertain)}>
                        Retry the same create
                      </button>
                    )}
                    {checkedSpaces && (
                      <button type="button" className={buttonQuiet} onClick={() => finishChecking(createUncertain)} disabled={busy || mine.isFetching}>
                        Done checking
                      </button>
                    )}
                  </div>
                )}
                {error && (
                  <p id={errorId} role="alert" className="tt-alert flex items-center gap-3">
                    <span>{error}</span>
                    {canRetry && (
                      <button
                        type="button"
                        className={buttonQuiet + " font-bold"}
                        onClick={() => doCreate(name.trim(), targetOrg)}
                        disabled={!name.trim() || busy}
                      >
                        Try again
                      </button>
                    )}
                  </p>
                )}

              </div>

              <div className={wide ? "lg:col-start-2 lg:row-span-2 lg:row-start-1" : "contents"}>
                {!settling && !arrivedFrom && (known || orgs.length > 0) && (
                  <div className="flex w-full flex-col gap-4">
                    {(multiOrg || findable) && (
                      <div className="flex flex-wrap items-center gap-3">
                        {multiOrg && (
                          /* A filter, not navigation: pressing one changes what
                             this page shows and goes nowhere. Every state keeps
                             the same box so the row never reflows under the
                             pointer. */
                          <div
                            role="group"
                            aria-label="Show spaces from"
                            data-btn-group=""
                          >
                            {[{ slug: null as string | null, name: "All orgs" }, ...orgs].map((o) => {
                              const on = orgFilter === o.slug;
                              return (
                                <button
                                  key={o.slug ?? ""}
                                  type="button"
                                  aria-pressed={on}
                                  onClick={() => setOrgFilter(o.slug)}
                                  className="tt-btn"
                                >
                                  {o.name}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {findable && (
                          <div className="min-w-48 flex-1">
                            <label htmlFor={findId} className="sr-only">
                              Find a space
                            </label>
                            <input
                              id={findId}
                              type="search"
                              autoComplete="off"
                              className={inputClass}
                              value={find}
                              onChange={(e) => setFind(e.target.value)}
                              onKeyDown={(e) => {
                                // Enter opens the first match as drawn — the
                                // top row of the top panel, the most recent of
                                // that org — which is the whole point of typing
                                // four letters. No arrow-key roving: tabbing
                                // down the list already does that.
                                const first = panelSlugs
                                  .map((slug) => shown.find((sp) => sp.orgSlug === slug))
                                  .find((sp) => sp !== undefined);
                                if (e.key === "Enter" && first) {
                                  e.preventDefault();
                                  navigate(spacePath(first.orgSlug, first.slug));
                                }
                              }}
                              placeholder="Find a space"
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {/* One panel per org: its name, its spaces, and the doors that
                        belong to it — the directory, and the plugin surface for an
                        admin. Those doors used to float in two separate navs under
                        the list, detached from the org they opened. */}
                    {panelSlugs.map((slug) => {
                      const rows = shown.filter((sp) => sp.orgSlug === slug);
                      // A tag every row repeats carries no information.
                      const mixedLocks = rows.some((sp) => sp.protected) && rows.some((sp) => !sp.protected);
                      const org = orgs.find((o) => o.slug === slug);
                      // A filtered-out panel is noise; one with no spaces at all
                      // stays, because its directory door is how that member
                      // finds a room nobody sent them.
                      if (needle && rows.length === 0) return null;
                      const title = orgName(slug);
                      const headingId = `${panelIdBase}-${slug}`;
                      const named = multiOrg || org?.role === "admin";
                      // Without a visible name or a list there is no header
                      // row; Browse sits in the body copy instead.
                      const header = named || rows.length > 0;
                      return (
                        <section
                          key={slug}
                          aria-labelledby={headingId}
                          data-spaces-panel
                          className="tt-card"
                        >
                          <div className={header ? "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 pt-3" : "sr-only"}>
                            {/* On a one-org instance with no admin the org's
                                name tells a member nothing ("Default"), so it
                                names the panel for a screen reader only. */}
                            <h2
                              id={headingId}
                              className={"font-display text-[15px] font-bold" + (named ? "" : " sr-only")}
                            >
                              {title}
                            </h2>
                            {org && header && (
                              <span className="ml-auto flex items-center gap-4 text-sm">
                                <Link
                                  to={orgPath(slug)}
                                  aria-label={`Browse ${title}`}
                                  className="tt-link py-1!"
                                >
                                  Browse
                                </Link>
                                {org.role === "admin" && (
                                  <Link
                                    to={pluginsPath(slug)}
                                    aria-label={`Plugins in ${title}`}
                                    className="tt-link py-1!"
                                  >
                                    Plugins
                                  </Link>
                                )}
                                {org.role === "admin" && (
                                  <Link
                                    to={catalogPath}
                                    className="tt-link py-1!"
                                  >
                                    Catalog
                                  </Link>
                                )}
                              </span>
                            )}
                          </div>
                          {/* A plugin's nav slot for this org. Collapses when the
                              slot renders nothing, so an instance with no plugins
                              does not pay a gap for one. */}
                          {org && (
                            <div className="px-5 pt-3 empty:hidden">
                              <Suspense fallback={null}>
                                <PluginChrome slot="nav" orgSlug={slug} />
                              </Suspense>
                            </div>
                          )}
                          {rows.length > 0 ? (
                            <ul aria-label={`Your spaces in ${title}`} className="flex flex-col gap-0.5 p-2">
                              {rows.map((sp) => (
                                <li key={sp.orgSlug + "/" + sp.slug}>
                                  <Link
                                    to={spacePath(sp.orgSlug, sp.slug)}
                                    className="flex flex-wrap items-start justify-between gap-x-3 rounded-(--tt-r-control) px-3 py-2.5 font-bold hover:bg-(--tt-sunken)"
                                  >
                                    {/* items-start: the glyphs on the right keep
                                        to the name's first line whether or not
                                        a cue sits under it. The cue is read
                                        right after the name but laid on a line
                                        of its own, under the glyphs too, so it
                                        has the row's whole width at 320px. */}
                                    <span className="line-clamp-2 min-w-0 flex-1 basis-0 [overflow-wrap:anywhere]">{sp.name}</span>
                                    {sp.kudoWaiting && <KudoWaitingCue className="order-last mt-1" />}
                                    {/* The hero's language, one card deep: a
                                        face-down card when someone is at an
                                        open round, an empty seat when a round
                                        is open with nobody at it. The words go
                                        to a screen reader; the card is decor. */}
                                    {(sp.open ?? 0) > 0 && (
                                      <span className="ml-auto flex h-6 shrink-0 items-center self-start">
                                        <SeatedCards here={(sp.here ?? 0) > 0 ? 1 : 0} />
                                        <span className="sr-only">
                                          , round open
                                          {(sp.here ?? 0) > 0 ? `, ${sp.here} at the table` : ""}
                                        </span>
                                      </span>
                                    )}
                                    {sp.protected && mixedLocks && (
                                      <span className="flex h-6 shrink-0 items-center gap-1.5 self-start text-(color:--tt-ink-mute)">
                                        <LockGlyph />
                                        <span className="font-display text-[11px] font-normal">
                                          <span className="sr-only">, </span>join code
                                        </span>
                                      </span>
                                    )}
                                  </Link>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            // A list that failed to load says so once, above;
                            // repeating "none here" in every panel would claim
                            // an answer the page never got.
                            !mine.isError && <p className="px-5 py-4 text-sm text-(color:--tt-ink-soft)">
                              No tables of yours here yet.{" "}
                              {org && !header ? (
                                <Link
                                  to={orgPath(slug)}
                                  aria-label={`Browse ${title}`}
                                  className="tt-link"
                                >
                                  Browse
                                </Link>
                              ) : (
                                "Browse"
                              )}{" "}
                              to find your team's, or name one.
                            </p>
                          )}
                        </section>
                      );
                    })}
                    {/* Mounted before it has anything to say: a live region
                        that appears already holding its text is often not
                        announced at all (WCAG 4.1.3). empty:sr-only takes the
                        silent one out of the flow without leaving the tree. */}
                    <p role="status" className="px-1 text-sm text-(color:--tt-ink-soft) empty:sr-only">
                      {needle && shown.length === 0 ? `No space of yours matches “${find.trim()}”.` : ""}
                    </p>
                  </div>
                )}
              </div>

            </div>
          </>
        )}

        {needName && (
          <NameGate
            because={name.trim() ? `Pick a name for ${name.trim()}` : undefined}
            // Escape and the ✕ both land here. Without it the dialog closes, the
            // gate believes itself open, and the button that raised it goes dead.
            onCancel={() => {
              setNeedName(false);
              sessionStorage.removeItem(pendingSpaceKey);
            }}
            onDone={() => {
              setNeedName(false);
              // Create only from a pending value this handler consumed. The typed
              // name in React state is not a second source of truth: after the
              // resume effect has already taken the pending slot, falling back to
              // `name` would POST again and mint a duplicate space.
              const pending = takePending();
              if (pending === null) return;
              doCreate(pending);
            }}
          />
        )}
        {/* After the pitch and the join code in reading order; at width the
            grid lifts it into the right-hand column. */}
        {!settling && stranger && !arrivedFrom && <FeltDemo />}
      </main>

      {!settling && stranger && !guestRoomId && !arrivedFrom && <LinkToSeat />}

      {/* A stranger had no way to learn more and no exit. These are the things
          that exist and are checkable — docs, source, license, releases.
          Nothing here claims adoption, customers or benchmarks, because none
          exist. Outside main, so it is the page's contentinfo landmark. */}
      <footer className="flex flex-wrap items-center justify-center gap-x-5 px-4 pb-6 pt-2 text-[13px] font-semibold text-(color:--tt-ink-soft)">
        <span className="py-2">Self-hosted · one binary, your database</span>
        <a className="tt-link inline-block py-2!" href="https://www.letsparley.io">
          Documentation
        </a>
        <a className="tt-link inline-block py-2!" href="https://github.com/lets-parley/parley">
          Source · MIT
        </a>
        <a className="tt-link inline-block py-2!" href="https://github.com/lets-parley/parley/releases">
          Releases
        </a>
      </footer>
    </div>
  );
}
