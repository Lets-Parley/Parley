import { useDocumentTitle, useTheme } from "../lib/ui";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useSession } from "../lib/useSession";
import type { Envelope, Person } from "../lib/api";
import { useFanReflow } from "../lib/fanMotion";
import type { ConnectionStatus } from "../lib/socket";
import { focusedParentId, splitFanOf } from "../lib/splitFan";
import { SplitStrip, StoryTree } from "../components/StoryTree";
import { safeDisplayName } from "../lib/displayName";
import { faceOf } from "../components/Table";
import { FRAME_MS, fallFrames, flipStartsAt, motionReduced, resultStampsAt, springSettle, squash } from "../lib/motion";
import { useRemaining } from "./StandupRoom";
import { sessionTally } from "../lib/derive";
import { resultStats, tally } from "../lib/tally";
import { spacePath } from "../lib/paths";
import { Seat } from "../components/Seat";
import { Avatar } from "../components/Avatar";
import { CardFace, PlayingCard, type CardState } from "../components/PlayingCard";
import { TtIcon } from "../components/TtIcon";
import { Logo } from "../components/Brand";

type Kind = "poker" | "standup";

/** Plays one keyframe per FRAME_MS on `el`; nothing under reduced motion. */
function play(el: Element | null | undefined, frames: Keyframe[], delay = 0) {
  if (!el || motionReduced() || typeof el.animate !== "function") return;
  el.animate(frames, { duration: frames.length * FRAME_MS, delay, easing: "linear", fill: "backwards" });
}

/** Dropped from `h` px, bounced on gravity until it rests, squashed on landing. */
function drop(el: Element | null | undefined, h: number, delay: number) {
  if (!el || motionReduced()) return;
  const ys = fallFrames(h);
  play(el, ys.map((y) => ({ translate: `0 ${y.toFixed(2)}px` })), delay);
  setTimeout(() => void squash(el, { amount: 0.08 }), delay + ys.length * FRAME_MS);
}

const listNames = (a: string[]) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

function leave(roomUrl: string) {
  window.close();
  setTimeout(() => {
    if (!window.closed) location.href = roomUrl;
  }, 250);
}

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
      roomUrl={given ? null : `/session/${id}`}
    />
  );
}

/**
 * The shared screen itself, from a room envelope. `roomUrl` is where Exit
 * falls back to; null on the Meet stage, which has no Exit.
 */
