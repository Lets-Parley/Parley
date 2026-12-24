import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { flushSync } from "react-dom";
import { action, api, ApiError, errorText, getBearer, NetworkError, type Envelope, type Me, type SpaceView } from "../lib/api";
import { spaceApi, spaceSettingsPath, standupTrendApi } from "../lib/paths";
import { listNames, safeDisplayName } from "../lib/displayName";
import type { ConnectionStatus } from "../lib/socket";
import { useCountdown, useMediaQuery, useToast } from "../lib/ui";
import { claimState } from "../lib/derive";
import { Avatar } from "../components/Avatar";
import {
  FacilitatorClaim,
  FacilitatorHandoff,
  useFacilitatorAnnouncement,
} from "../components/FacilitatorControls";
import { ErrorRow, buttonLead, buttonPrimary, buttonQuiet, inputClass } from "../components/Modal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Commitments, type Commitment, type CommitmentReceipt } from "../components/Commitments";
import type { Fail } from "../components/Modal";
import { PluginChrome } from "../components/PluginChrome";
import { EndedBanner, useJustEnded } from "../components/EndedBanner";
import { KudoAnswer, KudoMessageField, KudoNote, type AnswerResult } from "../components/Kudos";
import { AsyncDigest, type CommitmentChange, type ExpectedPerson } from "../components/AsyncDigest";
import { AwayDays } from "../components/AwayDays";
import { TtIcon } from "../components/TtIcon";
import { blockerCount, countedEntries, OUTCOME, roundTally, SEAT_LABEL } from "../lib/standupTally";
import { RoomToolbar } from "../components/RoomToolbar";
import { Felt } from "../components/Felt";
import { Seat } from "../components/Seat";
import { BatonArt, StandupCircle, type CircleSeat } from "../components/StandupCircle";
import { ParticipationChart, type TrendWeek } from "../components/ParticipationChart";
import { FRAME_MS, fallFrames, motionReduced, shortestTurn, slideIn } from "../lib/motion";

// Marigold is "me, now": the speaker ending their own turn.
const buttonSignal = buttonLead.replace("tt-btn-piece", "tt-btn-signal");
// How long a Done, Next or Skip may hold the turn lock before it is given up.
const TURN_TIMEOUT_MS = 10_000;

export type StandupEntry = {
  userId: string;
  yesterday: string;
  today: string;
  blockers: string;
  position: number;
  skipped: boolean;
  /** Advisory "I've finished writing" signal, shown only while gathering. */
  ready: boolean;
  /** When the entry was last written, RFC 3339. Shown as "posted HH:MM". */
  postedAt: string;
  /** The author's display name, so an entry whose author the roster no
      longer seats is still attributed. Empty for a link guest's entry. */
  name?: string;
};
/** Which cluster of controls a failure came from, so it reports there. */
type Where = "chrome" | "gathering" | "round" | "kudos";

/** One kudo given in this room. Names are resolved from the participants. */
export type SessionKudo = {
  id: string;
  fromUserId: string;
  toUserId: string;
  text: string;
  /** The recipient's one line back, absent when there is none. */
  answer?: string;
};

type StandupState = {
  entries: StandupEntry[];
  /** Open commitments for the whole space; only the caller's are answerable. */
  commitments: Commitment[];
  /** Commitments this standup landed, dropped or carried. */
  changes?: CommitmentChange[];
  /** Kudos given in this session, oldest first. Empty for most rounds. */
  kudos: SessionKudo[];
  currentSpeakerId: string | null;
  /** What Done/Next does, by the server's rule: end the round, or hand the
   *  turn to nextSpeakerId (left out for a guest who cannot see that person).
   *  Both absent outside a live sync turn, or from an older server. */
  turnEndsRound?: boolean;
  nextSpeakerId?: string;
  speakerStartedAt: string | null;
  speakerWrapUntil?: string;
  secondsPerPerson: number;
  /** "async": people answer on their own time and nobody holds a turn. */
  mode: "sync" | "async";
  /** An async standup's published cutoff. Passing it does not end the session. */
  closesAt: string | null;
  /** Changes when a private mention list in this async room may be stale. */
  mentionsRevision?: number;
  /** Members away today. Sent only by an open async standup. */
  away?: string[];
  /** Who an open async standup is waiting on. Absent for a guest. */
  expected?: ExpectedPerson[];
};

type PrivateMentions = { needsYou: string[]; asked: string[]; revision?: number };

function isPrivateMentions(value: unknown): value is PrivateMentions {
  if (value === null || typeof value !== "object") return false;
  const { needsYou, asked, revision } = value as Record<string, unknown>;
  return Array.isArray(needsYou) && needsYou.every((id: unknown) => typeof id === "string") &&
    Array.isArray(asked) && asked.every((id: unknown) => typeof id === "string") &&
    (revision === undefined || (typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0));
}

type EntryDraft = { yesterday: string; today: string; blockers: string };
const entryDrafts = new Map<string, EntryDraft>();
const entrySaves = new Map<string, Promise<void>>();
let draftIdentity = "";
let draftGeneration = 0;

window.addEventListener("parley:session-cleared", () => {
  entryDrafts.clear();
  draftIdentity = "";
  draftGeneration++;
});
window.addEventListener("beforeunload", (event) => {
  if (entryDrafts.size === 0) return;
  event.preventDefault();
  event.returnValue = "";
});

// The viewer's own entry is local draft state: it is seeded once from the
// server and never rehydrated from broadcasts, so incoming frames can't eat
// in-flight keystrokes. Saves are debounced; the echo of our own PUT arrives
// as a frame and is ignored by construction.
function useOwnEntryDraft(env: Envelope, meId: string, status: ConnectionStatus) {
  const st = env.state as unknown as StandupState;
  const server = st.entries.find((e) => e.userId === meId);
  const draftKey = `${meId}:${env.id}`;
  const [restored] = useState(() => {
    if (draftIdentity !== meId) {
      entryDrafts.clear();
      draftIdentity = meId;
      draftGeneration++;
    }
    if (env.endedAt) entryDrafts.delete(draftKey);
    return entryDrafts.get(draftKey);
  });
  const [generation] = useState(draftGeneration);
  const [draft, setDraft] = useState<EntryDraft>(restored ?? { yesterday: "", today: "", blockers: "" });
  const seeded = useRef(Boolean(restored));
  const timer = useRef<number | undefined>(undefined);
  // What has been typed but not yet sent. Kept in a ref rather than state so
  // flush() can post the very last keystroke without waiting for a re-render.
  const pending = useRef<{ yesterday: string; today: string; blockers: string } | null>(null);
  const [savedDraft, setSavedDraft] = useState<EntryDraft | null>(null);
  const [edited, setEdited] = useState(Boolean(restored));
  const [yesterdayEdited, setYesterdayEdited] = useState(false);
  // True from the first failed save until one lands. Separate from saveState,
  // which goes back to "saving" on every keystroke: the alert hangs off this,
  // so an offline typist hears it once, not after every pause.
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!seeded.current && server) {
      seeded.current = true;
      setDraft({ yesterday: server.yesterday, today: server.today, blockers: server.blockers });
    }
  }, [server]);

  // Rejects when the save failed. Callers that only fire-and-forget swallow it;
  // flush() deliberately does not, so ending the session can refuse to proceed.
  function send(next: { yesterday: string; today: string; blockers: string }) {
    if (generation !== draftGeneration) return Promise.resolve();
    pending.current = null;
    const done = (entrySaves.get(draftKey) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (generation !== draftGeneration) return;
      try {
        await action(env.id, "standup", next);
        setSavedDraft(next);
        setFailed(false);
        if (entryDrafts.get(draftKey) === next) entryDrafts.delete(draftKey);
      } catch (e) {
        setFailed(true);
        throw e;
      }
    });
    entrySaves.set(draftKey, done);
    const settled = () => {
      if (entrySaves.get(draftKey) === done) entrySaves.delete(draftKey);
    };
    void done.then(settled, settled);
    return done;
  }

  function update(field: keyof typeof draft, value: string) {
    if (generation !== draftGeneration) return;
    const next = { ...draft, [field]: value };
    setDraft(next);
    seeded.current = true;
    setEdited(true);
    if (field === "yesterday") setYesterdayEdited(true);
    entryDrafts.set(draftKey, next);
    pending.current = next;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void send(next).catch(() => {}), 800);
  }

  // Send anything still sitting in the debounce, right now. Anything that ends
  // the session has to await this first: the backend refuses writes to an ended
  // session, so a late debounce would drop the last thing that was typed.
  async function flush() {
    clearTimeout(timer.current);
    const next = pending.current;
    if (next) await send(next);
    else if (failed) await send(draft);
    else await entrySaves.get(draftKey);
  }

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!restored || env.endedAt) return;
    void send(restored).catch(() => {});
    // Restoring a draft makes one attempt; another edit or Retry owns later attempts.
  }, []);
  useEffect(() => {
    if (!env.endedAt) return;
    clearTimeout(timer.current);
    entryDrafts.delete(draftKey);
  }, [env.endedAt, draftKey]);
  useEffect(() => {
    if (status !== "live" || !failed || env.endedAt) return;
    void send(draft).catch(() => {});
    // A connection transition retries once; failed writes wait for editing or Retry.
  }, [status, env.endedAt]);

  return {
    draft, update, failed, flush,
    canSuggestYesterday: !server && !restored && !yesterdayEdited,
    saveState: failed ? "error" : !edited ? "idle" : draft === savedDraft ? "saved" : "saving",
    retry: () => send(draft).catch(() => {}),
  };
}

/**
 * Seconds left in the turn by the server's clock: the offset is taken once per
 * frame, so Date.now() advances against it rather than cancelling out. Ticks
 * twice a second while live and holds while the socket is down.
 */
export function useRemaining({ startedAt, seconds, serverTime, live, wrapUntil }: {
  startedAt: string; seconds: number; serverTime: string; live: boolean; wrapUntil?: string;
}) {
  const [clock, setClock] = useState(() => ({ serverTime, offset: Date.parse(serverTime) - Date.now(), now: Date.now() }));
  // A frame stamped then delivered late (or an older envelope arriving after a
  // newer one) understates the server clock by its delay. Each sample is a
  // lower bound, so keep the largest: the clock never runs backwards.
  if (clock.serverTime !== serverTime) {
    setClock((c) => ({ serverTime, offset: Math.max(c.offset, Date.parse(serverTime) - Date.now()), now: Date.now() }));
  }
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setClock((previous) => ({ ...previous, now: Date.now() })), 500);
    return () => clearInterval(t);
  }, [live]);
  const deadline = wrapUntil ? Date.parse(wrapUntil) : Date.parse(startedAt) + seconds * 1000;
  return Math.ceil((deadline - clock.now - clock.offset) / 1000);
}

export function Timer({
  startedAt,
  seconds,
  serverTime,
  live,
  compact = false,
  label = true,
  wrapUntil,
  onWrapUp,
  wrapping = false,
}: {
  startedAt: string;
  seconds: number;
  serverTime: string;
  /** False while the socket is down: the clock is held rather than guessed. */
  live: boolean;
  /** The sticky phone chip: small digits. */
  compact?: boolean;
  /** Callers that render two Timers speak the turn length once, themselves. */
  label?: boolean;
  wrapUntil?: string;
  onWrapUp?: () => void;
  wrapping?: boolean;
}) {
  const remaining = useRemaining({ startedAt, seconds, serverTime, live, wrapUntil });
  const overtime = live && remaining <= 0;
  const shown = Math.max(0, remaining);
  // A turn running short escalates by weight and ink instead of a hue, which
  // also reads further across a room than a hue shift does.
  const tone = !live
    ? "font-medium text-[var(--tt-ink-mute)]"
    : remaining <= 0
      ? "font-bold text-[var(--tt-stop)]"
      : remaining <= seconds * 0.25
        ? "font-bold text-[var(--tt-ink)]"
        : "font-medium text-[var(--tt-ink-soft)]";
  return (
    // The digits change twice a second, so they stay out of the accessibility
    // tree entirely; the static label carries the only fact worth speaking.
    <span data-overtime={overtime ? "" : undefined}>
      {label && <span className="sr-only">{`Each turn is ${seconds} seconds. A countdown is shown on screen.`}</span>}
      {/* Said once as the clock crosses zero; it empties again on the next turn. */}
      <span aria-live="polite" className="sr-only">{overtime ? "Time is up" : ""}</span>
      {/* The one number six people read from across a projected room. It shipped
          at text-3xl in the corner of the chrome; it is the round's hero now,
          stepped down only where a phone has no width for it. */}
      <span
        aria-hidden="true"
        className={`font-mono leading-none tabular-nums ${compact ? "text-2xl" : "text-[2.75rem] sm:text-[length:var(--text-num-result)]"} ${tone}`}
      >
        {Math.floor(shown / 60)}:{String(shown % 60).padStart(2, "0")}
      </span>
      {/* Overtime had only a hue to carry it. The word is the non-color cue; the
          pulse plays once and is dropped entirely under reduced motion. */}
      {overtime && (
        <span
          aria-hidden="true"
          className={`${compact ? "text-xs" : "mt-1 text-sm"} block font-bold text-[var(--tt-stop)] motion-safe:animate-[pulse_600ms_ease-out_1]`}
        >
          Time
        </span>
      )}
      {onWrapUp && (overtime || wrapUntil) && (
        <button
          type="button"
          className={buttonQuiet + " mt-1 block whitespace-nowrap"}
          aria-disabled={wrapping || !!wrapUntil}
          onClick={() => { if (!wrapping && !wrapUntil) onWrapUp(); }}
        >
          {wrapUntil ? "Wrap-up used" : "Wrap up (+30s)"}
        </button>
      )}
      {/* The largest element on a projected screen was also the one that kept
          counting confidently against a frozen server frame. Held and faded,
          with the reason under it: a stale reading shown as stale. Blanking it
          would be as misleading as running it. */}
      {!live && (
        <span
          aria-hidden="true"
          className="tt-sub mt-0.5 block"
        >
          reconnecting · clock held
        </span>
      )}
    </span>
  );
}

