import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Person } from "../lib/api";
import { cueVar, type CueState } from "../lib/cue";
import { safeDisplayName } from "../lib/displayName";
import { TOUCH_HIT } from "../lib/breakpoints";
import { voteTally } from "../lib/derive";
import {
  BOOT_PX,
  EMOJI_RADIUS,
  FLIP_MS,
  flipDeltas,
  measureKick,
  measurePileOn,
  measureSeats,
  planDropIn,
  planKick,
  pileOnOutlier,
  planPileOn,
  playKick,
  playPileOn,
  releaseFlip,
  revealSettledAt,
  flipStartsAt,
  hopStartsAt,
  cardFlipMs,
  CARD_HOP_MS,
  CARD_WOBBLE_MS,
  staggerFor,
  SINK_DT,
  makeSink,
  motionReduced,
  maxSink,
  sinkAtRest,
  sinkOffsets,
  stepSink,
  type Box,
} from "../lib/motion";
import { useRosterDelta } from "../lib/rosterDelta";
import type { ConnectionStatus } from "../lib/socket";
import { Seat } from "./Seat";
import { Avatar } from "./Avatar";
import { notificationAudio } from "../lib/notificationAudio";
import { Tumbleweed } from "./Tumbleweed";
import { RING_INSET, ringHeight, ringInsetX, ringSeatsHeight, ringWidth } from "../lib/ring";

/** The hand sinking out of the dock at the reveal. */
export const HAND_LEAVE_MS = 260;

const ROTATIONS = [-2, 3, -1, 2, -3, 1, 2];

/** A custom face may run to 8 characters: past 3 it takes a small size, and the card clips it with an ellipsis. */
export const faceText = (value?: string | null) =>
  value && faceOf(value).length > 3 ? "tt-face-long" : "text-2xl lg:text-3xl";

/** A long face breaks onto two lines: after its hyphen or space, or else in half. */
function FaceText({ value }: { value: string }) {
  const t = faceOf(value);
  if (t.length <= 3) return <span className="max-w-full truncate px-0.5">{t}</span>;
  const h = Math.ceil(t.length / 2);
  return (
    <span className="max-w-full px-0.5">
      {/[-\s]/.test(t) ? t : <>{t.slice(0, h)}<wbr />{t.slice(h)}</>}
    </span>
  );
}

export function faceOf(value: string): string {
  return value === "coffee" ? "☕" : value;
}

/** The card a seat is showing right now. */
function SeatCard({
  state,
  value,
  index,
  consensus,
  still = false,
  reduced = false,
}: {
  state: "back" | "face" | "empty";
  value?: string;
  index: number;
  consensus: boolean;
  /** Already face up when this table mounted: nothing was turned over here. */
  still?: boolean;
  reduced?: boolean;
}) {
  const rot = ROTATIONS[index % ROTATIONS.length];
  // The card's own text equivalent. The seat's name lives on the Avatar, so
  // this says only what the card says — never the person's name a second time.
  const label =
    state === "back"
      ? "voted"
      : state === "face"
        ? value
          ? `voted ${value}`
          : "no card"
        : "no card yet";

  if (reduced) {
    return (
      <span role="img" aria-label={label} className="relative block h-[70px] w-[50px] lg:h-[88px] lg:w-[63px]">
        <span
          aria-hidden
          data-reduced-card-back
          className={`absolute inset-0 flex items-center justify-center rounded-chip tt-seat-back ${state === "back" ? "opacity-100" : "opacity-0"}`}
        >
          <span className="h-3 w-3 rotate-45 border-2 border-[var(--tt-felt-ink-soft)] opacity-55" />
        </span>
        <span
          aria-hidden
          data-reduced-card-face
          className={`absolute inset-0 flex items-center justify-center overflow-hidden rounded-chip tt-seat-face ${faceText(value)} ${state === "face" && value ? "opacity-100" : "opacity-0"}`}
        >
          {state === "face" && value && <FaceText value={value} />}
        </span>
        {state === "empty" && <span aria-hidden className="absolute inset-0 rounded-chip border-2 border-dashed border-white/60" />}
      </span>
    );
  }

  if (state === "back") {
    return (
      <span
        role="img"
        aria-label={label}
        className="flex h-[70px] w-[50px] lg:h-[88px] lg:w-[63px] items-center justify-center rounded-chip tt-seat-back"
        /* deal-in composes the resting angle into every stop. modal-drop used
           to run here, and because it animates `transform` it overrode the
           inline rotate() for its whole 250ms and then released — so every
           card visibly kicked into its angle at the moment it landed. */
        style={
          { "--rot": `${rot}deg`, animation: "deal-in 260ms linear both" } as CSSProperties
        }
      >
        <span className="h-3 w-3 rotate-45 border-2 border-[var(--tt-felt-ink-soft)] opacity-55" />
      </span>
    );
  }
  if (state === "face") {
    // Both keyframes carry rotate(var(--rot)) in every stop, and the card keeps
    // the same angle it was dealt at: a card that turns over square, or that
    // loses its angle again when it bounces, reads as a shutter rather than as
    // an object. Timings come from the beat sheet in lib/motion/plan.ts — the
    // literals that used to live here had drifted out of step with it.
    // A card that was face-down turns over in its slot: its back turns out in
    // this seat's stagger slot, then the face turns in from the edge it left.
    // A seat that never voted had no back; its face turns in on the same beat.
    // Each seat turns at its own pace (cardFlipMs). The back's third and the
    // face's two thirds scale together, so the halves still meet at one
    // angular velocity.
    const at = flipStartsAt(index);
    const turnOut = Math.round(cardFlipMs(index) / 3);
    const flip = `card-turn-in ${cardFlipMs(index) - turnOut}ms linear ${at + turnOut}ms both`;
    const hop = consensus
      ? `, card-hop ${CARD_HOP_MS}ms linear ${hopStartsAt(index)}ms`
      : "";
    // The two personality cards get one damped wobble as they land: a shrug for
    // "?", a lazy settle for the coffee. Not under a consensus, where the whole
    // table is already hopping on the same transform.
    const wobble = !consensus && (value === "?" || value === "coffee");
    const wobbleAnim = wobble ? `, card-wobble-${value === "?" ? "question" : "coffee"} ${CARD_WOBBLE_MS}ms linear ${hopStartsAt(index)}ms` : "";
    const card = (
      <span
        role="img"
        aria-label={label}
        title={value && faceOf(value).length > 3 ? faceOf(value) : undefined}
        className={`flex h-[70px] w-[50px] lg:h-[88px] lg:w-[63px] items-center justify-center overflow-hidden rounded-chip tt-seat-face [grid-area:1/1] ${faceText(value)}`}
        style={
          {
            "--rot": `${rot}deg`,
            "--wobble": value === "?" ? "7deg" : "3.5deg",
            animation: still ? undefined : flip + hop + wobbleAnim,
          } as CSSProperties
        }
      >
        {value ? <FaceText value={value} /> : <span className="max-w-full truncate px-0.5">—</span>}
      </span>
    );
    // A seat with no card has nothing to turn over (prototype poker.html: an
    // empty slot and "no card"): its outline fades out on its beat instead.
    if (!value)
      return (
        <span
          role="img"
          aria-label={label}
          data-no-card
          className="h-[70px] w-[50px] lg:h-[88px] lg:w-[63px] rounded-chip border-2 border-dashed border-white/60"
          style={{ animation: `fade-out ${cardFlipMs(index)}ms ease-in ${still ? -cardFlipMs(index) : at}ms both` }}
        />
      );
    if (still) return card;
    return (
      <span className="inline-grid" style={{ perspective: "600px" }}>
        <span
          aria-hidden
          data-turning-back
          className="flex h-[70px] w-[50px] lg:h-[88px] lg:w-[63px] items-center justify-center rounded-chip tt-seat-back [grid-area:1/1]"
          style={{ "--rot": `${rot}deg`, animation: `card-turn-out ${turnOut}ms linear ${at}ms both` } as CSSProperties}
        >
          <span className="h-3 w-3 rotate-45 border-2 border-[var(--tt-felt-ink-soft)] opacity-55" />
        </span>
        {card}
      </span>
    );
  }
  return (
    <span
      role="img"
      aria-label={label}
      className="h-[70px] w-[50px] lg:h-[88px] lg:w-[63px] rounded-chip border-2 border-dashed border-white/60"
    />
  );
}

