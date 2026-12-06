import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { action, api, ApiError, errorText, getBearer, type Envelope, type Me, type SpaceView } from "../lib/api";
import { spaceApi } from "../lib/paths";
import { safeDisplayName } from "../lib/displayName";
import type { ConnectionStatus } from "../lib/socket";
import { useMediaQuery, useToast } from "../lib/ui";
import { BREAKPOINTS } from "../lib/breakpoints";
import { Avatar } from "../components/Avatar";
import {
  FacilitatorClaim,
  FacilitatorHandoff,
  useFacilitatorAnnouncement,
} from "../components/FacilitatorControls";
import { ErrorRow, Modal, buttonDanger, buttonPrimary, buttonQuiet, inputClass, labelText } from "../components/Modal";
import { Commitments, type Commitment, type CommitmentReceipt } from "../components/Commitments";
import type { Fail } from "../components/Modal";
import { cueFor, cueVar } from "../lib/cue";
import { EmptyTable } from "../components/EmptyTable";
import { PluginChrome } from "../components/PluginChrome";
import { EndedBanner, useJustEnded } from "../components/EndedBanner";
import { KudoAnswer, KudoMessageField, KudoNote, type AnswerResult } from "../components/Kudos";
import { AsyncDigest, type CommitmentChange, type ExpectedPerson } from "../components/AsyncDigest";
import { AwayDays } from "../components/AwayDays";
import { ActionMenu, MenuDivider, menuItem } from "../components/ActionMenu";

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
  speakerStartedAt: string | null;
  speakerWrapUntil?: string;
  secondsPerPerson: number;
  /** "async": people answer on their own time and nobody holds a turn. */
  mode: "sync" | "async";
  /** An async standup's published cutoff. Passing it does not end the session. */
  closesAt: string | null;
  /** Members away today. Sent only by an open async standup. */
  away?: string[];
  /** Who an open async standup is waiting on. Absent for a guest. */
  expected?: ExpectedPerson[];
};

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
  // Server clock offset estimated from the latest frame; the countdown is
  // display-only and identical on every screen. Captured once per frame
  // (not per render) so Date.now() actually advances against a fixed
  // offset instead of canceling out on every tick.
  const [clock, setClock] = useState(() => ({ serverTime, offset: Date.parse(serverTime) - Date.now(), now: Date.now() }));
  if (clock.serverTime !== serverTime) {
    setClock({ serverTime, offset: Date.parse(serverTime) - Date.now(), now: Date.now() });
  }
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setClock((previous) => ({ ...previous, now: Date.now() })), 500);
    return () => clearInterval(t);
  }, [live]);
  const deadline = wrapUntil ? Date.parse(wrapUntil) : Date.parse(startedAt) + seconds * 1000;
  const remaining = Math.ceil((deadline - clock.now - clock.offset) / 1000);
  const overtime = live && remaining <= 0;
  const shown = Math.max(0, remaining);
  // Brass marks the facilitator and nothing else (DESIGN.md, the One Brass
  // Rule), so a turn running short escalates by weight and ink instead of
  // borrowing authority's hue — which also reads further across a room than a
  // hue shift does.
  const tone = !live
    ? "font-medium text-ink-faint"
    : remaining <= 0
      ? "font-bold text-stop"
      : remaining <= seconds * 0.25
        ? "font-bold text-ink"
        : "font-medium text-ink-soft";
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
          className={`${compact ? "text-xs" : "mt-1 text-sm"} block font-bold uppercase tracking-[0.08em] text-stop motion-safe:animate-[pulse_600ms_ease-out_1]`}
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
          className="mt-0.5 block font-mono text-[11px] uppercase tracking-[0.08em] text-accent"
        >
          reconnecting · clock held
        </span>
      )}
    </span>
  );
}