export function StandupRoom({
  env,
  me,
  status = "live",
  guest = false,
}: {
  env: Envelope;
  me: Me;
  status?: ConnectionStatus;
  guest?: boolean;
}) {
  const st = env.state as unknown as StandupState;
  const say = useToast();
  const isFacilitator = !guest && env.facilitatorId === me.id;
  useFacilitatorAnnouncement(env, me.id);
  const { draft, update, saveState, failed, flush, retry, canSuggestYesterday } = useOwnEntryDraft(env, me.id, status);
  // Where it failed, not just that it did. One string at the foot of the page
  // took failures from ready, start, next, skip and end alike — the same shape
  // the poker room shed in #223.
  // One turn: the speaker and when they began, so a restart that opens on the
  // same speaker is a new turn.
  const turnKey = `${st.currentSpeakerId}:${st.speakerStartedAt}`;
  const [fail, setFail] = useState<(Fail & { where: Where; turn?: string | null }) | null>(null);
  // A turn action's error belongs to that turn: it goes when the turn does.
  useEffect(() => {
    setFail((f) => (f?.turn !== undefined && f.turn !== turnKey ? null : f));
  }, [turnKey]);
  // Which entry is on show. Read-only, and deliberately separate from the
  // viewer's own draft above: reusing that would autosave someone else's words
  // onto your row. Null means "follow the turn"; a pick holds against it, so a
  // turn change never yanks a reader out of the update they opened. Clicking
  // the held seat again lets go and puts the panel back on the live speaker.
  const wrapRequest = useRef(false);
  const [wrapping, setWrapping] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const [copyFailed, setCopyFailed] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  // Next and Skip hold for a beat after the turn changes: the new speaker's Skip
  // lands where the old one was, and a double click skipped two people.
  const [locked, setLocked] = useState(false);
  // The ref is the guard (two clicks in one tick read stale state); the state
  // only marks the buttons. aria-disabled, not disabled, so focus stays put.
  // Every lock is marked, so no press is ever dropped behind a live-looking button.
  const lockedRef = useRef(false);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lockBriefly = useCallback((visible = true) => {
    clearTimeout(lockTimer.current);
    lockedRef.current = true;
    setLocked(visible);
    lockTimer.current = setTimeout(() => {
      lockedRef.current = false;
      setLocked(false);
    }, 400);
  }, []);
  // Hiding the room (Activity, StrictMode replay) clears the beat's timer, so the lock goes with it.
  useEffect(
    () => () => {
      clearTimeout(lockTimer.current);
      lockedRef.current = false;
      setLocked(false);
    },
    [],
  );
  // The turn lock holds until the request has settled as well as the beat has
  // passed, so a slow retry cannot race a second Done.
  const busyRef = useRef(false);
  // The request that holds busy: a revoked one still releases it when it settles.
  const busyOwner = useRef(0);
  const heldBy = useRef(0);
  // The request in flight (its turn and its retry), and an answer that came while the room was hidden.
  const inflight = useRef<{ fire: () => void } | null>(null);
  const parked = useRef<{ turn: string; replay: () => void } | null>(null);
  const stallTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // When the turn bar last became pressable, and when the press now under way
  // began. A press that started before the bar was there (a held key or button
  // carried across a handoff) is not a press of this bar.
  // One press per live gesture: it ends with the gesture, so a cancelled touch
  // never stands in for a later click from assistive tech.
  const operableAt = useRef(0);
  const pressAt = useRef<number | null>(null);
  const notePress = (e: { repeat?: boolean; preventDefault(): void }) => {
    if (e.repeat) return e.preventDefault();
    pressAt.current = performance.now();
  };
  const endPress = () => void setTimeout(() => (pressAt.current = null));
  const dropPress = () => void (pressAt.current = null);
  const pressHandlers = {
    onPointerDown: notePress, onKeyDown: notePress, onPointerUp: endPress, onKeyUp: endPress,
    onPointerCancel: dropPress, onLostPointerCapture: dropPress, onBlur: dropPress,
  };
  // My own Done, once pressed, holds its fill in a pressed look through the exit.
  const [pressedKey, setPressedKey] = useState<string | null>(null);
  const turnNow = useRef(turnKey);
  turnNow.current = turnKey;
  // The outcome on screen when the request goes (a retry sends the fresh one):
  // the server refuses a Done whose "who is next" has since changed.
  const nextNow = useRef<string | undefined>(undefined);
  nextNow.current = st.turnEndsRound ? "" : st.nextSpeakerId;
  const qc = useQueryClient();
  const turnReq = useRef(0);
  // Unmounting ends every request's claim on this page, in the commit that
  // removes it: none may speak after.
  // Hiding the room (Activity) runs this too: a request still in flight keeps
  // busy, so no second press goes out until it settles; shown again, a fresh
  // stall timer gives it up if it never does.
  useLayoutEffect(() => {
    const req = turnReq;
    const stall = stallTimer;
    const owner = busyOwner;
    // Shown again: the pending request answers here once more.
    const held = heldBy.current;
    heldBy.current = 0;
    if (busyRef.current) {
      owner.current = held;
      // The same timeout as the request's own race: a late answer takes it back,
      // and a turn that moved on hears nothing.
      stall.current = setTimeout(() => inflight.current?.fire(), TURN_TIMEOUT_MS);
    }
    // An answer that came while hidden is given now, unless the turn has moved on.
    const p = parked.current;
    parked.current = null;
    if (p && p.turn === turnNow.current) p.replay();
    return () => {
      req.current++;
      // Hidden or gone, nothing answers; a room shown again takes the request back above.
      heldBy.current = owner.current;
      owner.current = 0;
      clearTimeout(stall.current);
      setPressedKey(null);
    };
  }, []);
  const turnAction = (name: "next" | "skip", e: { detail: number }) => {
    const began = pressAt.current;
    pressAt.current = null;
    // Only a click this gesture produced (detail > 0) can predate the bar.
    if (e.detail > 0 && began !== null && began < operableAt.current) return;
    // Nothing is sent while the piece is in the air: the bar still shows the
    // turn before it.
    if (lockedRef.current || busyRef.current || caughtId !== st.currentSpeakerId) return;
    lockBriefly();
    busyRef.current = true;
    setBusy(true);
    const press = name === "next" && myTurn ? turnBtnKey : null;
    // Names the turn being ended, so a Done and a Next sent together move
    // the round on once. Losing that race (409) is the outcome asked for, and
    // an answer for a turn that has since moved on says nothing about this one.
    const expected = st.currentSpeakerId;
    const turn = turnKey;
    const startedAt = st.speakerStartedAt;
    // Try again is for this turn only: once the turn moves on it sends nothing.
    const again = () => void (turnNow.current === turn && turnActionRef.current(name, { detail: 0 }));
    void run(async () => {
      // Only the latest request may clear the press or speak; a retry is a new one.
      const mine = ++turnReq.current;
      busyOwner.current = mine;
      let stallId: ReturnType<typeof setTimeout> | undefined;
      if (press) setPressedKey(press);
      try {
        // A stalled response would hold the lock forever: after a while the
        // press is given up and offered again. The server's turn check refuses
        // the old request if it lands after a retry.
        const req = action(env.id, name, { expectedSpeakerId: expected, expectedNextId: nextNow.current, speakerStartedAt: startedAt });
        let timedOut = false;
        const stalled = new NetworkError("turn request timed out");
        // A late answer still speaks for the latest press: a success or a 409
        // takes back the timeout's error (only that one), and a 409 refetches the room.
        const takeBack = () => setFail((f) => (f?.turn === turn && f.msg === errorText(stalled) ? null : f));
        req.then(
          () => timedOut && mine === busyOwner.current && takeBack(),
          (late: unknown) => {
            if (!timedOut || mine !== busyOwner.current || !(late instanceof ApiError && late.status === 409)) return;
            void qc.invalidateQueries({ queryKey: ["session", env.id] });
            takeBack();
          },
        );
        await Promise.race([
          req,
          new Promise((_, reject) => {
            clearTimeout(stallTimer.current);
            const fire = () => {
              timedOut = true;
              reject(stalled);
            };
            inflight.current = { fire };
            stallTimer.current = stallId = setTimeout(fire, TURN_TIMEOUT_MS);
          }),
        ]);
      } catch (err) {
        const answer = () => {
          // The latest request owns the press, whatever became of the turn.
          setPressedKey(null);
          const moved = err instanceof ApiError && err.status === 409 && err.message === "the turn has already moved on";
          // The advance's broadcast may have been lost, or who is next changed
          // under us: fetch the room's state afresh.
          if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: ["session", env.id] });
          if (moved || turnNow.current !== turn) return;
          throw err;
        };
        // Answered while hidden: kept for the show, which never comes after an unmount.
        if (mine === heldBy.current) parked.current = { turn, replay: () => void run(async () => answer(), { turn, again }) };
        if (mine !== busyOwner.current) return;
        answer();
      } finally {
        clearTimeout(stallId);
        // Settled while hidden: the lock still goes, though nothing else answers.
        if (mine === busyOwner.current || mine === heldBy.current) {
          clearTimeout(stallTimer.current);
          busyRef.current = false;
          setBusy(false);
        }
      }
    }, { turn, again });
  };
  // Try again goes through the same guarded entry as the click, from the latest render.
  const turnActionRef = useRef(turnAction);
  turnActionRef.current = turnAction;
  // The closing beat. Draft state only: what has been given lives in the
  // envelope, which every socket in the room already receives.
  const [kudoTo, setKudoTo] = useState("");
  const [kudoText, setKudoText] = useState("");
  const [kudoBusy, setKudoBusy] = useState(false);
  const [kudoStatus, setKudoStatus] = useState("");
  // What the carry-over list just did, spoken through the page's one polite
  // region rather than a live region of its own. It clears itself so the same
  // sentence twice in a row is still announced twice.
  const [commitmentNote, setCommitmentNote] = useState("");
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const noteCommitment = useCallback((msg: string) => {
    clearTimeout(noteTimer.current);
    setCommitmentNote("");
    noteTimer.current = setTimeout(() => {
      setCommitmentNote(msg);
      noteTimer.current = setTimeout(() => setCommitmentNote(""), 4000);
    }, 0);
  }, []);
  useEffect(() => () => clearTimeout(noteTimer.current), []);
  // The wrap-up is said once. A kudo that arrives afterwards takes the line,
  // and when its note clears the line falls silent rather than back to the
  // wrap-up, which would read that sentence out a second time.
  const [wrapUpSaid, setWrapUpSaid] = useState(false);
  // Set by the speaker block as the turn crosses zero; said once per turn.
  const [overtime, setOvertime] = useState(false);
  const people = new Map(env.participants.map((p) => [p.userId, p]));
  // The visual seat marks a guest with " · guest"; the text summaries below
  // (the live announcement, skipped names, blocker lines) are built from
  // plain strings, so they need the same tell spelled out in words or a
  // screen-reader user hears no distinction from a member of the same name.
  const nameOf = (userId: string) => {
    const p = people.get(userId);
    // A departed author has no participant row; the entry keeps their name.
    if (!p) return safeDisplayName(st.entries.find((e) => e.userId === userId)?.name || "Someone");
    const name = safeDisplayName(p.name);
    return p.guest ? `${name} (guest)` : name;
  };
  const isAsync = st.mode === "async";
  // Private results stay with this identity. Older servers without a
  // dedicated revision still invalidate on the room version.
  const canReadMentions = isAsync && !guest;
  const mentionsRevision = st.mentionsRevision ?? env.version;
  const mentionKey = ["standup-mentions", env.id, me.id] as const;
  const confirmedMentionRead = useRef<{ room: string; viewer: string; throughRevision?: number; read: Promise<void> } | null>(null);
  const latestMentionRevision = useRef<{ room: string; viewer: string; revision?: number } | null>(null);
  useLayoutEffect(() => {
    latestMentionRevision.current = canReadMentions ? { room: env.id, viewer: me.id, revision: st.mentionsRevision } : null;
  }, [canReadMentions, env.id, me.id, st.mentionsRevision]);
  const mentions = useQuery({
    queryKey: mentionKey,
    queryFn: async ({ signal }) => {
      // Keep the deadline through body parsing on browsers without the newer signal helpers.
      const controller = new AbortController();
      const cancelRead = () => controller.abort(signal.reason);
      if (signal.aborted) cancelRead();
      else signal.addEventListener("abort", cancelRead, { once: true });

      const deadline = setTimeout(() => controller.abort(), 10_000);
      try {
        const result = await api<unknown>("GET", `/api/sessions/${env.id}/mentions`, undefined, undefined, controller.signal);
        if (controller.signal.aborted) throw controller.signal.reason;
        const latest = latestMentionRevision.current;
        if (!isPrivateMentions(result) || (latest?.room === env.id && latest.viewer === me.id &&
            latest.revision !== undefined && result.revision !== undefined && result.revision < latest.revision)) {
          throw new Error("The current help requests could not be loaded.");
        }
        return result;
      } finally {
        clearTimeout(deadline);
        signal.removeEventListener("abort", cancelRead);
      }
    },
    enabled: canReadMentions,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const previousMentionView = useRef<{ room: string; viewer: string; revision: number; status: ConnectionStatus } | null>(null);
  useEffect(() => {
    const previous = previousMentionView.current;
    previousMentionView.current = canReadMentions ? { room: env.id, viewer: me.id, revision: mentionsRevision, status } : null;
    if (!canReadMentions) return;
    const filter = { queryKey: ["standup-mentions", env.id, me.id], exact: true };
    if (previous?.room !== env.id || previous.viewer !== me.id) {
      // The observer starts a read for an empty key. A rapid return can still
      // find cached data before the previous entry's cleanup runs.
      if (qc.getQueryData(filter.queryKey) !== undefined) void qc.invalidateQueries(filter);
      return;
    }
    const reconnected = previous.status !== "live" && status === "live";
    if (previous.revision === mentionsRevision && !reconnected) return;
    let current = true;
    async function refresh() {
      const pending = confirmedMentionRead.current;
      if (pending?.room === env.id && pending.viewer === me.id) {
        // The acknowledgement and the frame for its change can share a read.
        // A newer revision must be free to supersede that read immediately.
        if (!reconnected && st.mentionsRevision !== undefined &&
            pending.throughRevision !== undefined && st.mentionsRevision <= pending.throughRevision) {
          await pending.read;
        } else {
          confirmedMentionRead.current = null;
        }
      }
      if (!reconnected && st.mentionsRevision !== undefined) {
        const cached = qc.getQueryData<PrivateMentions>(filter.queryKey);
        if (cached?.revision !== undefined && cached.revision >= st.mentionsRevision) return;
      }
      if (!current) return;
      // Discard a superseded read, even if it was this identity's first.
      await qc.cancelQueries(filter);
      if (current) await qc.invalidateQueries(filter, { cancelRefetch: false });
    }
    void refresh();
    return () => { current = false; };
  }, [canReadMentions, env.id, me.id, mentionsRevision, qc, st.mentionsRevision, status]);
  const mentionData = canReadMentions ? mentions.data : undefined;
  // The picker offers the whole space, not only who has opened the room: in an
  // async standup the person you need may not have looked yet.
  const space = useQuery({
    queryKey: ["space", env.orgSlug, env.spaceSlug],
    queryFn: () => api<SpaceView>("GET", spaceApi(env.orgSlug, env.spaceSlug)),
    enabled: isAsync && !guest && !env.endedAt && Boolean(env.orgSlug && env.spaceSlug),
  });
  const askable = (space.data?.members ?? [])
    .filter((m) => m.userId !== me.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  const asked = new Set(mentionData?.asked ?? []);
  const spectating = env.participants.find((p) => p.userId === me.id)?.spectator ?? false;
  const claim = claimState(env, isFacilitator || guest);
  const claimable = useCountdown(claim.graceLeft) === 0 && claim.showClaim;
  const claimFacilitator = () => run(() => api("POST", `/api/sessions/${env.id}/facilitator/claim`), { where: "chrome" });
  // Ending never moves the phase, so a room ended mid-round would keep its
  // turn controls and clock while the server refuses every one of them.
  const ended = Boolean(env.endedAt);
  const justEnded = useJustEnded(env.endedAt);
  const speaking = env.phase === "speaking" && !ended;
  const done = env.phase === "done" || ended;
  // Ended before the last turn: no round bar or speaker card claims it finished.
  const roundDone = env.phase === "done";
  const current = st.currentSpeakerId ? st.entries.find((e) => e.userId === st.currentSpeakerId) : undefined;
  const shownId = pickedId ?? st.currentSpeakerId;
  const shown = shownId ? st.entries.find((e) => e.userId === shownId) : undefined;
  // Readiness is counted over the people who actually speak: a spectator has no
  // entry row and no turn, so counting them would make "3 of 4" unreachable.
  // The same is true of a live link guest seated as a non-spectator
  // participant (#304) — the server only ever writes a standup_entries row
  // for a member, so a guest has none either. Deriving speakers from
  // st.entries rather than env.participants keeps both out of the
  // denominator without knowing anything about guests specifically: once a
  // future change gives guests an entry row, they start counting for free.
  const entryIds = new Set(st.entries.map((e) => e.userId));
  const speakers = env.participants.filter((p) => !p.spectator && entryIds.has(p.userId));
  const readyIds = new Set(st.entries.filter((e) => e.ready).map((e) => e.userId));
  const readyCount = speakers.filter((p) => readyIds.has(p.userId)).length;
  const iAmReady = readyIds.has(me.id);
  const waitingOn = speakers.filter((p) => !readyIds.has(p.userId));

  // Where the round is, and who follows. Both were on screen only as a row of
  // wrapped chips you had to count, which is the wrong ask of a room that is
  // half-listening and fully time-boxed.
  const orderIndex = st.entries.findIndex((e) => e.userId === st.currentSpeakerId);
  // Numerator and denominator from the same set, and clamped. The numerator
  // used to fall back to st.entries.length — every member with a row, including
  // anyone since departed — while the denominator counts current non-spectator
  // participants, so a mid-round leaver could make the round bar read "7 / 5".
  const speakerIndex = speakers.findIndex((p) => p.userId === st.currentSpeakerId);
  const position = Math.min(
    speakerIndex < 0 ? speakers.length : speakerIndex + 1,
    Math.max(speakers.length, 1),
  );
  // The flight time of the throw the circle just started. The circle is a
  // child, so its layout effect has run before the ones below read this.
  const catchMs = useRef(0);
  const onThrow = (ms: number) => {
    catchMs.current = ms;
  };
  // The side queue follows the piece: it names the new speaker on the catch.
  // Effects run after the circle's layout effect has reported the flight.
  const [caughtId, setCaughtId] = useState(st.currentSpeakerId);
  // A layout effect: with no flight the change lands before paint, so no frame
  // shows two speakers. The circle is a child, so its report is already in.
  useLayoutEffect(() => {
    const id = st.currentSpeakerId;
    const ms = catchMs.current;
    if (!ms) return setCaughtId(id);
    const t = setTimeout(() => setCaughtId(id), ms);
    return () => clearTimeout(t);
  }, [st.currentSpeakerId]);
  // Spent once this commit's layout effects (queue, card, head) have read it:
  // picking a queue row later must not wait on an old throw.
  useEffect(() => {
    catchMs.current = 0;
  });
  const caughtIndex = st.entries.findIndex((e) => e.userId === caughtId);
  // The server says who follows the live speaker. While the piece is in the
  // air the caught seat is the one before, and the live speaker follows it.
  const settled = caughtId === st.currentSpeakerId;
  // true: Done ends the round. false: someone follows. undefined: not said.
  const caughtEnds = settled ? st.turnEndsRound : st.currentSpeakerId ? false : undefined;
  const caughtNextId = settled ? st.nextSpeakerId : st.currentSpeakerId;
  const caughtNext = caughtNextId ? st.entries.find((e) => e.userId === caughtNextId) : undefined;
  const prevCaught = useRef(caughtId);
  // The turn bar's shown state as of the last commit, read before it updates.
  const turnBarWasShown = useRef(false);
  // The bar follows the piece too, so the lock starts on the catch.
  useEffect(() => {
    if (prevCaught.current === caughtId) return;
    prevCaught.current = caughtId;
    // A bar rising from hidden has nothing to mis-click yet: a press begun
    // before it rose is refused by its start time instead.
    if (turnBarWasShown.current && caughtId !== me.id) lockBriefly();
  }, [caughtId, lockBriefly, me.id]);
  // Your own row stays writable for as long as the session accepts writes. It
  // used to render only during your own turn, so a blocker remembered while
  // someone else spoke had nowhere to go — and the roundup is built from that
  // field. The server closes writes at end, which is what `done` tracks here.
  const canEditOwn = !done && !env.endedAt;
  const showSuggestion = canEditOwn && canSuggestYesterday && !spectating && !guest && !getBearer();
  const suggestion = useQuery({
    queryKey: ["standup-suggestion", env.id, me.id],
    queryFn: () => api<{ yesterday: string }>("GET", `/api/sessions/${encodeURIComponent(env.id)}/standup-suggestion`),
    enabled: showSuggestion,
    retry: false,
  });
  const yesterdaySuggestion = showSuggestion ? suggestion.data?.yesterday : undefined;

  // One polite line for the whole room. It never carries the countdown, so it
  // speaks on a turn change rather than on every 500ms tick, and it stays empty
  // while the connection is off — ConnectionBanner and the toasts are already
  // polite regions, and a third would queue serially behind them.
  const announcement =
    status !== "live"
      ? ""
      : commitmentNote
        ? commitmentNote
        : done
          ? wrapUpSaid
            ? ""
            : "The standup has wrapped up."
          : speaking && current
            ? overtime
              ? current.userId === me.id ? "You are over time." : `${nameOf(current.userId)} is over time.`
              : caughtId !== current.userId
                // Said on the catch, with the turn controls, not ahead of them.
                ? ""
                : current.userId === me.id
                  ? `Your turn, ${position} of ${speakers.length}.`
                  : `${nameOf(current.userId)} is speaking now, ${position} of ${speakers.length}.`
            : "";

  // Ending is a two-step await, so a second click can land between the flush
  // and the DELETE. The server ignores the duplicate, but nothing should fire a
  // request it already has in flight. The ref is the guard and the state only
  // dims the button: two clicks in the same tick both read stale state, so
  // state alone lets the second one through.
  const endingRef = useRef(false);
  const [ending, setEnding] = useState(false);
  const [closeAcknowledged, setCloseAcknowledged] = useState(false);
  const closeGeneration = useRef(0);
  if (ended && closeAcknowledged) setCloseAcknowledged(false);
  useLayoutEffect(() => {
    if (ended) closeGeneration.current++;
  }, [ended]);

  // Ending is a two-step await, so a second click can land between the flush
  // and the DELETE. The server ignores the duplicate, but nothing should fire a
  // request it already has in flight. The ref is the guard and the state only
  // dims the button: two clicks in the same tick both read stale state, so
  // state alone lets the second one through.
  async function endStandup() {
    if (endingRef.current) return;
    endingRef.current = true;
    const generation = closeGeneration.current;
    setEnding(true);
    setCloseAcknowledged(false);
    // Ending closes the session to writes, so the pending debounce goes out
    // first or the facilitator's last sentence is lost. If that save fails the
    // session stays open: ending cannot be undone from here, but retrying can,
    // so the failure is surfaced instead of being closed over — and the button
    // has to come back, or the retry it offers is not reachable.
    try {
      try {
        await flush();
      } catch {
        throw new Error("Your last changes could not be saved, so the room is still open. Try again.");
      }
      await api("DELETE", `/api/sessions/${env.id}`);
      if (closeGeneration.current === generation) setCloseAcknowledged(true);
    } finally {
      endingRef.current = false;
      setEnding(false);
    }
  }

  async function run(
    fn: () => Promise<unknown>,
    { where = "round", retry = true, turn, again }: { where?: Where; retry?: boolean; turn?: string | null; again?: () => void } = {},
  ) {
    try {
      setFail(null);
      await fn();
      return true;
    } catch (e) {
      // Ending is the one action a retry cannot simply repeat — it is offered
      // by the confirm rather than by the row, and its message says so itself.
      const next = { where, turn, msg: errorText(e), retry: retry ? (again ? async () => again() : () => run(fn, { where, retry, turn })) : undefined };
      // A turn's error never displaces one it does not own, such as a failed End.
      setFail((f) => (turn !== undefined && f && f.turn !== turn ? f : next));
      return false;
    }
  }

  function changeMention(to: string, needed: boolean) {
    return run(async () => {
      await action(env.id, "mention", { to, needed });
      const filter = { queryKey: mentionKey, exact: true, type: "active" as const };
      const showsChange = () => qc.getQueryData<PrivateMentions>(mentionKey)?.asked.includes(to) === needed;
      if (showsChange()) return;
      const joinedRead = qc.isFetching(filter) > 0;
      const latest = latestMentionRevision.current;
      const throughRevision = st.mentionsRevision === undefined ? undefined : Math.max(
        st.mentionsRevision + 1,
        latest?.room === env.id && latest.viewer === me.id ? latest.revision ?? 0 : 0,
      );
      const pending = {
        room: env.id, viewer: me.id, throughRevision,
        read: qc.refetchQueries(filter, { cancelRefetch: false }),
      };
      confirmedMentionRead.current = pending;
      pending.read = pending.read.then(async () => {
        // A joined read may have begun before the write. Refresh it once unless
        // a newer frame has already taken over.
        if (joinedRead && confirmedMentionRead.current === pending && !showsChange()) {
          await qc.refetchQueries(filter, { cancelRefetch: false });
        }
      });
      await pending.read;
      if (confirmedMentionRead.current === pending) confirmedMentionRead.current = null;
    }, { where: "gathering" });
  }

  async function recordCommitment(id: string, kind: "answer" | "drop", landed?: boolean) {
    let receipt: CommitmentReceipt | undefined;
    const ok = await run(async () => {
      receipt = await action<CommitmentReceipt | undefined>(env.id, kind, {
        id,
        ...(kind === "answer" ? { done: landed } : {}),
        ...(landed === false ? {} : { undoReceipt: true }),
      });
    }, { where: "gathering", retry: landed === false });
    return receipt?.closedAt ? receipt : ok;
  }

  // The recipient's answer, sent through the round. A 404 or a 409 means this
  // room's copy was behind the wall — the kudo withdrawn, or answered there —
  // and sending again would be refused the same way, so it is said as the
  // wall says it and never offered as Try again. The wall's write refreshes
  // this room too; the refusal only beat it here.
  async function answerKudo(k: SessionKudo, body: { text: string } | { withdraw: true }): Promise<AnswerResult> {
    try {
      setFail(null);
      await action(env.id, "answerKudo", { id: k.id, ...body });
      return true;
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 409) return "taken";
      if (status === 404) {
        say(`${nameOf(k.fromUserId)} withdrew this thank-you.`);
        kudosHeading.current?.focus({ preventScroll: true });
        return "gone";
      }
      setFail({ where: "kudos", msg: errorText(e), retry: () => answerKudo(k, body) });
      return false;
    }
  }

  const failRow = (where: Where) =>
    fail?.where === where ? (
      <ErrorRow
        fail={fail}
        onDismiss={() => setFail(null)}
        onRetry={fail.retry ? () => void fail.retry!() : undefined}
        retryLocked={fail.where === "round" && (busy || locked)}
      />
    ) : null;

  const counted = countedEntries(st.entries, env.participants);
  const tally = roundTally(counted);
  const { skipped } = tally;
  const closing = roundDone && isFacilitator && !env.endedAt;

  // The closing beat. Guests may neither send nor receive — the action refuses
  // both — so they are not offered as recipients and are not offered the form;
  // they do still read what was given, because the envelope reaches every
  // socket in the room and pretending otherwise would be a lie about a payload
  // they can see.
  const givenKudos = st.kudos ?? [];
  // Arrival. Ids present when the room is first live (mount, or after a
  // reconnect) are the backdrop and replay nothing; only an id seen after
  // that is set down, and announced once.
  const seenKudos = useRef<Set<string> | null>(null);
  const kudoList = useRef<HTMLUListElement>(null);
  const kudosHeading = useRef<HTMLHeadingElement>(null);
  const [arrived, setArrived] = useState<Record<string, "note" | "row">>({});
  const kudoIds = givenKudos.map((k) => k.id).join();
  // A layout effect, not a passive one: its state update re-renders before the
  // browser paints, so the first frame holding a new note already carries the
  // fall. A passive effect runs after that paint, and the note flashes at rest.
  useLayoutEffect(() => {
    if (status !== "live") {
      seenKudos.current = null;
      return;
    }
    const seen = seenKudos.current;
    seenKudos.current = new Set(givenKudos.map((k) => k.id));
    const fresh = seen ? givenKudos.filter((k) => !seen.has(k.id)) : [];
    if (fresh.length === 0) return;
    const reduced = motionReduced();
    const still = reduced || document.hidden;
    const lines: string[] = [];
    const next: Record<string, "note" | "row"> = {};
    for (const k of fresh) {
      const toMe = !guest && k.toUserId === me.id;
      if (!still) next[k.id] = toMe ? "note" : "row";
      if (toMe) lines.push(`${nameOf(k.fromUserId)} thanked you: ${k.text}`);
      // The sender already heard "Kudos sent to …" from the form.
      else if (guest || k.fromUserId !== me.id) lines.push(`${nameOf(k.fromUserId)} thanked ${nameOf(k.toUserId)}.`);
    }
    setArrived((a) => ({ ...a, ...next }));
    if (lines.length) {
      if (done) setWrapUpSaid(true);
      noteCommitment(lines.join(" "));
    }
    const note = fresh.some((k) => !guest && k.toUserId === me.id);
    const typing = kudoList.current?.parentElement?.querySelector("form")?.contains(document.activeElement);
    if (note && !typing) {
      kudoList.current?.scrollIntoView?.({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
    }
    // Keyed on the ids, not the array: a fresh `?? []` each render must not rerun it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kudoIds, status]);
  const kudoCandidates = env.participants.filter((p) => !p.guest && p.userId !== me.id);
  // The server refuses a kudo once the session has ended.
  const canGiveKudos = !guest && !env.endedAt && kudoCandidates.length > 0;
  // Runes, not UTF-16 units, matching maxKudoChars in the standup action: a
  // maxLength of 280 would let an emoji-heavy kudo past the counter into a 400.
  const kudoLeft = MAX_KUDO_RUNES - [...kudoText].length;

  async function giveKudo(e: FormEvent) {
    e.preventDefault();
    const text = kudoText.trim();
    if (!kudoTo || !text || kudoLeft < 0 || kudoBusy) return;
    const recipient = nameOf(kudoTo);
    setKudoStatus("");
    setKudoBusy(true);
    const ok = await run(() => action(env.id, "kudo", { to: kudoTo, text }), { where: "kudos" });
    setKudoBusy(false);
    if (!ok) return;
    setKudoText("");
    setKudoTo("");
    setKudoStatus(`Kudos sent to ${recipient}.`);
  }

  async function wrapUp() {
    if (wrapRequest.current || !st.speakerStartedAt || st.speakerWrapUntil) return;
    wrapRequest.current = true;
    setWrapping(true);
    try {
      await run(() => action(env.id, "wrap-up", { speakerStartedAt: st.speakerStartedAt }));
    } finally {
      wrapRequest.current = false;
      setWrapping(false);
    }
  }
  const timerWrapUp = {
    wrapUntil: st.speakerWrapUntil,
    onWrapUp: isFacilitator && !guest && status === "live" ? wrapUp : undefined,
    wrapping,
  };

  // One derivation, two renderings: rows for the screen, joined text for the
  // clipboard. They cannot drift because the string is built from the rows.
  const blockerRows = tally.blocked
    .map((e) => ({ userId: e.userId, name: nameOf(e.userId), text: e.blockers.trim() }));
  const blockersText = blockerRows.map((r) => `${r.name}: ${r.text}`).join("\n");
  const updateRows = tally.updates
    .map((e) => ({ userId: e.userId, name: nameOf(e.userId), text: e.today.trim() }));
  const summaryText = [
    ...updateRows.map((r) => `${r.name}: ${r.text}`),
    ...(blockersText ? ["", "Blockers:", blockersText] : []),
  ].join("\n");
  const copy = async (which: string, text: string) => {
    // Undefined on an insecure origin, and rejectable on a denied
    // permission — which is exactly where a self-hoster on plain
    // HTTP lives. It used to reject unhandled and just look broken.
    try {
      await navigator.clipboard.writeText(text);
      setCopyFailed(false);
      setCopied(which);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopyFailed(true);
    }
  };

  // On show: the viewer's own seat reads from their draft once they have typed,
  // since the echo of their last save may not have landed yet.
  // The control that was clicked is replaced by its opposite, so focus is handed
  // to the one that took its place rather than dropped on <body>.
  const readyBtn = useRef<HTMLButtonElement>(null);
  const prevReady = useRef(iAmReady);
  useEffect(() => {
    if (prevReady.current === iAmReady) return;
    prevReady.current = iAmReady;
    if (document.activeElement === document.body || !document.activeElement) readyBtn.current?.focus();
  }, [iAmReady]);
  // Same hand-off for a phase change: the Start or Next that was clicked is gone.
  // A note spoken for one phase is stale in the next, and once the session ends.
  useEffect(() => {
    clearTimeout(noteTimer.current);
    setCommitmentNote("");
  }, [env.phase, ended]);
  const prevPhase = useRef(env.phase);
  useEffect(() => {
    if (prevPhase.current === env.phase) return;
    prevPhase.current = env.phase;
    if (document.activeElement === document.body || !document.activeElement) {
      document.querySelector<HTMLElement>("[data-phase-heading]")?.focus();
    }
  }, [env.phase]);
  const isSpeaker = speakers.some((p) => p.userId === me.id);
  const fieldsOf = (e: StandupEntry) => (e.userId === me.id && saveState !== "idle" ? { ...e, ...draft } : e);
  const live = !isAsync && !done;
  const gatheringPhase = live && !speaking;
  const phone = useMediaQuery("(max-width: 760px)");
  const showComposer = live && (gatheringPhase || isSpeaker);
  const composerId = "standup-today";
  // Gathering and live-turn bars are sticky: the page scrolls clear of them so a
  // focused field is never left under one.
  // Readiness is actionable only for someone the round counts, not a spectator.
  const hasReadyAction = gatheringPhase && !spectating;
  const memberBar = hasReadyAction && !isFacilitator && showComposer && phone;
  // The speaker ends their own turn; skipping or finishing anyone else's is the
  // facilitator's, which is all the server accepts.
  // Turn controls follow the piece: Done waits for the catch, like the seats.
  const caught = st.entries[caughtIndex];
  // Mine as the circle shows it; the bar leaves on the throw (the live speaker
  // moves off me), so a press is answered at once, and rises on the catch.
  const mineCaught = speaking && !!caught && caughtId === me.id;
  const myTurn = mineCaught && st.currentSpeakerId === me.id;
  // On your turn the form folds away, but only if it is at rest: never while
  // you are typing in it or it holds words not yet saved.
  // Away days hide by the same rule: never while focus is inside them.
  const [collapsed, setCollapsed] = useState(false);
  const [awayHidden, setAwayHidden] = useState(false);
  const [wasMyTurn, setWasMyTurn] = useState(myTurn);
  if (wasMyTurn !== myTurn) {
    setWasMyTurn(myTurn);
    const typing = !!document.activeElement?.closest(".tt-su-composer");
    setCollapsed(myTurn && !typing && saveState !== "saving" && saveState !== "error");
    setAwayHidden(myTurn && !document.activeElement?.closest(".tt-su-away"));
  }
  const inFlight = caughtId !== st.currentSpeakerId;
  const barShown = !isAsync && !done && (isFacilitator || memberBar || myTurn);
  // Label order: ending someone else's turn while viewing another seat names
  // them; the facilitator's last turn finishes the round; the speaker's own
  // turn is Done, in marigold while someone follows.
  const turnBarNow = speaking && caught && (isFacilitator || myTurn)
    ? {
        shown: true,
        skip: isFacilitator ? (pickedId ? `Skip ${nameOf(caught.userId)}’s turn` : "Skip turn") : "",
        label: caughtEnds
          ? "Finish round"
          : pickedId && !mineCaught ? `Finish ${nameOf(caught.userId)}’s turn` : mineCaught ? "Done" : caughtEnds === false ? "Next" : "End turn",
        signal: mineCaught && caughtEnds === false,
      }
    : null;
  // The bar stays mounted, hidden, for its exit when the round ends, so the
  // recap does not cut it off mid-fall. 220ms is the longest exit (phone).
  const roundBar = speaking && !!current;
  const [barLeaving, setBarLeaving] = useState(false);
  const [prevRoundBar, setPrevRoundBar] = useState(roundBar);
  if (prevRoundBar !== roundBar) {
    setPrevRoundBar(roundBar);
    setBarLeaving(!roundBar);
  }
  useEffect(() => {
    if (!barLeaving) return;
    const t = setTimeout(() => setBarLeaving(false), 220);
    return () => clearTimeout(t);
  }, [barLeaving]);
  const lastTurnBar = useRef({ shown: false, skip: "", label: "Done", signal: false });
  if (turnBarNow) lastTurnBar.current = turnBarNow;
  const turnBar = turnBarNow ?? { ...lastTurnBar.current, shown: false };
  // The button remounts on each rise and on a tone or label change, never on
  // the hide: the leaving node keeps its fill while it falls or fades.
  const rises = useRef(0);
  const shownInRender = useRef(false);
  if (turnBar.shown && !shownInRender.current) rises.current++;
  shownInRender.current = turnBar.shown;
  // A Next that becomes Done (or back) is a new node; focus moves with it.
  const turnBtn = useRef<HTMLButtonElement>(null);
  const turnBtnKey = `${rises.current}-${turnBar.signal}-${turnBar.label}`;
  const turnBtnFocused = !!turnBtn.current && turnBtn.current === document.activeElement;
  useLayoutEffect(() => {
    if (turnBtnFocused && turnBar.shown) turnBtn.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnBtnKey]);
  // Locked from the press until the catch.
  const barLocked = turnBar.shown && (locked || busy || inFlight);
  const operable = turnBar.shown && !barLocked;
  useLayoutEffect(() => {
    if (operable) operableAt.current = performance.now();
  }, [operable, turnBtnKey]);
  // N moves the round on for the facilitator. It never fires from a field,
  // a menu, a dialog, with a modifier, on repeat, or while the socket is down.
  // Skip has no undo yet (#1417), so it has no key.
  const nKey = operable && isFacilitator && status === "live";
  useEffect(() => {
    if (!nKey) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "n" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (document.querySelector("dialog[open], [role=dialog], [role=menu]")) return;
      if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
      turnActionRef.current("next", { detail: 0 });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [nKey]);
  // A bar that drops away with focus inside (Done was pressed) hands focus to
  // the heading, as a phase change does, rather than to <body>.
  const turnBarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (turnBar.shown || !turnBarWasShown.current) return;
    const a = document.activeElement;
    if (!a || a === document.body || turnBarRef.current?.contains(a)) {
      document.querySelector<HTMLElement>("[data-phase-heading]")?.focus({ preventScroll: true });
    }
  }, [turnBar.shown]);
  useEffect(() => {
    turnBarWasShown.current = turnBar.shown;
  });
  useEffect(() => {
    if (!barShown) return;
    const root = document.documentElement;
    const before = root.style.scrollPaddingBottom;
    root.style.scrollPaddingBottom = "calc(8rem + var(--safe-bottom, 0px))";
    // scroll-padding alone is not honored when the browser decides a focused
    // field is already on screen, which under a bar it is not. Measure the bar
    // and nudge the page by exactly the overlap, once the browser's own focus
    // scroll has landed.
    let raf = 0;
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target;
      if (!(t instanceof HTMLElement) || !t.matches("input, textarea, select")) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const bar = document.querySelector("[data-sticky-bar]");
        if (!bar) return;
        const over = t.getBoundingClientRect().bottom + 16 - bar.getBoundingClientRect().top;
        if (over > 0) window.scrollBy({ top: over });
      });
    };
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      cancelAnimationFrame(raf);
      root.style.scrollPaddingBottom = before;
    };
  }, [barShown]);
  const focusComposer = () => {
    flushSync(() => setCollapsed(false));
    document.getElementById(composerId)?.focus();
  };
  const personOf = (userId: string) => people.get(userId);

  // Spoken means had a turn: a skipped seat ahead of the speaker did not.
  const caughtSpoken = Math.min(speakers.length, st.entries.slice(0, Math.max(0, caughtIndex)).filter((e) => !e.skipped).length);

  // The seats around the felt, in speaking order.
  const seatState = (e: StandupEntry, i: number): Pick<CircleSeat, "state" | "label"> => {
    if (gatheringPhase) {
      const here = env.presence.includes(e.userId) || e.userId === me.id;
      if (readyIds.has(e.userId)) return { state: "ready", label: here ? SEAT_LABEL.ready : SEAT_LABEL.readyAway };
      return here ? { state: "writing", label: SEAT_LABEL.writing } : { state: "absent", label: SEAT_LABEL.absent };
    }
    if (e.skipped) return { state: "skipped", label: SEAT_LABEL.skipped };
    // The seats follow the piece, like the queue: the new speaker on the catch.
    if (e.userId === caughtId) return { state: "speaking", label: e.userId === me.id ? "Your turn" : SEAT_LABEL.speaking };
    if (i < caughtIndex) return { state: "spoken", label: SEAT_LABEL.spoken };
    return { state: "waiting", label: caughtNext?.userId === e.userId ? SEAT_LABEL.next : "" };
  };
  const circleSeats: CircleSeat[] = st.entries.flatMap((e, i) => {
    const p = personOf(e.userId);
    if (!p || p.spectator) return [];
    return [{
      id: e.userId,
      name: (phone ? firstName(safeDisplayName(p.name)) : safeDisplayName(p.name)) + (p.guest ? " · guest" : ""),
      hue: p.avatarHue,
      icon: p.avatarIcon,
      me: e.userId === me.id,
      facilitator: e.userId === env.facilitatorId,
      ...seatState(e, i),
    }];
  });
  if (gatheringPhase) {
    for (const p of env.participants) {
      if (p.spectator || entryIds.has(p.userId)) continue;
      const here = env.presence.includes(p.userId) || p.userId === me.id;
      circleSeats.push({
        id: p.userId,
        name: (phone ? firstName(safeDisplayName(p.name)) : safeDisplayName(p.name)) + (p.guest ? " · guest" : ""),
        hue: p.avatarHue,
        icon: p.avatarIcon,
        me: p.userId === me.id,
        facilitator: p.userId === env.facilitatorId,
        state: here ? "writing" : "absent",
        label: here ? SEAT_LABEL.writing : SEAT_LABEL.absent,
      });
    }
  }

  // "Next …" for every turn, stacked in one cell so the pill keeps the width
  // of its longest line and never re-centers mid-round. Only the shown line
  // matters, and it says only what the server does: who follows, or that
  // this is the last turn. The hidden lines are width placeholders.
  const nextLines = st.entries.map((_, i) => {
    const later = st.entries.slice(i + 1).find((n) => !n.skipped);
    // An older server, or a guest, is not told who follows: the next unskipped entry stands in.
    const after = i === caughtIndex ? caughtNext ?? (caughtEnds === undefined ? later : undefined) : later;
    const rest = after ? [after] : [];
    const ends = i === caughtIndex ? caughtEnds : !after;
    return { rest, text: after ? `Next: ${nameOf(after.userId)}` : ends ? "Last turn" : "" };
  });

  const iAmWriting = waitingOn.some((p) => p.userId === me.id);
  const rosterLine =
    speakers.length === 0
      ? env.participants.some((p) => !p.spectator && env.presence.includes(p.userId))
        ? "Nobody has written an update yet"
        : "Waiting for people to join"
      : waitingOn.length === 0
        ? "Everyone is ready."
        : `${listNames([...(iAmWriting ? ["You"] : []), ...waitingOn.filter((p) => p.userId !== me.id).map((p) => nameOf(p.userId))])} ${waitingOn.length === 1 && !iAmWriting ? "is" : "are"} still writing.`;

  // One felt, one friction: every card on it slides under the same mu.
  const CARD_MU = 2400;
  const sideOfIn = (felt: HTMLElement, id: string) => {
    const f = felt.getBoundingClientRect();
    const r = felt.querySelector(`[data-spot="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    return r && r.left + r.width / 2 < f.left + f.width / 2 ? -1 : 1;
  };

  // The update on the felt: every entry is stacked in one grid cell, so the
  // card is always as tall as the longest update and a turn change never
  // moves the speaker block. Only the shown one is visible. On a turn change
  // on the catch the new card enters from its speaker's side and pushes the
  // old one off the other side, so the felt is never empty.
  const sayStack = useRef<HTMLDivElement>(null);
  const prevShown = useRef(shownId);
  // Head and card travel the same distance on the same curve, so they stop together.
  const travel = useRef(0);
  useLayoutEffect(() => {
    travel.current = 0;
    const from = prevShown.current;
    prevShown.current = shownId;
    const stack = sayStack.current;
    if (!stack || !from || !shownId || from === shownId) return;
    if (typeof stack.getAnimations === "function") for (const a of stack.getAnimations({ subtree: true })) a.cancel();
    for (const el of stack.querySelectorAll<HTMLElement>("[data-say]")) el.style.visibility = "";
    if (motionReduced()) return;
    const felt = stack.closest<HTMLElement>("[data-felt]");
    const oldEl = stack.querySelector<HTMLElement>(`[data-say="${CSS.escape(from)}"]`);
    const newEl = stack.querySelector<HTMLElement>(`[data-say="${CSS.escape(shownId)}"]`);
    if (!felt || !oldEl || !newEl || typeof oldEl.animate !== "function") return;
    // Head and card share one clip box, the stage, so neither flies over the
    // seats or without the other. Both travel past its width plus its 32px clip margin.
    const inDir = sideOfIn(felt, shownId);
    const d = (stack.closest<HTMLElement>(".tt-su-stage")?.clientWidth ?? felt.clientWidth) + 40;
    travel.current = d;
    const xs = slideIn(d, CARD_MU);
    const timing = { duration: (xs.length - 1) * FRAME_MS, delay: catchMs.current, easing: "linear" } as const;
    oldEl.style.visibility = "visible";
    const out = oldEl.animate(xs.map((x) => ({ transform: `translateX(${((x - d) * inDir).toFixed(1)}px)` })), { ...timing, fill: "both" });
    out.finished.then(() => {
      oldEl.style.visibility = "";
      out.cancel();
    }, () => {});
    newEl.animate(xs.map((x) => ({ transform: `translateX(${(x * inDir).toFixed(1)}px)` })), { ...timing, fill: "backwards" });
  }, [shownId]);

  // The speaker head (avatar, name, clock) is handed over with the piece: on
  // the catch the incoming head pushes the outgoing one out of a clipped box,
  // the two moving as one body a head-width apart, so their text never meets.
  // The outgoing head is copied during render, while the DOM still shows it.
  const headWrap = useRef<HTMLDivElement>(null);
  const headShown = useRef(shownId);
  const headGhost = useRef<Node | null>(null);
  if (headShown.current !== shownId && headGhost.current === null) {
    const old = headWrap.current?.firstElementChild;
    if (old && headShown.current) headGhost.current = old.cloneNode(true);
  }
  useLayoutEffect(() => {
    const ghost = headGhost.current as HTMLElement | null;
    headGhost.current = null;
    headShown.current = shownId;
    const wrap = headWrap.current;
    const head = wrap?.firstElementChild as HTMLElement | null;
    const felt = wrap?.closest<HTMLElement>("[data-felt]");
    if (!ghost || !wrap || !head || !felt || !shownId || motionReduced() || typeof head.animate !== "function") return;
    ghost.setAttribute("aria-hidden", "true");
    ghost.setAttribute("inert", "");
    ghost.classList.add("tt-su-ghost");
    wrap.appendChild(ghost);
    // Past the clip margin, so no sliver of the incoming head waits at the edge.
    const w = travel.current || wrap.clientWidth + 16;
    const dir = sideOfIn(felt, shownId);
    const xs = slideIn(w, CARD_MU);
    const timing = { duration: (xs.length - 1) * FRAME_MS, delay: catchMs.current, easing: "linear" } as const;
    const enter = head.animate(xs.map((x) => ({ transform: `translateX(${(x * dir).toFixed(1)}px)` })), { ...timing, fill: "backwards" });
    const leave = ghost.animate(xs.map((x) => ({ transform: `translateX(${((x - w) * dir).toFixed(1)}px)` })), { ...timing, fill: "both" });
    leave.finished.then(() => ghost.remove(), () => ghost.remove());
    return () => {
      enter.cancel();
      leave.cancel();
      ghost.remove();
    };
  }, [shownId]);

  // The baton is set down in the middle of the recap and bounces to rest.
  const restBaton = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = restBaton.current;
    if (!el || motionReduced() || typeof el.animate !== "function") return;
    const ys = fallFrames(120);
    const a = el.animate(ys.map((y) => ({ transform: `translateY(${y.toFixed(1)}px)` })), { duration: (ys.length - 1) * FRAME_MS, easing: "linear" });
    return () => a.cancel();
  }, [done]);

  const trend = useQuery({
    queryKey: ["standup-trend", env.orgSlug, env.spaceSlug],
    queryFn: () => api<{ weeks: TrendWeek[] }>("GET", standupTrendApi(env.orgSlug!, env.spaceSlug!)),
    enabled: done && !isAsync && !guest && Boolean(env.orgSlug && env.spaceSlug),
    retry: false,
  });

  const phaseTitle = gatheringPhase
    ? "Gathering"
    : speaking
      ? "The round"
      : isAsync
        ? done ? "Answers on file" : spectating ? "Answers so far" : "Answer when you can"
        : roundDone
          ? "Round complete"
          : env.phase === "speaking"
            ? "Round ended early"
            : "Updates on file";
  // Ended counts the way the summary and Present do: every seat not skipped spoke.
  const { spoke } = tally;
  const phaseSub = gatheringPhase
    ? isFacilitator
      ? "Updates are written before the round"
      : `${nameOf(env.facilitatorId ?? "")} starts the round`
    : speaking
      ? `${caughtSpoken} of ${speakers.length} spoken · ${st.secondsPerPerson} seconds each`
      : !isAsync && done
        ? `${spoke.length} of ${counted.length} spoke · ${blockerCount(blockerRows.length)}`
        : "";

  // One edged primary per gathering view (#1151): a claimable chair, else Start
  // round for a facilitator, whose own I'm ready stays quiet (#1376), else your I'm ready.
  // Readiness is actionable only for someone the round counts, not a spectator.
  const claimLeads = claimable;
  const readyLeads = !claimLeads && !isFacilitator && hasReadyAction && !iAmReady;
  const startLeads = !claimLeads && isFacilitator;
  const readyButton = (
    <button
      ref={readyBtn}
      type="button"
      data-testid="ready-state"
      aria-pressed={iAmReady}
      data-lead={readyLeads || undefined}
      className={(readyLeads ? buttonLead : buttonQuiet) + " tt-su-ready"}
      onClick={() => {
        noteCommitment(iAmReady ? "You are no longer ready." : "You are ready.");
        void run(() => action(env.id, "ready", { ready: !iAmReady }), { where: "gathering" });
      }}
    >
      <Check />
      {iAmReady ? "Ready · undo" : "I'm ready"}
    </button>
  );

  const commitments = (
    <Commitments
      commitments={st.commitments ?? []}
      meId={me.id}
      onAdd={(text) => run(() => action(env.id, "add", { text }), { where: "gathering" })}
      onAnswer={(id, landed) => recordCommitment(id, "answer", landed)}
      onRemove={(id) => run(() => action(env.id, "remove", { id }), { where: "gathering" })}
      onDrop={(id) => recordCommitment(id, "drop")}
      onUndo={(id, closedAt) => run(() => action(env.id, "undoCommitment", { id, closedAt }), { where: "gathering", retry: false })}
      onNote={noteCommitment}
    />
  );
  const entryForm = (
    <EntryForm todayId={composerId} yesterdaySuggestion={yesterdaySuggestion} draft={draft} update={update} saveState={saveState} failed={failed} onRetry={retry} />
  );

  return (
    <div data-world="tabletop" className="tt-su" data-standup={isAsync ? "async" : gatheringPhase ? "gathering" : speaking ? "round" : "ended"}>
      <div className="tt-su-main">
        <header className="tt-su-head">
          <RingMark turn={speaking ? Math.max(0, orderIndex) : null} seats={Math.max(1, st.entries.length)} />
          <div className="tt-su-title">
            <h2 data-phase-heading tabIndex={-1}>{phaseTitle}</h2>
            {phaseSub && <p className="tt-su-sub">{phaseSub}</p>}
          </div>
          {gatheringPhase && isFacilitator && (
            <div className="tt-su-acts" data-testid="gathering-actions" data-sticky-bar>
              <button type="button" data-lead={startLeads || undefined} className={startLeads ? buttonLead : buttonQuiet} onClick={() => void run(() => action(env.id, "start"), { where: "gathering" })}>
                <Play />
                {speakers.length ? `Start round · ${readyCount} of ${speakers.length} ready` : "Start round"}
              </button>
            </div>
          )}
          {memberBar && (
            <div className="tt-su-acts" data-testid="member-bar" data-sticky-bar>
              <button type="button" className={buttonQuiet} onClick={focusComposer}>
                <PencilIcon />
                Edit my update
              </button>
              {readyButton}
            </div>
          )}
          {(roundBar || barLeaving) && (
            // Mounted for the whole round so it can rise and drop away rather
            // than pop; hidden, it keeps the labels it was last shown with.
            <div
              className="tt-su-acts"
              data-testid={isFacilitator ? "facilitator-bar" : "speaker-bar"}
              ref={turnBarRef}
              data-sticky-bar
              data-turn-bar={turnBar.shown ? "shown" : "hidden"}
              aria-hidden={!turnBar.shown || undefined}
              inert={!turnBar.shown || undefined}
            >
              {turnBar.skip && (
                <button type="button" className={buttonQuiet} aria-disabled={barLocked || undefined} {...pressHandlers} onClick={(e) => turnAction("skip", e)}>
                  <SkipIcon />
                  {turnBar.skip}
                </button>
              )}
              {/* A new node on each rise or tone change, so no fill tweens from
                  one tone into another; the same node on the hide. My own
                  Done is shown live on arrival; a second press of the Next
                  that handed it to me, inside the lock, is still dropped. */}
              <button key={turnBtnKey} ref={turnBtn} type="button" data-lead={!claimable || undefined} className={claimable ? buttonQuiet : turnBar.signal ? buttonSignal : buttonLead} aria-keyshortcuts={isFacilitator ? "N" : undefined} aria-disabled={barLocked || undefined} data-pressed={pressedKey === turnBtnKey || undefined} {...pressHandlers} onClick={(e) => turnAction("next", e)}>
                {turnBar.label}
                <ArrowRight />
              </button>
            </div>
          )}
          {done && !isAsync && (blockersText || updateRows.length > 0 || closing) && (
            <div className="tt-su-acts">
              {!guest && (blockersText || updateRows.length > 0) && (
                <button type="button" data-lead={!(closing || claimable || ended) || undefined} className={closing || claimable || ended ? buttonQuiet : buttonLead} onClick={() => void copy("summary", summaryText)}>
                  <CopyIcon />
                  {copied === "summary" ? "Copied!" : "Copy summary"}
                </button>
              )}
              {closing && (
                <button type="button" data-lead="" className={buttonLead} disabled={ending} onClick={() => setConfirmEnd(true)}>
                  <FlagIcon />
                  End standup
                </button>
              )}
            </div>
          )}
          <span data-testid="session-actions" className="tt-su-tools">
            <PluginChrome slot="export-menu" env={env} />
            <RoomToolbar
              kind="standup"
              presentHref={`/session/${env.id}/present?kind=standup`}
              canManage={isFacilitator && !ended}
              canExport={!guest}
              present={!ended && !isAsync}
              menuFooter={nKey && !phone && <span data-testid="key-hint">Press N to move the round on</span>}
              onAction={(a) => {
                if (a === "csv") window.location.assign(`/api/sessions/${env.id}/export.csv`);
                else if (a === "handoff") setHandoffOpen(true);
                else if (a === "end") setConfirmEnd(true);
              }}
            />
          </span>
        </header>
        {failRow("round")}
        {copyFailed && (
          <p role="alert" className="tt-su-alert">Could not copy — select the text and copy it yourself.</p>
        )}
        {isFacilitator && !env.endedAt && (
          <FacilitatorHandoff
            env={env}
            open={handoffOpen}
            onOpenChange={setHandoffOpen}
            onTransfer={(person) => run(() => api("POST", `/api/sessions/${env.id}/facilitator`, { userId: person.userId }), { where: "chrome" })}
          />
        )}
        {failRow("chrome")}
        <p aria-live="polite" aria-atomic="true" className={closeAcknowledged ? "text-sm font-semibold text-[var(--tt-ink-soft)]" : "sr-only"}>
          {closeAcknowledged && "Room ended — members can still open the results"}
        </p>
        {ended && (
          <EndedBanner
            env={env}
            guest={guest}
            isFacilitator={isFacilitator}
            announce={justEnded}
            onReopen={() => void run(() => api("POST", `/api/sessions/${env.id}/reopen`), { where: "chrome" })}
          >
            <Link to={`/session/${encodeURIComponent(env.id)}?view=summary`} className="tt-link inline-flex min-h-11 items-center">
              Open read-only summary
            </Link>
          </EndedBanner>
        )}
        {!isAsync && (
          <FacilitatorClaim
            env={env}
            isFacilitator={isFacilitator}
            guest={guest}
            onClaim={claimFacilitator}
          />
        )}

        {/* The room's one status region: who is speaking, your turn, over
            time — each said once. The countdown itself is never spoken. */}
        <p role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>
        {speaking && st.speakerStartedAt && (
          <p className="sr-only">{`Each turn is ${st.secondsPerPerson} seconds. A countdown is shown on screen.`}</p>
        )}

        {live && (
          <StandupCircle onThrow={onThrow}
            seats={circleSeats}
            holder={speaking ? st.currentSpeakerId : null}
            footer={
              speaking && nextLines[caughtIndex]?.text && (
                <span className="tt-su-next-stack">
                  {nextLines.map((l, i) => (
                    <span key={i} data-on={i === caughtIndex || undefined} aria-hidden={i !== caughtIndex || undefined}>
                      {l.rest.length > 0 && (
                        <span className="tt-su-faces" aria-hidden="true">
                          {l.rest.slice(0, 3).map((e) => personOf(e.userId) && (
                            <Avatar key={e.userId} name={personOf(e.userId)!.name} hue={personOf(e.userId)!.avatarHue} icon={personOf(e.userId)!.avatarIcon} size="sm" decorative />
                          ))}
                          {l.rest.length > 3 && <span className="tt-su-more">+{l.rest.length - 3}</span>}
                        </span>
                      )}
                      <span data-testid={i === caughtIndex ? "next-speaker" : undefined}>{l.text}</span>
                    </span>
                  ))}
                </span>
              )
            }
          >
            {gatheringPhase ? (
              <div className="tt-su-gather">
                {speakers.length > 0 ? (
                  <p className="tt-su-tally">
                    {readyCount} <small>of {speakers.length} ready</small>
                  </p>
                ) : (
                  <p className="tt-su-tally"><small>No updates yet</small></p>
                )}
                <div className="tt-su-track" aria-hidden="true">
                  {speakers.map((p) => <i key={p.userId} data-on={readyIds.has(p.userId) || undefined} />)}
                </div>
                <p className="tt-su-line" data-testid="ready-roster">{rosterLine}</p>
                <span className="tt-su-chip" data-testid="turn-length"><ClockIcon />{st.secondsPerPerson} seconds each</span>
              </div>
            ) : (
              <div className="tt-su-stage" data-testid="round-bar" data-over={overtime || undefined}>
                <div className="tt-su-head-wrap" ref={headWrap}>
                {shown && (
                  <TurnClock
                    key={`${st.currentSpeakerId}:${st.speakerStartedAt}`}
                    person={personOf(shown.userId) ?? { name: shown.name || "Someone", avatarHue: 0 }}
                    clockShown={!pickedId}
                    sub={
                      pickedId
                        ? "Update on file"
                        : shown.userId === me.id
                          ? <><span className="tt-su-yours">Your turn</span><span data-testid="round-progress"> · {position} of {speakers.length}</span></>
                          : <><span className="tt-su-speaking">Speaking</span><span data-testid="round-progress"> · {position} of {speakers.length}</span></>
                    }
                    startedAt={st.speakerStartedAt ?? env.serverTime}
                    seconds={st.secondsPerPerson}
                    serverTime={env.serverTime}
                    live={status === "live" && Boolean(st.speakerStartedAt)}
                    wrapUntil={st.speakerWrapUntil}
                    onWrapUp={timerWrapUp.onWrapUp && (() => void wrapUp())}
                    wrapping={wrapping}
                    onOvertime={setOvertime}
                  />
                )}
                </div>
                <div className="tt-su-say-wrap" data-testid="speaker-card">
                  <div className="tt-su-say-stack" ref={sayStack}>
                    {st.entries.map((e) => {
                      const on = e.userId === shownId;
                      const f = fieldsOf(e);
                      return (
                        <div key={e.userId} className="tt-su-say" data-say={e.userId} data-on={on || undefined} aria-hidden={!on || undefined} inert={!on} data-testid={on ? "speaker-body" : undefined}>
                          {on && <h3 className="sr-only" data-testid="speaker-head">{nameOf(e.userId)}</h3>}
                          <div data-testid={on ? "entry-body" : undefined}>
                          {e.skipped && <p className="tt-su-skipped">Turn skipped.</p>}
                          <dl>
                            {(["yesterday", "today", "blockers"] as const).map((k) => (
                              <div key={k} data-has={k === "blockers" && f.blockers.trim() ? "" : undefined}>
                                <dt>{k === "blockers" && f.blockers.trim() && <AlertIcon />}{FIELD_LABELS[k]}</dt>
                                <dd className="wrap-anywhere">{f[k].trim() ? f[k] : <span className="tt-su-none">{k === "blockers" ? "None" : "Nothing written"}</span>}</dd>
                              </div>
                            ))}
                          </dl>
                          </div>
                          {/* Inside your own card, so it slides in and out with it. */}
                          {e.userId === me.id && !pickedId && canEditOwn && (
                            <div className="tt-su-say-foot">
                              <button type="button" className={buttonQuiet} onClick={focusComposer}><PencilIcon />Edit my update</button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="tt-su-say-foot">
                  {current && pickedId ? (
                    <>
                      <span>Viewing {nameOf(pickedId)}’s update · {nameOf(current.userId)} is speaking.</span>
                      <button type="button" className={buttonQuiet} onClick={() => setPickedId(null)}><MicIcon />Follow live speaker</button>
                    </>
                  ) : null}
                  </div>
                </div>
              </div>
            )}
          </StandupCircle>
        )}

        {/* Async: no speaking order at all, so the answer form and the digest
            replace the round. The server refuses start/next/skip here. A
            spectator watches the digest and does not get the form. */}
        {isAsync && (
          <div className="flex flex-col gap-4">
          {canReadMentions && mentions.isError && (
            <div className="tt-card flex flex-wrap items-center gap-2 p-3">
              <p role="status">Help requests may be out of date.</p>
              <button type="button" className={buttonQuiet} disabled={mentions.isFetching}
                onClick={() => void mentions.refetch({ cancelRefetch: false })}>
                Refresh help requests
              </button>
            </div>
          )}
          <AsyncDigest
            entries={st.entries}
            participants={env.participants}
            ended={Boolean(env.endedAt)}
            changes={st.changes ?? []}
            needsYou={mentionData?.needsYou ?? []}
            away={st.away ?? []}
            expected={st.expected}
          >
            {!env.endedAt && !spectating && (
              <section className="tt-card tt-su-async">
                <div>
                  <p className="tt-su-sub">Your notes save automatically and stay editable until the standup ends.</p>
                  {st.closesAt && <Cutoff key={st.closesAt} at={st.closesAt} serverTime={env.serverTime} />}
                </div>
                {commitments}
                {entryForm}
                {!guest && askable.length > 0 && (
                  <details className="group" aria-labelledby="su-need">
                    {/* The same disclosure as Away days below it. */}
                    <summary id="su-need" className="touch-hit inline-flex cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-[var(--tt-ink-soft)] hover:text-[var(--tt-ink)] [&::-webkit-details-marker]:hidden">
                      <span aria-hidden className="inline-flex shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none [&>svg]:size-3"><TtIcon name="chev" size={16} /></span>
                      Who do you need?{asked.size > 0 && ` · ${asked.size} asked`}
                    </summary>
                    <p className="mt-2 text-sm text-[var(--tt-ink-mute)]">Only the people you pick see that you asked, at the top of their digest.</p>
                    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                      {askable.map((m) => (
                        <li key={m.userId}>
                          <label className="touch-hit inline-flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              className="tt-check"
                              checked={asked.has(m.userId)}
                              disabled={mentions.isPending || mentions.isError}
                              onChange={(e) => void changeMention(m.userId, e.target.checked)}
                            />
                            {safeDisplayName(m.name)}
                          </label>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {/* A link guest has no account to be away from. */}
                {!guest && <AwayDays />}
                {failRow("gathering")}
              </section>
            )}
          </AsyncDigest>
          {/* An offline facilitator is normal here, so there is no card or
              countdown. Shown only when the server would accept the claim: it
              refuses an embedded session, and a dropped socket cannot know. */}
          {claimable && status === "live" && !getBearer() && (
            <button type="button" className={buttonQuiet + " tt-btn-ghost touch-hit self-start"} onClick={() => void claimFacilitator()}>
              Claim facilitator
            </button>
          )}
          </div>
        )}

        {done && !isAsync && (
          <>
            <Felt variant="slim" className="tt-su-recap" role="region" aria-label="Who spoke">
              <div className="tt-su-recap-tally">
                <div className="tt-su-recap-row">
                  <span className="tt-su-baton tt-su-baton-rest" ref={restBaton} aria-hidden="true"><BatonArt /></span>
                  <p className="tt-su-tally">{spoke.length} <small>of {counted.length} spoke</small></p>
                </div>
                {skipped.length > 0 && (
                  <p data-testid="skipped-recap" className="tt-su-recap-line">
                    <span className="font-bold">Skipped:</span> {skipped.map((e) => (
                      e.today.trim() || e.blockers.trim() ? `${nameOf(e.userId)} (update on file)` : nameOf(e.userId)
                    )).join(", ")}
                  </p>
                )}
              </div>
              <div className="tt-su-recap-seats" aria-hidden="true">
                {counted.map((e) => {
                  const p = personOf(e.userId);
                  if (!p) return null;
                  const didSpeak = spoke.includes(e);
                  return (
                    <div key={e.userId} className="tt-su-spot" data-st={didSpeak ? "spoken" : "skipped"}>
                      <Seat name={firstName(safeDisplayName(p.name))} hue={p.avatarHue} icon={p.avatarIcon} offline={!didSpeak} state={didSpeak ? SEAT_LABEL.spoken : SEAT_LABEL.skipped} />
                      {didSpeak && <i className="tt-su-mark"><svg viewBox="0 0 20 20"><path d="M5 10.5l3.2 3.2L15 6.8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg></i>}
                    </div>
                  );
                })}
              </div>
            </Felt>
            <div className="tt-su-sum">
              <div className="tt-su-sum-col">
                <section className="tt-card tt-su-card" aria-labelledby="standup-blockers">
                  <div className="tt-su-sec-head">
                    <h3 id="standup-blockers">Blockers</h3>
            {blockerRows.length > 0 && <span className="tt-su-badge" data-tone="stop" aria-label={`${blockerRows.length} raised`}>{blockerRows.length}</span>}
                    {blockersText && (
                      <button type="button" className={buttonQuiet} onClick={() => void copy("blockers", blockersText)}>
                        <CopyIcon />
                        {copied === "blockers" ? "Copied!" : "Copy blockers"}
                      </button>
                    )}
                  </div>
                  {blockerRows.length > 0 ? (
                    <ul className="tt-su-list">
                      {blockerRows.map((r) => {
                        const p = personOf(r.userId);
                        return (
                          <li key={r.userId} className="tt-su-blk">
                            {p && <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="md" decorative />}
                            <div className="wrap-anywhere"><b>{r.name}</b><p>{r.text}</p></div>
                            <button type="button" className={buttonQuiet} aria-label={`Copy ${r.name}’s blocker`} onClick={() => void copy(`blocker:${r.userId}`, `${r.name}: ${r.text}`)}>
                              <CopyIcon />
                              {copied === `blocker:${r.userId}` ? "Copied!" : "Copy"}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <div className="tt-su-daybreak">
                      <DaybreakArt />
                      <div>
                        <b>{env.phase === "speaking" ? "No blockers heard" : "No blockers today"}</b>
                        <p>{env.phase === "speaking" ? "No blockers were heard before the round ended." : "Nothing is in anyone's way. Good round."}</p>
                      </div>
                    </div>
                  )}
                </section>
                {updateRows.length > 0 && (
                  <section className="tt-card tt-su-card" aria-labelledby="standup-updates">
                    <div className="tt-su-sec-head">
                      <h3 id="standup-updates">Updates</h3>
                      <span className="tt-su-mute">{updateRows.length} on file</span>
                    </div>
                    <ul aria-labelledby="standup-updates" className="tt-su-list">
                      {updateRows.map((r) => {
                        const e = st.entries.find((x) => x.userId === r.userId)!;
                        const p = personOf(r.userId);
                        return (
                          <li key={r.userId} className="tt-su-upd">
                            {p && <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="md" decorative />}
                            <div className="tt-su-upd-name">
                              <b>{r.name}</b>
                              {e.blockers.trim() && <span className="tt-su-badge" data-tone="stop"><AlertIcon />Blocker</span>}
                            </div>
                            <div className="wrap-anywhere"><h4>Yesterday</h4><p>{e.yesterday.trim() || "Nothing written"}</p></div>
                            <div className="wrap-anywhere"><h4>Today</h4><p>{r.text}</p></div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
              </div>
              <div className="tt-su-sum-col">
                {(st.changes ?? []).length > 0 && (
                  <section className="tt-card tt-su-card" aria-labelledby="standup-commitments">
                    <div className="tt-su-sec-head"><h3 id="standup-commitments">Commitments</h3></div>
                    <ul className="tt-su-list">
                      {(st.changes ?? []).map((c) => {
                        const p = personOf(c.userId);
                        return (
                          <li key={c.id} className="tt-su-cm">
                            {p && <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="sm" decorative />}
                            <span>{c.text}</span>
                            <span className="tt-su-badge" data-tone={c.outcome === "landed" ? "go" : undefined}>{OUTCOME[c.outcome]}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
                {(givenKudos.length > 0 || canGiveKudos) && (
                  <section className="tt-card tt-su-card" aria-labelledby="standup-kudos-h">
                    {/* Focusable for the one moment it is handed focus: when the note
                        an answer was being written on turns out to be withdrawn. */}
                    <h3 id="standup-kudos-h" ref={kudosHeading} tabIndex={-1}>Thank someone</h3>
                    {canGiveKudos && (
                      <form className="tt-su-kudo-form" onSubmit={(e) => void giveKudo(e)}>
                        <fieldset className="tt-su-thank">
                          <legend className="sr-only">Thank</legend>
                          {kudoCandidates.map((p) => (
                            <label key={p.userId}>
                              <input type="radio" name="standup-kudo-to" value={p.userId} checked={kudoTo === p.userId} onChange={() => setKudoTo(p.userId)} />
                              <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="lg" decorative />
                              <span aria-hidden="true">{firstName(safeDisplayName(p.name))}</span><span className="sr-only">{safeDisplayName(p.name)}</span>
                            </label>
                          ))}
                        </fieldset>
                        <label className="tt-su-kudo-text">
                          <span className="tt-su-label">For what</span>
                          <KudoMessageField value={kudoText} onChange={setKudoText} countId="standup-kudos-left" overLimit={kudoLeft < 0} />
                        </label>
                        <div className="tt-su-kudo-send">
                          <span id="standup-kudos-left" className={kudoLeft < 0 ? "text-[var(--tt-stop)]" : "tt-su-mute"}>
                            <span className="tabular-nums">{kudoLeft}</span> characters left
                          </span>
                          <button type="submit" className={buttonPrimary} disabled={!kudoTo || !kudoText.trim() || kudoLeft < 0 || kudoBusy}>
                            <HeartIcon />
                            Give kudos
                          </button>
                        </div>
                        <p aria-live="polite" aria-atomic="true" className="w-full text-sm text-[var(--tt-ink-soft)] empty:sr-only">{kudoStatus}</p>
                      </form>
                    )}
                    {/* Absent, not empty-stated: a round where nobody thanked anybody has
                        nothing to say about it. */}
                    {givenKudos.length > 0 && (
                      <ul ref={kudoList} data-testid="standup-kudos" className="tt-su-kudos">
                        {/* Newest first, so a note that just arrived is where the eye already is. */}
                        {[...givenKudos].reverse().map((k) => {
                          // A link guest is never a recipient, so never "you".
                          const toMe = !guest && k.toUserId === me.id;
                          const fromMe = !guest && k.fromUserId === me.id;
                          const answer = (
                            <KudoAnswer
                              answer={k.answer}
                              by={toMe ? "You" : nameOf(k.toUserId)}
                              thanker={nameOf(k.fromUserId)}
                              about={k.text}
                              mine={toMe && !ended}
                              fresh={env.version}
                              onAnswer={(text) => answerKudo(k, { text })}
                              onWithdraw={() => answerKudo(k, { withdraw: true })}
                            />
                          );
                          return toMe ? (
                            <li
                              key={k.id}
                              data-kudo={k.id}
                              data-to-me
                              className={`flex py-2 text-sm ${arrived[k.id] === "note" ? "*:animate-[note-set-down_790ms_linear_both]" : ""}`}
                            >
                              <KudoNote
                                unsigned
                                from={nameOf(k.fromUserId)}
                                text={k.text}
                                words="text-sm"
                                foot={answer}
                                head={
                                  <span className="min-w-0 flex-1 break-words text-[var(--tt-ink-soft)]">
                                    <span className="font-bold text-[var(--tt-ink)]">{nameOf(k.fromUserId)}</span> thanked{" "}
                                    <span className="font-bold text-[var(--tt-ink)]">you</span>
                                  </span>
                                }
                              />
                            </li>
                          ) : (
                            <li key={k.id} data-kudo={k.id} className={`text-sm ${arrived[k.id] ? "animate-[set-down_var(--dur-lift)_var(--ease-settle)]" : ""}`}>
                              <span className="text-[var(--tt-ink-soft)]">
                                <span className="font-bold text-[var(--tt-ink)]">{fromMe ? "You" : nameOf(k.fromUserId)}</span> thanked{" "}
                                <span className="font-bold text-[var(--tt-ink)]">{nameOf(k.toUserId)}</span>
                              </span>
                              <span className="mt-0.5 block break-words whitespace-pre-line text-[var(--tt-ink)]">{k.text}</span>
                              {answer}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {failRow("kudos")}
                  </section>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {!isAsync && (
        <aside className="tt-su-aside" aria-label="Your update and the round">
          {speaking && (
            <section className="tt-su-aside-sec" aria-labelledby="standup-queue">
              <div className="tt-su-aside-head">
                <h3 id="standup-queue">The round</h3>
                <span className="tt-su-mute">{caughtSpoken} of {speakers.length} spoken</span>
              </div>
              <ol className="tt-su-queue">
                {st.entries.map((e, i) => {
                  const p = personOf(e.userId);
                  const isCurrent = e.userId === caughtId;
                  const hasSpoken = !e.skipped && !isCurrent && i < caughtIndex;
                  return (
                    <li key={e.userId} aria-current={isCurrent ? "true" : undefined}>
                      <button
                        type="button"
                        className="tt-su-q"
                        data-now={isCurrent || undefined}
                        data-off={e.skipped || undefined}
                        aria-pressed={e.userId === (pickedId ?? caughtId)}
                        onClick={() => setPickedId((id) => (id === e.userId || e.userId === st.currentSpeakerId ? null : e.userId))}
                      >
                        {p && <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="sm" dim={e.skipped} decorative />}
                        <span className={e.skipped ? "text-[var(--tt-ink-mute)]" : undefined}>
                          {p?.name != null && safeDisplayName(p.name)}
                          {p?.guest && <span className="font-normal text-[var(--tt-ink-mute)]"> · guest</span>}
                        </span>
                        <span className="tt-su-q-end" aria-hidden="true">
                          {e.skipped ? "Skipped" : isCurrent ? <span className="tt-su-badge" data-tone={e.userId === me.id ? "me" : undefined}>{e.userId === me.id ? "Your turn" : "Speaking"}</span> : hasSpoken ? <span data-testid="seat-done"><Check />Spoke</span> : caughtNext?.userId === e.userId ? "Up next" : ""}
                        </span>
                      </button>
                      {isCurrent && <span className="sr-only"> — speaking now</span>}
                      {e.skipped && <span className="sr-only"> — turn skipped</span>}
                      {hasSpoken && <span className="sr-only"> — has spoken</span>}
                    </li>
                  );
                })}
              </ol>
            </section>
          )}
          {/* On your turn the update is on the felt: the form waits behind its Edit my update. */}
          {showComposer && !(myTurn && collapsed) && (
            <section className="tt-su-aside-sec tt-su-composer">
              {entryForm}
              {hasReadyAction && !(phone && !isFacilitator) && readyButton}
              {gatheringPhase && failRow("gathering")}
            </section>
          )}
          {live && <section className="tt-su-aside-sec">{commitments}</section>}
          {done && trend.data?.weeks && <ParticipationChart weeks={trend.data.weeks} />}
          {done && env.orgSlug && env.spaceSlug && (
            <section className="tt-su-aside-sec">
              <Link className="tt-su-link" to={spaceSettingsPath(env.orgSlug, env.spaceSlug)}>
                <ClockIcon />
                Standup schedule
              </Link>
            </section>
          )}
          {/* A link guest has no account to be away from. */}
          {!guest && !done && !(myTurn && awayHidden) && <section className="tt-su-aside-sec tt-su-away"><AwayDays /></section>}
        </aside>
      )}

      {confirmEnd && (
        <ConfirmDialog
          title="End this standup?"
          action="End standup"
          cancel="Keep going"
          blocked={ending}
          onCancel={() => setConfirmEnd(false)}
          onConfirm={() => {
            setConfirmEnd(false);
            void run(endStandup, { where: "chrome", retry: false });
          }}
        >
          This ends the round for everyone in the room right now. The updates stay in the
          space and anyone can still open the results afterwards.
        </ConfirmDialog>
      )}
    </div>
  );
}

const FIELD_LABELS = { yesterday: "Yesterday", today: "Today", blockers: "Blockers" } as const;

const icon = (d: string) => () => (
  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
const Check = icon("M5 10.5l3.2 3.2L15 6.8");
const Play = icon("M7 5l8 5-8 5z");
const SkipIcon = icon("M5 5l7 5-7 5zM15 5v10");
const ArrowRight = icon("M4 10h12M11 5l5 5-5 5");
const CopyIcon = icon("M7 7h9v9H7zM4 13V4h9");
const FlagIcon = icon("M5 17V4M5 4h9l-2 3.5 2 3.5H5");
const ClockIcon = icon("M10 3.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM10 6.5V10l2.5 1.5");
const AlertIcon = icon("M10 3l7.5 13h-15zM10 8v3.5M10 14v.01");
const MicIcon = icon("M10 3a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 10 3zM5.5 9.5a4.5 4.5 0 0 0 9 0M10 14v3");
const PencilIcon = icon("M13.5 4.5l2 2L7 15H5v-2zM12 6l2 2");
const HeartIcon = icon("M10 16s-6-3.6-6-8a3.3 3.3 0 0 1 6-1.9A3.3 3.3 0 0 1 16 8c0 4.4-6 8-6 8z");

/** The ring mark's friction, deg/s²: one seat of five (72deg) stops in 0.3 s, 2 * 72 / 0.3^2. */
const RING_SKID_DEG_PER_S2 = 1600;

/**
 * The room's mark: the circle of seats, with the marigold piece turned to the
 * current turn. The turn skids to a stop under constant friction.
 */
export function RingMark({ turn, seats }: { turn: number | null; seats: number }) {
  const rot = useRef<SVGGElement>(null);
  const shown = useRef<number | null>(null);
  const angle = turn === null ? null : (turn * 360) / seats;
  useLayoutEffect(() => {
    const el = rot.current;
    const from = shown.current;
    shown.current = angle;
    if (!el || angle === null || from === null || from === angle || motionReduced() || typeof el.animate !== "function") return;
    // Pushed round and slowing under constant friction: no overshoot, so the
    // piece never swings back past the seat it points at.
    // The short way round: seat 4 to seat 0 of five is +72deg, not -288deg.
    const delta = shortestTurn(from, angle);
    const k = slideIn(Math.abs(delta), RING_SKID_DEG_PER_S2);
    const sign = -Math.sign(delta);
    const a = el.animate(k.map((x) => ({ transform: `rotate(${(angle + sign * x).toFixed(2)}deg)` })), { duration: (k.length - 1) * FRAME_MS, easing: "linear" });
    return () => a.cancel();
  }, [angle]);
  return (
    <svg className="tt-su-ringmark" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="13" fill="none" stroke="currentColor" strokeWidth="3" />
      <g fill="currentColor">
        <circle cx="20" cy="7" r="3.6" /><circle cx="32.4" cy="16" r="3.6" /><circle cx="27.6" cy="30.5" r="3.6" /><circle cx="12.4" cy="30.5" r="3.6" /><circle cx="7.6" cy="16" r="3.6" />
      </g>
      {turn !== null && (
        <g ref={rot} className="tt-su-ringmark-rot" style={{ transform: `rotate(${angle}deg)` }}>
          <circle cx="20" cy="7" r="5" fill="var(--tt-signal)" />
        </g>
      )}
    </svg>
  );
}

/** Seats with little room show the first name, as the prototype does. */
const firstName = (name: string) => name.split(/\s+/)[0] || name;

const ARC = 2 * Math.PI * 50;

/**
 * The speaker block: avatar inside the turn's progress ring, the name, and
 * the countdown. Reports crossing into overtime so the room's one status
 * region can say it once; the digits themselves stay silent.
 */
function TurnClock({
  person, clockShown, sub, startedAt, seconds, serverTime, live, wrapUntil, onWrapUp, wrapping, onOvertime,
}: {
  person: { name: string; avatarHue: number; avatarIcon?: string; guest?: boolean };
  clockShown: boolean;
  sub: ReactNode;
  startedAt: string;
  seconds: number;
  serverTime: string;
  live: boolean;
  wrapUntil?: string;
  onWrapUp?: () => void;
  wrapping: boolean;
  onOvertime: (over: boolean) => void;
}) {
  const remaining = useRemaining({ startedAt, seconds, serverTime, live, wrapUntil });
  const over = live && remaining <= 0;
  useEffect(() => onOvertime(over), [over, onOvertime]);
  // Held keeps its signed reading: a dropped socket must not erase overtime.
  const late = remaining <= 0;
  const total = wrapUntil ? Math.max(seconds, Math.round((Date.parse(wrapUntil) - Date.parse(startedAt)) / 1000)) : seconds;
  const left = Math.max(0, remaining);
  const fmt = (s: number) => `${Math.floor(Math.abs(s) / 60)}:${String(Math.abs(s) % 60).padStart(2, "0")}`;
  return (
    <div className="tt-su-stage-head" data-overtime={late ? "" : undefined}>
      <span className="tt-su-spk">
        <svg viewBox="0 0 108 108" aria-hidden="true" style={{ visibility: clockShown ? undefined : "hidden" }}>
          <circle className="tt-su-trk" cx="54" cy="54" r="50" />
          <circle className="tt-su-arc" cx="54" cy="54" r="50" strokeDasharray={ARC.toFixed(2)} strokeDashoffset={(ARC * (1 - left / Math.max(1, total))).toFixed(1)} />
        </svg>
        <Avatar name={person.name} hue={person.avatarHue} icon={person.avatarIcon} size="xl" decorative />
      </span>
      <div className="tt-su-who">
        <b>{safeDisplayName(person.name)}{person.guest && <span className="tt-su-guest"> · guest</span>}</b>
        <span>{sub}</span>
      </div>
      <div className="tt-su-turn" data-held={!live || undefined} style={{ visibility: clockShown ? undefined : "hidden" }}>
        <div className="tt-su-digits" aria-hidden="true">{late ? `+${fmt(remaining)}` : fmt(left)}</div>
        <div className="tt-su-of" aria-hidden="true">{!live ? "reconnecting · clock held" : over ? "over time" : `of ${fmt(total)}`}</div>
        {/* The slot is always there, so crossing zero never moves the digits. */}
        {onWrapUp && (
          <button
            type="button"
            className={buttonQuiet + " tt-su-wrap"}
            style={over || wrapUntil ? undefined : { visibility: "hidden" }}
            aria-hidden={over || wrapUntil ? undefined : true}
            tabIndex={over || wrapUntil ? undefined : -1}
            aria-disabled={wrapping || !!wrapUntil}
            onClick={() => { if (over && !wrapping && !wrapUntil) onWrapUp(); }}
          >
            {wrapUntil ? "Wrap-up used" : "Wrap up (+30s)"}
          </button>
        )}
      </div>
    </div>
  );
}

/** Matches maxKudoChars in internal/standup/kudos.go and the check in 0033_kudos.sql. */
const MAX_KUDO_RUNES = 280;

/** One prompt per field. Two of the three used to sit there unlabeled. */
const PROMPTS = {
  yesterday: "What did you get done?",
  today: "What are you picking up?",
  blockers: "Anything in your way?",
} as const;

/**
 * The published cutoff. Passing it does not end the standup, so once it has
 * gone the line says so in the past tense and tells a late answerer the form
 * still counts, rather than naming a time already behind them as "Closes".
 * The tense flips on a timer at the cutoff itself, so a room left open across
 * it changes without waiting for a frame. Keyed by `at` where it is rendered,
 * so a moved cutoff starts from a fresh reading.
 */
export function Cutoff({ at, serverTime }: { at: string; serverTime: string }) {
  const due = new Date(at).getTime();
  // The server's clock, not the client's: the same offset Timer takes from
  // each frame, so a laptop with a skewed clock flips when the server starts
  // counting answers as late. At mount the server's "now" is the frame's
  // serverTime itself, so the first reading needs no offset.
  const offset = useRef(0);
  const [passed, setPassed] = useState(() => due <= Date.parse(serverTime));
  // Bumped by a timer that woke before the cutoff, so the effect arms the
  // next one.
  const [check, setCheck] = useState(0);
  useEffect(() => {
    offset.current = Date.parse(serverTime) - Date.now();
  }, [serverTime]);
  useEffect(() => {
    if (passed) return;
    // setTimeout's delay is a signed 32-bit int; a cutoff further out than
    // that wakes early and re-arms, rather than firing at once or never.
    const left = due - (Date.now() + offset.current);
    const t = setTimeout(
      () => {
        if (due <= Date.now() + offset.current) setPassed(true);
        else setCheck((n) => n + 1);
      },
      Math.min(Math.max(0, left), 2 ** 31 - 1),
    );
    return () => clearTimeout(t);
  }, [due, passed, check, serverTime]);
  const when = (
    <time dateTime={at}>
      {new Date(at).toLocaleString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })}
    </time>
  );
  return (
    <p className="mt-1 text-sm text-[var(--tt-ink-mute)]">
      {passed ? (
        <>
          Cutoff was {when}. Late answers are still added until the standup ends.
        </>
      ) : (
        <>Closes {when}</>
      )}
    </p>
  );
}

function EntryForm({
  todayId,
  yesterdaySuggestion,
  draft,
  update,
  saveState,
  failed,
  onRetry,
}: {
  todayId?: string;
  yesterdaySuggestion?: string;
  draft: { yesterday: string; today: string; blockers: string };
  update: (f: "yesterday" | "today" | "blockers", v: string) => void;
  saveState: string;
  failed: boolean;
  onRetry: () => Promise<void>;
}) {
  const yesterday = useRef<HTMLTextAreaElement>(null);
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-[15px] font-bold text-[var(--tt-ink)]">Your update</h3>
      {(["yesterday", "today", "blockers"] as const).map((f) => (
        <div key={f} className="flex flex-col gap-2">
          <label className="flex flex-col gap-1">
            <span className="tt-su-label">{f}</span>
            <textarea
              ref={f === "yesterday" ? yesterday : undefined}
              id={f === "today" ? todayId : undefined}
              className={inputClass + " min-h-16 resize-y"}
              value={draft[f]}
              maxLength={2000}
              onChange={(e) => update(f, e.target.value)}
              placeholder={PROMPTS[f]}
            />
          </label>
          {f === "yesterday" && yesterdaySuggestion?.trim() && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 text-sm text-[var(--tt-ink-soft)] wrap-anywhere">
                Last time you planned: <span className="whitespace-pre-wrap">{yesterdaySuggestion}</span>
              </p>
              <button
                type="button"
                className={buttonQuiet}
                onClick={() => {
                  update("yesterday", yesterdaySuggestion);
                  yesterday.current?.focus();
                }}
              >
                <ArrowRight />
                Use as yesterday
              </button>
            </div>
          )}
        </div>
      ))}
      <span className="min-h-5 text-sm text-[var(--tt-ink-soft)]">
        <span aria-live="polite" aria-atomic="true" data-testid="save-state">
          {!failed && saveState === "saving" && "Saving…"}
          {!failed && saveState === "saved" && <><span aria-hidden="true">✓ </span>Saved</>}
        </span>
        {/* An alert, because a failed autosave is the one state here a
            screen-reader user must not miss: the answer is not on the server.
            It stays mounted, words unchanged, through every retry until a
            save lands, so it is announced on the way into failure only. */}
        {failed && (
          <span role="alert" className="tt-alert">
            Could not save — your draft is kept in this tab.
            <button type="button" className={buttonQuiet + " ml-2"} onClick={() => void onRetry()}>Retry save</button>
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * Daybreak, drawn: a sun clearing the horizon. The poker empty state stacks
 * cards because a poker round has a deck in it; a standup has never had one.
 * What it has is the same morning the round bar lights.
 */
function DaybreakArt() {
  return (
    <div data-testid="daybreak-art" className="relative h-24 w-[120px]">
      {/* The sky clips the disc at the horizon, so the sun rises through the
          line rather than sitting on top of it. Filled, not outlined — an
          unfilled disc on a surface-colored panel is just an arc. */}
      <span className="absolute inset-x-0 top-4 bottom-10 overflow-hidden">
        <span className="absolute top-0 left-1/2 h-20 w-20 -translate-x-1/2 rounded-full border-2 border-[var(--tt-line-strong)] bg-[var(--tt-sunken)]" />
      </span>
      <span className="absolute inset-x-0 bottom-10 h-px bg-[var(--tt-line)]" />
      <span className="absolute inset-x-6 bottom-6 h-px bg-[var(--tt-line)] opacity-70" />
      <span className="absolute inset-x-12 bottom-3 h-px bg-[var(--tt-line)] opacity-50" />
    </div>
  );
}
