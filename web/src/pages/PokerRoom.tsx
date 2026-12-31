import { useJiraWrite } from "../components/JiraWrite";
import { PokerPeople, RemoveParticipant } from "./PokerPeople";
import { TouchHint } from "../components/Throws";
import { Fragment, useCallback, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { action, api, downloadRoomCSV, ApiError, errorText, type Envelope, type Person, type Story } from "../lib/api";
import { useRoundEpoch } from "../lib/roundEpoch";
import type { RoomProps } from "../lib/kinds";
import { voteTally, isPlanningStory } from "../lib/derive";
import { useMediaQuery, useToast } from "../lib/ui";
import { focusNeutral, swallowHeldActivation } from "../lib/neutralFocus";
import {
  FacilitatorClaim,
  useFacilitatorAnnouncement,
} from "../components/FacilitatorControls";
import { Hand, HandStrip } from "../components/Hand";
import { ErrorRow, Modal, buttonGo, buttonLead, buttonPrimary, buttonQuiet, inputClass, type Fail } from "../components/Modal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ResultsPanel, heroOf } from "../components/ResultsPanel";
import { PluginPanels } from "../components/PluginPanels";
import { PluginChrome } from "../components/PluginChrome";
import { getBearer } from "../lib/api";
import { SplitStrip, StoryTree } from "../components/StoryTree";
import { DependencyChips } from "../components/StoryDependencies";
import { EmptyTable } from "../components/EmptyTable";
import { Felt } from "../components/Felt";
import { MenuSwitch, RoomToolbar } from "../components/RoomToolbar";
import { useCardThrow } from "../lib/cardThrow";
import { StoryQueue } from "../components/StoryQueue";
import { TtIcon } from "../components/TtIcon";
import { PokerSummary } from "../components/PokerSummary";
import { HAND_LEAVE_MS, Table, faceOf } from "../components/Table";
import { useJustEnded } from "../components/EndedBanner";
import { FRAME_MS, leaveDelays } from "../lib/motion";

const LEAVE_MS = 420;
const LEAVE_STAGGER_MS = 50;
const LEAVE_REDUCED_MS = 160;
/** The summary starts rising this long before the last piece has fallen. */
const ENTER_LEAD_MS = 200;
const LEAVE_SETTLE_MS = 34;

/**
 * When the summary comes in (`overlap`) and when the live stage is gone
 * (`done`), for a stage of `pieces` children: the last piece starts after
 * every stagger before it. Reduced motion is one crossfade.
 */
export function leaveTimes(pieces: number, reduced: boolean): { overlap: number; done: number } {
  if (reduced) return { overlap: 0, done: LEAVE_REDUCED_MS + LEAVE_SETTLE_MS };
  // Two frames past the last landing: animations start on the next frame, and nothing may unmount before it reaches 0.
  const done = LEAVE_MS + Math.max(0, pieces - 1) * LEAVE_STAGGER_MS + LEAVE_SETTLE_MS;
  return { overlap: Math.max(0, done - ENTER_LEAD_MS), done };
}
/** Free fall from rest under GRAVITY, no tip: nothing applies a torque. It fades only over its last third. */
function dropFrames(): Keyframe[] {
  const n = Math.round(LEAVE_MS / FRAME_MS);
  return Array.from({ length: n + 1 }, (_, k) => {
    const t = (k / n) * (LEAVE_MS / 1000);
    const y = 0.5 * GRAVITY * t * t;
    return { transform: `translateY(${y.toFixed(1)}px)`, opacity: Math.min(1, 3 * (1 - k / n)) };
  });
}

import { spacePath } from "../lib/paths";
import { listNames, safeDisplayName } from "../lib/displayName";
import { ActionMenu, MenuDivider, menuItem } from "../components/ActionMenu";
import {
  TRAY_CLEARANCE_PX,
  TRAY_SETTLE_MS,
  bringRoundIntoView,
  scrollRoundBy,
  trayFreeArea,
  useClearOfTray,
  useFanReflow,
  useMotionHold,
} from "../lib/fanMotion";
import { GRAVITY, motionReduced, revealSettledAt } from "../lib/motion";
import {
  blockerLinks,
  canBeSplit,
  canRefreshTotal,
  hasCurrentEstimate,
  isParentEstimateDue,
  isParentEstimateEligible,
  nextStoryToEstimate,
  parentDeclineRequest,
  parentTotalRequest,
  plainErrorText,
  provenanceText,
  storyName,
  storyTotal,
  draftStoriesText,
  estimateRequest,
  focusedParentId,
  hasParkedDrafts,
  indexStoryRelationships,
  parkedDraftsOf,
  nextDeal,
  splitFanOf,
  queueParts,
  undoneSentence,
  queueDealIds,
} from "../lib/splitFan";
import { useRefreshedEnvelope } from "../lib/useRefreshedEnvelope";

const CELEBRATION_ALLOWANCE_MS = 2400;
const FOCUS_HANDOFF_MS = 2000;
const FINISH_TYPING = "Add or clear what you typed first";
const FINISH_RENAMING = "Save or cancel the rename first";

/**
 * The one control that leads the poker view (#1151, #1225), in priority order:
 * an open split panel, the parent-estimate question, the round verdict, then a
 * Deal. Nothing else wears the piece edge; each candidate takes its `lead`.
 */
function pokerLead(view: { facilitator: boolean; ended: boolean; queuePane: boolean; splitPanel: boolean; question: boolean; verdict: boolean }) {
  if (!view.facilitator) return null;
  if (view.ended) return "summary";
  if (view.queuePane) return "deal";
  if (view.splitPanel) return "split";
  if (view.question) return "question";
  return view.verdict ? "verdict" : "deal";
}

function readSessionFlag(storageKey: string): boolean {
  try {
    return window.sessionStorage.getItem(storageKey) === "1";
  } catch {
    return false;
  }
}

/**
 * `demo` runs the room with no server or pages behind it, for a facilitator
 * whose story is already dealt: it hides every control that would need them.
 * Pass an `env` with an empty `orgSlug`, which is what keeps Jira out.
 */
export function PokerRoom({ env: liveEnv, me, status = "live", guest = false, kickReason = "", kicked = null, demo = false }: RoomProps & { demo?: boolean }) {
  const toast = useToast();
  const lastSaid = useRef("");
  const isQuestionOpen = useRef(false);
  const [questionAnnouncement, setQuestionAnnouncement] = useState("");
  // Bumped per save so an identical message is announced again.
  const [announceKey, setAnnounceKey] = useState(0);
  const say = useCallback(
    (message: string) => {
      lastSaid.current = message;
      if (isQuestionOpen.current && message) setQuestionAnnouncement(message);
      else toast(message);
    },
    [toast],
  );
  const [isTreeAccessRevoked, setTreeAccessRevoked] = useState(false);
  const revokeReading = useCallback(() => setTreeAccessRevoked(true), []);
  const [isComposingStory, setComposingStory] = useState(false);
  const [draftingParentId, setDraftingParentId] = useState<string | null>(null);
  const [peekedParentId, setPeekedParentId] = useState<string | null>(null);
  const [hasRetainedDraft, setRetainedDraft] = useState(false);
  const [isRenameHeld, setRenameHeld] = useState(false);
  const isAnswerInFlight = useRef(false);
  const [isAnswerPending, setAnswerPending] = useState(false);
  const lastFocused = useRef<Element | null>(null);
  const leaveChoice = useRef<HTMLButtonElement>(null);
  const questionSection = useRef<HTMLElement>(null);
  const tableHeading = useRef<HTMLHeadingElement>(null);
  const wasLive = useRef(status === "live");
  const [undoneParentId, setUndoneParentId] = useState<string | null>(null);
  const [continuingParentId, setContinuingParentId] = useState<string | null>(null);
  const [reopenedQuestionParentId, setReopenedQuestionParentId] = useState<string | null>(null);
  const [lastTableStoryId, setLastTableStoryId] = useState<string | null>(liveEnv.state.currentStoryId ?? null);
  const [undoSlot, setUndoSlot] = useState<HTMLElement | null>(null);
  const liveRelationships = indexStoryRelationships(liveEnv.state.stories);
  const room = useRefreshedEnvelope(
    liveEnv,
    status,
    draftingParentId !== null || liveRelationships.parents.length > 0,
    revokeReading,
  );
  const env = room.env;
  const st = env.state;
  const planningStories = st.stories.filter(isPlanningStory);
  const relationships = st.stories === liveEnv.state.stories ? liveRelationships : indexStoryRelationships(st.stories);
  const queue = queueParts(planningStories, relationships);
  const isFacilitator = !guest && env.facilitatorId === me.id;
  const current: Story | undefined = st.stories.find((s) => s.id === st.currentStoryId);
  const currentParent = st.stories.find(s => s.id === current?.parentId);
  const self = env.participants.find((p) => p.userId === me.id);
  const facilitatorParticipant = env.participants.find((p) => p.userId === env.facilitatorId);
  const facilitatorName = facilitatorParticipant ? safeDisplayName(facilitatorParticipant.name) : "the facilitator";
  const justEnded = useJustEnded(env.endedAt);
  // Watched the room end: the live table plays its exit first, still drawn
  // as live (and inert), then the summary enters. Opened ended, no exit.
  // `overlap`: the last pieces are still falling while the summary rises in over them.
  const [exit, setExit] = useState<"none" | "exiting" | "overlap" | "done">("none");
  // The summary comes in on the first exit frame, over the falling table, so it leads from that frame on (#1325).
  if (env.endedAt !== null && justEnded && exit === "none") setExit("overlap");
  else if (env.endedAt === null && exit !== "none") setExit("none");
  const exiting = exit === "exiting" || exit === "overlap";
  const overlap = exit === "overlap";
  const ended = env.endedAt !== null && !exiting;

  const [selected, setSelected] = useState<string | null>(null);
  // Tagged with where it happened: an error belongs beside the control that
  // raised it, not in one shared line in the middle of the page.
  const [fail, setFail] = useState<(Fail & { where: "room" | "queue" | "deal" | "review"; what?: string }) | null>(null);
  useEffect(() => {
    if (status === "live" && !wasLive.current) setFail(null);
    wasLive.current = status === "live";
  }, [status]);
  const reconnectingId = useId();
  const tableAddReasonId = useId();
  const [confirmReset, setConfirmReset] = useState<{storyId: string; expectedRoundVersion?: number; expectedVoteCount: number; revealed: boolean} | null>(null);
  function reviewReset() {
    if (current && status === "live") setConfirmReset({storyId: current.id, expectedRoundVersion: st.roundVersion, expectedVoteCount: current.votedUserIds.length, revealed: env.revealed});
  }
  if (confirmReset && (!isFacilitator || confirmReset.storyId !== current?.id ||
    confirmReset.expectedRoundVersion !== st.roundVersion || confirmReset.revealed !== env.revealed ||
    confirmReset.expectedVoteCount !== current.votedUserIds.length)) setConfirmReset(null);
  const [dealReview, setDealReview] = useState<{story: Story; round: number | undefined; currentId: string | null} | null>(null);
  const [estimateEditor, setEstimateEditor] = useState<Story | null>(null);
  const [estimateCard, setEstimateCard] = useState("");
  // The inline deck after a reveal, keyed to its round so a new round closes it.
  const [override, setOverride] = useState<{round: number | undefined; value: string} | null>(null);
  const overrideToggle = useRef<HTMLButtonElement>(null);
  const overrideId = useId();
  const [scopeEditor, setScopeEditor] = useState<{story: Story; round: number | undefined} | null>(null);
  const [scopeTitle, setScopeTitle] = useState("");
  const [scopeNotes, setScopeNotes] = useState("");
  const [confirmEnd, setConfirmEnd] = useState(false);
  // One close point for the room's dialogs: once the room ends, none can act, so none stays to hold the view's only
  // edge from the summary (#1325). A dropped connection closes the confirms too; the editors keep what was typed.
  const roomEnded = exiting || env.endedAt !== null;
  if ((roomEnded || status !== "live") && (confirmEnd || confirmReset || dealReview)) {
    setConfirmEnd(false);
    setConfirmReset(null);
    setDealReview(null);
  }
  if ((roomEnded || !isFacilitator) && (estimateEditor || scopeEditor || isComposingStory)) {
    setEstimateEditor(null);
    setScopeEditor(null);
    setComposingStory(false);
  }
  const [treeLeads, setTreeLeads] = useState(false);
  const [peopleView, setPeopleView] = useState<"people" | "handoff" | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const canManagePeople = isFacilitator && !roomEnded && !demo && !getBearer() && status === "live";
  const confirmRemove = removeId && env.participants.find((person) => person.userId === removeId);
  if (!canManagePeople && peopleView) setPeopleView(null);
  if (removeId && (!canManagePeople || !confirmRemove)) setRemoveId(null);
  const people = canManagePeople ? { count: env.participants.length, open: () => setPeopleView("people") } : undefined;
  const reviewParent = st.stories.find(s => s.id === dealReview?.story.parentId);

  const online = new Set(env.presence);
  const seated: Person[] = env.participants.filter((p) => !p.spectator);
  // Both halves follow one rule now: the server's roster is already only the
  // people who have been in this room, so neither is filtered by presence.
  const spectators: Person[] = env.participants.filter((p) => p.spectator);
  const votes = new Map((current?.votes ?? []).map((v) => [v.userId, v.value]));
  const results = env.revealed ? current?.results : undefined;
  // Revealed before this mount: a reload, so the hero number does not stamp in again.
  const revealedOnLoad = useRef(env.revealed);
  // At the reveal the hand sinks out of the dock before the strip takes its
  // place, rather than cutting to it in one frame.
  const verdictFocus = useRef(false);
  const [handGone, setHandGone] = useState(env.revealed);
  if (!env.revealed && handGone) setHandGone(false);
  useEffect(() => {
    if (!env.revealed || handGone) return;
    const id = setTimeout(() => {
      // Focus on the temporary row's Save follows it to the docked Save, which replaces it (#1325).
      if (document.activeElement?.closest("[data-dock-act]")) verdictFocus.current = true;
      setHandGone(true);
    }, motionReduced() ? 0 : HAND_LEAVE_MS);
    return () => clearTimeout(id);
  }, [env.revealed, handGone]);
  if (!env.revealed) revealedOnLoad.current = false;
  // Revealed, a phone's hand sits after the results in the flow, never over the chart.
  const shortScreen = useMediaQuery("(max-height: 600px)");
  const docked = shortScreen || (env.revealed && handGone);
  const compactKey = "parley:compact:" + env.id;
  const [compact, setCompact] = useState(() => readSessionFlag(compactKey));

  const acceptedThisRound = Boolean(current?.estimate && !current.estimateNeedsReview && (current.acceptedRoundVersion === st.roundVersion || (st.roundVersion == null && !current.parentId && !current.splitRevision && current.acceptedRoundVersion == null)));
  // The card you played, as the room has it. `selected` cannot answer this:
  // it is optimistic state the reveal clears, and it is gone after a reload.
  // The envelope's votes survive both, and a reset empties them.
  const myVote = votes.get(me.id) ?? null;
  // Before reveal the envelope is broadcast, so it says *that* you voted, never
  // what. The pick is kept in this tab so a reload still shows your card, and
  // is trusted only while the room still counts your vote.
  const pickKey = `parley:pick:${me.id}:${env.id}:${current?.id}:${st.roundVersion}`;
  let storedPick: string | null = null;
  if (!selected && current?.votedUserIds.includes(me.id)) {
    try { storedPick = sessionStorage.getItem(pickKey); } catch { /* storage off */ }
  }
  const pick = selected ?? storedPick;
  const handHadFocus = useRef(false);
  const handView = {
    values: st.deck.values,
    deckName: st.deck.name,
    openVoting: st.openVoting,
    selected: pick,
    played: myVote,
    disabled: false,
    spectating: self?.spectator ?? false,
    canSpectate: !guest && !demo,
    status,
  };
  const leavingHand = useRef(handView);
  if (!env.revealed) leavingHand.current = handView;
  // Whether a card had focus when the reveal came: the hand is disabled while
  // it leaves, which drops that focus before the strip mounts to take it.
  const focusAtReveal = useRef(false);
  // Reveal pressed from the keyboard: its button is swapped out, so focus
  // moves to what replaces it (Save, or Vote again) rather than to the body.
  const revealByKey = useRef(false);
  const wasRevealed = useRef(env.revealed);
  if (env.revealed !== wasRevealed.current) {
    wasRevealed.current = env.revealed;
    verdictFocus.current = env.revealed && revealByKey.current;
    revealByKey.current = false;
    focusAtReveal.current = env.revealed && handHadFocus.current;
  }
  // Computed once so the render guard, the click handler and the label can
  // never disagree about which value is offered — three separate calls used
  // to drift out of sync and post an estimate the deck would reject.
  const hero = results ? heroOf(results, st.deck.values) : undefined;
  const estimateCards = st.deck.values.filter((card) => card !== "?" && card !== "coffee");
  const overrideValue = override && override.round === st.roundVersion ? override.value : null;
  const closeOverrideOnEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || overrideValue == null) return;
    e.stopPropagation();
    setOverride(null);
    overrideToggle.current?.focus();
  };
  const tally = voteTally(seated, online, current?.votedUserIds ?? [], votes);
  // Who the round is still waiting for, by name. A count alone tells the room
  // that somebody is missing but not whether it is waiting on the one person
  // who has already left for the day. Taken straight from the tally so this
  // line and the count above it cannot disagree about who is in the round.
  // You first, as "you": the person reading the line spots that it is them.
  const waitingOn = [...tally.waiting]
    .sort((a, b) => Number(b.userId === me.id) - Number(a.userId === me.id))
    .map((p) => (p.userId === me.id ? "you" : safeDisplayName(p.name)));
  const waitingOnMe = tally.waiting.some((p) => p.userId === me.id);
  const awayNames = seated.filter((p) => !online.has(p.userId) && !tally.voted.has(p.userId)).map((p) => safeDisplayName(p.name));

  // The round boundary, found client-side. NOT env.version — the server bumps
  // that on every vote too. See useRoundEpoch.
  const epoch = useRoundEpoch(st.currentStoryId, env.revealed, tally.votedCount);

  // A new story or a fresh round means a fresh hand — never carry a stale pick.
  // Keyed on the epoch, not on [currentStoryId, revealed]: a pre-reveal Reset
  // moves neither of those and left the stale pick sitting on the table.
  useEffect(() => {
    setSelected(null);
    setFail(null);
  }, [epoch, st.roundVersion]);

  const isShowableSplit = (parentId: string | null) =>
    Boolean(parentId) &&
    st.stories.some((story) => story.id === parentId && !story.parentId && !story.removedAt) &&
    (parentId === draftingParentId || st.stories.some((child) => child.parentId === parentId));
  const isSetAside = (parentId: string | null) => hasParkedDrafts(st.stories.find((story) => story.id === parentId));
  const canPin = (parentId: string | null) =>
    isShowableSplit(parentId) && (!isSetAside(parentId) || hasRetainedDraft || parentId === continuingParentId);
  const pinnedParentId = [draftingParentId, peekedParentId].find(canPin) ?? null;
  const focusedFan = splitFanOf(st, focusedParentId(st, pinnedParentId, relationships));
  const fan = focusedFan && focusedFan.parent.id !== undoneParentId ? focusedFan : null;
  useEffect(() => {
    if (!env.revealed || !verdictFocus.current) return;
    // A split's table region takes focus itself, never a control that commits.
    if (fan) {
      verdictFocus.current = false;
      return;
    }
    // On a phone the verdict rides in the departing hand, which is inert:
    // wait for the settled dock to mount it again.
    const target = document.querySelector<HTMLElement>("[data-after-reveal]");
    if (!target || target.closest("[inert]")) return;
    verdictFocus.current = false;
    target.focus({ preventScroll: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [env.revealed, handGone]);
  const parkedDraftCount = fan ? 0 : parkedDraftsOf(st, current).length;
  const canWriteSplit = isFacilitator && !ended && status === "live" && !room.isRefreshing;
  const canSplitCurrent = canWriteSplit && !demo && !fan && canBeSplit(current);
  const isDraftingOnTable = Boolean(fan && !fan.isAdopted && current?.id === fan.parent.id && !hasParkedDrafts(fan.parent));
  const isCurrentInFan = Boolean(fan && current && (current.id === fan.parent.id || current.parentId === fan.parent.id));
  const currentFamily = current?.parentId ? splitFanOf(st, current.parentId) : null;
  const currentOrdinal = currentFamily && current ? currentFamily.planning.indexOf(current) : -1;
  const currentFamilyId = current ? (current.parentId ?? current.id) : null;

  const isDraftHeld = useRef(hasRetainedDraft);
  useEffect(() => {
    isDraftHeld.current = hasRetainedDraft;
  }, [hasRetainedDraft]);
  const shownParentId = fan?.parent.id ?? null;
  useEffect(() => {
    if (!hasRetainedDraft || !shownParentId) return;
    queueMicrotask(() => setPeekedParentId(shownParentId));
  }, [hasRetainedDraft, shownParentId]);
  useEffect(() => {
    if (!currentFamilyId) return;
    queueMicrotask(() => {
      if (isDraftHeld.current) return;
      setPeekedParentId((parentId) => (parentId === currentFamilyId ? parentId : null));
      setDraftingParentId((parentId) => (parentId === currentFamilyId ? parentId : null));
    });
  }, [currentFamilyId]);

  const seenDraftCounts = useRef(new Map<string, number>());
  useEffect(() => {
    const pinnedIds = new Set([draftingParentId, peekedParentId].filter((id): id is string => id !== null));
    for (const parentId of [...seenDraftCounts.current.keys()]) if (!pinnedIds.has(parentId)) seenDraftCounts.current.delete(parentId);
    for (const parentId of pinnedIds) {
      const draftCount = st.stories.filter(
        (story) => story.parentId === parentId && !story.removedAt && story.planningRole === "proposed",
      ).length;
      if (draftCount > 0) {
        seenDraftCounts.current.set(parentId, draftCount);
        continue;
      }
      const hasNoDraftLeft = (seenDraftCounts.current.get(parentId) ?? 0) > 0;
      if (!hasNoDraftLeft || hasRetainedDraft) continue;
      seenDraftCounts.current.delete(parentId);
      const isCommitted = st.stories.some((story) => story.id === parentId && story.planningRole === "context");
      queueMicrotask(() => {
        setDraftingParentId((pinned) => (pinned === parentId ? null : pinned));
        if (!isCommitted) setPeekedParentId((pinned) => (pinned === parentId ? null : pinned));
      });
    }
  });

  const isUndoneParentSetAside = isSetAside(undoneParentId);
  useEffect(() => {
    if (!isUndoneParentSetAside) return;
    queueMicrotask(() => setUndoneParentId(null));
  }, [isUndoneParentSetAside]);

  const isContinuingParentShown = continuingParentId !== null && !isSetAside(continuingParentId);
  useEffect(() => {
    if (!isContinuingParentShown) return;
    queueMicrotask(() => setContinuingParentId(null));
  }, [isContinuingParentShown]);

  const latestState = useRef(st);
  const committedParentIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    latestState.current = st;
    const committed = new Set(
      st.stories.filter((story) => !story.parentId && story.planningRole === "context").map((story) => story.id),
    );
    const before = committedParentIds.current;
    committedParentIds.current = committed;
    if (!before || status !== "live") return;
    for (const parentId of before) {
      const parent = st.stories.find((story) => story.id === parentId);
      if (committed.has(parentId) || !parent || parent.removedAt) continue;
      const draftCount = st.stories.filter(
        (story) => story.parentId === parentId && !story.removedAt && story.planningRole === "proposed",
      ).length;
      say(undoneSentence(parent, draftCount));
    }
  });

  const undoneFocus = useRef<string | null>(null);
  useEffect(() => {
    const parentId = undoneFocus.current;
    if (!parentId || shownParentId === parentId) return;
    const row = [...document.querySelectorAll<HTMLElement>("[data-queue-story]")].find(
      (candidate) => candidate.dataset.queueStory === parentId,
    );
    if (st.currentStoryId === parentId) {
      if (focusNeutral([nowOnTable.current, tableHeading.current])) undoneFocus.current = null;
      return;
    }
    const ticketDeal = row?.querySelector<HTMLElement>("[data-queue-deal]");
    if (ticketDeal) {
      undoneFocus.current = null;
      ticketDeal.focus({ preventScroll: true });
      return;
    }
    if (row && focusNeutral(neutralLandings(false))) undoneFocus.current = null;
  });

  const focusOwed = useRef(false);
  const nowOnTable = useRef<HTMLElement>(null);
  const splitEntry = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusOwed.current || draftingParentId !== null) return;
    if (focusNeutral([nowOnTable.current, splitEntry.current, ...neutralLandings(false)])) focusOwed.current = false;
  });

  const tableStoryId = st.currentStoryId;
  useEffect(() => {
    if (!tableStoryId) return;
    const timer = window.setTimeout(() => {
      const region = nowOnTable.current;
      bringRoundIntoView(region ? (document.querySelector("[data-fan-strip]") ?? region) : tableHeading.current, region);
    }, TRAY_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [tableStoryId, shownParentId]);

  const resultsArea = useRef<HTMLDivElement>(null);
  const isRevealed = env.revealed;
  useEffect(() => {
    if (!isRevealed || !tableStoryId) return;
    let live = true;
    const settle = () => {
      const shown = resultsArea.current;
      if (!live || !shown) return;
      const box = shown.getBoundingClientRect();
      const free = trayFreeArea();
      const hidden = Math.max(0, box.bottom - free.bottom);
      // The whole strip (numeral, axis, lane, Median and Mean) comes clear of
      // the collapsed tray, not only its headline.
      if (hidden <= 0) return;
      // Smooth, and before the strip drops in (it lands at the last face), so
      // the page never jumps under it. Only on a phone does the strip outweigh
      // keeping Save and focus on screen; the top of the result always stays.
      // Wider, the story title stays in view too (the scroll stops short).
      const isPhone = window.matchMedia("(max-width: 639px)").matches;
      // A focused control (Save after a keyboard Reveal) is always kept.
      scrollRoundBy(hidden + TRAY_CLEARANCE_PX, isPhone ? [shown] : [shown, tableHeading.current], true, true, !isPhone);
    };
    // On a phone the scroll waits for the strip to finish dropping, so the
    // page never moves under a falling disc.
    const afterDrop = () => {
      if (!window.matchMedia("(max-width: 639px)").matches) return settle();
      const dropping = resultsArea.current?.getAnimations?.({ subtree: true }) ?? [];
      void Promise.all(dropping.map((a) => a.finished)).then(settle, settle);
    };
    // On the ring the field grows to hold the result once the hand has gone;
    // measure where it ends, not halfway.
    const timer = window.setTimeout(() => {
      const growing = resultsArea.current?.closest('[data-testid="table-field"]')?.getAnimations?.() ?? [];
      void Promise.all(growing.map((a) => a.finished)).then(afterDrop, afterDrop);
    }, TRAY_SETTLE_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [isRevealed, tableStoryId]);

  const isMotionHeld = useMotionHold(
    Boolean(env.revealed && results?.consensus),
    revealSettledAt(seated.length) + CELEBRATION_ALLOWANCE_MS,
  );
  const stage = useRef<HTMLDivElement>(null);
  // Below lg the hand is fixed over the page's end; reserve what it measures.
  const [handHeight, setHandHeight] = useState<number | null>(null);
  // A phone shows the table or the queue, one at a time, so the felt and your
  // seat fit above the hand; the room's primary moves down into the hand dock.
  const phone = useMediaQuery("(max-width: 760px)");
  const dealNext = isFacilitator && !ended && !overlap && status === "live" ? nextDeal(queue, st.currentStoryId) : undefined;
  const [pane, setPane] = useState<"table" | "queue">("table");
  const measureHand = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setHandHeight(el.offsetHeight));
    ro.observe(el);
    // No hand, nothing to reserve: a stale height would pad the page's end.
    return () => {
      ro.disconnect();
      setHandHeight(0);
    };
  }, []);
  useEffect(() => {
    if (!exiting) return;
    // The summary arrives with the exit and leads from its first frame: it is not one of the falling pieces.
    const parts = ([...(stage.current?.children ?? [])] as HTMLElement[]).filter((el) => !el.hasAttribute("data-summary-slot"));
    const drops: Animation[] = [];
    const delays = leaveDelays(parts.length, LEAVE_STAGGER_MS);
    for (const [i, el] of parts.entries()) {
      if (typeof el.animate !== "function") continue;
      // Each piece drops off the table under gravity, about a beat after the one above it.
      drops.push(el.animate(motionReduced() ? [{ opacity: 1 }, { opacity: 0 }] : dropFrames(), {
        duration: motionReduced() ? LEAVE_REDUCED_MS : LEAVE_MS, delay: motionReduced() ? 0 : delays[i], easing: "linear", fill: "forwards",
      }));
    }
    const at = leaveTimes(parts.length, motionReduced());
    const a = window.setTimeout(() => setExit((x) => (x === "exiting" ? "overlap" : x)), at.overlap);
    const b = window.setTimeout(() => setExit((x) => (x === "overlap" ? "done" : x)), at.done);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
      // The pieces the summary replaced have unmounted by now; whatever stays keeps no leftover fill.
      drops.forEach((d) => d?.cancel?.());
    };
  }, [exiting]);
  const reflowFan = useFanReflow(stage, isMotionHeld);

  async function run(
    fn: () => Promise<unknown>,
    opts: { where?: "room" | "queue" | "deal" | "review"; retry?: boolean; refreshOnConflict?: boolean; what?: string } = {},
  ) {
    try {
      setFail(null);
      await fn();
      return true;
    } catch (e) {
      if (opts.refreshOnConflict && e instanceof ApiError && e.status === 409) void room.refresh().catch(() => undefined);
      setFail({
        where: opts.where ?? "room",
        // Name the action, so nobody wonders whether it went through.
        msg: opts.what ? `Couldn't ${opts.what}. ${plainErrorText(e)}` : plainErrorText(e),
        // Only offer a retry where re-running the call is harmless.
        retry: opts.retry ? fn : undefined,
        what: opts.what,
      });
      return false;
    }
  }

  const throwCard = useCardThrow(`${current?.id}:${st.roundVersion ?? 0}`, me.id, env.revealed);
  async function castVote(value: string) {
    if (!current || env.revealed || ended) return;
    const prev = selected;
    setSelected(value); // Optimistic: the card lifts before the round-trip.
    void throwCard(value); // Cosmetic: the vote below goes out now, not when the card lands.
    if (await run(() => action(env.id, "vote", { storyId: current.id, value, expectedRoundVersion: st.roundVersion }))) {
      try { sessionStorage.setItem(pickKey, value); } catch { /* storage off: the pick just won't survive a reload */ }
    } else {
      setSelected(prev);
      void throwCard(prev); // The room never took the new card: the old one goes back down, or home.
    }
  }

  // Next skips the current story without inferring completion.
  const unfinished = planningStories.filter((s) => !s.estimate || s.estimateNeedsReview);
  if (st.currentStoryId && st.currentStoryId !== lastTableStoryId) setLastTableStoryId(st.currentStoryId);
  const lastTableStory = st.stories.find((s) => s.id === lastTableStoryId);
  const lastTableFan = lastTableStory ? splitFanOf(st, lastTableStory.parentId ?? lastTableStory.id) : null;
  const estimatingFan = current
    ? splitFanOf(st, current.parentId ?? (current.planningRole === "context" ? current.id : null))
    : lastTableFan?.isAdopted
      ? lastTableFan
      : fan;
  const committedFan = estimatingFan?.isAdopted ? estimatingFan : null;
  const nextInSplit = committedFan
    ? (nextStoryToEstimate(committedFan, current?.id ?? lastTableStoryId) ??
      (current ? undefined : nextStoryToEstimate(committedFan, null)))
    : undefined;
  const isRevealedWithNothingToSave = Boolean(env.revealed && current && results && !hero?.save && hasCurrentEstimate(current));
  const isRoundClosed =
    !current || (env.revealed && (acceptedThisRound || isRevealedWithNothingToSave) && current.parentId === committedFan?.parent.id);
  const isParentQuestionDue = Boolean(committedFan && isParentEstimateDue(committedFan));
  const canAnswerForParent = isFacilitator && !ended;
  const reopenedFan = reopenedQuestionParentId ? splitFanOf(st, reopenedQuestionParentId) : null;
  const isReopenedQuestionCurrent = Boolean(
    reopenedFan && current?.id !== reopenedFan.parent.id && isParentEstimateEligible(reopenedFan),
  );
  useEffect(() => {
    if (reopenedQuestionParentId && !isReopenedQuestionCurrent) queueMicrotask(() => setReopenedQuestionParentId(null));
  }, [reopenedQuestionParentId, isReopenedQuestionCurrent]);
  const questionFan =
    canAnswerForParent
      ? isReopenedQuestionCurrent
        ? reopenedFan
        : isParentQuestionDue && isRoundClosed
          ? committedFan
          : null
      : null;
  const roundUnfinished = Boolean(!demo && current && !(env.revealed && acceptedThisRound && current.acceptedRoundVersion === st.roundVersion));
  const nextStory = nextInSplit ?? (isParentQuestionDue || roundUnfinished ? undefined : unfinished.find((s) => s.id !== current?.id));
  const questionTotal = questionFan ? storyTotal(questionFan, st.deck) : null;
  const isQuestionShown = Boolean(questionFan);
  const splitShownKey = fan ? `parley:split-shown:${env.id}:${fan.parent.id}` : "";
  const [shownSplits, setShownSplits] = useState<Record<string, boolean>>({});
  const canCollapseSplit = Boolean(
    fan &&
      fan.isAdopted &&
      draftingParentId !== fan.parent.id &&
      !ended &&
      current?.parentId === fan.parent.id &&
      !isQuestionShown,
  );
  const isSplitShown = splitShownKey !== "" && (shownSplits[splitShownKey] ?? readSessionFlag(splitShownKey));
  const isSplitCollapsed = canCollapseSplit && !isSplitShown && !hasRetainedDraft;
  function showSplit(isShown: boolean) {
    if (!splitShownKey) return;
    if (!isShown && hasRetainedDraft) {
      say(isRenameHeld ? FINISH_RENAMING : FINISH_TYPING);
      return;
    }
    setShownSplits((shown) => ({ ...shown, [splitShownKey]: isShown }));
    try {
      if (isShown) window.sessionStorage.setItem(splitShownKey, "1");
      else window.sessionStorage.removeItem(splitShownKey);
    } catch {
      return;
    }
  }
  const splitToggle = useRef<HTMLButtonElement>(null);
  const wasQuestionShown = useRef(false);
  function neutralLandings(isSplitFirst: boolean): (HTMLElement | null)[] {
    const splitSection = document.querySelector<HTMLElement>("section[id^='story-tree-']");
    return [
      isSplitFirst ? splitSection : null,
      nowOnTable.current,
      document.querySelector<HTMLElement>("[data-fan-item='now']"),
      tableHeading.current,
      splitSection,
      document.querySelector<HTMLElement>("[data-queue-heading]"),
    ];
  }
  useEffect(() => {
    const hasLostFocus = !document.activeElement || document.activeElement === document.body;
    const hasQuestionClosed = wasQuestionShown.current && !isQuestionShown;
    if (hasQuestionClosed && hasLostFocus) focusNeutral(neutralLandings(false));
    wasQuestionShown.current = isQuestionShown;
    if (!hasQuestionClosed) return;
    const timer = window.setTimeout(() => {
      const region = document.querySelector<HTMLElement>("[data-fan-item='now']");
      bringRoundIntoView(region ?? tableHeading.current, region);
    }, TRAY_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [isQuestionShown]);
  const questionParentLabel = questionFan ? questionFan.parent.ref || storyName(questionFan.parent) : "";
  const questionText = questionFan
    ? `All ${questionFan.planning.length} stories are estimated. What about ${questionParentLabel}?`
    : "";
  const questionKey = questionFan && !reopenedQuestionParentId ? `${questionFan.parent.id}:${questionFan.parent.splitRevision ?? 0}` : "";
  useEffect(() => {
    queueMicrotask(() => setQuestionAnnouncement(questionKey ? questionText : ""));
  }, [questionKey, questionText]);
  useEffect(() => {
    isQuestionOpen.current = isQuestionShown;
    if (isQuestionShown) toast("");
  }, [isQuestionShown, toast]);
  const shownQuestionParentId = questionFan?.parent.id ?? "";
  useEffect(() => {
    if (!shownQuestionParentId) return;
    const focused = document.activeElement;
    const isTyping =
      focused instanceof HTMLElement &&
      (focused.tagName === "INPUT" || focused.tagName === "TEXTAREA" || focused.isContentEditable);
    if (isTyping || isDraftHeld.current) return;
    const wasAskedByFacilitator = reopenedQuestionParentId === shownQuestionParentId;
    (wasAskedByFacilitator ? leaveChoice.current : questionSection.current)?.focus({ preventScroll: true });
  }, [shownQuestionParentId, reopenedQuestionParentId]);
  useClearOfTray(isQuestionShown, questionSection);
  useEffect(() => {
    const lost = lastFocused.current;
    if (!lost || lost.isConnected) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    if (document.querySelector("dialog[open]")) return;
    const wasInSplit = Boolean(lost.closest("section[id^='story-tree-']"));
    const landing = focusNeutral(neutralLandings(wasInSplit));
    if (!landing) return;
    lastFocused.current = landing;
  });

  useFacilitatorAnnouncement(env, me.id);
  const jiraWrite = useJiraWrite({
    sessionId: env.id,
    orgSlug: isFacilitator && !demo && !getBearer() ? env.orgSlug : undefined,
    spaceSlug: env.spaceSlug,
    stories: planningStories,
    paused: status !== "live",
  });
  const [csvFailed, setCSVFailed] = useState(false);
  const downloading = useRef(false);
  async function downloadCSV() {
    if (guest || demo || downloading.current) return;
    downloading.current = true;
    setCSVFailed(false);
    try {
      await downloadRoomCSV(env.id);
    } catch {
      setCSVFailed(true);
    } finally {
      downloading.current = false;
    }
  }

  // Removed from THIS room, which is not the same as losing the space — the
  // socket said so with its own close code, and this is its own screen. It
  // replaces the room outright: everything below it belongs to a table this
  // person is no longer at.
  // Off the table, the header still keeps its theme and Calm.
  const exitTools = <RoomToolbar kind="poker" presentHref="" present={false} canManage={false} canExport={false} onAction={() => {}} />;
  if (status === "removed" || isTreeAccessRevoked) return <><p role="alert" className="p-6 text-sm">Your access to this room was removed.</p>{exitTools}</>;

  if (status === "kicked") return <><ShownTheDoor message={kickReason} env={env} guest={guest} />{exitTools}</>;

  // The save's confirmation reads under the title, as text, never in the action row (P26, #1376).
  const savedLine = env.revealed && acceptedThisRound && current?.estimate ? (
    <p data-saved="" className="mt-1 flex items-center gap-1.5 text-sm font-semibold">
      <span className="text-(color:--tt-go)"><TtIcon name="check" size={16} /></span>
      <span>Saved {faceOf(current.estimate)} to {current.ref ? <span className="font-mono">{current.ref}</span> : current.title || "the ad-hoc round"}</span>
      {current.estimateProvenance && provenanceText(current.estimateProvenance) && <span> · {provenanceText(current.estimateProvenance)}</span>}
    </p>
  ) : null;
  const splitThis = current && canSplitCurrent && parkedDraftCount === 0 && (
    <button
      ref={splitEntry}
      type="button"
      data-neutral-control=""
      className="tt-btn tt-btn-ghost tt-btn-sm touch-hit -ml-2.5 mt-1"
      onClick={() => setDraftingParentId(current.id)}
    >
      Split this story
    </button>
  );
  const storyOnTable = current ? (
    <div className="min-w-0 flex-1 basis-[280px] max-[760px]:basis-auto">
      {(current.ref || (currentOrdinal >= 0 && currentFamily)) && (
        <p data-ticket-line="" className="flex items-center gap-2 text-[13px]">
          {currentOrdinal >= 0 && currentFamily && <span>{`${currentOrdinal + 1} of ${currentFamily.planning.length}`}</span>}
          {current.ref && <span className="tt-mono">{current.ref}</span>}
        </p>
      )}
      <h2 ref={tableHeading} tabIndex={-1} className="mt-0.5 line-clamp-2 text-xl font-bold tracking-tight text-balance wrap-anywhere sm:text-2xl">
        {current.title || current.ref || "ad hoc round"}
      </h2>
      {current.parentId && !isCurrentInFan && <p className="mt-1 text-sm text-(color:--tt-ink-soft)">Child of {currentParent?.title || currentParent?.ref || "parent story"}</p>}
      {current.estimateNeedsReview ? <p className="mt-1 text-sm text-(color:--tt-ink-soft)">Needs review · previous estimate {current.estimate}</p> : !savedLine && current.estimate && <p className="mt-1 text-sm text-(color:--tt-ink-soft)">{[`Accepted ${faceOf(current.estimate)}`, provenanceText(current.estimateProvenance)].filter(Boolean).join(" · ")}</p>}
      {savedLine}
      {current.notes && (
        <p className="mt-0.5 text-xs text-(color:--tt-ink-mute)">{current.notes}</p>
      )}
      {fan && isCurrentInFan && (
        <div className="mt-2">
          <DependencyChips links={blockerLinks(fan, current.id)} />
        </div>
      )}
      {parkedDraftCount > 0 && (
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px] text-(color:--tt-ink-soft)">
          <span>{draftStoriesText(parkedDraftCount)}</span>
          {canSplitCurrent && (
            <>
              <span aria-hidden="true">·</span>
              <button
                ref={splitEntry}
                type="button"
                className="tt-btn tt-btn-ghost tt-btn-sm touch-hit"
                onClick={() => void setDraftsParked(current.id, false)}
              >
                Continue splitting
              </button>
            </>
          )}
        </p>
      )}
      {!phone && splitThis}
    </div>
  ) : ended ? null : (
    <p className="flex-1 text-[15px] font-semibold text-(color:--tt-ink-mute)">No story on the table</p>
  );

  const lead = pokerLead({
    facilitator: isFacilitator,
    // The summary leads from the frame it comes in, while the old table is still falling, so the exit never paints none or two (#1325).
    ended: ended || overlap,
    queuePane: phone && pane === "queue",
    splitPanel: Boolean(fan) && treeLeads,
    question: Boolean(questionFan),
    // An empty table's Next story leads on a phone, or on a desktop whose queue draws no Deal beside it (#1223, #1265).
    verdict: Boolean(current || (status === "live" && (phone || !dealNext) && fan && !questionFan && nextStory)),
  });
  // Reconnecting, no verdict control can act, so none wears the edge, as Next story does (#1265).
  const verdictLeads = lead === "verdict" && status === "live";
  const leadClass = (on: boolean) => (on ? buttonLead : buttonQuiet);
  const tableAddLeads = lead === "deal" && status === "live";
  const tableAdd = !demo && (
    <>
      <button
        type="button"
        data-lead={tableAddLeads || undefined}
        className={leadClass(tableAddLeads)}
        aria-disabled={status !== "live" || undefined}
        aria-describedby={status !== "live" ? tableAddReasonId : undefined}
        onClick={() => {
          if (status !== "live") return;
          if (phone && fan) setPane("queue");
          setComposingStory(true);
        }}
      >
        Add a story
      </button>
      <span id={tableAddReasonId} aria-live="polite" className="text-[13px] font-semibold text-(color:--tt-ink-mute) empty:hidden">{status !== "live" ? "Reconnecting…" : ""}</span>
    </>
  );
  // One line, the ticket first: a long title in the loudest element wrapped to two.
  const nextStoryLabel = nextStory && (nextStory.ref && nextStory.title ? `${nextStory.ref} · ${nextStory.title}` : storyName(nextStory));
  const nextStoryButton = nextStory && (
    <button
      key="next-story"
      data-after-reveal=""
      data-lead={verdictLeads || undefined}
      className={leadClass(verdictLeads) + " inline-flex min-w-0 max-w-full text-left lg:max-w-[14rem]"}
      title={nextStoryLabel}
      data-pending={(isAnswerPending && status === "live") || undefined}
      aria-disabled={isAnswerPending || status !== "live" || undefined}
      onClick={() => requestDeal(nextStory)}
    >
      <span className="min-w-0 truncate">Next story: {nextStoryLabel}</span>
    </button>
  );
  // The quiet override: the room's deck inline, opened on `anchor` (the consensus, or the value
  // already saved), so keeping it is no click and changing it is two.
  // A committed parent takes only the team's Poker estimate (the server refuses facilitator-set).
  const canOverride = current?.planningRole !== "context";
  const overrideControls = (anchor: string, mark: "consensus" | "saved" | "suggested", label: string) => {
    return (
      <>
        <button
          ref={overrideToggle}
          type="button"
          className={buttonQuiet + " min-h-[44px]"}
          aria-expanded={overrideValue != null}
          aria-controls={overrideValue != null ? overrideId : undefined}
          onClick={() => setOverride(overrideValue != null ? null : { round: st.roundVersion, value: anchor })}
          onKeyDown={closeOverrideOnEscape}
        >
          {label}
        </button>
        {overrideValue != null && (
          // Its own row under the verdict, so nothing in that row moves when it opens.
          <div
            id={overrideId}
            role="group"
            aria-label="Choose a different estimate"
            data-override-deck=""
            className="order-last flex basis-full flex-wrap items-center justify-start gap-2 pb-5 max-sm:justify-center"
            onKeyDown={closeOverrideOnEscape}
          >
            <div data-hand-fan="" style={{ containerType: "normal", justifyContent: "inherit", padding: 0 }}>
            {estimateCards.map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={v === overrideValue}
                data-consensus={v === anchor || undefined}
                className="hand-card relative flex items-center justify-center"
                style={{ "--w": "44px", fontSize: v.length > 3 ? ".75rem" : v.length > 2 ? ".9rem" : v.length > 1 ? "1.1rem" : "1.25rem" } as CSSProperties}
                onClick={() => setOverride({ round: st.roundVersion, value: v })}
              >
                {faceOf(v)}
                {v === anchor && <span className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap text-[12px] font-semibold text-(color:--tt-ink-soft)"><span className="sr-only">, </span>{mark}</span>}
              </button>
            ))}
            </div>
            {overrideValue !== anchor && (
              <button
                type="button"
                className={buttonQuiet + " min-h-[44px]"}
                data-pending={(isAnswerPending && status === "live") || undefined}
                aria-disabled={isAnswerPending || undefined}
                onClick={() => {
                  const value = overrideValue;
                  const story = current!;
                  void answerOnce(async () => {
                    if (await run(() => action(env.id, "story", estimateRequest(story, value, st, true)), { refreshOnConflict: true, what: `save ${faceOf(value)} to ${story.ref || storyName(story)}` })) {
                      setOverride(null);
                      setAnnounceKey((k) => k + 1);
                      setQuestionAnnouncement(`Estimate ${faceOf(value)} set by the facilitator`);
                    }
                  });
                }}
              >
                Save {faceOf(overrideValue)} instead
              </button>
            )}
          </div>
        )}
      </>
    );
  };
  const roundVerdict = isFacilitator && !ended && current && (
    <>
      {!env.revealed ? (
        <button
          key="reveal"
          data-lead={verdictLeads || undefined}
          className={leadClass(verdictLeads)}
          aria-label={current?.parentId ? `Reveal votes for ${current.title || current.ref}` : undefined}
          disabled={!current}
          title={!current?.votedUserIds.length ? "Waiting for the first vote" : undefined}
          style={!current?.votedUserIds.length ? {opacity: 0.6, cursor: "not-allowed"} : undefined}
          data-pending={(isAnswerPending && status === "live") || undefined}
          aria-disabled={!current?.votedUserIds.length || isAnswerPending || status !== "live" || undefined}
          aria-describedby={status !== "live" ? reconnectingId : undefined}
          // With no votes yet Reveal stays the lead, so the view keeps its one edge; a press only says why it waits.
          onClick={(e) => { if (isAnswerPending || status !== "live") return; if (current.votedUserIds.length === 0) return say("No votes to reveal yet"); revealByKey.current = e.detail === 0; void answerOnce(() => run(() => action(env.id, "reveal", {storyId: current?.id, expectedRoundVersion: st.roundVersion}), { retry: true })); }}
        >
          Reveal
        </button>
      ) : null}
      {/* Always mounted, so the reason is announced once when it appears. */}
      {!env.revealed && <span id={reconnectingId} aria-live="polite" className="text-[13px] font-semibold text-(color:--tt-ink-mute) empty:hidden">{status !== "live" ? "Reconnecting…" : ""}</span>}
      {!env.revealed ? null : (
        (acceptedThisRound && current?.estimate ? (
          // The round is written down. The button used to stay put and
          // still say "Save", so the only evidence of the save expired
          // with the toast and a second click looked like the first.
          <>
            {/* Nothing left to deal: ending the room is what is left to do. */}
            {nextStoryButton || (!questionFan && (
              <button key="end" data-after-reveal="" data-lead={verdictLeads || undefined} className={leadClass(verdictLeads)} onClick={() => setConfirmEnd(true)}>
                End room
              </button>
            ))}
            {canOverride && estimateCards.includes(current.estimate) && overrideControls(current.estimate, "saved", "Change the saved value")}
          </>
        ) : (
          // Nothing to offer when the room only played "?" or coffee:
          // there is no estimate in that round to write down.
          <>
          {results && hero && (hero.save ? (
            <>
            <button
              key="save"
              data-after-reveal=""
              data-lead={verdictLeads || undefined}
              className={verdictLeads ? buttonGo.replace(" tt-btn-flat", "") : buttonQuiet}
              aria-label={current?.parentId ? `Save Poker estimate ${hero.value} to ${current.title || current.ref}` : undefined}
              data-pending={(isAnswerPending && status === "live") || undefined}
              aria-disabled={isAnswerPending || undefined}
              onClick={() => {
                const value = hero.save!;
                void answerOnce(async () => {
                  if (await run(() => action(env.id, "story", { storyId: current!.id, estimate: value, expectedRevision: current!.contentRevision, acceptanceMode: "poker", expectedScopeRevision: current!.scopeRevision ?? 0, expectedRoundVersion: st.roundVersion }), { retry: true, what: `save ${hero.value} to ${current!.ref || storyName(current!)}` })) {
                    // The "Saved" chip is the visible confirmation, so this one is
                    // spoken only: a toast on top of it made two.
                    setAnnounceKey((k) => k + 1);
                    setQuestionAnnouncement(`Estimate ${value} saved to ${current!.ref || (current!.parentId ? current!.title : "") || "the ad-hoc round"}`);
                  }
                });
              }}
            >
              Save {hero.value} to story
            </button>
            {canOverride && overrideControls(hero.save, results?.consensus && current && current.votedUserIds.length > 1 ? "consensus" : "suggested", "Save a different value")}
            </>
          ) : (
            hero.label === "median" && (
              // A silent gap here reads as a missing button with no
              // reason, and a screen reader gets nothing at all. Say
              // why, inside a live region so it is announced.
              <p role="status" aria-live="polite" className="text-[13px] font-semibold text-(color:--tt-ink-mute)">
                {hero.value} isn't a card in this deck — vote again to settle on one.
              </p>
            )
          ))}
          {current && !hero?.save && (nextStoryButton || (
            <button key="vote-again" data-after-reveal="" data-lead={verdictLeads || undefined} className={leadClass(verdictLeads)} onClick={() => reviewReset()}>
              Vote again
            </button>
          ))}
          </>
        ))
      )}
    </>
  );

  const leaveUnestimated = isFacilitator && !demo && !ended && current && roundUnfinished && (
    <button
      className={menuItem + " min-h-[44px] min-w-0 max-w-full break-words"}
      disabled={status !== "live"}
      onClick={() => {
        if (status !== "live") return;
        void run(() => action(env.id, "select", {
          storyId: current.id, leaveUnestimated: true, ...(current.estimate ? {keepEstimate: true} : {}),
          expectedCurrentStoryId: current.id, expectedRoundVersion: st.roundVersion,
        })).then(ok => { if (ok) say(current.estimate ? "Previous estimate kept" : "Left unestimated — still in the queue"); });
      }}
    >{current.estimate ? "Leave round and keep previous estimate" : "Leave unestimated"}</button>
  );

  // The revealed round that settled on no card already offers Vote again as
  // its primary; a second Vote again in the menu would repeat it.
  const isVoteAgainShown = Boolean(env.revealed && current && !(acceptedThisRound && current.estimate) && !hero?.save && !nextStoryButton);
  // The drafting table is tucked and inert, so its round controls stay out of
  // the menu until the drafts are parked or adopted.
  const isRoundMenuOpen = isFacilitator && !ended && !isDraftingOnTable;
  const roundItems: ReactNode[] = [];
  // A phone has one row for the story's controls, so Split rides in the round menu.
  if (phone && current && canSplitCurrent && parkedDraftCount === 0) {
    roundItems.push(<button key="split" className={menuItem + " min-h-[44px]"} onClick={() => setDraftingParentId(current.id)}>Split this story</button>);
  }
  if (isRoundMenuOpen && current) {
    if (current.parentId) {
      roundItems.push(
        <button key="set-estimate" className={menuItem + " min-h-[44px]"} onClick={() => {setEstimateCard(""); setEstimateEditor(current);}}>Set estimate</button>,
        <button key="change-scope" className={menuItem + " min-h-[44px]"} onClick={() => {setScopeTitle(current.title);setScopeNotes(current.notes);setScopeEditor({story:current,round:st.roundVersion});}}>Change scope</button>,
      );
    }
    if (leaveUnestimated) roundItems.push(<Fragment key="leave">{leaveUnestimated}</Fragment>);
    if (!isVoteAgainShown) {
      roundItems.push(
        <button key="reset" className={menuItem} aria-disabled={isAnswerPending || undefined} onClick={() => reviewReset()}>
          Vote again
        </button>,
      );
    }
  }

  const roundSettings = isRoundMenuOpen && !demo && (
    <span role="group" aria-label="Round settings" className="flex flex-col">
      <RoundSwitch
        label="Auto-reveal"
        isOn={st.autoReveal}
        onToggle={() => run(() => action(env.id, "config", { autoReveal: !st.autoReveal }), { retry: true })}
      />
      <RoundSwitch
        label="Wait for absent voters"
        isOn={st.openVoting}
        describedBy="open-voting-hint"
        onToggle={() => run(() => action(env.id, "config", { openVoting: !st.openVoting }), { retry: true })}
      />
      {/* The one thing people get wrong about this switch: it is not a
          second Reveal. Say so where a screen reader will read it with
          the switch, and in sight while it is on. */}
      <span id="open-voting-hint" className="max-w-60 px-3 pb-1 text-xs text-(color:--tt-ink-mute)">
        When on, auto-reveal also waits for people who stepped away.
      </span>
    </span>
  );

  // Everything that is not the round's next move lives behind one button:
  // the strip used to spend two rows on controls a facilitator touches a
  // few times a session.
  const roomMenuShown = !ended && (roundItems.length > 0 || Boolean(roundSettings));
  const roomMenu = (
    <>
      <PluginChrome slot="export-menu" env={env} />
      {roomMenuShown && (
        <ActionMenu
          label="Round actions"
          triggerClassName={buttonQuiet + " touch-hit inline-flex items-center gap-2"}
          trigger={<><span>Round</span><MoreGlyph /></>}
        >
          {(close) => (
            <>
              {roundItems.length > 0 && (
                <div role="group" aria-label="This round" className="flex flex-col" onClick={close}>
                  {roundItems}
                </div>
              )}
              {roundSettings && (
                <>
                  {roundItems.length > 0 && <MenuDivider />}
                  {roundSettings}
                </>
              )}
            </>
          )}
        </ActionMenu>
      )}
    </>
  );

  const isPeeking = Boolean(fan && current && !isCurrentInFan);
  // In a split the on-table slip is the ticket; the round controls ride in the header.
  const isTicketInRail = Boolean(fan && current && !ended && !isDraftingOnTable && current.parentId === fan.parent.id);
  const isNowCardShown = Boolean(fan && current && !ended && !isDraftingOnTable && !isTicketInRail);
  const canParkDrafts = canWriteSplit && isDraftingOnTable && Boolean(fan?.drafted.length);
  const canGoBackToTable = isPeeking || canParkDrafts;
  // An ended room keeps the header tools: Invite and the export stay useful.
  const claim = (
    <FacilitatorClaim
      env={env}
      isFacilitator={isFacilitator}
      guest={guest}
      compact={phone && Boolean(current) && !ended}
      onClaim={() => run(() => api("POST", `/api/sessions/${env.id}/facilitator/claim`))}
    />
  );
  const toolbar = (
    <RoomToolbar
      kind="poker"
      presentHref={`/session/${env.id}/present?kind=poker`}
      canManage={isFacilitator && !ended}
      canExport={!guest && !demo}
      canHandOff={canManagePeople}
      people={people}
      present={!demo}
      menuLabel={roomMenuShown ? "Room" : undefined}
      settings={
        isRoundMenuOpen && !demo && (
          <button
            type="button"
            role="menuitemcheckbox"
            className={menuItem}
            aria-checked={st.antics ?? false}
            onClick={() => run(() => action(env.id, "config", { antics: !st.antics }), { retry: true })}
          >
            Table effects
            <MenuSwitch />
          </button>
        )
      }
      onAction={(a) => {
        if (a === "csv") void downloadCSV();
        else if (a === "handoff") setPeopleView("handoff");
        else if (a === "end") setConfirmEnd(true);
      }}
    />
  );
  // During a round, and always on a phone, the split's quieter controls fold into one menu so the table keeps the screen.
  // Folded, the split names its waiting drafts wherever it can be opened from.
  const draftCue = fan && isSplitCollapsed && fan.drafted.length ? ` · ${draftStoriesText(fan.drafted.length)}` : "";
  const splitToggleButton = fan && canCollapseSplit && (
    <button
      type="button"
      className={buttonQuiet + " min-h-[44px]"}
      aria-expanded={!isSplitCollapsed}
      aria-controls={`story-tree-${fan.parent.id}`}
      ref={splitToggle}
      data-neutral-control=""
      onClick={() => showSplit(isSplitCollapsed)}
    >
      {isSplitCollapsed ? `Show the split${draftCue}` : "Hide the split"}
    </button>
  );
  const splitExtras = fan && (
    <>
      {isSplitCollapsed && canWriteSplit && fan.removed.length > 0 && (
        <button
          type="button"
          className={buttonQuiet + " min-h-[44px]"}
          aria-label={`Show the split and its ${fan.removed.length === 1 ? "1 removed story" : `${fan.removed.length} removed stories`}`}
          onClick={() => {
            showSplit(true);
            window.setTimeout(() => focusNeutral([splitToggle.current]), 0);
          }}
        >
          {fan.removed.length} removed
        </button>
      )}
      {canWriteSplit && fan.isAdopted && fan.drafted.length === 0 && draftingParentId !== fan.parent.id && (
        <button type="button" className={buttonQuiet + " min-h-[44px]"} onClick={() => setDraftingParentId(fan.parent.id)}>
          Add stories
        </button>
      )}
    </>
  );
  const isSplitExtrasShown = Boolean(fan && canWriteSplit && fan.isAdopted);
  const stripActions = fan && (
    <>
      {(!phone || !isSplitExtrasShown) && splitToggleButton}
      {(phone || isSplitCollapsed) && isSplitExtrasShown ? (
        <ActionMenu
          label={`Split${draftCue} options`}
          triggerClassName={buttonQuiet + " touch-hit inline-flex items-center gap-2"}
          trigger={<><span>Split{draftCue}</span><MoreGlyph /></>}>
          {(close) => (
            <div className="flex flex-col" onClick={close}>
              {phone && splitToggleButton}
              {splitExtras}
            </div>
          )}
        </ActionMenu>
      ) : (
        splitExtras
      )}
      <span ref={setUndoSlot} className="contents" />
      {canGoBackToTable && (
        <button type="button" className={buttonQuiet + " min-h-[44px]"} onClick={goBackToTable}>
          Back to the table
        </button>
      )}
      {canWriteSplit && fan.isAdopted && current?.id !== fan.parent.id && canRefreshTotal(fan, st.deck) && (
        <button
          type="button"
          className={buttonQuiet + " min-h-[44px]"}
          data-pending={(isAnswerPending && status === "live") || undefined}
          aria-disabled={isAnswerPending || undefined}
          onClick={() => void recordTotalFor(fan)}
        >
          Refresh the total: {storyTotal(fan, st.deck)}
        </button>
      )}
      {canWriteSplit &&
        questionFan?.parent.id !== fan.parent.id &&
        current?.id !== fan.parent.id &&
        isParentEstimateEligible(fan) && (
          <button
            type="button"
            data-parent-estimate-control
            className={buttonQuiet + " min-h-[44px]"}
            onClick={() => setReopenedQuestionParentId(fan.parent.id)}
          >
            Estimate {fan.parent.ref || storyName(fan.parent)}
          </button>
        )}
    </>
  );

  const parentQuestion = questionFan && (
    <section
      ref={questionSection}
      role="group"
      aria-labelledby="parent-estimate-question"
      tabIndex={-1}
      data-fan-item="question"
      data-split-now=""
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        void leaveParentUnestimated(questionFan);
      }}
    >
      <div className="grid gap-2 px-5 py-4">
        <p id="parent-estimate-question" className="text-[15px] font-bold">
          {questionText}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {questionTotal !== null && (
            <button
              type="button"
              data-lead={lead === "question" || undefined}
              className={leadClass(lead === "question") + " min-h-[44px]"}
              data-pending={(isAnswerPending && status === "live") || undefined}
              aria-disabled={isAnswerPending || undefined}
              onClick={() => void recordTotalFor(questionFan)}
            >
              Use the total: {questionTotal}
            </button>
          )}
          <button
            type="button"
            data-lead={(lead === "question" && questionTotal === null) || undefined}
            className={(lead === "question" && questionTotal === null ? buttonLead : buttonQuiet) + " min-h-[44px]"}
            data-pending={(isAnswerPending && status === "live") || undefined}
            aria-disabled={isAnswerPending || undefined}
            onClick={() => {
              if (isAnswerInFlight.current) return;
              setReopenedQuestionParentId(null);
              requestDeal(questionFan.parent);
            }}
          >
            Estimate {questionParentLabel} with the team
          </button>
          <button
            ref={leaveChoice}
            type="button"
            className={buttonQuiet + " min-h-[44px]"}
            data-pending={(isAnswerPending && status === "live") || undefined}
            aria-disabled={isAnswerPending || undefined}
            onClick={() => void leaveParentUnestimated(questionFan)}
          >
            Leave it without an estimate
          </button>
        </div>
      </div>
    </section>
  );

  const resultsPanel = results && (
    <div ref={resultsArea} data-poker-results>
      <ResultsPanel
        results={results}
        deck={st.deck.values}
        still={revealedOnLoad.current}
        seats={seated.length}
        vote={{
          votes: Object.fromEntries(votes),
          voterIds: seated.map((p) => p.userId),
          me: me.id,
          ordinal: st.deck.ordinal,
          person: (id) => {
            const p = env.participants.find((q) => q.userId === id);
            return { name: safeDisplayName(p?.name ?? "someone"), hue: p?.avatarHue ?? 0, icon: p?.avatarIcon };
          },
        }}
      />
    </div>
  );
  const isTableTucked = isDraftingOnTable;
  const isEmptyTableShown = !current && !ended && !fan;
  const isTableAreaShown = Boolean((current && !ended) || isEmptyTableShown || (results && !ended));
  // One table. Before a story is dealt it keeps the seats and drops the
  // cards, so the room shows who is here without looking like a round.
  const roomTable = (hasRound: boolean) => (
    <Table
      seated={seated}
      spectators={spectators}
      online={online}
      votedUserIds={hasRound ? (current?.votedUserIds ?? []) : []}
      votes={hasRound ? votes : new Map()}
      revealed={hasRound && env.revealed}
      consensus={hasRound && (results?.consensus ?? false)}
      facilitatorId={env.facilitatorId}
      meId={me.id}
      status={status}
      kicked={hasRound ? kicked : null}
      onRemove={hasRound && canManagePeople ? (person) => setRemoveId(person.userId) : undefined}
      antics={hasRound && (st.antics ?? false)}
      roundVersion={st.roundVersion ?? 0}
      deck={st.deck.values}
      hasRound={hasRound}
      center={hasRound && !ended ? resultsPanel : undefined}
      waiting={
        !hasRound || ended || env.revealed
          ? undefined
          : !isFacilitator
          ? // A member hears only about themselves: who else is slow is the facilitator's business.
            waitingOnMe && "Waiting on you"
          : // Deliberately not a live region: the cue line already announces
            // "n of m voted" on every change.
            waitingOn.length > 0 &&
            `Waiting on ${listNames(waitingOn.length > 5 ? [...waitingOn.slice(0, 5), `${waitingOn.length - 5} more`] : waitingOn)}${
              tally.away > 0 ? ` · ${awayNames.length === 1 ? `${awayNames[0]} is away` : `${tally.away} away`}` : ""
            }`
      }
    />
  );

  return (
    // The hand's reserve (measured; 9rem before the first measure) is on the page, not the left column: the story queue is a sibling
    // of that column and stacks below it on a phone, so with the reserve on
    // the column alone, tabbing into the queue put focus under the fixed hand
    // tray (WCAG 2.2 AA 2.4.11).
    <div
      data-world="tabletop"
      data-room-leaving={exiting || undefined}
      inert={exiting}
      style={handHeight === null ? undefined : ({ "--hand-reserve": `${docked ? 0 : handHeight}px` } as CSSProperties)}
      className={`flex flex-col gap-6 pb-[calc(var(--hand-reserve,9rem)+1.25rem)] lg:pb-0 lg:flex-row lg:flex-wrap lg:items-start p-5 pl-[max(1.25rem,var(--safe-left))] pr-[max(1.25rem,var(--safe-right))] sm:p-7 sm:pl-[max(1.75rem,var(--safe-left))] sm:pr-[max(1.75rem,var(--safe-right))]`}
      onFocusCapture={(event) => {
        lastFocused.current = event.target;
      }}
      onKeyDownCapture={swallowHeldActivation}
    >
      {phone && !ended && (
        <div role="group" aria-label="Pane" data-pane-seg="" className="flex gap-1">
          {(["table", "queue"] as const).map((p) => (
            <button key={p} type="button" className={buttonQuiet + " flex-1"} aria-pressed={pane === p} onClick={() => setPane(p)}>
              {p === "table" ? "Table" : "Queue"}
            </button>
          ))}
          {people && <button type="button" className={buttonQuiet} onClick={people.open}>People · {people.count}</button>}
        </div>
      )}
      {csvFailed && !guest && !demo && (
        <div role="alert" className="tt-alert w-full">
          Couldn’t download the CSV.{" "}
          <button type="button" className={buttonQuiet} onClick={() => void downloadCSV()}>Retry download</button>
          <button type="button" className={buttonQuiet} onClick={() => setCSVFailed(false)}>Dismiss</button>
        </div>
      )}
      {phone && fail?.where === "deal" && (
        <div className="w-full">
          <ErrorRow fail={fail} onDismiss={() => setFail(null)} onRetry={fail.retry && (() => void run(fail.retry!, { where: "deal", retry: true, what: fail.what }))} />
        </div>
      )}
      <div ref={stage} hidden={phone && !ended && !overlap && pane === "queue"} data-fan-scope className="relative flex min-w-0 w-full flex-1 flex-col gap-5 lg:basis-[560px]">
        {!ended && (
        <header
          data-fan-item="strip"
          data-fan-strip={fan ? "slim" : "ticket"}
          data-fan-origin=""
          className={"flex flex-wrap items-center gap-x-4 px-5 max-[760px]:flex-col max-[760px]:items-stretch " + (fan ? "gap-y-1 py-2" : "gap-y-4 py-4")}
        >
          {fan ? <><SplitStrip fan={fan} />{savedLine}</> : storyOnTable}

          <div data-strip-acts="" className="ml-auto flex min-w-0 flex-wrap items-center gap-2 max-[760px]:ml-0 max-[760px]:empty:hidden">
            {stripActions}
            {/* A phone shows the table pane, not the queue: the next Deal leads
                here, at the top, unless a split's own Next story already does. */}
            {phone && !current && !fan && dealNext && (
              <button type="button" data-lead={lead === "deal" || undefined} className={leadClass(lead === "deal") + " min-w-0 max-w-full"} onClick={() => requestDeal(dealNext)}>
                <span className="min-w-0 text-left [overflow-wrap:anywhere]">Deal {dealNext.title || dealNext.ref || "the next story"}</span>
              </button>
            )}
            {!fan && roundVerdict && !phone && (
              // On a phone the verdict takes its own row before and after the
              // reveal, so Reveal turning into Save never re-wraps the header.
              <span className="contents max-sm:flex max-sm:w-full max-sm:flex-wrap max-sm:gap-2" data-round-verdict>
                {roundVerdict}
              </span>
            )}
            {isTicketInRail && current && (
              <section ref={nowOnTable} tabIndex={-1} aria-label="On the table" data-fan-item="now" className="flex flex-wrap items-center gap-2">
                <h2 ref={tableHeading} tabIndex={-1} className="sr-only">{current.title || current.ref || "ad hoc round"}</h2>
                {currentOrdinal >= 0 && currentFamily && <p className="sr-only">{`${currentOrdinal + 1} of ${currentFamily.planning.length}`}</p>}
                {roundVerdict && !phone && <span className="contents" data-round-verdict>{roundVerdict}</span>}
                {roomMenu}
              </section>
            )}
            {!isNowCardShown && !isTicketInRail && roomMenu}
            {!ended && toolbar}
          </div>
        </header>
        )}

        {fan && !ended && (
          <StoryTree
            key={fan.parent.id}
            env={env}
            parentId={fan.parent.id}
            canEdit={canWriteSplit}
            status={status}
            isComposerRequested={draftingParentId === fan.parent.id}
            isMotionHeld={isMotionHeld}
            canPublish={isFacilitator && !getBearer()}
            refresh={room.refresh}
            refreshError={room.refreshError}
            onRetryRefresh={room.retryRefresh}
            onReflow={reflowFan}
            onDeal={requestDeal}
            onLeadChange={setTreeLeads}
            mayLead={!overlap}
            estimateCards={st.deck.values.filter(card => card !== "?" && card !== "coffee")}
            onSetEstimate={async (story, estimate) => {
              try {
                await action(env.id, "story", estimateRequest(story, estimate, st, env.revealed));
                say("Estimate set by the facilitator");
                return "";
              } catch (problem) {
                if (problem instanceof ApiError && problem.status === 409) void room.refresh().catch(() => undefined);
                return errorText(problem);
              }
            }}
            onComposerClose={() => {
              focusOwed.current = true;
              window.setTimeout(() => {
                focusOwed.current = false;
              }, FOCUS_HANDOFF_MS);
              setDraftingParentId(null);
              if (!fan.isAdopted) setPeekedParentId((pinned) => (pinned === fan.parent.id ? null : pinned));
            }}
            onRetainChange={(isRetained, isRenaming = false) => {
              setRetainedDraft(isRetained);
              setRenameHeld(isRenaming);
            }}
            onStoryAdded={() => {
              const parentId = fan.parent.id;
              if (!hasParkedDrafts(latestState.current.stories.find((story) => story.id === parentId))) return;
              setContinuingParentId(parentId);
              void setDraftsParked(parentId, false);
            }}
            onBackToTable={canGoBackToTable ? goBackToTable : undefined}
            undoSlot={undoSlot}
            isCollapsed={isSplitCollapsed}
            onUndoStart={() => setPeekedParentId(fan.parent.id)}
            onUndone={() => {
              setDraftingParentId(null);
              setPeekedParentId(null);
              setRetainedDraft(false);
              setUndoneParentId(fan.parent.id);
              undoneFocus.current = fan.parent.id;
              window.setTimeout(() => {
                undoneFocus.current = null;
              }, FOCUS_HANDOFF_MS);
            }}
          />
        )}

        {(fail?.where === "room" || (!phone && fail?.where === "deal")) && (
          <ErrorRow
            fail={fail}
            onDismiss={() => setFail(null)}
            onRetry={fail.retry && (() => { void run(fail.retry!, { where: fail.where, retry: true, what: fail.what }); })}
          />
        )}

        {(ended || overlap) && (
          <div data-summary-slot className={overlap ? "absolute inset-x-0 top-0 z-10" : undefined}>
          <PokerSummary
            env={env}
            stories={planningStories}
            // What the summary keeps from a guest (export, space, reopen, Jira) is what a demo lacks.
            guest={guest || demo}
            isFacilitator={isFacilitator}
            jiraWrite={jiraWrite}
            onDownload={() => void downloadCSV()}
            announce={justEnded}
            enter={exit !== "none"}
            ready={!exiting}
            lead={lead === "summary"}
            tools={ended ? toolbar : undefined}
            onReopen={() => run(() => api("POST", `/api/sessions/${env.id}/reopen`))}
          />
          </div>
        )}

        {/* A phone docks the claim in the hand, so your seat stays above it. */}
        {!(phone && current && !ended) && claim}

        {isNowCardShown && (
          <section ref={nowOnTable} tabIndex={-1} aria-label="On the table" data-fan-item="now" data-fan-enter="rise" data-split-now="">
            <div className="flex flex-wrap items-center gap-4 px-5 py-4">
              {storyOnTable}
              <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2" data-round-verdict={roundVerdict ? "" : undefined}>
                {!phone && roundVerdict}
                {roomMenu}
              </div>
            </div>
          </section>
        )}

        {parentQuestion}

        {/* A finished split with nothing queued: a phone has no queue beside it, so Add a story leads here (#1270). */}
        {phone && fan && !current && !ended && !questionFan && !nextStory && lead === "deal" && (
          <section aria-label="On the table" data-fan-item="now" data-split-now="">
            <div className="flex flex-wrap items-center gap-4 px-5 py-4">
              <p className="flex-1 text-[15px] font-semibold text-(color:--tt-ink-mute)">{queueDealIds(queue, st.currentStoryId).length > 0 ? "More to deal in the queue" : "Nothing left to deal"}</p>
              {tableAdd}
            </div>
          </section>
        )}
        {fan && !current && !ended && !questionFan && nextStoryButton && isFacilitator && (
          <section tabIndex={-1} aria-label="On the table" data-fan-item="now" data-split-now="">
            <div className="flex flex-wrap items-center gap-4 px-5 py-4">
              <p className="flex-1 text-[15px] font-semibold text-(color:--tt-ink-mute)">No story on the table</p>
              <span className="contents" data-round-verdict>
                {nextStoryButton}
              </span>
            </div>
          </section>
        )}

        {isTableAreaShown && (
        <div data-tuck="" className="flex flex-col gap-5" data-tucked={isTableTucked || undefined} inert={isTableTucked}>
        {current && !ended ? (
          <><Felt>{roomTable(true)}</Felt><TouchHint /></>
        ) : isEmptyTableShown ? (
          <>
            {(seated.length > 0 || spectators.length > 0) && <><Felt>{roomTable(false)}</Felt><TouchHint /></>}
            {phone && isFacilitator && !ended && !dealNext && (
              <div className="order-first flex flex-col items-center gap-2">{tableAdd}</div>
            )}
            <EmptyTable
              heading={!isFacilitator ? `Waiting on ${facilitatorName}` : st.stories.length === 0 ? "Deal the first story" : "Nothing on the table"}
              body={
                !isFacilitator
                  ? "Your hand opens as soon as a story is dealt. Nothing to do until then."
                  : st.stories.length === 0
                  ? "Add a story to the queue and start pointing. Keep the numbers wherever you already track them."
                  : dealNext
                  ? "Pick a story from the queue and the table opens for votes."
                  : "Every story has an estimate. Add a story to keep going."
              }
              footnote={
                isFacilitator && st.stories.length === 0
                  ? "No ticket number needed — name it in a word and read the result off the table."
                  : undefined
              }
              actions={
                !phone && isFacilitator && !ended && st.stories.length === 0 ? tableAdd : undefined
              }
            />
          </>
        ) : null}

        </div>
        )}

        {current && !ended && (
          // Fixed on a phone so the hand stays thumb-reachable while the
          // story queue scrolls beneath the column; sticky inside lg where
          // the aside sits beside us and the document tail is short.
          <div ref={measureHand} onFocus={() => (handHadFocus.current = true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) handHadFocus.current = false; }} data-poker-hand data-tucked={isTableTucked || undefined} inert={isTableTucked} className={(docked ? "static" : "fixed inset-x-0 bottom-0 z-10") + " bg-(--tt-ground) pt-2 pb-[var(--safe-bottom)] pl-[max(0px,var(--safe-left))] pr-[max(0px,var(--safe-right))] lg:static lg:inset-x-auto lg:z-20 lg:bg-transparent lg:pb-0" + (docked ? "" : " lg:sticky lg:bottom-0")}>
            {phone && claim}
            {env.revealed && handGone ? (
              <div style={{ animation: "dock-in 240ms var(--ease-settle) both" }}>
                <HandStrip played={myVote} spectating={self?.spectator ?? false} takeFocus={focusAtReveal.current || handHadFocus.current} />
                {phone && roundVerdict && (
                  <div data-dock-act="" className="flex flex-wrap items-center justify-center gap-2 px-3 pt-2">
                    {roundVerdict}
                  </div>
                )}
              </div>
            ) : (
            // While it leaves, the hand is the one you last saw, exactly: the
            // reveal's own changes (no pick, "Votes revealed") never show in it.
            <div inert={env.revealed} style={env.revealed ? { animation: `${phone ? "hand-drop" : "hand-leave"} ${HAND_LEAVE_MS}ms ease-in both` } : undefined}>
            <Hand
              {...(env.revealed ? leavingHand.current : handView)}
              action={phone && !env.revealed ? roundVerdict : undefined}
              compact={isFacilitator && compact}
              onCompact={isFacilitator && !demo ? () => {
                setCompact(!compact);
                try { sessionStorage.setItem(compactKey, compact ? "0" : "1"); } catch { /* tab storage unavailable */ }
              } : undefined}
              onPick={(v) => (pick === v ? undefined : castVote(v))}
              onToggleSpectate={() =>
                void run(() =>
                  api("POST", `/api/sessions/${env.id}/spectator`, { on: !(self?.spectator ?? false) }),
                )
              }
            />
            </div>
            )}
            {/* The verdict, the lead, stays in view while the old hand drops away under it (#1325), its edge clear of the screen bottom. */}
            {phone && env.revealed && !handGone && roundVerdict && (
              <div data-dock-act="" className="relative z-[1] flex flex-wrap items-center justify-center gap-2 bg-(--tt-ground) px-3 py-2">
                {roundVerdict}
              </div>
            )}
          </div>
        )}
      </div>

      {/* An ended phone room reads its stories once, in the summary above. */}
      <div className="contents" hidden={phone && (ended || pane === "table")}>
      <StoryQueue
        sessionId={env.id}
        stories={planningStories}
        queue={queue}
        currentStoryId={ended || overlap ? null : st.currentStoryId}
        leadDeal={lead === "deal" && (!phone || pane === "queue")}
        // With no Deal drawn, the queue's Add story leads; a desktop's empty table has its own.
        leadAdd={lead === "deal" && (phone ? pane === "queue" : st.stories.length > 0)}
        ended={ended || overlap}
        shownSplitId={ended || overlap ? null : (fan?.parent.id ?? null)}
        onShowSplit={(parent) => {
          setUndoneParentId(null);
          setPeekedParentId(parent.id);
        }}
        onContinueSplit={(parent) => void setDraftsParked(parent.id, false)}
        isFacilitator={isFacilitator && !ended && !overlap}
        paused={status !== "live"}
        orgSlug={env.orgSlug}
        jiraWrite={jiraWrite}
        canAdd={!demo}
        dealBlocked={roundUnfinished}
        onReturnToTable={() => {
          setPane("table");
          requestAnimationFrame(() => (tableHeading.current ?? nowOnTable.current)?.focus());
        }}
        onQuickRound={async draft => {
          await action(env.id, "add-and-deal", {...draft, expectedCurrentStoryId: st.currentStoryId ?? "", expectedRoundVersion: st.roundVersion});
          setPane("table");
          oweTableFocus();
        }}
        composing={isComposingStory}
        onComposingChange={setComposingStory}
        onDeal={requestDeal}
        fail={fail?.where === "queue" ? fail : null}
        onFail={(msg, retry) => setFail({ where: "queue", msg, retry })}
        onDismiss={() => setFail(null)}
      />
      </div>

      {/* Plugin UI, each in its own sandboxed frame. Frames are marked inert
          while a modal is open so focus cannot tab underneath the overlay. */}
      <p key={announceKey} aria-live="polite" className="sr-only" data-question-announcement="">
        {questionAnnouncement}
      </p>
      <PluginPanels env={env} selfId={me.id} modalOpen={Boolean(confirmEnd || confirmReset || peopleView || confirmRemove || dealReview || estimateEditor || scopeEditor)} />

      {dealReview && (
        <Modal title={dealReview.story.votedUserIds.length > 0 ? `Start a fresh round on ${storyName(dealReview.story)}?` : "Review next child round"} onClose={() => setDealReview(null)}>
          {dealReview.story.votedUserIds.length > 0 ? (
            <p className="mt-2 text-sm text-(color:--tt-ink-soft)">
              {storyName(dealReview.story)} still holds votes from an earlier round. They are cleared when it is dealt;
              every other story keeps its votes and its estimate.
            </p>
          ) : (
            <p className="mt-2 text-sm text-(color:--tt-ink-soft)">
              {dealReview.story.parentId && <>Parent: {reviewParent?.title || reviewParent?.ref || "Original ticket"}. </>}
              {dealReview.story.title} will be on the table. Earlier votes stay with their story and are never transferred.{" "}
              Only this child is dealt; sibling estimates and parent history stay independent.
            </p>
          )}
          {fail?.where === "review" && <ErrorRow fail={fail} onDismiss={() => setFail(null)} />}
          <div className="mt-5 flex flex-wrap gap-2">
            <button data-autofocus className={buttonQuiet + " min-h-[44px]"} onClick={() => setDealReview(null)}>
              {current ? "Keep working on this round" : "Cancel"}
            </button>
            <button data-lead={(isFacilitator && !ended && status === "live") || undefined} className={(isFacilitator && !ended && status === "live" ? buttonLead : buttonPrimary) + " min-h-[44px]"} disabled={!isFacilitator || ended || status !== "live"} onClick={async () => { if (await deal(dealReview.story, true, dealReview)) setDealReview(null); }}>{dealReview.story.votedUserIds.length > 0 ? "Start fresh round" : "Switch to children"}</button>
          </div>
        </Modal>
      )}
      {estimateEditor && (
        <Modal title={`Set estimate for ${estimateEditor.title || estimateEditor.ref}`} onClose={() => setEstimateEditor(null)}>
          <p className="mt-2 text-sm text-(color:--tt-ink-soft)">
            This records the estimate as set by the facilitator, not as a team vote.
          </p>
          {estimateEditor.id === st.currentStoryId && !env.revealed && (
            <p className="mt-2 text-sm text-(color:--tt-ink-soft)">This round ends when you accept. Its votes are discarded.</p>
          )}
          <label className="mt-4 block text-sm">
            Estimate card
            <select className={inputClass + " mt-2 min-h-[44px]"} value={estimateCard} onChange={e => setEstimateCard(e.target.value)}>
              <option value="">Choose a card</option>
              {st.deck.values.filter(v => v !== "?" && v !== "coffee").map(v => <option key={v} value={v}>{faceOf(v)}</option>)}
            </select>
          </label>
          {fail?.where === "room" && <ErrorRow fail={fail} onDismiss={() => setFail(null)} />}
          <div className="mt-5 flex flex-wrap gap-2">
            <button className={buttonQuiet + " min-h-[44px]"} onClick={() => setEstimateEditor(null)}>Cancel</button>
            <button
              data-lead=""
              className={buttonPrimary + " min-h-[44px]"}
              disabled={!estimateCard || !isFacilitator || ended || status !== "live"}
              onClick={async () => {
                if (await run(() => action(env.id, "story", estimateRequest(estimateEditor, estimateCard, st, env.revealed)), { refreshOnConflict: true })) { setEstimateEditor(null); say("Estimate set by the facilitator"); }
              }}
            >
              Accept estimate
            </button>
          </div>
        </Modal>
      )}
      {scopeEditor && current && (
        <Modal title={`Review scope for ${scopeEditor.story.title || scopeEditor.story.ref}`} onClose={() => setScopeEditor(null)}>
          <p className="mt-2 text-sm text-(color:--tt-ink-soft)">
            Changing the title or notes restarts this child's voting round. A previous accepted estimate remains
            Needs review until deliberately accepted again.
          </p>
          <label className="mt-4 block text-sm">
            Title
            <input className={inputClass + " mt-2 min-h-[44px]"} maxLength={200} value={scopeTitle} onChange={e => setScopeTitle(e.target.value)} />
          </label>
          <label className="mt-4 block text-sm">
            Notes
            <textarea className={inputClass + " mt-2 min-h-[44px]"} maxLength={2000} value={scopeNotes} onChange={e => setScopeNotes(e.target.value)} />
          </label>
          {fail?.where === "room" && <ErrorRow fail={fail} onDismiss={() => setFail(null)} />}
          <div className="mt-5 flex flex-wrap gap-2">
            <button className={buttonQuiet + " min-h-[44px]"} onClick={() => setScopeEditor(null)}>Cancel</button>
            <button
              data-lead=""
              className={buttonPrimary + " min-h-[44px]"}
              disabled={!scopeTitle.trim() || !isFacilitator || ended}
              onClick={async () => {
                if (await run(() => action(env.id, "story", {
                  storyId: scopeEditor.story.id, title: scopeTitle, notes: scopeNotes,
                  expectedRevision: scopeEditor.story.contentRevision, scopeRestart: true,
                  expectedCurrentStoryId: scopeEditor.story.id, expectedRoundVersion: scopeEditor.round,
                }))) { setScopeEditor(null); say("Scope changed — fresh round; previous estimate needs review"); }
              }}
            >
              Change scope and restart review
            </button>
          </div>
        </Modal>
      )}
      {peopleView && (
        <PokerPeople
          env={env}
          votes={current?.votedUserIds}
          handoffOnly={peopleView === "handoff"}
          onRemove={setRemoveId}
          onClose={() => setPeopleView(null)}
        />
      )}
      {confirmEnd && (
        <ConfirmDialog
          title="End this room?"
          action="End room"
          cancel="Keep playing"
          onCancel={() => setConfirmEnd(false)}
          onConfirm={() => void endRoom()}
        >
          {demo ? (
            "This ends the round for everyone at the table and shows what you estimated."
          ) : (
            <>
              This ends the round for everyone at the table right now. The results stay in{" "}
              the space and you can reopen the room afterwards.
            </>
          )}
        </ConfirmDialog>
      )}

      {confirmRemove && (
        <RemoveParticipant
          key={confirmRemove.userId}
          target={confirmRemove}
          sessionId={env.id}
          onClose={() => setRemoveId(null)}
          onRemoved={() => say(`${safeDisplayName(confirmRemove.name)} is out of the room`)}
        />
      )}

      {confirmReset && (
        <ConfirmDialog
          title="Vote again on this story?"
          action="Vote again"
          cancel="Keep votes"
          onCancel={() => setConfirmReset(null)}
          onConfirm={() => {
            setConfirmReset(null);
            void reset(confirmReset);
          }}
        >
          Start a fresh round on {current && storyName(current)}? This clears {confirmReset.expectedVoteCount} {confirmReset.revealed ? "revealed" : "submitted"} {confirmReset.expectedVoteCount === 1 ? "vote" : "votes"}. You can’t undo this.
        </ConfirmDialog>
      )}
    </div>
  );

  async function answerOnce(send: () => Promise<unknown>) {
    const isAlreadyAnswering = isAnswerInFlight.current;
    if (isAlreadyAnswering) return;
    isAnswerInFlight.current = true;
    setAnswerPending(true);
    try {
      await send();
    } finally {
      isAnswerInFlight.current = false;
      setAnswerPending(false);
    }
  }

  function requestDeal(story: Story) {
    if (!isFacilitator || ended || status !== "live" || isAnswerInFlight.current) return;
    const switchingParent = story.parentId === current?.id && (!env.revealed || current?.acceptedRoundVersion !== st.roundVersion);
    const isTicketThatWasSplit = !story.parentId && (story.planningRole === "context" || (story.splitRevision ?? 0) > 0);
    if (isTicketThatWasSplit && story.votedUserIds.length > 0) { setDealReview({story,round:st.roundVersion,currentId:st.currentStoryId}); return; }
    if (story.parentId && (story.votedUserIds.length > 0 || switchingParent)) { setDealReview({story,round:st.roundVersion,currentId:st.currentStoryId}); return; }
    if (roundUnfinished && !story.parentId && !isTicketThatWasSplit) {
      setPane("table");
      oweTableFocus();
      say("Save or leave the current round first");
      return;
    }
    void deal(story,false);
  }

  async function deal(story: Story, reviewed: boolean, snapshot?: {round: number | undefined; currentId: string | null}) {
    if (!isFacilitator || ended || status !== "live") return false;
    const body = reviewed ? {storyId:story.id,freshRound:story.votedUserIds.length > 0,switchToChildren:true,expectedCurrentStoryId:snapshot?.currentId ?? st.currentStoryId ?? "",expectedRoundVersion:snapshot?.round ?? st.roundVersion} : {storyId:story.id,...(!demo && !story.parentId && !story.splitRevision ? {requireFinished:true} : {}),expectedCurrentStoryId:st.currentStoryId ?? "",expectedRoundVersion:st.roundVersion};
    if (isAnswerInFlight.current) return false;
    let isDealt = false;
    await answerOnce(async () => {
      // A reviewed deal answers in its dialog; any other deal above both phone
      // panes, so switching panes never hides it (#1183).
      isDealt = await run(async () => {
        await action(env.id, "select", body);
        if (!story.parentId && !hasRetainedDraft) {
          setDraftingParentId(null);
          setPeekedParentId(null);
        }
        setPane("table");
        oweTableFocus();
      }, { where: reviewed ? "review" : "deal", retry: true, what: `deal ${storyName(story)}` });
    });
    return isDealt;
  }

  async function recordTotalFor(target: NonNullable<typeof fan>) {
    const total = storyTotal(target, st.deck);
    if (total === null) return;
    await answerOnce(async () => {
      const isSaved = await run(() => action(env.id, "parent-estimate", parentTotalRequest(target, total)), { refreshOnConflict: true });
      if (!isSaved && !(await isParentAnswerRecorded(target.parent.id, true))) return;
      setReopenedQuestionParentId(null);
      say(`${target.parent.ref || storyName(target.parent)} estimated at ${total} · Sum of parts`);
    });
  }

  async function leaveParentUnestimated(target: NonNullable<typeof fan>) {
    if (!isParentEstimateDue(target)) {
      setReopenedQuestionParentId(null);
      return;
    }
    await answerOnce(async () => {
      const isSaved = await run(() => action(env.id, "parent-estimate", parentDeclineRequest(target)), { refreshOnConflict: true });
      if (isSaved || (await isParentAnswerRecorded(target.parent.id, false))) setReopenedQuestionParentId(null);
    });
  }

  async function isParentAnswerRecorded(parentId: string, isTotalExpected: boolean) {
    const refreshed = await room.refresh().catch(() => null);
    const parent = refreshed?.state.stories.find((story) => story.id === parentId);
    const isRecorded = Boolean(
      parent &&
        parent.parentEstimateAnsweredRevision === (parent.splitRevision ?? 0) &&
        (!isTotalExpected || (parent.estimateProvenance === "story-total" && !parent.estimateNeedsReview)),
    );
    if (isRecorded) setFail(null);
    return isRecorded;
  }

  function oweTableFocus() {
    const hasLostFocus = !document.activeElement || document.activeElement === document.body;
    if (hasLostFocus && nowOnTable.current) {
      nowOnTable.current.focus({ preventScroll: true });
      return;
    }
    focusOwed.current = true;
    window.setTimeout(() => {
      focusOwed.current = false;
    }, FOCUS_HANDOFF_MS);
  }

  function goBackToTable() {
    if (!fan) return;
    if (hasRetainedDraft) {
      say(isRenameHeld ? FINISH_RENAMING : FINISH_TYPING);
      return;
    }
    if (canParkDrafts) {
      void setDraftsParked(fan.parent.id, true);
      return;
    }
    oweTableFocus();
    setPeekedParentId(null);
    setDraftingParentId(null);
  }

  async function setDraftsParked(parentId: string, isParked: boolean) {
    const isSaved = await run(() => action(env.id, "park-drafts", { parentId, parked: isParked }));
    if (!isSaved) {
      setContinuingParentId(null);
      return;
    }
    if (isParked) oweTableFocus();
    setUndoneParentId(null);
    setPeekedParentId(null);
    setDraftingParentId(isParked ? null : parentId);
  }

  async function endRoom() {
    setConfirmEnd(false);
    if (await run(() => api("DELETE", `/api/sessions/${env.id}`))) {
      say(demo ? "Room ended" : "Room ended — members can still open the results");
    }
  }

  async function reset({storyId, expectedRoundVersion, expectedVoteCount, revealed}: NonNullable<typeof confirmReset>) {
    await answerOnce(async () => {
      if (await run(() => action(env.id, "reset", {storyId, expectedRoundVersion, ...(!demo && {expectedVoteCount, expectedRevealed: revealed})}), { refreshOnConflict: true })) {
        setSelected(null);
        say("Votes cleared — same story, fresh round");
      }
    });
  }
}