export function PresentView({
  env, isLoading = false, status, kindHint = null, roomUrl,
}: {
  env: Envelope | undefined; isLoading?: boolean; status: ConnectionStatus; kindHint?: string | null; roomUrl: string | null;
}) {
  const kind: Kind = (env?.kind ?? kindHint) === "standup" ? "standup" : "poker";
  const exitable = roomUrl !== null;
  useEffect(() => {
    if (!exitable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") leave(roomUrl!);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [exitable, roomUrl]);
  const exitLink = exitable ? (
    <a
      className="tt-btn tt-p-exit"
      href={roomUrl!}
      onClick={(e) => {
        e.preventDefault();
        leave(roomUrl!);
      }}
    >
      <TtIcon name="door" />
      Exit
    </a>
  ) : null;

  if (isLoading || !env) {
    return (
      <main data-world="tabletop" data-present data-kind={kind}>
        <Head exit={exitLink} sub={isLoading ? undefined : "The link may be old, or the room was removed. Open it again from the room."}>
          {isLoading ? "Pulling up a chair…" : "This room can't be shown"}
        </Head>
      </main>
    );
  }
  const live = status === "live";
  return (
    <main data-world="tabletop" data-present data-kind={kind}>
      {env.kind === "poker" ? (
        env.endedAt ? <PokerEnded env={env} exit={exitLink} /> : <Poker env={env} status={status} exit={exitLink} />
      ) : env.kind === "standup" ? (
        <Standup env={env} live={live} exit={exitLink} />
      ) : (
        <Head exit={exitLink}>This ceremony has no presenter view</Head>
      )}
      <footer className="tt-p-foot">
        {env.orgSlug && env.spaceSlug && (
          <div className="tt-p-join">
            <div className="tt-p-lab">Join at</div>
            <div className="tt-p-url">{`${location.host}${spacePath(env.orgSlug, env.spaceSlug)}`}</div>
          </div>
        )}
        <div className="tt-p-where">
          <span className="tt-p-logo" aria-hidden="true">
            <Logo size={22} />
          </span>
          <span className="tt-p-room">{env.title}</span>
          {live ? (
            <span className="tt-p-live">{env.endedAt ? "Session ended" : "Live"}</span>
          ) : (
            <p role="status" className="tt-p-status">
              {status === "removed" || status === "kicked"
                ? "Access ended — this display is no longer updating."
                : status === "stale"
                  ? "Connection lost — showing the last received state. It may be out of date."
                  : "Reconnecting — showing the last received state until the connection returns."}
            </p>
          )}
        </div>
      </footer>
    </main>
  );
}

/** The page head: what the room is doing, big enough to read across a room. */
function Head({ children, sub, exit, refCode, titleRef }: { children?: ReactNode; sub?: ReactNode; exit: ReactNode; refCode?: string; titleRef?: Ref<HTMLHeadingElement> }) {
  return (
    <header className="tt-p-head">
      <div className="tt-p-txt">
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

function Arc({ seats, facilitatorId }: { seats: ArcSeat[]; facilitatorId: string }) {
  return (
    <ul className="tt-p-arc" aria-label="Seats">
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
    </ul>
  );
}

function PokerEnded({ env, exit }: { env: Envelope; exit: ReactNode }) {
  const { planning, estimated, line } = sessionTally(env.state.stories);
  const left = planning.length - estimated.length;
  return (
    <>
      <Head exit={exit} sub={left > 0 ? `${left} not estimated` : "Every story was estimated"}>
        {line}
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

function Poker({ env, status, exit }: { env: Envelope; status: ConnectionStatus; exit: ReactNode }) {
  const st = env.state;
  const story = st.stories.find((s) => s.id === st.currentStoryId);
  const fan = splitFanOf(st, focusedParentId(st, null));
  const isParentOnTable = Boolean(fan && !fan.isAdopted && story?.id === fan.parent.id);
  const stage = useRef<HTMLElement>(null);
  const reflowFan = useFanReflow(stage, isNeverHeld);
  const online = new Set(env.presence);
  const seated = env.participants.filter((p) => !p.spectator);
  const voted = new Set(story?.votedUserIds ?? []);
  const votes = env.revealed ? (story?.votes ?? []) : [];
  const valueOf = (userId: string) => votes.find((v) => v.userId === userId)?.value;
  // The reveal plays only when this mount watched it happen; a view opened,
  // reloaded or reconnected after it renders the result at once.
  const [watched, setWatched] = useState(!env.revealed);
  if (!env.revealed && !watched) setWatched(true);
  const name = (id: string) => safeDisplayName(env.participants.find((p) => p.userId === id)?.name ?? "someone");
  const n = seated.length;
  const fac = Math.max(0, seated.findIndex((p) => p.userId === env.facilitatorId));
  const votedCount = seated.filter((p) => voted.has(p.userId)).length;
  const waiting = seated.filter((p) => online.has(p.userId) && !voted.has(p.userId)).map((p) => safeDisplayName(p.name));
  return (
    <>
      {isParentOnTable ? (
        <Head exit={exit} />
      ) : (
        <Head exit={exit} refCode={story?.title ? story.ref : undefined}>
          {story ? story.title || story.ref || "Ad hoc round" : fan ? "Nothing on the table" : "No story on the table"}
        </Head>
      )}
      <section ref={stage} data-fan-scope className="tt-p-table" aria-label="Room">
        {fan && (
          <div className="tt-p-fan">
            <div data-fan-item="strip" data-fan-strip="slim" className="fan-strip flex flex-wrap items-center gap-x-4 px-5 py-3">
              <span className="fan-plate" data-fan-plate data-fan-origin aria-hidden="true" />
              <SplitStrip fan={fan} />
            </div>
            <StoryTree
              env={env}
              parentId={fan.parent.id}
              canEdit={false}
              status={status}
              onReflow={reflowFan}
              isCollapsed={fan.isAdopted && story?.parentId === fan.parent.id && env.endedAt === null}
            />
          </div>
        )}
        {!isParentOnTable && (
          <>
            <ul className="tt-p-arc" aria-label="Seats">
              {seated.map((p, i) => (
                <PokerSeat
                  key={p.userId}
                  person={p}
                  index={i}
                  count={n}
                  facilitator={p.userId === env.facilitatorId}
                  away={!online.has(p.userId)}
                  has={voted.has(p.userId) || valueOf(p.userId) !== undefined}
                  value={valueOf(p.userId)}
                  hasRound={Boolean(story)}
                  revealed={env.revealed}
                  // The flip runs out from the facilitator's seat, nearest first.
                  delay={flipStartsAt(Math.min(Math.abs(i - fac), n - Math.abs(i - fac)))}
                  watched={watched}
                />
              ))}
            </ul>
            <div className="tt-p-center" aria-live="polite">
              {story && env.revealed ? (
                <PokerResult env={env} seated={seated} name={name} watched={watched} votes={votes} />
              ) : story ? (
                <div className="tt-p-count">
                  <div className="tt-p-big">
                    {votedCount} of {n} voted
                  </div>
                  <div className="tt-p-csub">
                    {waiting.length ? (
                      <>
                        waiting on <b>{listNames(waiting)}</b>
                      </>
                    ) : (
                      "everyone has played"
                    )}
                  </div>
                </div>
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
function useDelayedFace(revealed: boolean, delay: number, watched: boolean) {
  const instant = !watched || motionReduced();
  const [turned, setTurned] = useState(false);
  useEffect(() => {
    if (!revealed || instant) return;
    const t = setTimeout(() => setTurned(true), delay);
    return () => {
      clearTimeout(t);
      setTurned(false);
    };
  }, [revealed, delay, instant]);
  return revealed && (instant || turned);
}

function PokerSeat({
  person, index, count, facilitator, away, has, value, hasRound, revealed, delay, watched,
}: {
  person: Person; index: number; count: number; facilitator: boolean; away: boolean; has: boolean; value?: string;
  hasRound: boolean; revealed: boolean; delay: number; watched: boolean;
}) {
  const face = useDelayedFace(revealed, delay, watched);
  const tilt = ((index * 37) % 15) - 7;
  const thinking = hasRound && !revealed && !away && !has;
  const state = !hasRound ? (away ? "away" : "here") : revealed ? (has ? "" : "no card") : has ? "played" : away ? "away" : "thinking";
  const card: CardState | null = !hasRound ? null : has ? (face && value !== undefined ? "face" : "back") : thinking ? "slot" : null;
  return (
    <li className="tt-p-seat" data-seat-user={person.userId} data-thinking={thinking || undefined} style={seatStyle(index, count, tilt)}>
      <Seat name={seatName(person)} hue={person.avatarHue} icon={person.avatarIcon} size="xl" state={state} offline={away} facilitator={facilitator}>
        <span className="tt-p-card-at" data-waiting={card === "slot" || undefined}>
          {card && card !== "slot" && <PlayingCard state={card} value={value} width={56} />}
        </span>
      </Seat>
    </li>
  );
}

const voteLabel = (v: string) => (v === "coffee" ? "coffee break" : v === "?" ? "unsure" : v);

function PokerResult({
  env, seated, name, watched, votes,
}: {
  env: Envelope; seated: Person[]; name: (id: string) => string; watched: boolean; votes: { userId: string; value: string }[];
}) {
  const deck = env.state.deck.values;
  const byUser = Object.fromEntries(votes.map((v) => [v.userId, v.value]));
  const r = tally(byUser, seated.map((p) => p.userId), deck);
  const stats = resultStats(r, name);
  const answer = stats.card ?? r.modes[0] ?? null;
  const columns = [...new Set([...deck, ...seated.flatMap((p) => (byUser[p.userId] ? [byUser[p.userId]] : []))])];
  const by = (v: string) => seated.filter((p) => byUser[p.userId] === v);
  const num = useRef<HTMLSpanElement>(null);
  const hist = useRef<HTMLDivElement>(null);
  const at = resultStampsAt(seated.length);
  // The result waits, its space held, until the last card is face-up.
  const [shown, setShown] = useState(!watched || motionReduced());
  useEffect(() => {
    if (shown) return;
    const t = setTimeout(() => setShown(true), at);
    return () => clearTimeout(t);
  }, [shown, at]);
  useLayoutEffect(() => {
    if (!shown || !watched) return;
    drop(num.current, 64, 0);
    const cols = [...(hist.current?.querySelectorAll("[data-pcol]") ?? [])];
    const win = Math.max(0, cols.findIndex((c) => c.hasAttribute("data-win")));
    cols.forEach((col, i) => {
      const d = Math.abs(i - win);
      drop(col.querySelector("[data-pcard]"), 20, 260 + d * 40);
      col.querySelectorAll("[data-pface], [data-pn]").forEach((el, j) => drop(el, 38 + j * 8, 540 + d * 44 + j * 80));
    });
  }, [shown, watched]);
  return (
    <div className="tt-p-result-wrap" data-shown={shown || undefined} style={{ visibility: shown ? undefined : "hidden" }}>
      {answer ? (
        <div className="tt-p-result">
          <span ref={num} className="tt-p-num" data-present-answer>
            {answer}
          </span>
          <div className="tt-p-meta">
            <span className="tt-p-badge" data-consensus={r.kind === "Consensus" || undefined}>
              {r.kind}
            </span>
            <p className="sr-only">{stats.sentence}</p>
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
        ref={hist}
        className="tt-p-hist"
        role="img"
        aria-label={`Votes on the deck: ${columns
          .filter((v) => by(v).length)
          .map((v) => `${by(v).length} on ${voteLabel(v)} (${listNames(by(v).map((p) => safeDisplayName(p.name)))})`)
          .join("; ")}`}
      >
        {columns.map((v) => {
          const people = by(v);
          return (
            <div key={v} className="tt-p-col" data-pcol data-none={people.length ? undefined : ""} data-win={people.length && r.modes.includes(v) ? "" : undefined}>
              <span className="tt-p-n" data-pn>
                {people.length || ""}
              </span>
              <div className="tt-p-faces">
                {people.map((p) => (
                  <span key={p.userId} data-pface>
                    <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="sm" decorative />
                  </span>
                ))}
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
  const speaker = env.participants.find((p) => p.userId === st.currentSpeakerId);
  const name = (id: string) => safeDisplayName(env.participants.find((p) => p.userId === id)?.name ?? "Someone");
  const seated = env.participants.filter((p) => !p.spectator);
  const order = (st.entries ?? []).filter((e) => seated.some((p) => p.userId === e.userId));
  const at = order.findIndex((e) => e.userId === st.currentSpeakerId);
  const next = order.slice(at + 1).find((e) => !e.skipped);
  const ready = order.filter((e) => e.ready);
  const waiting = order.filter((e) => !e.ready);
  const speaking = env.phase === "speaking";
  const ended = Boolean(env.endedAt);
  const done = env.phase === "done" || ended;
  const has = (t?: string) => Boolean(t?.trim());

  // A turn change this view watched: the new speaker's name settles in on a
  // spring, and their seat takes the hit.
  const title = useRef<HTMLHeadingElement>(null);
  const prev = useRef(st.currentSpeakerId);
  useLayoutEffect(() => {
    const had = prev.current;
    prev.current = st.currentSpeakerId;
    if (had === st.currentSpeakerId || !had || !st.currentSpeakerId) return;
    play(title.current, springSettle().map((x) => ({ translate: `${(x * 56).toFixed(2)}px 0` })));
    const seat = document.querySelector(`[data-seat-user="${CSS.escape(st.currentSpeakerId)}"] [data-seat-av]`);
    if (seat) void squash(seat, { amount: 0.1 });
  }, [st.currentSpeakerId]);

  const seats: ArcSeat[] = [
    ...order.map((e, i) => {
      const p = seated.find((x) => x.userId === e.userId)!;
      const away = !online.has(p.userId);
      const state =
        done || (speaking && i < at)
          ? e.skipped
            ? "skipped"
            : "done"
          : speaking
            ? i === at
              ? "speaking"
              : e.userId === next?.userId
                ? "up next"
                : e.skipped
                  ? "skipped"
                  : "waiting"
            : e.ready
              ? "ready"
              : away
                ? "away"
                : "writing";
      return { person: p, away, state, now: speaking && i === at, thinking: !speaking && !done && !e.ready && !away };
    }),
    ...seated
      .filter((p) => !order.some((e) => e.userId === p.userId))
      .map((p) => ({ person: p, away: !online.has(p.userId), state: online.has(p.userId) ? "here" : "away" })),
  ];

  let head: ReactNode;
  let sub: ReactNode;
  let center: ReactNode = null;
  if (ended) {
    const gave = order.filter((e) => !e.skipped && (has(e.yesterday) || has(e.today) || has(e.blockers))).length;
    const skipped = order.filter((e) => e.skipped).length;
    const blocked = order.filter((e) => !e.skipped && has(e.blockers)).length;
    head = env.phase === "done" ? "Round complete" : speaking ? "Round ended early" : "Updates on file";
    sub = `${gave} gave updates · ${skipped} skipped · ${blocked} reported blockers`;
  } else if (speaker) {
    head = (
      <>
        <span className="tt-p-head-av">
          <Avatar name={speaker.name} hue={speaker.avatarHue} icon={speaker.avatarIcon} size="lg" decorative />
        </span>
        {safeDisplayName(speaker.name)}
        {speaker.guest && <span className="tt-p-guest"> · guest</span>} is speaking
      </>
    );
  } else {
    head = done ? "Round complete" : speaking ? "Nobody is speaking" : "Gathering updates";
    if (!speaking && !done && order.length > 0) {
      sub = (
        <>
          <b>
            {ready.length} of {order.length}
          </b>{" "}
          ready
          {waiting.length > 0 && <> · still writing: {listNames(waiting.map((e) => name(e.userId)))}</>}
        </>
      );
      center = (
        <div className="tt-p-count">
          <div className="tt-p-big">
            {ready.length} of {order.length}
          </div>
          <div className="tt-p-csub">ready to start</div>
        </div>
      );
    }
  }
  if (!ended && speaker && st.speakerStartedAt) {
    center = (
      <div className="tt-p-count">
        {st.speakerStartedAt && (
          <Clock startedAt={st.speakerStartedAt} wrapUntil={st.speakerWrapUntil} seconds={st.secondsPerPerson} serverTime={env.serverTime} live={live} />
        )}
        {speaking && at >= 0 && (
        <>
        <div className="tt-p-csub">
          {next ? (
            <>
              Next: <b>{name(next.userId)}</b>
            </>
          ) : (
            "Last turn"
          )}{" "}
          · {at + 1} of {order.length}
        </div>
        <div className="tt-p-turns" role="progressbar" aria-label="Turn progress" aria-valuenow={at + 1} aria-valuemin={1} aria-valuemax={order.length}>
          {order.map(({ userId }, i) => (
            <i key={userId} data-turn={i < at ? "done" : i === at ? "now" : undefined} />
          ))}
        </div>
        </>
        )}
      </div>
    );
  }
  return (
    <>
      <Head exit={exit} sub={sub} titleRef={title}>
        {head}
      </Head>
      <section className="tt-p-table" aria-label="Room">
        <Arc seats={seats} facilitatorId={env.facilitatorId} />
        <div className="tt-p-center" aria-live="polite">
          {center}
        </div>
      </section>
    </>
  );
}

/** The turn clock: the one number read from across the room. */
function Clock({ startedAt, wrapUntil, seconds, serverTime, live }: { startedAt: string; wrapUntil?: string; seconds: number; serverTime: string; live: boolean }) {
  const left = useRemaining({ startedAt, seconds, serverTime, live, wrapUntil });
  const over = live && left <= 0;
  const s = Math.max(0, left);
  return (
    <>
      <span className="sr-only">{`Each turn is ${seconds} seconds. A countdown is shown on screen.`}</span>
      <span aria-live="polite" className="sr-only">
        {over ? "Time is up" : ""}
      </span>
      <div className="tt-p-big tt-p-timer" aria-hidden="true" data-over={over || undefined} data-held={!live || undefined}>
        {Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}
      </div>
      {over && <div className="tt-p-csub">Over time</div>}
    </>
  );
}
