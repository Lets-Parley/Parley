import { createPortal } from "react-dom";
import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { action, api, ApiError, errorText, type Story } from "../lib/api";
import { useToast } from "../lib/ui";
import { JiraImportDialog } from "./JiraImportDialog";
import type { JiraStatus } from "./JiraConnection";
import { TOUCH_HIT } from "../lib/breakpoints";
import { draftStoriesText, estimateCounts, estimateCountsText, hasParkedDrafts, indexStoryRelationships, nextDeal, provenanceText, queueDealIds, queueParts, type QueueParts } from "../lib/splitFan";
import { ErrorRow, buttonLead, buttonPrimary, buttonQuiet, inputClass, labelText, Modal, type Fail } from "./Modal";
import { TicketEstimate } from "./StoryDependencies";
import { faceOf } from "./Table";
import { isSettledStory, sessionTally } from "../lib/derive";
import { ActionMenu, menuItem } from "./ActionMenu";
import { TtIcon } from "./TtIcon";
import { FRAME_MS, flipDeltas, motionReduced, springSettle, type Box } from "../lib/motion";

/**
 * When the room ends the queue changes all at once (no Deal or Reorder, new
 * legend, new height). The panel as it was is laid over it as an inert copy
 * and faded out while the new one fades in and the height eases between them.
 */
function useEndedCrossfade(root: RefObject<HTMLElement | null>, ended: boolean) {
  const last = useRef<{ ended: boolean; html: string; h: number } | null>(null);
  const easing = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const prev = last.current;
    // While a height ease runs, offsetHeight is the eased value: the natural height is the content's.
    const shown = el.offsetHeight;
    const natural = easing.current ? contentHeight(el) : shown;
    last.current = { ended, html: el.outerHTML, h: natural };
    if (!prev) return;
    // The ended flip, and any later reshuffle of an ended queue (its facilitator
    // controls going, the server's final frame), each crossfade.
    const changed = prev && (prev.ended !== ended || (ended && prev.html !== last.current.html && prev.h !== last.current.h));
    if (!changed || typeof el.animate !== "function") return;
    const r = el.getBoundingClientRect();
    const holder = document.createElement("div");
    holder.innerHTML = prev.html;
    const ghost = holder.firstElementChild as HTMLElement;
    ghost.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    ghost.removeAttribute("aria-labelledby");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    ghost.setAttribute("data-queue-ghost", "");
    // Under the live queue, so nothing it draws covers the incoming lead's edge (#1325).
    Object.assign(ghost.style, { position: "fixed", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, margin: "0", zIndex: "0", pointerEvents: "none" });
    Object.assign(el.style, { position: "relative", zIndex: "1" });
    // Reopened, the live queue rises into place on a spring: no pop, and no fade on its lead.
    if (!ended && !motionReduced()) el.animate(QUEUE_SPRING.map((x) => ({ transform: `translateY(${(16 * x).toFixed(1)}px)` })), { duration: QUEUE_SPRING.length * FRAME_MS, easing: "linear" });
    el.parentElement?.appendChild(ghost);
    const ms = motionReduced() ? 160 : 280;
    // The old queue drops away, gathering speed as it goes; the new one is there at full strength under it,
    // so a lead in it has its edge from the first frame (#1325).
    ghost.animate([{ opacity: 1, transform: "translateY(0)" }, { opacity: 0, transform: `translateY(${motionReduced() ? 0 : 16}px)` }], { duration: ms, easing: "cubic-bezier(0.55, 0, 1, 0.45)", fill: "forwards" }).finished.then(() => ghost.remove(), () => ghost.remove());
    const from = easing.current ? shown : prev.h;
    easing.current?.cancel();
    easing.current = null;
    if (Math.abs(from - natural) >= 1) {
      const h = natural;
      const curve = motionReduced() ? [1, 0] : QUEUE_SPRING;
      const a = el.animate(curve.map((x) => ({ height: `${(h + (from - h) * x).toFixed(1)}px`, overflow: "hidden" })), {
        duration: motionReduced() ? ms : QUEUE_SPRING.length * FRAME_MS, easing: motionReduced() ? "ease-in-out" : "linear",
      });
      easing.current = a;
      a.finished?.then(() => { if (easing.current === a) easing.current = null; }, () => {});
    }
  });
}