/**
 * A room setting, drawn as a switch so it cannot be mistaken for a verb.
 * Reveal and Reset are pills because they do something now; these keep a
 * state, and the state is in the glyph as well as in the name.
 */
function RoundSwitch({
  label,
  isOn,
  onToggle,
  describedBy,
}: {
  label: string;
  isOn: boolean;
  onToggle: () => void;
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-describedby={describedBy}
      onClick={onToggle}
      className="tt-menu-item"
    >
      {label}
      <MenuSwitch />
    </button>
  );
}

/**
 * Where a removed person lands. Deliberately not the space-level "no access"
 * banner: they are still a member of the space, and telling them otherwise
 * over one round of planning poker would be both wrong and alarming. Playful
 * on purpose — being asked to step out of a meeting is not a security event.
 */
function ShownTheDoor({
  message,
  env,
  guest,
}: {
  message: string;
  env: Envelope;
  guest: boolean;
}) {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-8 py-16 text-center">
      <span aria-hidden className="text-[4rem] leading-none">
        🥾
      </span>
      <h2 className="font-display text-[1.75rem]">You've been shown the door</h2>
      <p role="status" className="max-w-[420px] text-sm text-(color:--tt-ink-soft) text-pretty">
        The facilitator took your seat at {env.title}.{" "}
        {guest ? "Ask the facilitator when to rejoin." : "You're still in the space — ask them for a nudge when the table has room again."}
      </p>
      {message && (
        // Somebody else's words, so they are quoted rather than spoken in the
        // product's voice.
        <blockquote className="tt-card max-w-[420px] px-5 py-3 text-sm italic text-(color:--tt-ink-soft)">
          “{message}”
        </blockquote>
      )}
      {!guest && (
        <Link to={spacePath(env.orgSlug, env.spaceSlug)} className={buttonPrimary + " inline-flex items-center justify-center"}>
          Back to the space
        </Link>
      )}
    </div>
  );
}

/** Three dots: the room's overflow. Drawn, not a glyph from the font. */
function MoreGlyph() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="currentColor">
      <circle cx="3.5" cy="9" r="1.6" />
      <circle cx="9" cy="9" r="1.6" />
      <circle cx="14.5" cy="9" r="1.6" />
    </svg>
  );
}