const narrowSessionActions = `(width < ${BREAKPOINTS.sm.min}px)`;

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
  const [fail, setFail] = useState<(Fail & { where: Where }) | null>(null);
  // Which entry is on show. Read-only, and deliberately separate from the
  // viewer's own draft above: reusing that would autosave someone else's words
  // onto your row. Null means "follow the turn"; a pick holds against it, so a
  // turn change never yanks a reader out of the update they opened. Clicking
  // the held seat again lets go and puts the panel back on the live speaker.
  const wrapRequest = useRef(false);
  const [wrapping, setWrapping] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [copied, setCopied] = useState<"blockers" | "summary" | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  // Your own turn reads as prose like everyone else's; the form is opt-in.
  const [editingOwn, setEditingOwn] = useState(false);
  // Next and Skip hold for a beat after the turn changes: the new speaker's Skip
  // lands where the old one was, and a double click skipped two people.
  const [locked, setLocked] = useState(false);
  // The ref is the guard (two clicks in one tick read stale state); the state
  // only marks the buttons. aria-disabled, not disabled, so focus stays put.
  const lockedRef = useRef(false);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lockBriefly = useCallback(() => {
    clearTimeout(lockTimer.current);
    lockedRef.current = true;
    setLocked(true);
    lockTimer.current = setTimeout(() => {
      lockedRef.current = false;
      setLocked(false);
    }, 400);
  }, []);
  useEffect(() => () => clearTimeout(lockTimer.current), []);
  const prevSpeaker = useRef(st.currentSpeakerId);
  useEffect(() => {
    if (prevSpeaker.current === st.currentSpeakerId) return;
    prevSpeaker.current = st.currentSpeakerId;
    lockBriefly();
  }, [st.currentSpeakerId, lockBriefly]);
  const turnAction = (name: "next" | "skip") => {
    if (lockedRef.current) return;
    lockBriefly();
    void run(() => action(env.id, name));
  };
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
  const people = new Map(env.participants.map((p) => [p.userId, p]));
  // The visual seat marks a guest with " · guest"; the text summaries below
  // (the live announcement, skipped names, blocker lines) are built from
  // plain strings, so they need the same tell spelled out in words or a
  // screen-reader user hears no distinction from a member of the same name.
  const nameOf = (userId: string) => {
    const p = people.get(userId);
    if (!p) return "Someone";
    const name = safeDisplayName(p.name);
    return p.guest ? `${name} (guest)` : name;
  };
  const isAsync = st.mode === "async";
  // "Needs you" and whom you asked are yours alone, so they are read per
  // caller rather than off the broadcast. The version is in the key: a mention
  // bumps it, so everyone re-reads their own list when anything changes. A
  // guest is never asked and never asks, so it reads nothing.
  const mentions = useQuery({
    queryKey: ["standup-mentions", env.id, env.version],
    queryFn: () => api<{ needsYou: string[]; asked: string[] }>("GET", `/api/sessions/${env.id}/mentions`),
    enabled: isAsync && !guest,
    placeholderData: (prev) => prev,
  });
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
  const asked = new Set(mentions.data?.asked ?? []);
  const spectating = env.participants.find((p) => p.userId === me.id)?.spectator ?? false;
  // Ending never moves the phase, so a room ended mid-round would keep its
  // turn controls and clock while the server refuses every one of them.
  const ended = Boolean(env.endedAt);
  const narrow = useMediaQuery(narrowSessionActions);
  const canPresent = !ended && !isAsync;
  const presentHref = `/session/${env.id}/present`;
  const sessionMenu = useRef<HTMLSpanElement>(null);
  const lostPresentFocus = useRef(false);
  const presentRef = useCallback((link: HTMLAnchorElement | null) => {
    if (!link || guest) return;
    return () => {
      if (document.activeElement === link && typeof matchMedia === "function"
        && matchMedia(narrowSessionActions).matches !== narrow) {
        lostPresentFocus.current = true;
      }
    };
  }, [guest, narrow]);
  useLayoutEffect(() => {
    if (!lostPresentFocus.current) return;
    lostPresentFocus.current = false;
    if (document.activeElement === document.body) {
      sessionMenu.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, [narrow]);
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
  // A skipped seat gets no turn, so it is not the answer to "who is next".
  const nextUp = st.entries.slice(orderIndex + 1).find((e) => !e.skipped);
  // Daybreak, keyed to turns taken rather than votes cast: the same field the
  // poker table lights, carrying the same fact — how far round the round is.
  // `done` plays the part `revealed` plays there, so the last turn still has a
  // step left to make.
  const cue = cueFor(Math.max(0, position - 1), speakers.length, done);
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
  const nextLabel = done
    ? "Round complete"
    : nextUp
      ? `Next: ${safeDisplayName(people.get(nextUp.userId)?.name ?? "Someone")}`
      : "Last turn";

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
            ? `${nameOf(current.userId)} is speaking now, ${position} of ${speakers.length}.`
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
        throw new Error("Your last changes could not be saved, so the session is still open. Try again.");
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
    { where = "round", retry = true }: { where?: Where; retry?: boolean } = {},
  ) {
    try {
      setFail(null);
      await fn();
      return true;
    } catch (e) {
      // Ending is the one action a retry cannot simply repeat — it is offered
      // by the confirm rather than by the row, and its message says so itself.
      setFail({ where, msg: errorText(e), retry: retry ? () => run(fn, { where, retry }) : undefined });
      return false;
    }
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
      />
    ) : null;

  const skipped = st.entries.filter((e) => e.skipped);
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
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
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
  const blockerRows = st.entries
    .filter((e) => e.blockers.trim() && !e.skipped)
    .map((e) => ({ userId: e.userId, name: nameOf(e.userId), text: e.blockers.trim() }));
  const blockersText = blockerRows.map((r) => `${r.name}: ${r.text}`).join("\n");
  const updateRows = st.entries
    .filter((e) => e.today.trim() && !e.skipped)
    .map((e) => ({ userId: e.userId, name: nameOf(e.userId), text: e.today.trim() }));
  const summaryText = [
    ...updateRows.map((r) => `${r.name}: ${r.text}`),
    ...(blockersText ? ["", "Blockers:", blockersText] : []),
  ].join("\n");
  const copy = async (which: "blockers" | "summary", text: string) => {
    // Undefined on an insecure origin, and rejectable on a denied
    // permission — which is exactly where a self-hoster on plain
    // HTTP lives. It used to reject unhandled and just look broken.
    try {
      await navigator.clipboard.writeText(text);
      setCopyFailed(false);
      setCopied(which);
      setTimeout(() => setCopied(null), 2000);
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
  // An edit opened on your own card does not follow you to the next seat.
  useEffect(() => {
    if (shownId !== me.id) setEditingOwn(false);
  }, [shownId, me.id]);
  // Gathering and live-turn bars are sticky: the page scrolls clear of them so a
  // focused field is never left under one.
  const barShown = (!isAsync && !speaking && !done) || (speaking && isFacilitator);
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
  const editingHere = canEditOwn && editingOwn && shown?.userId === me.id;
  const fields = shown && shown.userId === me.id && saveState !== "idle" ? draft : shown ?? draft;

  // The rail is the round, so it is housed in the round bar rather than left
  // loose between the chrome and the speaker card.
  const rail = <ol className="flex flex-wrap items-center gap-2">
      {st.entries.map((e, i) => {
        const p = people.get(e.userId);
        const isCurrent = e.userId === st.currentSpeakerId;
        const isShown = e.userId === shownId;
        return (
          <li
            key={e.userId}
            aria-current={isCurrent ? "true" : undefined}
            className={
              "flex items-center gap-1.5 rounded-full transition " +
              (isCurrent ? "bg-accent-soft shadow-lift" : e.skipped ? "" : "bg-surface shadow-rest")
            }
          >
            {/* The button carries only the name, so the sr-only asides
                below stay out of its accessible name. */}
            <button
              type="button"
              aria-pressed={isShown}
              onClick={() => setPickedId((id) => (id === e.userId ? null : e.userId))}
              className={
                "flex items-center gap-1.5 rounded-full py-1 pl-1 pr-3 transition " +
                (isShown ? "ring-2 ring-accent" : "")
              }
            >
              {/* The order was semantic only: an <ol> that drew no numbers, so
                  "am I next" meant counting wrapped chips. */}
              <span className="ml-1 font-mono text-[11px] tabular-nums text-ink-faint" aria-hidden="true">
                {e.position}
              </span>
              {/* The name sits in text beside it, so the chip is
                  decorative here — otherwise it doubles the button's name. */}
              {p && (
                <span aria-hidden="true">
                  <Avatar
                    name={p.name}
                    hue={p.avatarHue}
                    icon={p.avatarIcon}
                    size="sm"
                    dim={e.skipped}
                  />
                </span>
              )}
              {/* A group opacity wrapper would multiply through the name and
                  leave it at 2.38:1 on the felt. The dimming rides on the
                  avatar and a faint-but-legible ink instead. */}
              <span
                className={
                  "text-sm font-bold" +
                  (e.skipped ? " text-ink-faint" : "") +
                  (isShown ? " underline underline-offset-4" : "")
                }
              >
                {p?.name != null && safeDisplayName(p.name)}
                {p?.guest && <span className="font-normal text-ink-faint"> · guest</span>}
              </span>
              {/* A strike reads as removed; a skipped seat was passed over, and
                  a seat that has spoken is ticked, so the rail doubles as
                  progress. Both are words or shapes, never color alone. */}
              {e.skipped && (
                <span aria-hidden="true" className="text-[11px] font-semibold text-ink-faint">skipped</span>
              )}
              {!e.skipped && !isCurrent && (roundDone || i < orderIndex) && (
                <span data-testid="seat-done" aria-hidden="true" className="text-xs font-bold text-accent">
                  ✓
                </span>
              )}
            </button>
            {isCurrent && <span className="sr-only"> — speaking now</span>}
            {e.skipped && <span className="sr-only"> — turn skipped</span>}
            {!isCurrent && !e.skipped && (roundDone || i < orderIndex) && <span className="sr-only"> — has spoken</span>}
          </li>
        );
      })}
    </ol>;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-5 pl-[max(1.25rem,var(--safe-left))] pr-[max(1.25rem,var(--safe-right))] sm:p-7 sm:pl-[max(1.75rem,var(--safe-left))] sm:pr-[max(1.75rem,var(--safe-right))]">
      {/* Not a panel. The session's name lives in the shell header and the
          countdown lives in the round bar, so a bordered, padded surface here
          would be chrome around two tertiary links. */}
      <header className="-mb-2 flex flex-wrap items-center justify-end gap-3">
        <span data-testid="session-actions" className="flex flex-wrap items-center justify-end gap-2">
          <PluginChrome slot="export-menu" env={env} />
          {canPresent && (guest || narrow) && (
            <a ref={presentRef} href={presentHref} target="_blank" rel="noopener" className={buttonQuiet + " inline-flex items-center justify-center"}>Present</a>
          )}
          {!guest && (
            <span ref={sessionMenu} className="contents">
              <ActionMenu
                label={narrow ? "More session actions" : "Session actions"}
                trigger={narrow ? "More" : "Session actions"}
                triggerClassName={buttonQuiet}
              >
                {(close) => <>
                  <div role="group" aria-label="Session tools" className="flex flex-col">
                    {canPresent && !narrow && (
                      <a ref={presentRef} href={presentHref} target="_blank" rel="noopener" className={menuItem + " touch-hit"} onClick={close}>Present</a>
                    )}
                    <a href={`/api/sessions/${env.id}/export.csv`} download className={menuItem + " touch-hit"} onClick={close}>Export CSV</a>
                  </div>
                  {isFacilitator && !env.endedAt && <>
                    <button type="button" className={menuItem + " touch-hit"} onClick={() => { close(); setHandoffOpen(true); }}>Hand off</button>
                    <MenuDivider />
                    <button type="button" className={menuItem + " touch-hit text-stop hover:text-stop"} disabled={ending} onClick={() => { close(); setConfirmEnd(true); }}>End session</button>
                  </>}
                </>}
              </ActionMenu>
            </span>
          )}
        </span>
      </header>
      {isFacilitator && !env.endedAt && (
        <FacilitatorHandoff
          env={env}
          open={handoffOpen}
          onOpenChange={setHandoffOpen}
          onTransfer={(person) => run(() => api("POST", `/api/sessions/${env.id}/facilitator`, { userId: person.userId }), { where: "chrome" })}
        />
      )}
      {failRow("chrome")}
      <p aria-live="polite" aria-atomic="true" className={closeAcknowledged ? "text-sm font-semibold text-ink-soft" : "sr-only"}>
        {closeAcknowledged && "Session closed — members can still open the results"}
      </p>
      {ended && (
        <EndedBanner
          env={env}
          guest={guest}
          isFacilitator={isFacilitator}
          announce={justEnded}
          onReopen={() => run(() => api("POST", `/api/sessions/${env.id}/reopen`), { where: "chrome" })}
        >
          <Link
            to={`/session/${encodeURIComponent(env.id)}?view=summary`}
            className="inline-flex min-h-11 items-center font-bold text-accent underline underline-offset-4"
          >
            Open read-only summary
          </Link>
        </EndedBanner>
      )}


      {/* The stranded-facilitator card, identical to the poker room's: a
          standup with nobody driving is stuck at exactly the same place. */}
      <FacilitatorClaim
        env={env}
        isFacilitator={isFacilitator}
        guest={guest}
        onClaim={() =>
          run(() => api("POST", `/api/sessions/${env.id}/facilitator/claim`), { where: "chrome" })
        }
      />

      {/* The round bar: how far in we are, who follows, and how long is left —
          the three facts the room reads, at the scale it reads them from. */}
      {/* Outside both clocks: one is display:none at every width. */}
      {speaking && st.speakerStartedAt && (
        <p className="sr-only">{`Each turn is ${st.secondsPerPerson} seconds. A countdown is shown on screen.`}</p>
      )}
      {speaking && st.speakerStartedAt && (
        <div
          data-testid="timer-chip"
          className="sticky top-[env(safe-area-inset-top,0px)] z-10 flex items-center justify-between gap-3 rounded-panel border border-line bg-surface px-4 py-2 shadow-rest sm:hidden"
        >
          <span className="min-w-0 truncate text-sm font-semibold wrap-anywhere">
            {safeDisplayName(people.get(st.currentSpeakerId ?? "")?.name ?? "Someone")}
            {people.get(st.currentSpeakerId ?? "")?.guest && <span className="font-normal text-ink-faint"> · guest</span>}
          </span>
          <Timer
            {...timerWrapUp}
            compact
            label={false}
            startedAt={st.speakerStartedAt}
            seconds={st.secondsPerPerson}
            serverTime={env.serverTime}
            live={status === "live"}
          />
        </div>
      )}
      {(speaking || roundDone) && (
        <section
          data-testid="round-bar"
          data-cue={cue}
          className="flex flex-col gap-4 rounded-panel border border-line px-5 py-4 shadow-rest has-[[data-overtime]]:[--overtime-tint:12%]"
          style={{
            background: `color-mix(in oklab, var(--color-stop) var(--overtime-tint, 0%), var(${cueVar(cue)}))`,
            transition: "background-color var(--dur-flip) var(--ease-settle)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p
              data-testid="round-progress"
              aria-hidden="true"
              className="font-mono text-[length:var(--text-num-table)] font-semibold tabular-nums text-ink-soft"
            >
              {position}
              <span className="text-ink-faint"> / {speakers.length}</span>
              <span className="ml-2 align-middle text-[11px] uppercase tracking-[0.08em] text-ink-faint">
                {done ? "done" : "speaking"}
              </span>
            </p>
            <p
              data-testid="next-speaker"
              className={`mt-1 text-[13px] font-semibold ${roundDone ? "text-accent motion-safe:animate-[pulse_600ms_ease-out_1]" : "text-ink-faint"}`}
            >
              {roundDone && <span aria-hidden="true">✓ </span>}
              {nextLabel}
            </p>
            {/* The Timer said this to a screen reader and to nobody else. The
                length is chosen when the session is created, so stating it is
                how the room learns what it is. */}
            {speaking && (
              <p data-testid="turn-length" className="mt-0.5 font-mono text-[11px] tracking-[0.04em] text-ink-faint">
                {st.secondsPerPerson}s each
              </p>
            )}
          </div>
          {speaking && st.speakerStartedAt && (
            <div className="hidden sm:block">
              <Timer
                {...timerWrapUp}
                label={false}
                startedAt={st.speakerStartedAt}
                seconds={st.secondsPerPerson}
                serverTime={env.serverTime}
                live={status === "live"}
              />
            </div>
          )}
          </div>
          {/* The rail is for browsing — "let me open Dana's update" — which is
              mostly a gathering and wrap-up activity. During a live turn the
              three facts above are what the room is reading, so the rail is
              put below a hairline and under a quiet label: still there, still
              reachable, no longer competing with the countdown. */}
          {speaking ? (
            <div className="mt-4 border-t border-line pt-3">
              <p className="mb-2 font-mono text-[11px] uppercase tracking-[0.08em] text-ink-faint">
                The round
              </p>
              {rail}
            </div>
          ) : (
            rail
          )}
        </section>
      )}


      {/* Async: no speaking order at all, so the answer form and the digest
          replace the round. The server refuses start/next/skip here. A
          spectator watches the digest and does not get the form. */}
      {isAsync && !env.endedAt && !spectating && (
        <section className="flex flex-col gap-4 rounded-panel border border-line bg-surface px-5 py-5 shadow-rest">
          <div>
            <h2 className="text-[19px] font-bold tracking-tight text-ink">Answer when you can</h2>
            <p className="text-ink-soft">
              Your notes save automatically and stay editable until the standup ends.
            </p>
            {st.closesAt && <Cutoff key={st.closesAt} at={st.closesAt} serverTime={env.serverTime} />}
          </div>
          <Commitments
            commitments={st.commitments ?? []}
            meId={me.id}
            onAdd={(text) => run(() => action(env.id, "add", { text }), { where: "gathering" })}
            onAnswer={(id, done) => recordCommitment(id, "answer", done)}
            onRemove={(id) => run(() => action(env.id, "remove", { id }), { where: "gathering" })}
            onDrop={(id) => recordCommitment(id, "drop")}
            onUndo={(id, closedAt) => run(() => action(env.id, "undoCommitment", { id, closedAt }), { where: "gathering", retry: false })}
            onNote={noteCommitment}
          />
          <EntryForm yesterdaySuggestion={yesterdaySuggestion} draft={draft} update={update} saveState={saveState} failed={failed} onRetry={retry} />
          {!guest && askable.length > 0 && (
            <fieldset className="flex flex-col gap-2">
              <legend className={labelText}>Who do you need?</legend>
              <p className="text-sm text-ink-faint">
                Only the people you pick see that you asked, at the top of their digest.
              </p>
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {askable.map((m) => (
                  <li key={m.userId}>
                    <label className="touch-hit inline-flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={asked.has(m.userId)}
                        disabled={mentions.isPending}
                        onChange={(e) =>
                          void run(
                            () => action(env.id, "mention", { to: m.userId, needed: e.target.checked }),
                            { where: "gathering" },
                          ).then(() => mentions.refetch())
                        }
                      />
                      {safeDisplayName(m.name)}
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          {/* A link guest has no account to be away from. */}
          {!guest && <AwayDays />}
          {failRow("gathering")}
        </section>
      )}
      {isAsync && (
        <AsyncDigest
          entries={st.entries}
          participants={env.participants}
          ended={Boolean(env.endedAt)}
          changes={st.changes ?? []}
          needsYou={mentions.data?.needsYou ?? []}
          away={st.away ?? []}
          expected={st.expected}
        />
      )}

      {!isAsync && !speaking && !done && (
        <section className="grid gap-4 rounded-panel border border-line bg-surface px-5 py-5 shadow-rest lg:grid-cols-[minmax(0,1fr)_16rem] lg:gap-x-8">
          <div className="flex min-w-0 flex-col gap-4">
          {/* The section's own head. Without it the only heading in the
              gathering phase was the carry-over list's h3, which both skipped a
              level under the shell's h1 and let the subordinate block outrank
              the update the person actually came here to write. */}
          <div>
            <h2 className="text-[19px] font-bold tracking-tight text-ink">
              Before your turn
            </h2>
            <p className="text-ink-soft">
              Jot down your update while everyone gathers. Your notes save automatically.
            </p>
          </div>
          {/* Beside the narrative, not inside it: the three fields keep their
              one draft, one autosave and one render loop. */}
          <Commitments
            commitments={st.commitments ?? []}
            meId={me.id}
            onAdd={(text) => run(() => action(env.id, "add", { text }), { where: "gathering" })}
            onAnswer={(id, done) => recordCommitment(id, "answer", done)}
            onRemove={(id) => run(() => action(env.id, "remove", { id }), { where: "gathering" })}
            onDrop={(id) => recordCommitment(id, "drop")}
            onUndo={(id, closedAt) => run(() => action(env.id, "undoCommitment", { id, closedAt }), { where: "gathering", retry: false })}
            onNote={noteCommitment}
          />
          <EntryForm yesterdaySuggestion={yesterdaySuggestion} draft={draft} update={update} saveState={saveState} failed={failed} onRetry={retry} />
          {failRow("gathering")}
          </div>
          <aside data-testid="ready-aside" className="flex flex-col gap-3 lg:border-l lg:border-line lg:pl-6">
          <h3 className={labelText}>Who is ready</h3>
          {readyCount > 0 && (
            <ul data-testid="ready-list" className="flex flex-col gap-1.5 text-sm">
              {speakers.filter((p) => readyIds.has(p.userId)).map((p) => (
                <li key={p.userId} className="flex items-center gap-1.5">
                  <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="sm" />
                  <span className="font-bold wrap-anywhere">{safeDisplayName(p.name)}</span>
                  <span aria-hidden="true" className="text-accent">✓</span>
                </li>
              ))}
            </ul>
          )}
          {/* Who the room is waiting on, in words — a dot or a tint alone would
              leave the only copy of this fact in color. The block keeps its
              height as names come and go, so the buttons below do not jump. */}
          <div data-testid="ready-roster" className="min-h-14 text-sm">
            {speakers.length === 0 ? (
              <p className="text-ink-faint">
                {env.participants.some((p) => !p.spectator && env.presence.includes(p.userId))
                  ? "Nobody has written an update yet"
                  : "Waiting for people to join"}
              </p>
            ) : waitingOn.length === 0 ? (
              <p className="font-bold text-accent">Everyone is ready.</p>
            ) : (
              <>
                <p className="text-ink-faint">Still writing</p>
                <ul className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  {waitingOn.map((p) => (
                    <li key={p.userId} className="flex items-center gap-1.5">
                      <Avatar
                        name={p.name}
                        hue={p.avatarHue}
                        icon={p.avatarIcon}
                        size="sm"
                      />
                      <span className="font-bold">
                        {safeDisplayName(p.name)}
                        {p.guest && <span className="font-normal text-ink-faint"> · guest</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
          </aside>
          {/* Pulled out to the panel's own edges, so it needs the panel's
              bottom radius too: a square-cornered fill sitting on top of a
              rounded-panel parent paints the corners back in. Not solved with
              overflow-hidden on the section — this bar is sticky, and a
              clipping ancestor kills that. */}
          <div
            data-testid="gathering-actions"
            data-sticky-bar
            className="sticky bottom-0 -mx-5 -mb-5 mt-2 flex flex-row flex-wrap items-center gap-2 rounded-b-panel border-t border-line bg-surface px-5 py-4 pb-[calc(1rem+var(--safe-bottom))] before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6 before:bg-linear-to-t before:from-surface before:to-transparent lg:col-span-2"
          >
          {/* One primary at a time: the member's own signal leads until it is
              given, then Start takes over for the facilitator. */}
          {iAmReady ? (
            <>
              <span data-testid="ready-state" className="text-sm font-bold text-accent">
                <span aria-hidden="true">✓ </span>Ready
              </span>
              <button
                className={buttonQuiet}
                ref={readyBtn}
                aria-label="Mark not ready"
                onClick={() => {
                  noteCommitment("You are no longer ready.");
                  void run(() => action(env.id, "ready", { ready: false }), { where: "gathering" });
                }}
              >
                Undo
              </button>
            </>
          ) : (
            <button
              className={isFacilitator && readyCount > 0 ? buttonQuiet : buttonPrimary}
              ref={readyBtn}
              onClick={() => {
                noteCommitment("You are ready.");
                void run(() => action(env.id, "ready", { ready: true }), { where: "gathering" });
              }}
            >
              I'm ready
            </button>
          )}
          {isFacilitator && (
            <button
              className={readyCount > 0 ? buttonPrimary : buttonQuiet}
              onClick={() => run(() => action(env.id, "start"), { where: "gathering" })}
            >
              {`Start the round · ${readyCount} of ${speakers.length} ready`}
            </button>
          )}
          </div>
        </section>
      )}

      {(speaking || roundDone) && shown && (
        <section data-testid="speaker-card" className="flex flex-col gap-4 rounded-panel bg-surface p-6 shadow-rest">
          {speaking && current && pickedId && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3 text-sm">
              <p className="text-ink-soft">Viewing {nameOf(shown.userId)}’s update · {nameOf(current.userId)} is speaking.</p>
              <button type="button" className={buttonQuiet} onClick={() => setPickedId(null)}>Follow live speaker</button>
            </div>
          )}
          {/* Keyed and animated inside the panel: the surface and the
              facilitator bar keep their identity (and focus) across turns. */}
          <div key={shown.userId} data-testid="speaker-body" className="speaker-in flex flex-col gap-4">
          <div data-testid="speaker-head" className="flex items-center gap-3">
            {people.get(shown.userId) && (
              <Avatar
                name={people.get(shown.userId)!.name}
                hue={people.get(shown.userId)!.avatarHue}
                icon={people.get(shown.userId)!.avatarIcon}
                size="lg"
              />
            )}
            <h2 data-phase-heading tabIndex={-1} className="font-display text-2xl font-semibold outline-none">
              {people.get(shown.userId) &&
                safeDisplayName(people.get(shown.userId)!.name)}
              {people.get(shown.userId)?.guest && (
                <span className="ml-2 align-middle text-sm font-normal text-ink-faint">guest</span>
              )}
            </h2>
            {/* In the header, a card's width from Next and Skip: beside them the
                same pill sat one stray click from skipping somebody. */}
            {canEditOwn && speakers.some((p) => p.userId === me.id) && (
              <button
                className={buttonQuiet + " ml-auto shrink-0 whitespace-nowrap"}
                aria-expanded={editingHere}
                onClick={() => {
                  if (editingHere) setEditingOwn(false);
                  else {
                    setPickedId(me.id);
                    setEditingOwn(true);
                  }
                }}
              >
                {editingHere ? "Done editing" : "Edit my update"}
              </button>
            )}
          </div>
          {editingHere ? (
            <EntryForm yesterdaySuggestion={yesterdaySuggestion} draft={draft} update={update} saveState={saveState} failed={failed} onRetry={retry} />
          ) : (
            <div data-testid="entry-body" className="flex flex-col gap-3">
              {/* An em dash per field said "nothing here" for a seat that was
                  never asked. The rail knew the difference; the card did not.
                  It sits above the fields rather than replacing them — a
                  skipped person's written update is still worth reading, which
                  is the whole point of being able to open their seat. */}
              {shown.skipped && (
                <p className="rounded-chip bg-felt-deep px-3 py-2 text-sm font-semibold text-ink-soft">
                  Turn skipped.
                </p>
              )}
              {(
                <dl className="flex flex-col gap-3">
                  {/* Blockers are the point of the ceremony, so they carry a
                      rule and the stop hue's label, and an empty one is left out
                      rather than saying nothing at length. */}
                  {(["yesterday", "today", "blockers"] as const)
                    .filter((f) => f !== "blockers" || fields.blockers)
                    .map((f) => (
                      <div key={f} className={f === "blockers" ? "border-l-2 border-stop pl-3" : undefined}>
                        <dt className={`text-xs font-bold uppercase tracking-wide ${f === "blockers" ? "text-stop" : "text-ink-faint"}`}>{f}</dt>
                        <dd className="whitespace-pre-wrap wrap-anywhere">
                          {fields[f] || <span className="text-ink-faint">Nothing written</span>}
                        </dd>
                      </div>
                    ))}
                </dl>
              )}
            </div>
          )}
          </div>
          {speaking && current && isFacilitator && (
            // Pinned, because the card above it is as tall as whatever the
            // speaker typed — so this moved between speakers, six times a
            // meeting, with a room watching.
            <div
              data-testid="facilitator-bar"
              data-sticky-bar
              className="sticky bottom-0 -mx-6 -mb-6 flex items-center justify-between gap-8 rounded-b-panel border-t border-line bg-surface px-6 py-4 pb-[calc(1rem+var(--safe-bottom))] before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6 before:bg-linear-to-t before:from-surface before:to-transparent"
            >
              <button className={buttonPrimary} aria-label={pickedId ? `Finish ${nameOf(current.userId)}’s turn` : undefined} aria-disabled={locked || undefined} onClick={() => turnAction("next")}>
                {pickedId ? `Finish ${nameOf(current.userId)}’s turn` : nextUp ? "Next" : "Finish round"}
              </button>
              <button className={buttonQuiet} aria-disabled={locked || undefined} onClick={() => turnAction("skip")}>
                {pickedId ? `Skip ${nameOf(current.userId)}’s turn` : "Skip turn"}
              </button>
            </div>
          )}
          {failRow("round")}
        </section>
      )}

      {/* An async room's digest is already its summary. */}
      {done && !isAsync && (
        <section className="flex flex-col gap-3 rounded-panel bg-surface p-6 shadow-rest">
          <h2 data-phase-heading tabIndex={-1} className="font-display text-2xl font-semibold outline-none">
            {roundDone ? "Blockers roundup" : env.phase === "speaking" ? "Round ended early" : "Updates on file"}
          </h2>
          {blockersText ? (
            <>
              {/* The roundup is people talking about their work, so it is set in the
          body voice and structured as the list it is. blockersText survives as
          the clipboard payload only — the copy buffer wants plain text, the
          screen does not, and a name is never monospace. */}
      <ul className="flex flex-col gap-2.5 rounded-chip bg-felt-deep p-4">
        {blockerRows.map((r) => (
          <li key={r.userId} className="text-sm wrap-anywhere">
            <span className="font-bold text-ink">{r.name}</span>
            <span className="text-ink-soft"> — {r.text}</span>
          </li>
        ))}
      </ul>
            </>
          ) : (
            <EmptyTable
              art={<DaybreakArt />}
              heading={env.phase === "speaking" ? "No blockers heard" : "No blockers today"}
              body={env.phase === "speaking" ? "No blockers were heard before the round ended." : "Nothing is in anyone's way. Good round."}
            />
          )}
          {skipped.length > 0 && (
            // The panel is the round's outcome and this is one of them. It sat
            // outside on bare felt, which made it read as a stray line rather
            // than part of the summary.
            <p
              data-testid="skipped-recap"
              className="border-t border-line pt-3 text-sm text-ink-soft"
            >
              <span className="font-bold">Skipped:</span> {skipped.map((e) => (
                e.today.trim() || e.blockers.trim() ? `${nameOf(e.userId)} (update on file)` : nameOf(e.userId)
              )).join(", ")}
            </p>
          )}
          {updateRows.length > 0 && (
            <>
              <h3 id="standup-updates" className={labelText}>Updates</h3>
              <ul aria-labelledby="standup-updates" className="flex flex-col gap-2.5">
                {updateRows.map((r) => (
                  <li key={r.userId} className="text-sm wrap-anywhere">
                    <span className="font-bold text-ink">{r.name}</span>
                    <span className="text-ink-soft"> — {r.text}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {/* The round is over: the facilitator's closing action leads, and
              copying is the quiet thing done on the way out. */}
          {(blockersText || updateRows.length > 0 || closing) && (
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
              {closing && (
                <button className={buttonPrimary} disabled={ending} onClick={() => setConfirmEnd(true)}>
                  End standup
                </button>
              )}
              {(blockersText || updateRows.length > 0) && (
              <button className={closing ? buttonQuiet : buttonPrimary} onClick={() => void copy("summary", summaryText)}>
                {copied === "summary" ? "Copied!" : "Copy summary"}
              </button>
              )}
              {blockersText && (
                <button className={buttonQuiet} onClick={() => void copy("blockers", blockersText)}>
                  {copied === "blockers" ? "Copied!" : "Copy blockers"}
                </button>
              )}
            </div>
          )}
          {copyFailed && (
            <p role="alert" className="text-sm font-bold text-stop">
              Could not copy — select the text above and copy it yourself.
            </p>
          )}
        </section>
      )}


      {done && (givenKudos.length > 0 || canGiveKudos) && (
        <section className="flex flex-col gap-3 rounded-panel bg-surface p-6 shadow-rest">
          {/* Focusable for the one moment it is handed focus: when the note
              an answer was being written on turns out to be withdrawn. */}
          <h2 ref={kudosHeading} tabIndex={-1} className="font-display text-2xl font-semibold">
            Kudos
          </h2>
          {/* No count, per person or in the heading: a number beside a name is
              a leaderboard however quietly it is drawn. */}
          {canGiveKudos && (
            <p className="text-sm text-ink-soft text-pretty">
              The round is done and you have just heard what everybody did. Thank somebody by name.
            </p>
          )}
          {canGiveKudos && (
            <form className="flex flex-wrap items-end gap-2" onSubmit={giveKudo}>
              <label className="flex flex-col gap-1">
                <span className={labelText}>Thank</span>
                {/* A native select: keyboard-operable, announced and
                    mobile-native for free. */}
                <select
                  className={inputClass}
                  value={kudoTo}
                  onChange={(e) => setKudoTo(e.target.value)}
                >
                  <option value="">Choose somebody</option>
                  {kudoCandidates.map((p) => (
                    <option key={p.userId} value={p.userId}>
                      {safeDisplayName(p.name)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex min-w-48 flex-1 flex-col gap-1">
                <span className={labelText}>For what</span>
                <KudoMessageField
                  value={kudoText}
                  onChange={setKudoText}
                  countId="standup-kudos-left"
                  overLimit={kudoLeft < 0}
                />
              </label>
              <button
                type="submit"
                className={buttonPrimary}
                disabled={!kudoTo || !kudoText.trim() || kudoLeft < 0 || kudoBusy}
              >
                Give kudos
              </button>
              <span
                id="standup-kudos-left"
                className={`w-full text-xs ${kudoLeft < 0 ? "text-stop" : "text-ink-faint"}`}
              >
                <span className="font-mono tabular-nums">{kudoLeft}</span> characters left
              </span>
              <p aria-live="polite" aria-atomic="true" className="w-full text-sm text-ink-soft empty:sr-only">
                {kudoStatus}
              </p>
            </form>
          )}
          {/* Absent, not empty-stated: a round where nobody thanked anybody has
              nothing to say about it. */}
          {givenKudos.length > 0 && (
            <ul ref={kudoList} data-testid="standup-kudos" className="flex flex-col gap-2.5 rounded-chip bg-felt-deep p-4">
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
                    className={`flex py-2 text-sm -mx-2 border-l-2 border-pip px-2 ${arrived[k.id] === "note" ? "*:animate-[note-set-down_790ms_linear_both]" : ""}`}
                  >
                    <KudoNote
                      unsigned
                      from={nameOf(k.fromUserId)}
                      text={k.text}
                      words="text-sm"
                      foot={answer}
                      head={
                        <span className="min-w-0 flex-1 break-words text-ink-soft">
                          <span className="font-bold text-ink">{nameOf(k.fromUserId)}</span> thanked{" "}
                          <span className="font-bold text-ink">you</span>
                        </span>
                      }
                    />
                  </li>
                ) : (
                  <li
                    key={k.id}
                    data-kudo={k.id}
                    className={`text-sm ${arrived[k.id] ? "animate-[set-down_var(--dur-lift)_var(--ease-settle)]" : ""}`}
                  >
                    <span className="text-ink-soft">
                      <span className="font-bold text-ink">{fromMe ? "You" : nameOf(k.fromUserId)}</span> thanked{" "}
                      <span className="font-bold text-ink">{nameOf(k.toUserId)}</span>
                    </span>
                    <span className="mt-0.5 block break-words whitespace-pre-line text-ink">{k.text}</span>
                    {answer}
                  </li>
                );
              })}
            </ul>
          )}
          {failRow("kudos")}
        </section>
      )}

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>



      {confirmEnd && (
        <Modal title="End this standup?" onClose={() => setConfirmEnd(false)}>
          <p className="mt-2 text-sm leading-relaxed text-ink-soft">
            This ends the round for everyone in the room right now. The updates stay in the
            space and anyone can still open the results afterwards.
          </p>
          <div className="mt-5 flex justify-end gap-2.5">
            <button className={buttonQuiet} data-autofocus onClick={() => setConfirmEnd(false)}>
              Keep going
            </button>
            <button
              className={buttonDanger}
              disabled={ending}
              onClick={() => {
                setConfirmEnd(false);
                void run(endStandup, { where: "chrome", retry: false });
              }}
            >
              End standup
            </button>
          </div>
        </Modal>
      )}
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
    <p className="mt-1 text-sm text-ink-faint">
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
  yesterdaySuggestion,
  draft,
  update,
  saveState,
  failed,
  onRetry,
}: {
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
      <h3 className="text-[15px] font-bold text-ink">Your update</h3>
      {(["yesterday", "today", "blockers"] as const).map((f) => (
        <div key={f} className="flex flex-col gap-2">
          <label className="flex flex-col gap-1">
            <span className={labelText}>{f}</span>
            <textarea
              ref={f === "yesterday" ? yesterday : undefined}
              className={inputClass + " min-h-16 resize-y"}
              value={draft[f]}
              maxLength={2000}
              onChange={(e) => update(f, e.target.value)}
              placeholder={PROMPTS[f]}
            />
          </label>
          {f === "yesterday" && yesterdaySuggestion?.trim() && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 text-sm text-ink-soft wrap-anywhere">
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
                Use as yesterday
              </button>
            </div>
          )}
        </div>
      ))}
      <span className="min-h-5 text-sm text-ink-soft">
        <span aria-live="polite" aria-atomic="true" data-testid="save-state">
          {!failed && saveState === "saving" && "Saving…"}
          {!failed && saveState === "saved" && <><span aria-hidden="true">✓ </span>Saved</>}
        </span>
        {/* An alert, because a failed autosave is the one state here a
            screen-reader user must not miss: the answer is not on the server.
            It stays mounted, words unchanged, through every retry until a
            save lands, so it is announced on the way into failure only. */}
        {failed && (
          <span role="alert" className="font-bold text-stop">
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
        <span className="absolute top-0 left-1/2 h-20 w-20 -translate-x-1/2 rounded-full border-2 border-pip bg-pip/25" />
      </span>
      <span className="absolute inset-x-0 bottom-10 h-px bg-line" />
      <span className="absolute inset-x-6 bottom-6 h-px bg-line opacity-70" />
      <span className="absolute inset-x-12 bottom-3 h-px bg-line opacity-50" />
    </div>
  );
}