/** The height the panel would have unclamped: its last child's bottom plus the padding and border below it. */
function contentHeight(el: HTMLElement): number {
  const end = el.lastElementChild?.getBoundingClientRect().bottom ?? el.getBoundingClientRect().top;
  const cs = getComputedStyle(el);
  return end - el.getBoundingClientRect().top + parseFloat(cs.paddingBottom) + parseFloat(cs.borderBottomWidth);
}

/** Prototype flipMove: springFrames(420, 30), here run through to rest. */
const QUEUE_SPRING = springSettle(420, 30);

/**
 * Rows and progress segments glide from where they were drawn last to where
 * they are now, whoever reordered the queue (prototype flipMove). Positions
 * are taken relative to the list, so a page scroll is not a move. Reduced
 * motion gets a short fade on what moved instead of the glide.
 */
function useQueueFlip(order: string) {
  const root = useRef<HTMLElement>(null);
  const last = useRef<{ order: string; boxes: Map<string, Box> } | null>(null);
  const gliding = useRef(new Map<string, Animation>());
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const base = el.getBoundingClientRect();
    const nodes = new Map<string, HTMLElement>();
    el.querySelectorAll<HTMLElement>("[data-flip-id]").forEach((n) => nodes.set(n.dataset.flipId!, n));
    const prev = last.current;
    const moved = prev && prev.order !== order;
    const boxes = new Map<string, Box>();
    const from = new Map<string, Box>();
    for (const [id, n] of nodes) {
      // A row still gliding is drawn off its layout box: start from where it is on screen, not where it was laid out.
      const shown = n.getBoundingClientRect();
      const running = gliding.current.get(id);
      if (moved && running) running.cancel();
      const r = moved && running ? n.getBoundingClientRect() : shown;
      const box = { left: r.left - base.left, top: r.top - base.top };
      boxes.set(id, box);
      const was = prev?.boxes.get(id);
      if (was) from.set(id, { left: was.left + shown.left - r.left, top: was.top + shown.top - r.top });
    }
    last.current = { order, boxes };
    if (!moved) return;
    for (const [id, { dx, dy }] of flipDeltas(from, boxes)) {
      const n = nodes.get(id)!;
      if (typeof n.animate !== "function") continue;
      if (motionReduced()) {
        n.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
        continue;
      }
      // The farther a row travels, the higher it rides, so crossing rows never interleave their text.
      n.style.position = "relative";
      n.style.zIndex = String(1 + Math.round(Math.abs(dy) + Math.abs(dx)));
      const a = n.animate(QUEUE_SPRING.map((x) => ({ transform: `translate(${(dx * x).toFixed(1)}px, ${(dy * x).toFixed(1)}px)` })), {
        duration: QUEUE_SPRING.length * FRAME_MS, easing: "linear",
      });
      gliding.current.set(id, a);
      a.finished.then(() => {
        if (gliding.current.get(id) !== a) return;
        gliding.current.delete(id);
        n.style.zIndex = "";
      }, () => {});
    }
  }, [order]);
  return root;
}

// A story may carry only a ref or only a title, so name it by whichever it has.
function nameOf(s: Story) {
  return s.title || s.ref || "ad hoc round";
}