const CELEBRATION_MS = 820;
/** Where in the jump the two hands actually meet, as a fraction of its run. */
const IMPACT = 0.48;
const BITS = 14;
const CONFETTI_COLORS = ["#ffd54a", "#ff7ab8", "#6fe3c4", "#8ab6ff", "#fff1b8"];

/**
 * Deterministic stand-in for Math.random, keyed by (pair, particle, axis).
 *
 * Not for the aesthetics — for stability. This app re-renders the table on
 * every websocket frame (a presence blip, a late vote, a cue change), and a
 * fresh random per render would rewrite each particle's animation string and
 * restart all of them mid-flight.
 */
function scatter(pair: number, k: number, axis: number): number {
  const x = Math.sin(pair * 127.1 + k * 311.7 + axis * 74.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * When the celebration may start, and how far apart the pairs fire.
 *
 * The start waits out the slowest card: flip-in is staggered by index, and
 * card-hop runs 450ms from 620 + index*40. Starting on a fixed delay meant
 * the first pair jumped while the last cards were still turning over.
 */
export function celebrationBeats(seatCount: number, groupCount: number) {
  // Both budgets live in lib/motion so the high-five and the pile-on cannot
  // drift apart — two copies would disagree, and then one animation starts
  // underneath the other.
  return { start: revealSettledAt(seatCount), stagger: staggerFor(groupCount) };
}

type Celebration = { animation?: string; burst: boolean; beat: number; pair: number };

/** A ring pair's measured lean, and (on the pair's first seat) where they meet. */
type Reach = { x: number; y: number; burst?: { x: number; y: number } };

/**
 * Pairs seats off for the high-five, one pass per rendered rank.
 *
 * Pairing on index alone breaks the moment the seats wrap: an odd-length rank
 * hands its last seat a partner on the row below, and the two lean at each
 * other across the whole table. `rows` carries each seat's measured rank, so
 * pairing happens inside a rank. A rank's odd seat out trails onto its rank's
 * last pair and jumps solo on that pair's own beat, rather than getting a
 * later beat of its own — the only rank that gets its own beat for a solo is
 * one with just a single seat, which has no pair to trail.
 */
export function planCelebration(rows: number[], celebrate: boolean): Celebration[] {
  const plan: Celebration[] = rows.map(() => ({ burst: false, beat: 0, pair: 0 }));
  if (!celebrate) return plan;
  const groups: number[][] = [];
  for (const rank of new Set(rows)) {
    const inRank = rows.map((r, i) => (r === rank ? i : -1)).filter((i) => i >= 0);
    for (let i = 0; i < inRank.length; i += 2) {
      const slice = inRank.slice(i, i + 2);
      // The leftover seat of an odd rank rides along on the rank's last
      // pair instead of starting a group of its own — it doesn't get a beat
      // (or a slot in groupCount's stagger budget) that the pair beside it
      // doesn't already have.
      if (slice.length === 1 && i > 0) groups[groups.length - 1].push(...slice);
      else groups.push(slice);
    }
  }
  const { start, stagger } = celebrationBeats(rows.length, groups.length);
  groups.forEach((group, g) => {
    const beat = start + g * stagger;
    group.forEach((seat, side) => {
      const lone = group.length === 1;
      const name = lone || side === 2 ? "solo" : side === 0 ? "right" : "left";
      plan[seat] = {
        animation: `highfive-${name} ${CELEBRATION_MS}ms linear ${beat}ms both`,
        // One burst per pair, owned by the right seat and thrown into the gap.
        burst: side === 0 && group.length > 1,
        beat,
        pair: g,
      };
    });
  });
  return plan;
}

/** The impact flash and its confetti, anchored between a pair's two seats. */
function Burst({ pair, beat, at: meet }: { pair: number; beat: number; at?: { x: number; y: number } }) {
  const at = beat + CELEBRATION_MS * IMPACT;
  return (
    <span
      aria-hidden
      data-testid="highfive-burst"
      className="pointer-events-none absolute left-[calc(100%+6px)] top-[23px] z-[3] h-0 w-0"
      // On the ring the pair meet between their measured discs, not beside the seat.
      style={meet && { left: meet.x, top: meet.y }}
    >
      {/* Pulled 34ms early so the flash is at its brightest ON the contact
          frame. Peaking after it reads as two separate events. */}
      <span
        className="absolute -left-[17px] -top-[17px] h-[34px] w-[34px] rounded-full opacity-0"
        style={{
          background: "radial-gradient(circle,#fff 0%,#ffe27a 45%,transparent 70%)",
          animation: `highfive-flash 420ms ease-out ${at - 34}ms both`,
        }}
      />
      {Array.from({ length: BITS }, (_, k) => {
        const angle = scatter(pair, k, 1) * 2 * Math.PI;
        const speed = 30 + scatter(pair, k, 2) * 40;
        const spin = (scatter(pair, k, 5) < 0.5 ? -1 : 1) * (200 + scatter(pair, k, 6) * 430);
        return (
          <span
            key={k}
            className="absolute h-[9px] w-[6px] rounded-[1px] opacity-0"
            style={
              {
                background: CONFETTI_COLORS[k % CONFETTI_COLORS.length],
                "--dx": `${Math.round(Math.cos(angle) * speed)}px`,
                "--dy0": `${Math.round(-12 - scatter(pair, k, 3) * 26)}px`,
                "--dy": `${Math.round(42 + scatter(pair, k, 4) * 44)}px`,
                "--spin": `${Math.round(spin)}deg`,
                animation: `highfive-confetti ${Math.round(560 + scatter(pair, k, 7) * 300)}ms linear ${Math.round(at - 24 + scatter(pair, k, 8) * 40)}ms both`,
              } as CSSProperties
            }
          />
        );
      })}
    </span>
  );
}

/**
 * When the overlay's animations actually began, on the page clock — the
 * frame timeline's time, not the moment `animate()` returned, which is what
 * timing sound from the call gets wrong. Undefined where nothing is animating.
 */
function animationStart(layer: HTMLElement): Promise<number> | undefined {
  const first = layer.firstElementChild?.getAnimations?.()[0];
  return first?.ready.then((a) => Number(a.startTime ?? performance.now()));
}

export function Table({
  seated,
  spectators,
  online,
  votedUserIds,
  votes,
  revealed,
  consensus,
  facilitatorId,
  meId,
  cueState = null,
  status = "live",
  onRemove,
  kicked = null,
  antics = false,
  roundVersion = 0,
  deck = [],
  hasRound = true,
  center,
}: {
  /** Drawn on the felt in the middle of the seats: the revealed result. */
  center?: ReactNode;
  /** The deck's values, in order. Gravity cards rank revealed votes by it. */
  deck?: readonly string[];
  /**
   * False before a story is dealt. The seats stay. The cards, the vote
   * count, and the round effects do not, so the room is not a round that
   * is waiting on votes.
   */
  hasRound?: boolean;
  /** Decorative table effects, a facilitator switch. */
  antics?: boolean;
  /** Seeds the effects so every client sees the same one. */
  roundVersion?: number;
  seated: Person[];
  spectators: Person[];
  online: Set<string>;
  votedUserIds: string[];
  votes: Map<string, string>;
  revealed: boolean;
  consensus: boolean;
  facilitatorId: string;
  meId: string;
  /** Owned and accumulated by PokerRoom. null when the light is cut. */
  cueState?: CueState | null;
  /** The socket's state, and the only thing that tells a rejoin from a blip. */
  status?: ConnectionStatus;
  /**
   * Offered only to a facilitator in a live room. Its presence is the whole
   * permission check on this side — the seat never decides for itself.
   */
  onRemove?: (person: Person) => void;
  /**
   * Somebody was removed from the room, as its own event.
   *
   * It cannot be inferred from the envelope. `participants` is now the room's
   * own roster and a removed person does leave it — RemoveMember deletes their
   * session_participants row — but the next envelope is what carries that, and
   * until it lands the seat is merely quiet, which is exactly what closing a
   * laptop looks like. Booting every seat that goes silent would boot half the
   * room; hence a frame that says a removal happened, and a sequence number so
   * a second removal of the same person is a second event.
   */
  kicked?: { userId: string; seq: number } | null;
}) {
  const { joined } = useRosterDelta([...online], status, meId);

  // Who the kick has already carried off. Held here because nothing upstream
  // can in the frame that carries the kick: `seated` still contains them until
  // the next envelope, which is rebuilt without their participants row. Cleared
  // when their presence comes back — a rejoin gets its seat, and its drop-in,
  // like anybody else arriving.
  //
  // The roster delta's `left` is deliberately NOT the trigger: it fires for
  // every dropped connection in the room, and a boot per closed laptop is not
  // the feature. Only the `kicked` event says a removal happened.
  //
  // Pruned against presence rather than against the join delta: the delta
  // holds its last value for as long as nothing changes, so a seat kicked in
  // the same breath as somebody else's arrival was un-departed by a "join"
  // that had already happened and put straight back in the row. Observed in a
  // browser, not theorized. Each entry therefore waits until it has actually
  // been seen absent before a return can clear it, which also survives the
  // envelope that still lists the victim as present arriving after the kick.
  const [departed, setDeparted] = useState<{ id: string; absent: boolean }[]>([]);
  const kept = departed
    .map((d) => (d.absent || online.has(d.id) ? d : { ...d, absent: true }))
    .filter((d) => !(d.absent && online.has(d.id)));
  if (kept.length !== departed.length || kept.some((d, i) => d !== departed[i])) setDeparted(kept);
  // The seat being launched: still in the row, holding its gap open, but not
  // drawn — its clone is the thing in flight.
  const [flying, setFlying] = useState<string | null>(null);
  // The server drops a kicked person from the roster, and that envelope can
  // land before the boot connects. Until the kick closes, their seat is held at
  // its last position so the boot has something to hit and the gap stays open.
  const [closedSeq, setClosedSeq] = useState(0);
  const holding = kicked && kicked.seq !== closedSeq ? kicked.userId : null;
  const lastRow = useRef<Person[]>([]);
  let row = seated;
  if (holding && !seated.some((p) => p.userId === holding)) {
    const at = lastRow.current.findIndex((p) => p.userId === holding);
    if (at >= 0) row = [...seated.slice(0, at), lastRow.current[at], ...seated.slice(at)];
  }
  lastRow.current = row;
  const onTable =
    kept.length > 0 ? row.filter((p) => !kept.some((d) => d.id === p.userId)) : row;

  const { votedCount, canVote, voted, away } = voteTally(onTable, online, votedUserIds, votes);

  // Which rendered rank each seat landed in. Measured rather than derived:
  // how many seats fit a rank depends on the viewport and on whether the
  // StoryQueue aside is sharing the row, which no arithmetic here can know.
  // Reduced motion cancels every animation globally in tokens.css, so the
  // whole celebration — the particle nodes included — is skipped outright.
  // A reload of a revealed room is not a reveal: gate the turn-over on the
  // reveal having happened during this mount. Cleared when the round resets.
  const revealedOnLoad = useRef(revealed);
  if (!revealed) revealedOnLoad.current = false;
  const ranksRef = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<number[]>([]);
  const [reach, setReach] = useState<Map<number, Reach>>(() => new Map());
  const reduced =
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [revealRing, setRevealRing] = useState(false);
  const wasRevealed = useRef(revealed);
  useEffect(() => {
    const justRevealed = revealed && !wasRevealed.current;
    wasRevealed.current = revealed;
    if (!reduced || !justRevealed) {
      setRevealRing(false);
      return;
    }
    setRevealRing(true);
    const timer = window.setTimeout(() => setRevealRing(false), 600);
    return () => window.clearTimeout(timer);
  }, [reduced, revealed]);
  // Gravity cards. Waits out the reveal's own motion, then each numeric card
  // drops into the felt by its rank: "fall" runs the spring sim imperatively,
  // "rest" renders the final offset. Reduced motion and a reload go straight
  // to rest. Depths come only from revealed votes.
  const fieldRef = useRef<HTMLDivElement>(null);
  const slotRefs = useRef(new Map<string, HTMLDivElement>());
  const [sink, setSink] = useState<"off" | "fall" | "rest">("off");
  const [felt, setFelt] = useState(860);
  const sinking = antics && revealed;
  if (!sinking && sink !== "off") setSink("off");
  const depths = sinkOffsets(sinking, votes, deck, felt);
  const depthsRef = useRef(depths);
  useLayoutEffect(() => {
    depthsRef.current = depths;
  });
  useEffect(() => {
    if (!sinking || sink !== "off") return;
    setFelt(fieldRef.current?.clientWidth || 860);
    if (reduced || revealedOnLoad.current) return setSink("rest");
    const id = setTimeout(() => setSink("fall"), revealSettledAt(onTable.length));
    return () => clearTimeout(id);
  }, [sinking, sink, reduced, onTable.length]);
  useEffect(() => {
    if (sink !== "fall") return;
    const top = maxSink(felt);
    const bodies = [...depthsRef.current].flatMap(([id, d]) => {
      const el = slotRefs.current.get(id);
      return el && d > 0 ? [{ el, s: makeSink(d, d / top), top }] : [];
    });
    const clock = { acc: 0, last: null as number | null, raf: 0, done: false };
    const frame = (now: number) => {
      clock.acc += clock.last === null ? 0 : Math.min(0.1, (now - clock.last) / 1000);
      clock.last = now;
      for (; clock.acc >= SINK_DT; clock.acc -= SINK_DT) for (const b of bodies) stepSink(b.s, SINK_DT);
      for (const b of bodies) {
        // Half pixels: the friction snap already ends the motion, and this
        // keeps any sub-pixel residue off the screen.
        b.el.style.top = `${Math.round(b.s.y * 2) / 2}px`;
        b.el.style.setProperty("--dent", String(b.s.y / b.top));
      }
      if (bodies.every((b) => sinkAtRest(b.s))) {
        clock.done = true;
        return setSink("rest");
      }
      clock.raf = requestAnimationFrame(frame);
    };
    clock.raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(clock.raf);
      // At rest React has already committed the final `top`; only an
      // interrupted fall is wiped.
      if (!clock.done)
        for (const b of bodies) {
          b.el.style.top = "";
          b.el.style.removeProperty("--dent");
        }
    };
  }, [sink, felt]);
  const celebrate = consensus && revealed && rows.length === onTable.length && !reduced && !revealedOnLoad.current;

  // Near-unanimity is the moment a room most wants a reaction and the one the
  // table used to answer with silence. Consensus and near-consensus are
  // mutually exclusive, so this is its own trigger rather than a reuse.
  const pileOnRef = useRef<HTMLDivElement>(null);
  const outlier = revealed
    ? pileOnOutlier(
        onTable.flatMap((p) => {
          const value = votes.get(p.userId);
          return value === undefined ? [] : [{ userId: p.userId, value }];
        }),
      )
    : null;

  useEffect(() => {
    const layer = pileOnRef.current;
    if (!layer || !outlier || reduced || revealedOnLoad.current) return;
    // Measured when the volley leaves, not at the reveal. The reveal re-lays
    // the table out (the result grows, the ring can give way to the ranks,
    // the hand folds), so a seat read at the reveal is where the target used
    // to sit: on a 1440x900 laptop that was 500px above where she ended up.
    const wait = revealSettledAt(onTable.length);
    const revealedAt = performance.now();
    let stop = () => {};
    let canceled = false;
    let watch: ResizeObserver | null = null;
    const aim = () => {
      const target = layer.parentElement?.querySelector(
        `[data-seat-user="${CSS.escape(outlier)}"] [data-avatar]`,
      );
      if (!target) return;
      const throwers = Array.from(
        layer.parentElement?.querySelectorAll("[data-seat-user] [data-avatar]") ?? [],
      ).filter((el) => el !== target);
      const geometry = measurePileOn({ layer, throwers, target, emojiRadius: EMOJI_RADIUS });
      if (!geometry) return;
      let seed = 0;
      for (const ch of outlier) seed = (seed * 31 + ch.charCodeAt(0)) | 0;
      const plan = planPileOn(geometry, seed, performance.now() - revealedAt);
      const stopMotion = playPileOn(layer, plan);
      // Heard only by viewers with sounds on; a seat change mid-reveal replays
      // the volley, and its sound with it.
      const stopSound = notificationAudio.hits(
        plan.throws.map((t) => ({ emoji: t.emoji, atMs: t.delayMs + t.impactMs })),
        animationStart(layer),
      );
      const done = window.setTimeout(() => watch?.disconnect(), Math.round(plan.endMs));
      stop = () => {
        window.clearTimeout(done);
        stopMotion();
        stopSound();
      };
    };
    const fire = () => {
      stop();
      stop = () => {};
      // A seat mid-FLIP is drawn where it was, not where it now sits, and the
      // volley is aimed at what is drawn. Wait the slide out first.
      const sliding = Array.from(
        layer.parentElement?.querySelectorAll<HTMLElement>("[data-seat-user]") ?? [],
        (seat) => seat.getAnimations?.() ?? [],
      )
        .flat()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity);
      if (sliding.length === 0) return aim();
      void Promise.all(sliding.map((a) => a.finished.catch(() => undefined))).then(() => {
        if (!canceled) aim();
      });
    };
    const timer = window.setTimeout(() => {
      fire();
      // The result keeps growing after the reveal and can tip the ranks into
      // their dense size, which re-wraps the seats mid-volley. A change of the
      // ranks' or the felt's size re-aims the volley from where the seats are
      // now. The baseline is read here, not from the observer's first notice:
      // that arrives a frame later and can already carry the re-wrap.
      const field = fieldRef.current;
      const ranks = ranksRef.current;
      if (!field || !ranks || typeof ResizeObserver === "undefined") return;
      const size = (el: HTMLElement) => `${el.offsetWidth}x${el.offsetHeight}`;
      const sizes = new Map<Element, string>([
        [field, size(field)],
        [ranks, size(ranks)],
      ]);
      watch = new ResizeObserver((entries) => {
        let moved = false;
        for (const e of entries) {
          const now = size(e.target as HTMLElement);
          if (sizes.get(e.target) !== now) moved = true;
          sizes.set(e.target, now);
        }
        if (moved) fire();
      });
      watch.observe(field);
      watch.observe(ranks);
    }, wait);
    return () => {
      canceled = true;
      window.clearTimeout(timer);
      watch?.disconnect();
      stop();
    };
  }, [outlier, reduced, onTable.length]);

  // The kick. Everything is solved before a node exists, and the row is gated
  // on the launch's exit rather than on the contact: at contact the seat is
  // only hidden, so its gap is held open under the thing the eye is following.
  // Its own overlay, never the pile-on's — either teardown empties the layer
  // it owns, and one shared layer would strand whichever animation was second.
  const kickRef = useRef<HTMLDivElement>(null);
  const kickSeq = kicked?.seq ?? 0;
  const victim = kicked?.userId ?? null;
  useEffect(() => {
    const layer = kickRef.current;
    if (!layer || !victim) return;
    // A removal nobody can animate is still a removal.
    const close = () => {
      setDeparted((d) => (d.some((x) => x.id === victim) ? d : [...d, { id: victim, absent: false }]));
      setClosedSeq(kickSeq);
    };
    const seat = layer.parentElement?.querySelector<HTMLElement>(
      `[data-seat-user="${CSS.escape(victim)}"]`,
    );
    const avatar = seat?.querySelector("[data-avatar]");
    if (reduced || !seat || !avatar) {
      close();
      return;
    }
    const plan = planKick(measureKick({ layer, seat, avatar, bootPx: BOOT_PX }));
    // Null where there is no arc to swing through. The glyph is never created,
    // so there is nothing left standing on the felt.
    if (!plan) {
      close();
      return;
    }
    const stopMotion = playKick(layer, plan, seat, {
      onContact: () => setFlying(victim),
      onExit: () => {
        setFlying(null);
        close();
      },
    });
    const stopSound = notificationAudio.hits(
      [{ emoji: "🥾", atMs: plan.impactMs }],
      animationStart(layer),
    );
    return () => {
      stopMotion();
      stopSound();
    };
    // Keyed on the sequence number: the same person removed twice is two kicks.
  }, [kickSeq, victim, reduced]);


  const plan = planCelebration(rows, celebrate);

  // Held in a ref rather than state: the animation string has to survive every
  // later websocket frame untouched, or React rewrites it and restarts the
  // fall halfway down. Nothing schedules a timer to clean these up — a
  // finished CSS animation costs nothing, and the map is bounded by the roster.
  const dropsRef = useRef(new Map<string, CSSProperties>());
  if (!reduced && joined.length > 0) {
    for (const d of planDropIn({ joined, seatCount: onTable.length, revealed })) {
      dropsRef.current.set(d.userId, {
        "--drop-d": `${d.distancePx}px`,
        animation: `seat-drop ${Math.round(d.durationMs)}ms linear ${Math.round(d.delayMs)}ms both`,
      } as CSSProperties);
    }
  }
  for (const id of dropsRef.current.keys()) {
    if (!onTable.some((p) => p.userId === id)) dropsRef.current.delete(id);
  }

  // On the ring (tabletop.css, lg and tall) the result sits in the middle of
  // the ellipse: the field takes the height at which the result's measured box
  // clears every seat's measured box, at any seat count. When that height
  // is more than the room has above the hand, the table leaves the
  // ring for the wrapped ranks (data-ring="compact"). Off the ring the result
  // flows under the ranks and the field keeps its own height.
  const ringSizes = useRef(new Map<string, { w: number; h: number }>());
  const fitKey = useRef("");
  const fitRef = useRef(() => {});
  fitRef.current = () => {
    const field = fieldRef.current;
    const ranks = ranksRef.current;
    if (!field || !ranks) return;
    const put = (k: string, v: string | null) => {
      if (v === null) field.style.removeProperty(k);
      else if (field.style.getPropertyValue(k) !== v) field.style.setProperty(k, v);
    };
    // Past the dense ranks: "field" scrolls the ranks inside the felt down to the hand,
    // "page" lets the page scroll under the docked hand. Written only when the choice
    // changes: taking tabindex off a focused field, even for a moment, blurs it.
    const overflow = (mode: "" | "field" | "page", cap: number | null = null) => {
      put("--fit-max", cap === null ? null : `${cap}px`);
      if ((field.dataset.overflow ?? "") === mode) return;
      if (mode) field.dataset.overflow = mode;
      else delete field.dataset.overflow;
      if (mode === "field") {
        field.tabIndex = 0;
        field.setAttribute("role", "region");
        field.setAttribute("aria-label", "Seats");
      } else {
        field.removeAttribute("tabindex");
        field.removeAttribute("role");
        field.removeAttribute("aria-label");
      }
    };
    const ring = (on: boolean) => {
      if (on) {
        delete field.dataset.ring;
        delete field.dataset.density;
        overflow("");
      } else if (field.dataset.ring !== "compact") field.dataset.ring = "compact";
    };
    if (getComputedStyle(field).getPropertyValue("--ring-on").trim() !== "1") {
      for (const v of ["--ring-ix", "--ring-cw", "--ring-h"]) put(v, null);
      return ring(true);
    }
    // Reads first. Seats are sized on the ring; in the compact ranks they keep
    // their last ring size, so the choice does not flip on its own layout.
    const compact = field.dataset.ring === "compact";
    const els = [...ranks.querySelectorAll<HTMLElement>("[data-seat-user]")];
    // A new roster or a renamed seat makes every cached size stale; a new
    // width only the ranks' heights (the felt narrows by a scrollbar in compact,
    // so the width cannot key the ring sizes without flipping the choice).
    const key = els.map((s) => `${s.dataset.seatUser}:${s.querySelector("[data-seat-name-text]")?.textContent ?? ""}`).join(",");
    if (key !== fitKey.current) {
      fitKey.current = key;
      ringSizes.current.clear();
    }
    if (!compact) for (const s of els) ringSizes.current.set(s.dataset.seatUser!, { w: s.offsetWidth, h: s.offsetHeight });
    const known = [...ringSizes.current.values()];
    const biggest = { w: Math.max(0, ...known.map((k) => k.w)), h: Math.max(0, ...known.map((k) => k.h)) };
    const seats = els.map((s) => ({
      deg: parseFloat(s.style.getPropertyValue("--seat-a")) || 0,
      ...(ringSizes.current.get(s.dataset.seatUser!) ?? biggest),
    }));
    const box = field.querySelector<HTMLElement>("[data-table-center]");
    const boxH = box?.offsetHeight ?? 0;
    const W = field.offsetWidth;
    const hand = document.querySelector<HTMLElement>("[data-poker-hand]");
    let top = field.getBoundingClientRect().top + window.scrollY;
    for (let el = field.parentElement; el; el = el.parentElement) top += el.scrollTop;
    // The room above the hand, from the field's top at rest.
    const budget = window.innerHeight - top - (hand?.offsetHeight ?? 0);
    // The widest seat (a long name) pulls the ellipse in so its box stays on the felt.
    const ix = ringInsetX(seats);
    const apart = ringSeatsHeight(W, seats, ix);
    // A wide seat at 3 or 9 o'clock narrows the result to the felt between them.
    const w = box ? ringWidth(W, seats, Math.min(W * 0.54, W - 480, 1100), undefined, ix) : 0;
    // The whole ring, the result included. Checking the seats alone let a
    // revealed result (a column of faces per value) stretch a 316px ring to
    // 1047px on a 1440x900 laptop and push half the table out of the window.
    const height = box ? Math.max(apart, ringHeight(W, seats, { w, h: boxH }, ix)) : apart;
    if (height > budget) {
      for (const v of ["--ring-ix", "--ring-cw", "--ring-h"]) put(v, null);
      ring(false);
      // The wrapped ranks at full size, or denser when those measure taller
      // than the budget. Both are measured in this pass, so a resize never
      // leaves a density chosen from a height of another width (#1266). The
      // scrolling state stays on the field while it measures: scrollHeight is
      // the content's height under the cap too.
      delete field.dataset.density;
      // Its laid-out height, not its drawn one: on a reveal the field's grow
      // animation holds the old, shorter height for half a second, and a fit
      // read from it undid the dense ranks and re-wrapped the seats mid-celebration.
      const tall = () => Math.max(field.offsetHeight, field.scrollHeight);
      if (tall() <= budget) return overflow("");
      field.dataset.density = "dense";
      if (tall() <= budget) return overflow("");
      // What follows the field above the hand (the felt's foot, the waiting line, the gap) keeps its room too.
      const before = hand?.previousElementSibling;
      const fieldBox = field.getBoundingClientRect();
      const after = before ? before.getBoundingClientRect().bottom - fieldBox.bottom + (parseFloat(getComputedStyle(hand!.parentElement!).rowGap) || 0) : 0;
      const cap = Math.floor(budget - after);
      // The field scrolls only when that still shows two whole ranks, the seats
      // alone do not fit, and no result is on the table (a result is read whole).
      const origin = fieldBox.top - field.scrollTop;
      const tops = [...new Set(els.map((s) => Math.round(s.getBoundingClientRect().top)))].sort((x, y) => x - y);
      const bottom = (rank: number) => Math.max(...els.filter((s) => Math.round(s.getBoundingClientRect().top) <= tops[rank]).map((s) => s.getBoundingClientRect().bottom)) - origin;
      const scrolls = !box && tops.length > 2 && cap >= bottom(1) + 8 && bottom(tops.length - 1) > cap;
      return scrolls ? overflow("field", cap) : overflow("page");
    }
    ring(true);
    put("--ring-ix", `${ix}px`);
    put("--ring-cw", box ? `${w}px` : null);
    put("--ring-h", `${height}px`);
  };
  // One observer for the table's life. A notice that only the field's height
  // changed is the fit's own write, not a reason to fit again.
  const observer = useRef<ResizeObserver | null>(null);
  const fieldW = useRef(-1);
  useLayoutEffect(() => {
    fitRef.current();
    const field = fieldRef.current;
    if (!field || typeof ResizeObserver === "undefined") return;
    observer.current ??= new ResizeObserver((entries = []) => {
      const f = entries.find((e) => e.target === fieldRef.current);
      const onlyHeight = entries.length === 1 && f && f.contentRect.width === fieldW.current;
      if (f) fieldW.current = f.contentRect.width;
      if (!onlyHeight) fitRef.current();
    });
    observer.current.observe(field);
    field.querySelectorAll("[data-table-center], [data-seat-user]").forEach((s) => observer.current!.observe(s));
  });
  useEffect(() => {
    const refit = () => fitRef.current();
    window.addEventListener("resize", refit);
    return () => {
      window.removeEventListener("resize", refit);
      observer.current?.disconnect();
    };
  }, []);

  // After the fit's layout effect, not before: the reveal can take the table
  // off the ring, and ranks read from the ring's seat positions would pair
  // people across the table.
  useLayoutEffect(() => {
    const el = ranksRef.current;
    const field = fieldRef.current;
    if (!el || !field) return;
    // A single measurement, before paint: the celebration is a one-shot, so a
    // resize mid-jump is not worth a ResizeObserver that outlives it.
    const seats = Array.from(el.children) as HTMLElement[];
    const onRing =
      field.dataset.ring !== "compact" && getComputedStyle(field).getPropertyValue("--ring-on").trim() === "1";
    if (!onRing) {
      const tops = seats.map((c) => c.offsetTop);
      const order = [...new Set(tops)].sort((x, y) => x - y);
      setRows(tops.map((t) => order.indexOf(t)));
      setReach(new Map());
      return;
    }
    // On the ring the seats are in ring order, so one rank pairs each seat
    // with the neighbor beside it on the ellipse. Neighbors there sit a few
    // hundred pixels apart, not the 17px lean the ranks were tuned for, so
    // each partner is sent half the measured gap toward the other and the
    // burst goes where they meet.
    setRows(seats.map(() => 0));
    const centers = seats.map((seat) => {
      const r = seat.querySelector("[data-avatar]")?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2, radius: r.width / 2 } : null;
    });
    const next = new Map<number, Reach>();
    for (let i = 0; i + 1 < seats.length; i += 2) {
      const a = centers[i];
      const b = centers[i + 1];
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const half = Math.max(0, len - a.radius - b.radius) / 2;
      const ux = (dx / len) * half;
      const uy = (dy / len) * half;
      const box = seats[i].getBoundingClientRect();
      const burst = { x: (a.x + b.x) / 2 - box.left, y: (a.y + b.y) / 2 - box.top };
      next.set(i, { x: ux, y: uy, burst });
      next.set(i + 1, { x: -ux, y: -uy });
    }
    setReach(next);
  }, [onTable.length, revealed]);

  // The field grows to hold the center once the hand has gone. Measured in px
  // and animated here, so every engine eases it (CSS cannot transition to auto
  // outside Chromium); the old height holds through the delay. Ahead of the
  // seat FLIP below, so it measures the seats at the held height. The height
  // is read every render, so a seat that joined mid-round grows from where
  // the voting field last stood, never from a stale, shorter one.
  const fieldHeight = useRef(0);
  const hadCenter = useRef(false);
  const grow = useRef<Animation | null>(null);
  const hasCenter = !!center;
  useLayoutEffect(() => {
    const el = fieldRef.current;
    if (!el) return;
    const from = fieldHeight.current;
    const to = el.getBoundingClientRect().height;
    fieldHeight.current = to;
    const revealing = hasCenter && !hadCenter.current;
    hadCenter.current = hasCenter;
    if (!hasCenter) grow.current?.cancel();
    if (!revealing || !from || from === to || motionReduced() || typeof el.animate !== "function") return;
    grow.current = el.animate(
      { height: [`${from}px`, `${to}px`] },
      { duration: 480, delay: HAND_LEAVE_MS, easing: "cubic-bezier(.45,0,.2,1)", fill: "backwards" },
    );
  });
  useEffect(() => () => grow.current?.cancel(), []);

  // FLIP, every render: the row has already re-laid-out by the time this runs,
  // so the seats that moved are pushed back to where they were and released.
  // A joiner is absent from the previous map and so is left to its own drop.
  const seatBoxes = useRef<Map<string, Box>>(new Map());
  useLayoutEffect(() => {
    const el = ranksRef.current;
    if (!el) return;
    const last = measureSeats(el);
    if (!reduced) releaseFlip(el, flipDeltas(seatBoxes.current, last), FLIP_MS);
    seatBoxes.current = last;
  });

  // Background-color only, and never a transform or filter: this div is an
  // ancestor of the per-seat `perspective: 600px` containers, and either one
  // would flatten the flip's 3D context.
  const field = cueState ? `var(${cueVar(cueState)})` : "var(--color-felt-deep)";
  const count = revealed
    ? `${votedCount} ${votedCount === 1 ? "vote" : "votes"} on the table`
    : `${votedCount} of ${canVote} voted`;

  return (
    <div className="pt-3.5">
      <div
        ref={fieldRef}
        data-testid="table-field"
        data-cue={cueState ?? "off"}
        data-reveal-ring={revealRing || undefined}
        // Antics: room under the cards for the deepest sink plus its overshoot.
        className={`relative rounded-panel px-2 pt-4 ${antics ? "pb-6" : "pb-4"} ${revealRing ? "outline-2 outline-go" : ""}`}
        style={{
          background: field,
          "--ring-iy": `${RING_INSET.y}px`,
          // Under reduced motion tokens.css leaves only a short color
          // transition here. There is no JS interpolation to stop.
          transition: "background-color var(--dur-flip) var(--ease-settle)",
        } as CSSProperties}
      >
        {hasRound && (
          // The projected-screen question is "are we waiting on anyone?", and
          // it used to be answered in 11px under the field. The numerals are
          // tabular so the row does not shimmer as votes land. aria-hidden:
          // the live region below is the single voice for this.
          <p
            data-testid="waiting-count"
            aria-hidden="true"
            // Kept in the layout through the reveal so the seats do not jump up.
            // Its text stays the pre-reveal "voted" line while it fades: a
            // change of words or width under the fade reads as a pop.
            style={revealed ? (reduced ? { visibility: "hidden" } : { animation: "fade-out 220ms ease-in both" }) : undefined}
            className="mb-3 text-center text-[1.5rem] font-semibold tabular-nums text-[var(--tt-felt-ink)]"
          >
            {votedCount}
            <span className="text-[var(--tt-felt-ink-soft)]"> / {canVote}</span>
            <span className="ml-2 align-middle text-xs uppercase tracking-[0.08em] text-[var(--tt-felt-ink-soft)]">
              voted
            </span>
            {away > 0 && (
              <span className="ml-2 align-middle text-xs uppercase tracking-[0.08em] text-[var(--tt-felt-ink-soft)]">
                · {away} away
              </span>
            )}
          </p>
        )}

        {/* Ranks, not a scroller. From lg up a seat is 92px so a screenshared
            table reads at distance; the counts below predate that.
            A seat is 74px plus a 12px gap — 86px —
            measured in Chrome at 876a033, not calculated. 15 seats never fit
            one rank: 1280 wraps 10/5 into a 869px row, the widest measured
            anywhere. 1024 is the odd one and takes THREE ranks (7/7/1),
            because `lg` is where the StoryQueue aside joins the row while 768
            still stacks it below — so 1024's row measures 613px, 68px
            NARROWER than 768's 681px, and the count goes up as the viewport
            does. On a phone it is 3-4 seats a rank depending on whether the
            platform reserves space for a scrollbar; not measured on a real
            mobile viewport. Centered: wrapped ranks that center read as a
            table, left-aligned they read as a roster. */}
        <div
          ref={ranksRef}
          data-testid="seat-ranks"
          className={
            "mx-auto flex flex-wrap items-start justify-center gap-x-3 " +
            (hasRound ? "gap-y-9" : "gap-y-4")
          }
        >
          {onTable.map((p, i) => {
            // Seats are the people who have been in this room, so a seat is
            // never drawn as absent: it turns its card over like any other.
            const state = revealed ? "face" : voted.has(p.userId) ? "back" : "empty";
            // Gone from the room. Dimmed only when they have nothing on the
            // table: an away voter's card is still part of the count. The name
            // is never dimmed, so it keeps its contrast.
            const isAway = !online.has(p.userId);
            const dim = isAway && !voted.has(p.userId);
            const five = plan[i] ?? { burst: false, beat: 0, pair: 0 };
            const lean = five.animation && !five.animation.startsWith("highfive-solo") ? reach.get(i) : undefined;
            // The keyframe name only picks which way the body tilts, so it follows the measured direction.
            const fiveStyle = lean
              ? ({
                  animation: five.animation!.replace(/highfive-(right|left)/, lean.x >= 0 ? "highfive-right" : "highfive-left"),
                  "--hf-x": `${Math.round(lean.x)}px`,
                  "--hf-y": `${Math.round(lean.y)}px`,
                } as CSSProperties)
              : { animation: five.animation };
            const seatA = 90 + (360 * (i - Math.max(0, onTable.findIndex((s) => s.userId === meId)))) / onTable.length;
            return (
              <div
                key={p.userId}
                data-seat-user={p.userId}
                // On the ellipse the card sits beside the avatar, on the side facing the table center.
                data-seat-side={Math.cos((seatA * Math.PI) / 180) > 0.01 ? "left" : "right"}
                // A tap on a seat focuses it, which is what shows its remove control on touch.
                tabIndex={onRemove && p.userId !== meId ? -1 : undefined}
                className={"group/seat relative flex w-[100px] shrink-0 flex-col lg:w-[92px] items-center gap-2.5" + (p.userId === meId ? " max-[760px]:order-first" : "")}
                style={
                  {
                    // Where this seat sits on the Tabletop ellipse at lg: you at the bottom, the rest round the table.
                    "--seat-a": `${seatA}deg`,
                    ...dropsRef.current.get(p.userId),
                    ...(p.userId === flying && { visibility: "hidden" }),
                  } as CSSProperties
                }
              >
                {onRemove && p.userId !== meId && (
                  // The control, not the decision: it is rendered only where
                  // PokerRoom passes a handler, and the server checks the role
                  // again on the way in.
                  <button
                    type="button"
                    aria-label={`Remove ${safeDisplayName(p.name)}`}
                    onClick={() => onRemove(p)}
                    // 44px hit area, 20px visible chrome — a full-size disc
                    // overlapped neighbors on 74px seats.
                    data-seat-remove
                    className={`tt-dismiss absolute -right-2 -top-2 z-[5] ${TOUCH_HIT}`}
                  >
                    <span>
                      <svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
                        <path d="M3 3l6 6M9 3l-6 6" />
                      </svg>
                    </span>
                  </button>
                )}
                {five.burst && <Burst pair={five.pair} beat={five.beat} at={lean?.burst} />}
                {/* The seat's state line is reserved on every seat, so cards line
                    up. The guest tell stays whole: any name is available to a
                    link guest, so the seat says where it came from. */}
                <Seat
                  userId={p.userId}
                  name={safeDisplayName(p.name)}
                  hue={p.avatarHue}
                  icon={p.avatarIcon}
                  me={p.userId === meId}
                  facilitator={p.userId === facilitatorId}
                  offline={Boolean(dim)}
                  state={[p.userId === meId && "you", p.guest && "guest", isAway && "away"].filter(Boolean).join(" · ") || undefined}
                  avatarStyle={fiveStyle}
                >
                {/* Sinks by `top`, never a transform: this is the flip's
                    perspective container. Absent before a story is dealt:
                    an empty card would say a round is open. */}
                {hasRound && (
                <div
                  data-seat-slot
                  data-rot={ROTATIONS[i % ROTATIONS.length]}
                  ref={(el) => {
                    if (el) slotRefs.current.set(p.userId, el);
                    else slotRefs.current.delete(p.userId);
                  }}
                  className="relative flex h-[74px] items-start lg:h-[92px]"
                  style={
                    {
                      perspective: "600px",
                      top: sink === "rest" ? depths.get(p.userId) || undefined : undefined,
                      "--dent": sink === "rest" ? (depths.get(p.userId) ?? 0) / maxSink(felt) : undefined,
                    } as CSSProperties
                  }
                >
                  {sinking && (
                    // The felt pressed in under the card, deeper as it sinks.
                    <span
                      aria-hidden
                      data-testid="felt-dent"
                      className="pointer-events-none absolute left-1/2 top-[64px] h-2.5 w-[58px] lg:top-[82px] lg:w-[72px]"
                      style={{
                        background: "radial-gradient(ellipse at center, rgb(0 0 0 / 0.45), transparent 70%)",
                        opacity: "calc(var(--dent, 0) * 0.8)",
                        transform: "translateX(-50%) scaleX(calc(0.6 + 0.4 * var(--dent, 0)))",
                      }}
                    />
                  )}
                  {/* Away with nothing played: no card is owed, and none is turned over. */}
                  {!dim && (
                  <SeatCard
                      state={state}
                      value={votes.get(p.userId)}
                      index={i}
                      consensus={consensus}
                      still={revealedOnLoad.current}
                      reduced={reduced}
                    />
                  )}
                </div>
                )}
                </Seat>
              </div>
            );
          })}
        </div>

        {center && <div data-table-center>{center}</div>}

        {spectators.length > 0 && (
          // Once seats wrap, an inline hairline divider has nothing to divide —
          // spectators become their own labeled row below the ranks.
          // No group opacity here: it multiplied through to the text and
          // dropped the heading to 2.8:1.
          <div
            data-testid="spectator-rail"
            className="mx-auto mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-white/60 pt-3"
          >
            <div className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--tt-felt-ink-soft)]">
              spectators
            </div>
            {spectators.map((p) => (
              <div key={p.userId} className="flex items-center gap-2">
                <Avatar
                  name={p.name}
                  hue={p.avatarHue}
                  icon={p.avatarIcon}
                  size="sm"
                  spectator
                />
                <span className="text-xs font-semibold text-[var(--tt-felt-ink)]">
                  {safeDisplayName(p.name)}
                  {p.userId === meId && " (you)"}
                  {p.guest && <span className="font-normal text-[var(--tt-felt-ink-soft)]"> · guest</span>}
                </span>
              </div>
            ))}
          </div>
        )}

        {hasRound && antics && !reduced && (
          <Tumbleweed key={roundVersion} calm={votedUserIds.length === 0} seed={roundVersion} revealed={revealed} />
        )}

        {/* The thrown emoji live here rather than inside a seat: a seat is
            `overflow: visible` but it also wraps, and an arc anchored in one
            would be re-laid-out mid-flight. aria-hidden — the reveal and its
            statistics already say everything this decorates. */}

        <div
          ref={pileOnRef}
          aria-hidden
          data-testid="pileon-layer"
          className="pointer-events-none absolute inset-0 z-[4] overflow-visible"
        />

        {/* The boot and the seat it launches. Its own layer, above the throws:
            a kick landing mid-pile-on empties this one when it is done and
            leaves the other's emoji in flight. */}
        <div
          ref={kickRef}
          aria-hidden
          data-testid="kick-layer"
          className="pointer-events-none absolute inset-0 z-[6] overflow-visible"
        />
      </div>

      {/* One live region for the whole table. The cue itself has no words: it
          is a wash of color over the field, and its steps are internal
          codenames that meant nothing to anyone reading them. The count is the
          plain-language form of the same fact, so it is the only voice here. */}
      {hasRound && (
      <p role="status" className="sr-only">
        {/* Pre-reveal the count is already on the field at 1.5rem, so it is
            spoken here and drawn there — never printed twice. */}
        <span className="sr-only">{count}</span>
      </p>
      )}
    </div>
  );
}
