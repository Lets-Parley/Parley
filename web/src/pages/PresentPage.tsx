import { useDocumentTitle, useTheme } from "../lib/ui";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useSession, type ReactionFeed, type ReceivedReaction } from "../lib/useSession";
import { api, type Envelope, type Me, type Person } from "../lib/api";
import { useFanReflow } from "../lib/fanMotion";
import type { ConnectionStatus } from "../lib/socket";
import { focusedParentId, splitFanOf, storyName } from "../lib/splitFan";
import { StoryTree } from "../components/StoryTree";
import { listNames, safeDisplayName } from "../lib/displayName";
import { faceOf } from "../components/Table";
import { FRAME_MS, RESULT_BEAT_MS, batonFlight, GRAVITY, fadeInRamp, fallFrames, flipPlan, motionReduced, springSettle, squash } from "../lib/motion";
import { useRemaining } from "./StandupRoom";
import { sessionTally } from "../lib/derive";
import { resultStats, tally } from "../lib/tally";
import { spacePath } from "../lib/paths";
import { Seat } from "../components/Seat";
import { Avatar } from "../components/Avatar";
import { CardFace, PlayingCard, type CardState } from "../components/PlayingCard";
import { TtIcon } from "../components/TtIcon";
import { Logo } from "../components/Brand";
import { ThrowsProvider } from "../components/Throws";
import { blockerCount, countedEntries, roundTally, SEAT_LABEL } from "../lib/standupTally";

type Kind = "poker" | "standup";

/** Plays one keyframe per FRAME_MS on `el`; nothing under reduced motion. */
function play(el: Element | null | undefined, frames: Keyframe[], delay = 0) {
  if (!el || motionReduced() || typeof el.animate !== "function") return;
  el.animate(frames, { duration: frames.length * FRAME_MS, delay, easing: "linear", fill: "backwards" });
}

/**
 * Dropped from `h` px, bounced on gravity until it rests, squashed on landing.
 * Unpainted until its own fall starts (the first frames fade it in as it
 * falls), so nothing hangs in the air waiting its turn.
 */
function drop(el: Element | null | undefined, h: number, delay: number, squashBy = 0.08) {
  if (!el || motionReduced()) return undefined;
  const ys = fallFrames(h);
  // The fade eases open over ten frames, or the whole fall if it is shorter,
  // so a short drop is fully opaque by its last frame instead of popping.
  const fade = fadeInRamp(ys.length);
  play(el, ys.map((y, i) => ({ translate: `0 ${y.toFixed(2)}px`, opacity: fade[i] })), delay);
  return squashBy ? setTimeout(() => void squash(el, { amount: squashBy }), delay + ys.length * FRAME_MS) : undefined;
}

/** When something dropped from `h` px first touches down, in ms. */
const touchdownMs = (h: number) => fallFrames(h).findIndex((y) => y >= 0) * FRAME_MS;

/** Fallen through the felt under gravity, fading as it goes: a block leaving the table. */
function sink(el: Element | null | undefined, depth = 90, g = GRAVITY) {
  const T = Math.sqrt((2 * depth) / g);
  const n = Math.max(2, Math.ceil(T / (FRAME_MS / 1000)));
  play(
    el,
    Array.from({ length: n + 1 }, (_, i) => {
      const y = 0.5 * g * ((i / n) * T) ** 2;
      return { translate: `0 ${y.toFixed(2)}px`, opacity: 1 - (y / depth) ** 1.5 };
    }),
  );
  return (n + 1) * FRAME_MS;
}

/** A tab this page did not open refuses window.close(); fall back to the room. */
function leave(to: string, navigate: (to: string) => unknown) {
  window.close();
  setTimeout(() => {
    if (!window.closed) void navigate(to);
  }, 250);
}

const NO_REACTIONS: ReceivedReaction[] = [];



/**
 * A read-only view of a room for a shared screen or a meeting's main stage.
 * It depends on nothing but the session id and the envelope every participant
 * is already sent, so it can never show more than a seat at the table would.
 * `?kind=poker|standup` shapes the page only until the room loads; the room's
 * own kind wins after. Opened from a room (no `id` prop, so not the Meet
 * stage), Exit or Escape closes the tab and falls back to the room.
 */