export function StoryQueue({
  sessionId,
  stories,
  allStories = stories,
  queue = queueParts(stories, indexStoryRelationships(allStories)),
  currentStoryId,
  shownSplitId = null,
  onShowSplit,
  onContinueSplit,
  isFacilitator,
  leadDeal: leads = false,
  leadAdd = false,
  paused = false,
  canAdd = true,
  onQuickRound,
  dealBlocked = false,
  onReturnToTable,
  onDeal,
  fail,
  onFail,
  onDismiss,
  composing: composingProp,
  onComposingChange,
  ended = false,
  orgSlug,
  jiraWrite,
}: {
  sessionId: string;
  stories: Story[];
  allStories?: Story[];
  queue?: QueueParts;
  currentStoryId: string | null;
  shownSplitId?: string | null;
  onShowSplit?: (parent: Story) => void;
  onContinueSplit?: (parent: Story) => void;
  isFacilitator: boolean;
  /** The room's lead (PokerRoom's pokerLead) is a Deal in this queue. */
  leadDeal?: boolean;
  /** The queue leads; with no Deal drawn, its Add story does. */
  leadAdd?: boolean;
  /** Reconnecting: the facilitator's controls stay in place, disabled, with the reason. */
  paused?: boolean;
  /** False where the queue is fixed, such as the demo: no Add story or Import. */
  canAdd?: boolean;
  dealBlocked?: boolean;
  onReturnToTable?: () => void;
  onQuickRound: (draft: StoryDraft) => Promise<void> | void;
  onDeal?: (story: Story) => void;
  /** Owned by PokerRoom, rendered here: the aside's failures stay in the aside. */
  fail: Fail | null;
  onFail: (msg: string, retry?: () => Promise<unknown>) => void;
  onDismiss: () => void;
  /** Lets the empty table open the same dialog; the queue keeps its own state when absent. */
  composing?: boolean;
  onComposingChange?: (composing: boolean) => void;
  /** The room has ended: the tally drops "so far". */
  ended?: boolean;
  /** The room's org: Import from Jira uses the facilitator's connection there. */
  orgSlug?: string;
  jiraWrite?: React.ReactNode;
}) {
  const [ownComposing, setOwnComposing] = useState(false);
  const [importing, setImporting] = useState(false);
  const say = useToast();
  // The profile's status call: a 404 (Jira off) or no connection hides Import.
  // A server blip retries, and a later focus refetches.
  const jira = useQuery({
    queryKey: ["jira", orgSlug],
    queryFn: () => api<JiraStatus>("GET", `/api/orgs/${encodeURIComponent(orgSlug!)}/jira/connection`),
    enabled: isFacilitator && !!orgSlug,
    retry: (n, e) => n < 3 && !(e instanceof ApiError && e.status < 500),
  });
  const jiraConnected = isFacilitator && !jira.isError && jira.data?.connected && !jira.data.needsReconnect;
  if (importing && (!isFacilitator || ended)) setImporting(false);
  const composing = composingProp ?? ownComposing;
  const setComposing = onComposingChange ?? setOwnComposing;
  const headingId = useId();
  const { groups, standalone, childrenByParent, positionById } = queue;

  const { planning, estimated, points } = sessionTally(stories);
  // One segment per planning story, in queue order (prototype .segbar).
  // Estimated before current: the bar counts what the count beside it counts.
  const segs = planning.map((s) =>
    isSettledStory(s) ? "done" : s.estimateNeedsReview ? "review" : s.id === currentStoryId ? "current" : s.status === "voting" ? "skip" : "",
  );
  const count = (c: string) => segs.filter((x) => x === c).length;
  const todo = "To go";
  const segLabel = [
    `${count("done")} estimated`,
    count("current") && "1 on the table",
    count("review") && `${count("review")} ${count("review") === 1 ? "needs" : "need"} review`,
    count("skip") && `${count("skip")} not estimated`,
    `${count("")} ${todo.toLowerCase()}`,
  ].filter(Boolean).join(", ");
  // The Deal buttons this queue renders, in order: the lead is picked from these, so it is never one that is not drawn.
  const blocked = (story: Story) => dealBlocked && !story.parentId && !story.splitRevision && story.planningRole !== "context";
  const dealIds = isFacilitator ? queueDealIds(queue, currentStoryId).filter(id => !dealBlocked || stories.some(s => s.id === id && !blocked(s))) : [];
  const next = nextDeal(queue, currentStoryId)?.id;
  const leadDeal = leads && !paused ? (next && dealIds.includes(next) ? next : dealIds[0]) : undefined;
  const backLeads = leads && !paused && dealBlocked && !leadDeal;
  const addLeads = leadAdd && !paused && !backLeads && dealIds.length === 0;
  const pausedId = useId();
  // Spread on every facilitator control: disabled in style and to a screen reader, and says why.
  const hold = paused ? { "aria-disabled": true, "aria-describedby": pausedId } : {};
  const flipRoot = useQueueFlip(stories.map((s) => s.id).join(" "));
  useEndedCrossfade(flipRoot, ended);

  async function run(fn: () => Promise<unknown>, retryable = true) {
    try {
      await fn();
    } catch (e) {
      onFail(errorText(e), retryable ? fn : undefined);
    }
  }

  function move(story: Story, dir: -1 | 1) {
    const idx = positionById.get(story.id)!;
    if (idx + dir < 0 || idx + dir >= stories.length) return;
    moveTo(story, idx + dir);
  }

  function moveTo(story: Story, index: number) {
    if (positionById.get(story.id) === index) return;
    const remaining = stories.filter((s) => s.id !== story.id);
    const before = remaining[index - 1];
    const after = remaining[index];
    const pos = before && after ? (before.position + after.position) / 2 : before ? before.position + 1 : after.position - 1;
    run(() => action(sessionId, "story", { storyId: story.id, position: pos, expectedRevision: story.contentRevision }), false);
  }

  return (
    <aside ref={flipRoot} aria-labelledby={headingId} className="tt-card flex w-full flex-col gap-2 p-3.5 lg:w-[300px] min-[1100px]:w-[340px]! lg:shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1.5 pb-1">
        <h2 id={headingId} tabIndex={-1} data-queue-heading="" className="font-display text-base font-bold text-(color:--tt-ink)">
          Story queue
        </h2>
        {isFacilitator && (
          // One cluster: if the row is too narrow the two actions wrap together, never Import alone.
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
            {paused && <span id={pausedId} className="text-[12px] font-semibold text-(color:--tt-ink-mute)">Reconnecting…</span>}
            {canAdd && (
              <button
                {...hold}
                onClick={() => !paused && setComposing(true)}
                data-lead={addLeads || undefined}
                className={`${TOUCH_HIT} tt-btn ${addLeads ? "tt-btn-piece" : "tt-btn-ghost"} tt-btn-sm`}
              >
                Add story
              </button>
            )}
            {canAdd && jiraConnected && (
              <button {...hold} onClick={() => !paused && setImporting(true)} aria-label="Import from Jira" title="Import from Jira" className={`${TOUCH_HIT} tt-btn tt-btn-ghost tt-btn-sm`}>
                Import
              </button>
            )}
          </div>
        )}
      </div>
      {dealBlocked && isFacilitator && (
        <div className="px-1.5 text-sm text-(color:--tt-ink-soft)">
          Save the current estimate or choose Leave in the Round menu before dealing another story.
          <button type="button" data-lead={backLeads || undefined} className={backLeads ? buttonLead : buttonQuiet} onClick={onReturnToTable}>Back to current round</button>
        </div>
      )}
      {planning.length > 0 && (
        <div data-queue-meta className="flex flex-col gap-2 px-1.5">
          <p className="flex items-baseline justify-between gap-2 text-xs font-medium text-(color:--tt-ink-soft)">
            <span><b className="font-bold text-(color:--tt-ink)">{estimated.length} of {planning.length}</b> estimated</span>
            {points !== null && <span><b className="font-bold text-(color:--tt-ink)">{points}</b> {points === 1 ? "point" : "points"}{ended ? "" : " so far"}</span>}
          </p>
          <div data-segbar role="img" aria-label={segLabel} className="flex h-2 gap-[3px]">
            {segs.map((c, i) => <i key={planning[i].id} data-flip-id={`seg-${planning[i].id}`} data-seg={c || "todo"} />)}
          </div>
          <div aria-hidden="true" data-seg-legend className="flex flex-wrap gap-3 text-[12px] font-medium text-(color:--tt-ink-mute)">
            <span><i data-seg="done" />Estimated</span>
            {count("current") > 0 && <span><i data-seg="current" />On the table</span>}
            {count("review") > 0 && <span><i data-seg="review" />Needs review</span>}
            {count("skip") > 0 && <span><i data-seg="skip" />Not estimated</span>}
            <span><i data-seg="todo" />{todo}</span>
          </div>
        </div>
      )}

      {isFacilitator && jiraWrite}
      {fail && (
        <ErrorRow
          fail={fail}
          onDismiss={onDismiss}
          onRetry={fail.retry && (() => run(fail.retry!))}
          retryLocked={paused}
          retryDescribedBy={paused ? pausedId : undefined}
        />
      )}

      {stories.length === 0 && (
        // A member has no add controls above, so "empty" alone is a dead end
        // for them — name who fills it instead.
        <p className="tt-sub px-2 py-3.5 text-center text-pretty">
          {isFacilitator
            ? jiraConnected ? "Nothing queued yet. Add a story or import one from Jira." : "Nothing queued yet. Add a story."
            : "Nothing queued yet — the facilitator deals the next story."}
        </p>
      )}

      <ul className="flex flex-col">
        {groups.map(parent => {
          const children = childrenByParent.get(parent.id)!.active;
          const isAdopted = parent.planningRole === "context";
          const counted = isAdopted ? children.filter(child => child.planningRole !== "proposed") : children;
          const drafted = children.length - counted.length;
          const current = children.find(s => s.id === currentStoryId);
          return (
          <li
            key={parent.id}
            className={"rounded-(--tt-r-control) px-2 py-2.5 text-[13px] " + (parent.id === shownSplitId ? "bg-(--tt-sunken)" : "")}
          >
            <button
              type="button"
              className="flex min-h-[44px] w-full flex-col justify-center rounded-(--tt-r-control) text-left"
              aria-label={`Show the split of ${nameOf(parent)}`}
              aria-current={parent.id === shownSplitId ? "true" : undefined}
              onClick={() => onShowSplit?.(parent)}
            >
              <span className="block text-[12px] text-(color:--tt-ink-mute)">
                {parent.ref ? <span className="font-mono">{parent.ref}</span> : "split"} · {isAdopted ? `${counted.length} stories` : "splitting"}
              </span>
              <span className="line-clamp-2 font-semibold wrap-anywhere" title={nameOf(parent)}>{nameOf(parent)}</span>
            </button>
            <p className="break-words text-xs text-(color:--tt-ink-soft)">
              {isAdopted
                ? `${estimateCountsText(estimateCounts(counted))}${drafted > 0 ? ` · ${drafted} drafted` : ""}`
                : `${children.length} drafted · not counted until the split`}
            </p>
            {isAdopted && parent.estimate != null && <p className="break-words text-xs text-(color:--tt-ink-soft)">Ticket: <TicketEstimate story={parent} /></p>}
            {(current || parent.id === currentStoryId) && <p className="break-words text-xs font-semibold text-(color:--tt-ink)">On the table: {nameOf(current ?? parent)}</p>}
            {isFacilitator && !isAdopted && parent.id !== currentStoryId && <button {...hold} data-lead={parent.id === leadDeal || undefined} className={(parent.id === leadDeal ? buttonLead : buttonQuiet) + " mt-1"} aria-label={`Deal ${nameOf(parent)}`} onClick={() => !paused && onDeal?.(parent)}>Deal</button>}
          </li>
          );
        })}
        {standalone.map((s) => {
          const i = positionById.get(s.id)!;
          const children = childrenByParent.get(s.id);
          const parkedDraftCount = hasParkedDrafts(s) && s.id !== currentStoryId ? children?.drafted ?? 0 : 0;
          const removedCount = parkedDraftCount > 0 ? 0 : children?.removed ?? 0;
          return (
          <li
            key={s.id}
            data-queue-story={s.id}
            data-flip-id={s.id}
            className={
              "flex items-center gap-2 rounded-(--tt-r-control) px-2 py-2.5 " +
              (s.id === currentStoryId ? "bg-(--tt-sunken)" : "bg-(--tt-surface)")
            }
          >
            <span className="min-w-0 flex-1">
              <span
                className={"block text-[12px] text-(color:--tt-ink-mute) " + (s.ref ? "font-mono" : "font-sans italic")}
              >
                {s.ref || "ad hoc"}
                {s.id === currentStoryId && <span className="font-sans text-(color:--tt-ink-soft)"> · current</span>}
              </span>
              {s.title && (
                <span className="line-clamp-2 text-[13px] font-semibold wrap-anywhere" title={s.title}>
                  {s.title}
                </span>
              )}
              {s.status === "voting" && !s.estimate && s.id !== currentStoryId && (
                // Dealt and then left: it has had a round, so it must not read as never-dealt.
                <span className="tt-badge tt-badge-outline mt-0.5">Not estimated</span>
              )}
              {s.estimateNeedsReview && (<span className="block text-xs text-(color:--tt-ink-soft)">Needs review · previous {s.estimate}</span>
              )}
              {parkedDraftCount > 0 && (isFacilitator && onContinueSplit ? (
                <button
                  {...hold}
                  type="button"
                  data-queue-drafts
                  aria-label={`Continue splitting ${nameOf(s)}, ${draftStoriesText(parkedDraftCount)}`}
                  className="tt-link inline-flex min-h-[44px] items-center text-left text-xs"
                  onClick={() => !paused && onContinueSplit(s)}
                >
                  {draftStoriesText(parkedDraftCount)}
                </button>
              ) : (
                <span className="block text-xs text-(color:--tt-ink-soft)">{draftStoriesText(parkedDraftCount)}</span>
              ))}
              {removedCount > 0 && isFacilitator && onShowSplit && (
                <button
                  type="button"
                  aria-label={`Show the ${removedCount === 1 ? "removed story" : `${removedCount} removed stories`} of ${nameOf(s)}`}
                  className="tt-link inline-flex min-h-[44px] items-center text-left text-xs text-(color:--tt-ink-soft)"
                  onClick={() => onShowSplit(s)}
                >
                  {removedCount === 1 ? "1 removed story" : `${removedCount} removed stories`}
                </button>
              )}
            </span>

            {s.estimate && (
              <span
                role="img"
                aria-label={`${s.estimateNeedsReview ? "Needs review" : s.estimateProvenance ? provenanceText(s.estimateProvenance) : "Agreed"} estimate ${faceOf(s.estimate)}`}
                className="flex h-[33px] w-6 shrink-0 items-center justify-center rounded-[5px] border border-(color:--tt-ink) bg-(color:--tt-surface) font-mono text-[0.8rem] text-(color:--tt-ink) shadow-(--tt-edge-card)"
              >
                {faceOf(s.estimate)}
              </span>
            )}
            {(!s.estimate || s.estimateNeedsReview || (s.splitRevision ?? 0) > 0) &&
              isFacilitator &&
              s.id !== currentStoryId && (
                <button
                  {...hold}
                  aria-disabled={blocked(s) || paused || undefined}
                  data-queue-deal
                  data-lead={s.id === leadDeal || undefined}
                  aria-label={`Deal ${nameOf(s)}`}
                  className={`${TOUCH_HIT} tt-btn ${s.id === leadDeal ? "tt-btn-piece" : "tt-btn-quiet"} tt-btn-sm shrink-0`}
                  onClick={() => { if (!paused && !blocked(s)) void (onDeal ? onDeal(s) : run(() => action(sessionId, "select", { storyId: s.id }))); }}
                >
                  Deal
                </button>
              )}
            {/* Prototype `movable`: an estimated or skipped row has had its turn. */}
            {isFacilitator && !(s.estimate && !s.estimateNeedsReview) && !(s.status === "voting" && s.id !== currentStoryId) && (paused ? (
              <button {...hold} aria-label={`Reorder ${nameOf(s)}`} data-tip="Reorder" className={`${TOUCH_HIT} tt-btn tt-btn-ghost tt-btn-icon shrink-0`}><TtIcon name="sort" size={16} /></button>
            ) : (
              <ActionMenu label={`Reorder ${nameOf(s)}`} trigger={<TtIcon name="sort" size={16} />} triggerTip="Reorder" triggerClassName={`${TOUCH_HIT} tt-btn tt-btn-ghost tt-btn-icon shrink-0`}>
                {(close) => <>
                  <button aria-label={`Move ${nameOf(s)} up`} disabled={i === 0} className={`${menuItem} ${TOUCH_HIT} disabled:opacity-40`} onClick={() => { move(s, -1); close(); }}>Move up</button>
                  <button aria-label={`Move ${nameOf(s)} down`} disabled={i === stories.length - 1} className={`${menuItem} ${TOUCH_HIT} disabled:opacity-40`} onClick={() => { move(s, 1); close(); }}>Move down</button>
                  <label className={"flex flex-col gap-1 px-3 py-2 " + labelText}>
                    Move to position
                    <select aria-label={`Move ${nameOf(s)} to position`} className={inputClass} defaultValue={String(i)} onChange={(event) => { moveTo(s, Number(event.target.value)); close(); }}>
                      {stories.map((target, index) => <option key={target.id} value={index}>{index + 1} · {nameOf(target)}</option>)}
                    </select>
                  </label>
                </>}
              </ActionMenu>
            ))}
          </li>
          );
        })}
      </ul>


      {importing && <JiraImportDialog paused={paused} sessionId={sessionId} onClose={() => setImporting(false)} onImported={say} />}
      {composing && isFacilitator && createPortal(
        <div data-world="tabletop">
          <StoryComposer stories={stories} paused={paused} sessionId={sessionId} dealBlocked={dealBlocked}
            onQuickRound={onQuickRound} onClose={() => setComposing(false)} />
        </div>, document.body,
      )}
    </aside>
  );
}

type StoryDraft = { title: string; ref: string; notes: string; operationId: string };

function StoryComposer({ stories, paused, sessionId, dealBlocked, onClose, onQuickRound }: {
  paused: boolean;
  stories: Story[];
  sessionId: string;
  dealBlocked: boolean;
  onClose: () => void;
  onQuickRound: (draft: StoryDraft) => Promise<void> | void;
}) {
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState<"queue" | "another" | "deal" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState("");
  const operation = useRef<{ key: string; id: string } | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<{id: string; another: boolean} | null>(null);
  function clearDraft(label: string) {
    operation.current = null;
    setUnconfirmed(null);
    setError(null);
    setAdded("Added " + label);
    setTitle("");
    setRef("");
    setNotes("");
    titleField.current?.focus();
  }
  useLayoutEffect(() => {
    if (!unconfirmed) return;
    const saved = stories.find(story => story.creationOperation === unconfirmed.id);
    if (!saved) return;
    if (unconfirmed.another) clearDraft(saved.ref || saved.title);
    else onClose();
  }, [unconfirmed, stories, onClose]);
  const titleField = useRef<HTMLInputElement>(null);
  const named = Boolean(title.trim() || ref.trim());
  const blank = !named && !notes.trim();

  async function submit(mode: "queue" | "another" | "deal") {
    const deal = mode === "deal";
    if (paused || busy || (deal && dealBlocked) || (!named && !(blank && deal))) return;
    const fields = { title: blank ? "Ad-hoc round" : title.trim(), notes: notes.trim(), ref: ref.trim() };
    const key = JSON.stringify([deal, fields]);
    if (operation.current?.key !== key) operation.current = { key, id: Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("") };
    const draft = { ...fields, operationId: operation.current.id };
    setUnconfirmed(null);
    setBusy(mode);
    setError(null);
    setAdded("");
    try {
      if (deal) await onQuickRound(draft);
      else await action(sessionId, "stories", draft);
      if (mode !== "another") return onClose();
      clearDraft(fields.ref || fields.title);
    } catch (e) {
      setUnconfirmed({id: draft.operationId, another: mode === "another"});
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal title="Add a story" onClose={busy ? undefined : onClose}>
      <form onChange={() => setUnconfirmed(null)} onSubmit={(e) => { e.preventDefault(); void submit("queue"); }} aria-busy={!!busy} className="flex flex-col gap-3 pt-3">
        {added && <p role="status">{added}</p>}
        <label className={"flex flex-col gap-1 " + labelText}>
          Ticket ID (optional)
          <input
            className={inputClass}
            readOnly={!!busy}
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            placeholder="PAR-142"
            maxLength={40}
          />
        </label>
        <label className={"flex flex-col gap-1 " + labelText}>
          Story title
          <input
            className={inputClass}
            ref={titleField}
            readOnly={!!busy}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Rate limiting for invites"
            maxLength={200}
            autoFocus
            data-autofocus
          />
        </label>
        <label className={"flex flex-col gap-1 " + labelText}>
          Notes or link
          <input
            className={inputClass}
            readOnly={!!busy}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Parley keeps it attached"
            maxLength={500}
          />
        </label>
        {paused && <p role="status">Reconnecting… Your draft is kept here.</p>}
        {error && <p role="alert" className="tt-alert">{error}. Your draft is kept here. Check the queue before adding again if the response was lost.</p>}
        <div className="mt-2 flex flex-wrap items-center justify-end gap-2.5">
          {dealBlocked && <p className="w-full text-sm">Save or leave the current round first to deal another story.</p>}
          <button type="button" className={buttonQuiet} disabled={!!busy || paused || dealBlocked || (!named && !blank)} onClick={() => void submit("deal")}>
            {busy === "deal" ? "Dealing…" : blank ? "Start an ad hoc round" : "Add and deal"}
          </button>
          <button type="button" className={buttonQuiet} disabled={!!busy || paused || !named} onClick={() => void submit("another")}>{busy === "another" ? "Adding…" : "Add another"}</button>
          <button type="button" className={buttonQuiet} disabled={!!busy} onClick={onClose}>Cancel</button>
          <button type="submit" data-lead="" className={buttonPrimary} disabled={paused || !!busy || (!title.trim() && !ref.trim())}>
            {busy === "queue" ? "Adding…" : "Add to queue"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