export function PresentPage({ id: given }: { id?: string } = {}) {
  const params = useParams();
  const [search] = useSearchParams();
  const id = given ?? params.id ?? "";
  const session = useSession(id);
  // Who is looking: their own face stays visible in a crowded histogram column.
  const [meId, setMeId] = useState<string>();
  useEffect(() => {
    let live = true;
    api<Me>("GET", "/api/me").then(
      (m) => live && setMeId(m.id),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  useDocumentTitle(session.data ? `${session.data.title} - Parley` : undefined);
  // This page has no theme control. useTheme is what copies the saved
  // light/dark choice onto <html>; a direct load otherwise follows the OS.
  useTheme();
  return (
    <PresentView
      env={session.data}
      isLoading={session.isLoading}
      status={session.status}
      kindHint={search.get("kind")}
      roomUrl={given ? null : `/session/${encodeURIComponent(id)}`}
      meId={meId}
      reactions={session.reactions}
      catchUp={session.catchUp}
    />
  );
}

/**
 * The shared screen itself, from a room envelope. `roomUrl` is where Exit
 * falls back to; null on the Meet stage, which has no Exit.
 */
export function PresentView({
  env, isLoading = false, status, kindHint = null, roomUrl, meId, reactions = NO_REACTIONS, catchUp = null,
}: {
  env: Envelope | undefined; isLoading?: boolean; status: ConnectionStatus; kindHint?: string | null; roomUrl: string | null; meId?: string;
  /** Throws as the room's stage receives them; drawn only while the room allows throws. */
  reactions?: ReactionFeed | ReceivedReaction[];
  /** The snapshot that caught this view up after the latest reconnect. */
  catchUp?: Envelope | null;
}) {
  const kind: Kind = (env?.kind ?? kindHint) === "standup" ? "standup" : "poker";
  const exitable = roomUrl !== null;
  const navigate = useNavigate();
  useEffect(() => {
    if (!exitable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) leave(roomUrl!, navigate);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [exitable, roomUrl, navigate]);
  const exitLink = exitable ? (
    <a
      data-lead=""
      className="tt-btn tt-p-exit"
      href={roomUrl!}
      onClick={(e) => {
        e.preventDefault();
        leave(roomUrl!, navigate);
      }}
    >
      <TtIcon name="door" />
      Exit
    </a>
  ) : null;

  const brand = (
    <span className="tt-p-logo" aria-hidden="true">
      <Logo size={22} />
    </span>
  );
  if (isLoading || !env) {
    return (
      <main data-world="tabletop" data-present data-kind={kind}>
        <Head exit={exitLink} />
        <section className="tt-p-table" aria-label="Room">
          <div className="tt-p-center">
            <div className="tt-p-count" role={isLoading ? "status" : "alert"}>
              <div className="tt-p-big tt-p-msg">{isLoading ? "Pulling up a chair…" : "This room can't be shown"}</div>
              {!isLoading && <div className="tt-p-csub">The link may be old, or the room was removed. Open it again from the room.</div>}
            </div>
          </div>
        </section>
        <footer className="tt-p-foot">
          <div className="tt-p-where">
            {brand}
            <span className="tt-p-room">Parley</span>
          </div>
        </footer>
      </main>
    );
  }
  const live = status === "live";
  return (
    <main data-world="tabletop" data-present data-kind={kind}>
      {/* The room's own stage and engine; `present` draws without menus or announcements, and a shared screen has no "you" to ring. */}
      <ThrowsProvider sessionId={env.id} meId="" people={env.participants} reactions={reactions} live={false} present>
      {env.kind === "poker" ? (
        env.endedAt ? <PokerEnded env={env} exit={exitLink} /> : <Poker env={env} status={status} exit={exitLink} meId={meId} catchUp={catchUp} />
      ) : env.kind === "standup" ? (
        <Standup env={env} live={live} exit={exitLink} />
      ) : (
        <Head exit={exitLink}>This ceremony has no presenter view</Head>
      )}
      </ThrowsProvider>
      <footer className="tt-p-foot">
        {env.orgSlug && env.spaceSlug && !env.endedAt && (
          <div className="tt-p-join">
            <div className="tt-p-lab">Join at</div>
            {/* A line breaks only after a slash, never inside a word. */}
            <div className="tt-p-url">{`${location.host}${spacePath(env.orgSlug, env.spaceSlug)}`.split("/").map((part, i) => (i ? <Fragment key={i}>/<wbr />{part}</Fragment> : part))}</div>
          </div>
        )}
        <div className="tt-p-where">
          {brand}
          <span className="tt-p-room">{env.title}</span>
          {live ? (
            <span className="tt-p-live">{env.endedAt ? "Room ended" : "Live"}</span>
          ) : (
            <p role="status" className="tt-p-status">
              {status === "removed" || status === "kicked"
                ? "Access ended — this display is no longer updating."
                : status === "stale"
                  ? "Connection lost — showing the last received state. It may be out of date."
                  : "Reconnecting — showing the last state received."}
            </p>
          )}
        </div>
      </footer>
    </main>
  );
}

/** The page head: what the room is doing, big enough to read across a room. */
function Head({
  children, sub, exit, refCode, titleRef, ghost,
}: { children?: ReactNode; sub?: ReactNode; exit: ReactNode; refCode?: string; titleRef?: Ref<HTMLHeadingElement>; ghost?: ReactNode }) {
  return (
    <header className="tt-p-head">
      <div className="tt-p-txt">
        {ghost}
        {children !== undefined && (
          <h1 ref={titleRef}>
            {refCode && <><span className="tt-p-ref">{refCode}</span>{" "}</>}
            {children}
          </h1>
        )}
        {sub && <p className="tt-p-sub">{sub}</p>}
      </div>
      {exit}
    </header>
  );
}

/** Seat `i` of `n` on the arc: the far side of the table sits higher, so the middle seats rise. */
function seatStyle(i: number, n: number, tilt = 0): CSSProperties {
  const t = n > 1 ? i / (n - 1) : 0.5;
  return {
    "--x": 9 + t * 82,
    "--y": Math.round(40 - Math.sin(t * Math.PI) * 40),
    "--tilt": `${tilt}deg`,
    "--think-delay": `-${(i * 0.7).toFixed(1)}s`,
  } as CSSProperties;
}

const seatName = (p: Person) => `${safeDisplayName(p.name)}${p.guest ? " · guest" : ""}`;

type ArcSeat = { person: Person; state: string; away?: boolean; now?: boolean; thinking?: boolean };

function Arc({ seats, facilitatorId, arcRef, children }: { seats: ArcSeat[]; facilitatorId: string; arcRef?: Ref<HTMLUListElement>; children?: ReactNode }) {
  return (
    <ul ref={arcRef} className="tt-p-arc" aria-label="Seats" style={{ "--n": seats.length } as CSSProperties}>
      {seats.map((s, i) => (
        <li
          key={s.person.userId}
          className="tt-p-seat"
          data-seat-user={s.person.userId}
          data-now={s.now || undefined}
          data-thinking={s.thinking || undefined}
          style={seatStyle(i, seats.length)}
        >
          <Seat
            userId={s.person.userId}
            name={seatName(s.person)}
            hue={s.person.avatarHue}
            icon={s.person.avatarIcon}
            size="xl"
            state={s.state}
            offline={s.away}
            facilitator={s.person.userId === facilitatorId}
          />
        </li>
      ))}
      {children}
    </ul>
  );
}

function PokerEnded({ env, exit }: { env: Envelope; exit: ReactNode }) {
  const { planning, estimated, points } = sessionTally(env.state.stories);
  const left = planning.length - estimated.length;
  const total = points === null ? "" : ` · ${points} ${points === 1 ? "point" : "points"}`;
  return (
    <>
      <Head exit={exit} sub={left > 0 ? `${left} without a settled estimate` : "Every story was estimated"}>
        {estimated.length} of {planning.length} estimated{total}
      </Head>
      <section className="tt-p-table" aria-label="Room">
        {estimated.length > 0 && (
          <ul aria-label="Estimated" className="tt-p-estimates">
            {estimated.map((s) => (
              <li key={s.id}>
                <span className="tt-p-est-title">{s.title || s.ref || "Ad hoc round"}</span>
                <span data-pcard="face" style={{ "--w": "52px" } as CSSProperties}>
                  {faceOf(s.estimate!)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

const isNeverHeld = () => false;

/**
 * A card settling onto the felt: a damped spring that starts at rest with a
 * downward velocity, so the first frame matches the last frame of the turn and
 * the last frame matches the card at rest. Nothing steps.
 */
const landing: Keyframe[] = Array.from({ length: 33 }, (_, i) => {
  const t = (i * FRAME_MS) / 1000;
  const s = i === 32 ? 0 : Math.exp(-6 * t) * Math.sin(2 * Math.PI * 1.9 * t);
  return { transform: `scale(${(1 + 0.04 * s).toFixed(4)}, ${(1 - 0.07 * s).toFixed(4)})` };
});

/** One voting round: a new story, a split child and Vote again each start one. */
function roundOf(env: Envelope) {
  return `${env.state.currentStoryId}:${env.state.roundVersion}`;
}

function Poker({ env, status, exit, meId, catchUp }: { env: Envelope; status: ConnectionStatus; exit: ReactNode; meId?: string; catchUp: Envelope | null }) {
  const st = env.state;
  const story = st.stories.find((s) => s.id === st.currentStoryId);
  const fan = splitFanOf(st, focusedParentId(st, null));
  const isParentOnTable = Boolean(fan && !fan.isAdopted && story?.id === fan.parent.id);
  const splitIndex = fan?.isAdopted && story ? fan.planning.findIndex((child) => child.id === story.id) : -1;
  const parentName = fan ? [fan.parent.ref, storyName(fan.parent)].filter((part, i, parts) => part && parts.indexOf(part) === i).join(" ") : "";
  const splitPlace = fan && story?.id !== fan.parent.id && (
    <>
      {splitIndex >= 0 && (
        <b>
          Story {splitIndex + 1} of {fan.planning.length}
        </b>
      )}
      {`${splitIndex >= 0 ? " · s" : "S"}plit from ${parentName}`}
    </>
  );
  const stage = useRef<HTMLElement>(null);
  const reflowFan = useFanReflow(stage, isNeverHeld);
  const online = new Set(env.presence);
  const seated = env.participants.filter((p) => !p.spectator);
  const voted = new Set(story?.votedUserIds ?? []);
  const votes = env.revealed ? (story?.votes ?? []) : [];
  const valueOf = (userId: string) => votes.find((v) => v.userId === userId)?.value;
  const name = (id: string) => safeDisplayName(env.participants.find((p) => p.userId === id)?.name ?? "someone");
  // Who the round waits on: everyone online, plus anyone who played and left.
  // An away seat with no card is not holding the table up.
  const isVoter = (p: Person) => online.has(p.userId) || voted.has(p.userId) || valueOf(p.userId) !== undefined;
  const voters = seated.filter(isVoter);
  const away = seated.filter((p) => !isVoter(p)).map((p) => safeDisplayName(p.name));
  const votedCount = voters.filter((p) => voted.has(p.userId)).length;
  const waiting = voters.filter((p) => !voted.has(p.userId)).map((p) => safeDisplayName(p.name));
  // The result waits for the last seat's turn to finish, not for a predicted
  // time. Turns are counted per round: a late turn from a replaced round is ignored.
  const round = roundOf(env);
  const roundKey = `${round}:${env.revealed}`;
  // A reveal plays its wave only when this view saw its round voting since the
  // last reconnect: rendered voting under the current catch-up marker, or in
  // the catch-up snapshot itself. Otherwise it was missed and shows at once.
  const [voting, setVoting] = useState<{ round: string; mark: Envelope | null } | null>(null);
  if (!env.revealed && (voting?.round !== round || voting.mark !== catchUp)) setVoting({ round, mark: catchUp });
  const sawVoting = (voting?.round === round && voting.mark === catchUp) || (!!catchUp && !catchUp.revealed && roundOf(catchUp) === round);
  // The wave is planned once per round: a facilitator handoff or a re-render
  // mid-wave never restarts a seat's timer.
  const planWave = () => {
    const fac = Math.max(0, seated.findIndex((p) => p.userId === env.facilitatorId));
    const plan = flipPlan(seated.length, fac);
    return { key: roundKey, live: !env.revealed || sawVoting, revealedAt: Date.now(), at: new Map(seated.map((p, i) => [p.userId, { start: plan.start[i], ms: plan.ms[i] }])) };
  };
  const [planned, setPlanned] = useState(planWave);
  const wave = planned.key === roundKey ? planned : planWave();
  if (wave !== planned) setPlanned(wave);
  // Decided once per round, so a reconnect mid-wave never cuts the wave short.
  const watched = wave.live;
  const slot = (id: string) => wave.at.get(id) ?? { start: 0, ms: 470 };
  const [turned, setTurned] = useState<{ key: string; ids: ReadonlySet<string> }>(() => ({ key: roundKey, ids: new Set() }));
  if (turned.key !== roundKey) setTurned({ key: roundKey, ids: new Set() });
  const flipsDone = turned.key === roundKey && seated.every((p) => valueOf(p.userId) === undefined || turned.ids.has(p.userId));
  // Past the nominal wave by this much, the result stops waiting for a turn,
  // then every card still down is set face up and counts as turned.
  const fallbackMs = Math.max(0, ...seated.map((p) => (valueOf(p.userId) !== undefined ? slot(p.userId).start + slot(p.userId).ms : 0))) + RESULT_FALLBACK_MS;
  const [late, setLate] = useState<string | null>(null);
  const forced = late === roundKey;
  useEffect(() => {
    if (!env.revealed || !watched || flipsDone) return;
    // Timed from the reveal, so a re-render never pushes it back.
    const t = setTimeout(() => setLate(roundKey), wave.revealedAt + fallbackMs - Date.now());
    return () => clearTimeout(t);
  }, [env.revealed, watched, flipsDone, roundKey, fallbackMs, wave.revealedAt]);

  const count = story && voters.length === 0 ? (
    <>
      <div className="tt-p-big tt-p-msg">No one is at the table</div>
      {away.length > 0 && <div className="tt-p-csub">away: {listNames(away)}</div>}
    </>
  ) : story ? (
    <>
      <div className="tt-p-big">
        {votedCount} of {voters.length} voted
      </div>
      <div className="tt-p-csub">
        {waiting.length ? (
          <>
            waiting on <b>{listNames(waiting)}</b>
          </>
        ) : (
          "everyone has played"
        )}
        {away.length > 0 && <> · away: {listNames(away)}</>}
      </div>
    </>
  ) : null;
  // At a watched reveal the count falls through the felt instead of vanishing.
  const lastCount = useRef<{ round: string; count: ReactNode } | null>(null);
  const [leaving, setLeaving] = useState<ReactNode>(null);
  const leavingRef = useRef<HTMLDivElement>(null);
  const wasRevealed = useRef(env.revealed);
  useLayoutEffect(() => {
    // Only this round's own count falls; another round's is simply gone.
    if (env.revealed && !wasRevealed.current && lastCount.current?.round === round && watched && !motionReduced()) setLeaving(lastCount.current.count);
    wasRevealed.current = env.revealed;
  }, [env.revealed, watched, round]);
  useLayoutEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setLeaving(null), sink(leavingRef.current));
    return () => clearTimeout(t);
  }, [leaving]);
  useLayoutEffect(() => {
    if (!env.revealed) lastCount.current = { round, count };
  });

  return (
    <>
      {isParentOnTable ? (
        <Head exit={exit} />
      ) : (
        <Head exit={exit} refCode={story?.title ? story.ref : undefined} sub={splitPlace}>
          {story ? story.title || story.ref || "Ad hoc round" : fan ? "Nothing on the table" : "No story on the table"}
        </Head>
      )}
      <section ref={stage} data-fan-scope className="tt-p-table" aria-label="Room">
        {fan && (
          <div className="tt-p-fan">
            <StoryTree
              env={env}
              parentId={fan.parent.id}
              canEdit={false}
              showDetails={false}
              status={status}
              onReflow={reflowFan}
              isCollapsed={fan.isAdopted && story?.parentId === fan.parent.id && env.endedAt === null}
            />
          </div>
        )}
        {!isParentOnTable && (
          <>
            <ul className="tt-p-arc" aria-label="Seats" style={{ "--n": seated.length } as CSSProperties}>
              {seated.map((p, i) => (
                <PokerSeat
                  key={p.userId}
                  person={p}
                  index={i}
                  count={seated.length}
                  facilitator={p.userId === env.facilitatorId}
                  away={!online.has(p.userId)}
                  has={voted.has(p.userId) || valueOf(p.userId) !== undefined}
                  value={valueOf(p.userId)}
                  hasRound={Boolean(story)}
                  revealed={env.revealed}
                  delay={slot(p.userId).start}
                  flipMs={slot(p.userId).ms}
                  watched={watched && !forced}
                  cardKey={`${roundKey}:${forced}`}
                  onTurned={() => setTurned((was) => (was.key === roundKey ? { key: roundKey, ids: new Set(was.ids).add(p.userId) } : was))}
                />
              ))}
            </ul>
            <div className="tt-p-center" aria-live="polite">
              {leaving && (
                <div ref={leavingRef} className="tt-p-count tt-p-leaving" aria-hidden="true">
                  {leaving}
                </div>
              )}
              {story && env.revealed ? (
                <PokerResult key={roundKey} env={env} voters={voters} seated={seated} name={name} watched={watched} votes={votes} ready={flipsDone} meId={meId} />
              ) : story ? (
                <div className="tt-p-count">{count}</div>
              ) : (
                <div className="tt-p-count">
                  <div className="tt-p-csub">The facilitator deals the next story from the queue.</div>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </>
  );
}

/** Face-up `delay` ms after the reveal reaches this seat; at once on a view opened after it. */
function useDelayedFace(revealed: boolean, delay: number, watched: boolean, round: string) {
  const instant = !watched || motionReduced();
  // Turned for one round: a reveal that replaces another starts face down.
  const [turnedIn, setTurnedIn] = useState<string | null>(null);
  const turned = turnedIn === round;
  // Once turned, a card stays turned until the round is hidden again, even if
  // the table changes size and moves this seat's place in the wave.
  if (!revealed && turnedIn !== null) setTurnedIn(null);
  useEffect(() => {
    if (!revealed || instant || turned) return;
    const t = setTimeout(() => setTurnedIn(round), delay);
    return () => clearTimeout(t);
  }, [revealed, delay, instant, turned, round]);
  return revealed && (instant || turned);
}

function PokerSeat({
  person, index, count, facilitator, away, has, value, hasRound, revealed, delay, flipMs, watched, onTurned, cardKey,
}: {
  person: Person; index: number; count: number; facilitator: boolean; away: boolean; has: boolean; value?: string;
  hasRound: boolean; revealed: boolean; delay: number; flipMs: number; watched: boolean; onTurned: () => void; cardKey: string;
}) {
  // Everything about the seat changes when the reveal's wave reaches it, not before.
  const reached = useDelayedFace(revealed, delay, watched, cardKey);
  const tilt = ((index * 37) % 15) - 7;
  const thinking = hasRound && !reached && !away && !has;
  const state = !hasRound ? (away ? "away" : "here") : reached ? (has ? "" : away ? "away" : "no card") : has ? "played" : away ? "away" : "thinking";
  const card: CardState | null = !hasRound ? null : has ? (reached && value !== undefined ? "face" : "back") : thinking ? "slot" : null;
  const at = useRef<HTMLSpanElement>(null);
  const faceUp = card === "face";
  // The card's own turn takes flipMs; it lands, on the tilted holder, when that ends.
  // Read through a ref: a later flipMs change must not replay a landed spring.
  const flipRef = useRef(flipMs);
  useEffect(() => {
    flipRef.current = flipMs;
  }, [flipMs]);
  useEffect(() => {
    if (faceUp && watched) play(at.current, landing, flipRef.current);
  }, [faceUp, watched]);
  return (
    <li className="tt-p-seat" data-seat-user={person.userId} data-thinking={thinking || undefined} style={seatStyle(index, count, tilt)}>
      <Seat userId={person.userId} name={seatName(person)} hue={person.avatarHue} icon={person.avatarIcon} size="xl" state={state} offline={away} facilitator={facilitator}>
        <span ref={at} className="tt-p-card-at" data-waiting={card === "slot" || undefined}>
          {card && card !== "slot" && <PlayingCard key={cardKey} state={card} value={value} width={56} flipMs={flipMs} settle={false} onTurned={onTurned} />}
        </span>
      </Seat>
    </li>
  );
}

/** How long past the nominal wave a result waits for a turn that never reports. */
const RESULT_FALLBACK_MS = 3000;

const voteLabel = (v: string) => (v === "coffee" ? "coffee break" : v === "?" ? "unsure" : v);

function PokerResult({
  env, voters, seated, name, watched, votes, ready, meId,
}: {
  env: Envelope; voters: Person[]; seated: Person[]; name: (id: string) => string; watched: boolean; votes: { userId: string; value: string }[]; ready: boolean; meId?: string;
}) {
  const deck = env.state.deck.values;
  const byUser = Object.fromEntries(votes.map((v) => [v.userId, v.value]));
  const r = tally(byUser, voters.map((p) => p.userId), deck);
  const stats = resultStats(r, name, env.state.deck.ordinal);
  const tie = r.modes.length > 1;
  const answer = tie ? r.modes.join(" / ") : (stats.card ?? r.modes[0] ?? null);
  // Every revealed ballot, whether or not its voter is on this viewer's roster.
  const ballots = [...seated, ...votes.filter((v) => !seated.some((p) => p.userId === v.userId)).map((v): Person => ({ userId: v.userId, name: "Someone", avatarHue: 0, spectator: false }))];
  // The deck, then the tally's off-deck faces in its order, then any off-deck special.
  const columns = [...new Set([...deck, ...r.faces, ...votes.map((v) => v.value)])];
  const by = (v: string) => ballots.filter((p) => byUser[p.userId] === v);
  const wrap = useRef<HTMLDivElement>(null);
  // The result waits, its space held, until the last card has finished turning.
  const [shown, setShown] = useState(!watched || motionReduced());
  useEffect(() => {
    if (shown || !ready) return;
    const t = setTimeout(() => setShown(true), RESULT_BEAT_MS);
    return () => clearTimeout(t);
  }, [shown, ready]);
  useLayoutEffect(() => {
    const w = wrap.current;
    if (!shown || !watched || !w) return;
    // The numeral falls first; the badge and each stat follow it down once it
    // touches the felt, each from its own height, so no line reads whole at once.
    const timers: (ReturnType<typeof setTimeout> | undefined)[] = [];
    const num = w.querySelector(".tt-p-num, .tt-p-count");
    timers.push(drop(num, 64, 0));
    // Each line follows the one before it by a wider gap than the last, so
    // they land in reading order and never two at once.
    let t = touchdownMs(64);
    [...w.querySelectorAll(".tt-p-badge, .tt-p-headline, .tt-p-stats > div, .tt-p-note")].forEach((el, k) => {
      timers.push(drop(el, 30 + (k % 3) * 6, t));
      t += 50 + k * 12;
    });
    const hist = w.querySelector(".tt-p-hist");
    timers.push(drop(hist, 24, 140));
    const cols = [...(hist?.querySelectorAll("[data-pcol]") ?? [])];
    const win = Math.max(0, cols.findIndex((c) => c.hasAttribute("data-win")));
    cols.forEach((col, i) => {
      // Out from the winner, the right-hand neighbor first at each distance,
      // each column from its own height, so mirrored columns never match.
      const rank = i === win ? 0 : 2 * Math.abs(i - win) - (i > win ? 1 : 0);
      const lift = (i * 7) % 11;
      const land = 300 + rank * 26 + rank * rank * 3;
      timers.push(drop(col.querySelector("[data-pcard]"), 18 + lift, land));
      // The count falls from height; the faces and the chip are set down from
      // just above their slots, so none ever passes over the count. No
      // landing squash here: the bounce is the landing, and nothing steps.
      col.querySelectorAll("[data-pface], [data-pn]").forEach((el, j) => timers.push(drop(el, j ? 8 : 34 + lift, land + 240 + j * (70 + rank * 6), 0)));
    });
    return () => timers.forEach((x) => x !== undefined && clearTimeout(x));
  }, [shown, watched]);
  return (
    <div ref={wrap} className="tt-p-result-wrap" data-shown={shown || undefined} style={{ visibility: shown ? undefined : "hidden" }}>
      {answer ? (
        <div className="tt-p-result">
          <span className="tt-p-num" data-tie={tie ? Math.min(r.modes.length, 4) : undefined} data-present-answer>
            {answer}
          </span>
          <div className="tt-p-meta">
            <span className="tt-p-badge" data-consensus={r.kind === "Consensus" || undefined}>
              {r.kind}
            </span>
            <p className="sr-only">{[stats.sentence, stats.note && `${stats.note}.`].filter(Boolean).join(" ")}</p>
            <div aria-hidden="true">
              {stats.headline ? (
                <div className="tt-p-headline">{stats.headline}</div>
              ) : (
                <dl className="tt-p-stats">
                  {stats.stats.map((x) => (
                    <div key={x.label}>
                      <dt>{x.label}</dt>
                      <dd>{x.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {stats.note && <div className="tt-p-note">{stats.note}</div>}
            </div>
          </div>
        </div>
      ) : (
        <div className="tt-p-count">
          <div className="tt-p-big">No numbers played</div>
          {stats.note && <div className="tt-p-csub">{stats.note}</div>}
        </div>
      )}
      <div
        className="tt-p-hist"
        role="img"
        aria-label={`Votes on the deck: ${columns
          .filter((v) => by(v).length)
          .map((v) => `${by(v).length} on ${voteLabel(v)} (${listNames(by(v).map((p) => safeDisplayName(p.name)))})`)
          .join("; ")}`}
      >
        {columns.map((v) => {
          const people = by(v);
          // Three slots at most, so faces never cover each other: past three,
          // two faces (the viewer's first) and a count of the rest.
          const shownFaces = people.length > 3 ? [...people].sort((a, b) => Number(b.userId === meId) - Number(a.userId === meId)).slice(0, 2) : people;
          return (
            <div key={v} className="tt-p-col" data-pcol data-none={people.length ? undefined : ""} data-win={people.length && r.modes.includes(v) ? "" : undefined} data-mine={meId && people.some((p) => p.userId === meId) ? "" : undefined}>
              <span className="tt-p-n" data-pn>
                {people.length || ""}
              </span>
              <div className="tt-p-faces">
                {shownFaces.map((p) => (
                  <span key={p.userId} data-pface>
                    <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="sm" decorative />
                  </span>
                ))}
                {people.length > shownFaces.length && (
                  <span data-pface data-more>
                    +{people.length - shownFaces.length}
                  </span>
                )}
              </div>
              <span data-pcard="face" style={{ "--w": "52px" } as CSSProperties}>
                <CardFace value={v} />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

type StandupView = {
  currentSpeakerId: string | null;
  speakerStartedAt: string | null;
  speakerWrapUntil?: string;
  secondsPerPerson: number;
  // Text fields are read only as "is anything there" — never rendered here.
  entries?: { userId: string; ready?: boolean; skipped?: boolean; yesterday?: string; today?: string; blockers?: string }[];
};

function Standup({ env, live, exit }: { env: Envelope; live: boolean; exit: ReactNode }) {
  const st = env.state as unknown as StandupView;
  const online = new Set(env.presence);
  const name = (id: string) => safeDisplayName(env.participants.find((p) => p.userId === id)?.name ?? "Someone");
  const seated = env.participants.filter((p) => !p.spectator);
  const order = (st.entries ?? []).filter((e) => seated.some((p) => p.userId === e.userId));
  const speaking = env.phase === "speaking";
  const ended = Boolean(env.endedAt);
  const done = env.phase === "done" || ended;

  // A turn change this view watched: the old name slides off, the new one
  // settles in on a spring, and the speaking marker is thrown seat to seat.
  // Until it lands, the seats keep the old turn's labels.
  const arc = useRef<HTMLUListElement>(null);
  const marker = useRef<HTMLLIElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const nextLine = useRef<HTMLDivElement>(null);
  const [prev, setPrev] = useState(st.currentSpeakerId);
  // The turn clock as it stood, so the old speaker's time keeps running until the marker lands.
  const [clock, setClock] = useState({ startedAt: st.speakerStartedAt, wrapUntil: st.speakerWrapUntil });
  const [passing, setPassing] = useState<{ from: string; to: string; clock: typeof clock } | null>(null);
  const [landed, setLanded] = useState(false);
  if (prev !== st.currentSpeakerId) {
    const from = prev;
    setPrev(st.currentSpeakerId);
    setLanded(false);
    setPassing(from && st.currentSpeakerId && !motionReduced() ? { from, to: st.currentSpeakerId, clock } : null);
  }
  if (clock.startedAt !== st.speakerStartedAt || clock.wrapUntil !== st.speakerWrapUntil) setClock({ startedAt: st.speakerStartedAt, wrapUntil: st.speakerWrapUntil });
  const turning = passing && !landed ? passing : null;
  const shownId = turning ? turning.from : st.currentSpeakerId;
  const ghost = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!passing) return;
    const seatOf = (id: string) => arc.current?.querySelector(`[data-seat-user="${CSS.escape(id)}"]`);
    const a = seatOf(passing.from)?.querySelector("[data-seat-av]")?.getBoundingClientRect();
    const b = seatOf(passing.to)?.querySelector("[data-seat-av]")?.getBoundingClientRect();
    let ms = 0;
    let landSpeed = 0;
    if (a && b && marker.current && typeof marker.current.animate === "function") {
      const flight = batonFlight({ x: a.left - b.left, y: a.top - b.top }, { x: 0, y: 0 }, 70);
      ms = flight.landMs;
      landSpeed = flight.landSpeed;
      marker.current.animate(flight.frames, { duration: flight.ms, easing: "linear" });
    }
    // The heading, the seats, their labels, the clock and the Next line all
    // turn over the moment the marker lands, never one before the others.
    const timer = setTimeout(() => {
      setLanded(true);
      play(nextLine.current, springSettle().map((x) => ({ translate: `${(x * 32).toFixed(2)}px 0` })));
      arc.current?.querySelectorAll("[data-seat-state]").forEach((el) => play(el, [0, 0.25, 0.5, 0.75, 1].map((o) => ({ opacity: o }))));
      const seat = seatOf(passing.to)?.querySelector("[data-seat-av]");
      if (seat) void squash(seat, landSpeed ? { speed: landSpeed } : { amount: 0.1 });
    }, ms);
    return () => clearTimeout(timer);
  }, [passing]);
  // On landing the old title is pushed off, gathering speed, and the new one
  // springs in once it is gone.
  useLayoutEffect(() => {
    if (!passing || !landed) return;
    const g = ghost.current;
    const out = 9;
    const w = Math.max(120, g?.offsetWidth ?? 0) + 40;
    // Held at its last frame (gone) until it is removed, never snapping back.
    if (g && typeof g.animate === "function") g.animate(
      Array.from({ length: out + 1 }, (_, i) => ({ translate: `${(-w * (i / out) ** 2).toFixed(1)}px 0`, opacity: 1 - i / out })),
      { duration: (out + 1) * FRAME_MS, easing: "linear", fill: "forwards" },
    );
    play(title.current, springSettle().map((x, i) => ({ translate: `${(x * 56).toFixed(2)}px 0`, opacity: Math.min(1, i / 4) })), out * FRAME_MS);
    const timer = setTimeout(() => setPassing(null), (out + 1) * FRAME_MS);
    return () => clearTimeout(timer);
  }, [passing, landed]);

  const speaker = env.participants.find((p) => p.userId === shownId);
  const at = order.findIndex((e) => e.userId === shownId);
  const realAt = order.findIndex((e) => e.userId === st.currentSpeakerId);
  const shownNext = order.slice(at + 1).find((e) => !e.skipped);
  const ready = order.filter((e) => e.ready);
  // Away and not ready: not holding the round up, and not "still writing".
  const away = order.filter((e) => !e.ready && !online.has(e.userId));
  const waiting = order.filter((e) => !e.ready && online.has(e.userId));
  const present = ready.length + waiting.length;

  const seats: ArcSeat[] = [
    ...order.map((e, i) => {
      const p = seated.find((x) => x.userId === e.userId)!;
      const isAway = !online.has(p.userId);
      const state =
        done || (speaking && i < at)
          ? e.skipped
            ? SEAT_LABEL.skipped
            : SEAT_LABEL.spoken
          : speaking
            ? i === at
              ? SEAT_LABEL.speaking
              : e.userId === shownNext?.userId
                ? SEAT_LABEL.next
                : e.skipped
                  ? SEAT_LABEL.skipped
                  : ""
            : e.ready
              ? isAway ? SEAT_LABEL.readyAway : SEAT_LABEL.ready
              : isAway
                ? SEAT_LABEL.absent
                : SEAT_LABEL.writing;
      return { person: p, away: isAway, state, now: speaking && i === at, thinking: !speaking && !done && !e.ready && !isAway };
    }),
    // Someone with no entry yet is writing one while the room gathers, as the room shows them; after that they hold no seat label.
    ...seated
      .filter((p) => !order.some((e) => e.userId === p.userId))
      .map((p) => ({ person: p, away: !online.has(p.userId), state: speaking || done ? "" : online.has(p.userId) ? SEAT_LABEL.writing : SEAT_LABEL.absent })),
  ];

  let head: ReactNode;
  let sub: ReactNode;
  let center: ReactNode = null;
  if (done) {
    const counted = countedEntries(st.entries ?? [], env.participants);
    const { spoke, skipped, blocked } = roundTally(counted);
    const gave = spoke.length;
    head = env.phase === "done" ? "Round complete" : speaking ? "Round ended early" : "Updates on file";
    // With a center count, the head carries only what the count does not.
    sub = `${skipped.length} skipped · ${blockerCount(blocked.length)}`;
    if (counted.length > 0)
      center = (
        <div className="tt-p-count">
          <div className="tt-p-big">
            {gave} of {counted.length}
          </div>
          <div className="tt-p-csub">spoke</div>
        </div>
      );
  } else if (speaker) {
    head = speakingHead(speaker);
  } else {
    head = speaking ? "Nobody is speaking" : "Gathering updates";
    if (!speaking && order.length > 0) {
      const awayNames = away.length > 0 ? `away: ${listNames(away.map((e) => name(e.userId)))}` : "";
      // The count lives in the center; the head names who the round waits on.
      if (waiting.length > 0) sub = <>still writing: <b>{listNames(waiting.map((e) => name(e.userId)))}</b></>;
      center =
        present === 0 ? (
          <div className="tt-p-count">
            <div className="tt-p-big tt-p-msg">No one is at the table</div>
            {awayNames && <div className="tt-p-csub">{awayNames}</div>}
          </div>
        ) : (
          <div className="tt-p-count">
            <div className="tt-p-big">
              {ready.length} of {order.length}
            </div>
            <div className="tt-p-csub">ready to start{awayNames && ` · ${awayNames}`}</div>
          </div>
        );
    }
  }
  const passingFrom = passing && env.participants.find((p) => p.userId === passing.from);
  if (!done && speaker && st.speakerStartedAt) {
    center = (
      <div className="tt-p-count">
        <Clock
          startedAt={turning?.clock.startedAt ?? st.speakerStartedAt}
          wrapUntil={turning ? turning.clock.wrapUntil : st.speakerWrapUntil}
          seconds={st.secondsPerPerson}
          serverTime={env.serverTime}
          live={live}
        />
        {speaking && realAt >= 0 && (
          <>
            <div ref={nextLine} className="tt-p-csub">
              {shownNext ? (
                <>
                  Next: <b>{name(shownNext.userId)}</b>
                </>
              ) : (
                "Last turn"
              )}{" "}
              · {at + 1} of {order.length}
            </div>
            <div className="tt-p-turns" role="progressbar" aria-label="Turn progress" aria-valuenow={realAt + 1} aria-valuemin={1} aria-valuemax={order.length}>
              {order.map(({ userId }, i) => (
                <i key={userId} data-turn={i < at ? "done" : i === at ? "now" : undefined} />
              ))}
            </div>
          </>
        )}
      </div>
    );
  }
  const markerIndex = speaking ? seats.findIndex((s) => s.person.userId === (passing ? passing.to : st.currentSpeakerId)) : -1;
  return (
    <>
      <Head
        exit={exit}
        sub={sub}
        titleRef={title}
        ghost={
          passingFrom && landed && (
            <h1 ref={ghost} className="tt-p-ghost" aria-hidden="true">
              {speakingHead(passingFrom)}
            </h1>
          )
        }
      >
        {head}
      </Head>
      <section className="tt-p-table" aria-label="Room">
        <Arc seats={seats} facilitatorId={env.facilitatorId} arcRef={arc}>
          {markerIndex >= 0 && <li ref={marker} className="tt-p-marker" aria-hidden="true" style={{ ...seatStyle(markerIndex, seats.length), "--col": (markerIndex % 3) + 1, "--row": Math.floor(markerIndex / 3) + 1 } as CSSProperties} />}
        </Arc>
        <div className="tt-p-center" aria-live="polite">
          {center}
        </div>
      </section>
    </>
  );
}

/** "<avatar> Name is speaking": the title, and the outgoing copy that slides off as one piece. */
function speakingHead(p: Person) {
  return (
    <>
      <span className="tt-p-head-av">
        <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="lg" decorative />
      </span>
      {safeDisplayName(p.name)}
      {p.guest && <span className="tt-p-guest"> · guest</span>} is speaking
    </>
  );
}

/** The turn clock: the one number read from across the room. */
function Clock({ startedAt, wrapUntil, seconds, serverTime, live }: { startedAt: string; wrapUntil?: string; seconds: number; serverTime: string; live: boolean }) {
  const left = useRemaining({ startedAt, seconds, serverTime, live, wrapUntil });
  const over = live && left <= 0;
  // Signed, as the room shows it: overtime counts up, even while held.
  const s = Math.abs(left);
  return (
    <>
      <span className="sr-only">{`Each turn is ${seconds} seconds. A countdown is shown on screen.`}</span>
      <span aria-live="polite" className="sr-only">
        {over ? "Time is up" : ""}
      </span>
      <div className="tt-p-big tt-p-timer" aria-hidden="true" data-over={over || undefined} data-held={!live || undefined}>
        {left <= 0 && "+"}{Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}
      </div>
      {over && <div className="tt-p-csub">over time</div>}
    </>
  );
}
