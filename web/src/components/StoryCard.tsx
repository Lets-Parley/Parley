import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import { useClearOfTray } from "../lib/fanMotion";
import type { Story } from "../lib/api";
import {
  affectedDependencyIds,
  blockerLinks,
  receiptStateText,
  removalRefusal,
  briefNameOf,
  storyName,
  type CreationReceipt,
  type SplitFan,
} from "../lib/splitFan";
import { EstimateCard, StandingWords } from "./EstimateCard";
import { CardMenu, type MenuCloseCause } from "./CardMenu";
import { BlockedByMenu, DependencyChips } from "./StoryDependencies";
import { faceOf } from "./Table";
import { TtIcon } from "./TtIcon";

export type RoundSnapshot = { currentStoryId: string | null; roundVersion: number | undefined };

export type StoryEdit = {
  storyId: string;
  title: string;
  notes: string;
  expectedRevision: number;
  scopeRestart: boolean;
  expectedCurrentStoryId: string;
  expectedRoundVersion: number | undefined;
};

type Draft = { base: Story; title: string; notes: string };

export function StoryCard({
  onRemovalAsk,
  fan,
  story,
  heirOf,
  phase,
  ordinal,
  count,
  tilt,
  isOnTable,
  isRoundHidden,
  canWrite,
  isBusy,
  round,
  receipt,
  linkError,
  editError,
  removalError,
  estimateError,
  cardRef,
  slotRef,
  onToggleLink,
  onSaveEdit,
  onRemove,
  onUndoSplit,
  estimateCards,
  onDeal,
  onSetEstimate,
  onEditingChange,
  onFocusComposer,
}: {
  fan: SplitFan;
  story: Story;
  heirOf?: string;
  /** The Remove confirmation is open: it holds the room's one lead. */
  onRemovalAsk?: (storyId: string, asking: boolean) => void;
  phase: "drafting" | "planning";
  ordinal: number | null;
  count: number;
  tilt: number;
  isOnTable: boolean;
  isRoundHidden: boolean;
  canWrite: boolean;
  isBusy: boolean;
  round: RoundSnapshot;
  receipt?: CreationReceipt;
  linkError: string;
  editError: string;
  removalError: string;
  estimateError: string;
  cardRef: Ref<HTMLLIElement>;
  slotRef: Ref<HTMLSpanElement>;
  onToggleLink: (blockerId: string, shouldLink: boolean) => Promise<void> | void;
  onSaveEdit: (edit: StoryEdit) => Promise<boolean>;
  onRemove: () => Promise<boolean>;
  onUndoSplit?: () => void;
  estimateCards?: string[];
  onDeal?: () => void;
  onSetEstimate?: (estimate: string) => void;
  onEditingChange: (isEditing: boolean) => void;
  onFocusComposer: () => void;
}) {
  const [openMenu, setOpenMenu] = useState<"blocked-by" | "more" | "estimate" | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [isConfirmingRemoval, setConfirmingRemoval] = useState(false);
  const isRemovalAsked = canWrite && !draft && isConfirmingRemoval;
  // Before paint, so the room's lead drops in the same frame the confirmation draws its own.
  useLayoutEffect(() => {
    onRemovalAsk?.(story.id, isRemovalAsked);
    return () => onRemovalAsk?.(story.id, false);
  }, [isRemovalAsked, onRemovalAsk, story.id]);
  const [estimateToConfirm, setEstimateToConfirm] = useState<string | null>(null);
  const estimateQuestionId = useId();
  const blockedByTrigger = useRef<HTMLButtonElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const estimateTrigger = useRef<HTMLButtonElement>(null);
  const removeTrigger = useRef<HTMLButtonElement>(null);
  const removalTrigger = () => moreTrigger.current ?? removeTrigger.current;
  const canSetEstimate = canWrite && Boolean(onSetEstimate) && Boolean(estimateCards?.length);
  const name = storyName(story);
  const links = blockerLinks(fan, story.id);
  const isDraftCard = story.planningRole === "proposed";
  const isStandingShown = phase === "planning" && !isDraftCard;
  const isDraftingCard = phase === "drafting" || isDraftCard;
  const affectedLinkCount = affectedDependencyIds(fan, story.id).length;
  const whyNotRemovable = removalRefusal(fan, story);
  const hasConflict = Boolean(draft && (draft.base.title !== story.title || draft.base.notes !== story.notes));
  const canSaveEdit = Boolean(draft && canWrite && !isBusy && !hasConflict && draft.title.trim());
  const removalQuestion = useRef<HTMLDivElement>(null);
  const estimateQuestion = useRef<HTMLDivElement>(null);
  useClearOfTray(isConfirmingRemoval, removalQuestion);
  useClearOfTray(estimateToConfirm !== null, estimateQuestion);

  function focusSoon(target: () => HTMLElement | null) {
    window.setTimeout(() => {
      const element = target();
      if (element?.isConnected) element.focus({ preventScroll: true });
      else onFocusComposer();
    }, 0);
  }
  function closeMenu(cause?: MenuCloseCause) {
    const trigger = openMenu === "more" ? moreTrigger : openMenu === "estimate" ? estimateTrigger : blockedByTrigger;
    setOpenMenu(null);
    if (cause !== "outside-press") focusSoon(() => trigger.current);
  }
  function chooseEstimate(card: string) {
    if (isOnTable && isRoundHidden) {
      setOpenMenu(null);
      setEstimateToConfirm(card);
      return;
    }
    closeMenu();
    onSetEstimate?.(card);
  }
  function answerEstimateQuestion(shouldSet: boolean) {
    const card = estimateToConfirm;
    setEstimateToConfirm(null);
    focusSoon(() => estimateTrigger.current);
    if (shouldSet && card !== null) onSetEstimate?.(card);
  }
  function startEditing() {
    setOpenMenu(null);
    setConfirmingRemoval(false);
    setDraft({ base: story, title: story.title, notes: story.notes });
    onEditingChange(true);
  }
  async function saveEdit() {
    if (!draft || !canSaveEdit) return;
    const isSaved = await onSaveEdit({
      storyId: story.id,
      title: draft.title,
      notes: draft.notes,
      expectedRevision: story.contentRevision ?? 0,
      scopeRestart: round.currentStoryId === story.id,
      expectedCurrentStoryId: round.currentStoryId ?? "",
      expectedRoundVersion: round.roundVersion,
    });
    if (isSaved) stopEditing();
  }
  function stopEditing() {
    setDraft(null);
    onEditingChange(false);
    focusSoon(() => editTrigger.current ?? moreTrigger.current);
  }
  async function remove() {
    setConfirmingRemoval(false);
    setOpenMenu(null);
    if (await onRemove()) onFocusComposer();
    else focusSoon(removalTrigger);
  }
  function keepStory() {
    setConfirmingRemoval(false);
    focusSoon(removalTrigger);
  }
  function requestRemoval() {
    setOpenMenu(null);
    if (phase === "drafting" && affectedLinkCount === 0) void remove();
    else setConfirmingRemoval(true);
  }

  const isMenuOpen = Boolean(openMenu || draft);
  const isRead = !canWrite;

  return (
    <li
      ref={cardRef}
      data-split-slip=""
      data-on-table={isOnTable ? "" : undefined}
      data-draft={isDraftCard && phase === "planning" ? "" : undefined}
      data-ro={isRead ? "" : undefined}
      data-raised={isMenuOpen ? "" : undefined}
      data-fan-item={story.id}
      data-fan-enter="deal"
      data-fan-heir={heirOf}
      data-story-id={story.id}
      style={tilt ? ({ "--tilt": `${tilt}deg` } as CSSProperties) : undefined}
      tabIndex={-1}
      aria-current={isOnTable ? "true" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (draft) {
          event.stopPropagation();
          stopEditing();
        } else if (isConfirmingRemoval) {
          event.stopPropagation();
          keepStory();
        } else if (estimateToConfirm !== null) {
          event.stopPropagation();
          answerEstimateQuestion(false);
        }
      }}
    >
      {isOnTable && <span data-split-marker="" data-fan-item="table-marker" aria-hidden="true" />}

      {draft ? (
        <div className="grid gap-2">
          <label data-split-field="">
            Title
            <input
              className="tt-input"
              aria-label={`Title for ${name}`}
              maxLength={200}
              value={draft.title}
              autoFocus
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                void saveEdit();
              }}
            />
          </label>
          <label data-split-field="">
            Notes
            <textarea
              className="tt-input"
              aria-label={`Notes for ${name}`}
              rows={3}
              maxLength={2000}
              value={draft.notes}
              onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
            />
          </label>
          {round.currentStoryId === story.id && <p data-slip-note="">Saving restarts this story's round and clears its votes.</p>}
          {hasConflict && (
            <div data-ask="">
              <p data-q="">This story changed while you were editing.</p>
              <p className="whitespace-pre-wrap">
                Latest: {story.title}
                {story.notes && ` · ${story.notes}`}
              </p>
              <p className="whitespace-pre-wrap">
                Mine: {draft.title}
                {draft.notes && ` · ${draft.notes}`}
              </p>
              <div data-btns="">
                <button type="button" className="tt-btn tt-btn-quiet" onClick={() => setDraft({ ...draft, base: story })}>
                  Keep mine
                </button>
                <button
                  type="button"
                  className="tt-btn tt-btn-quiet"
                  onClick={() => setDraft({ base: story, title: story.title, notes: story.notes })}
                >
                  Use latest
                </button>
              </div>
            </div>
          )}
          {editError && (
            <p role="alert" data-split-alert="">
              {editError}
            </p>
          )}
          <div data-btns="">
            <button
              type="button"
              // Quiet beside the room's lead (an ink fill would outrank it, #1376); Cancel is a ghost, so the two never look alike.
              className="tt-btn tt-btn-quiet"
              aria-label={`Save changes to ${name}`}
              disabled={!canSaveEdit}
              onClick={() => void saveEdit()}
            >
              Save
            </button>
            <button type="button" className="tt-btn tt-btn-ghost" aria-label={`Cancel changes to ${name}`} onClick={stopEditing}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          <div data-slip-top="">
            {ordinal !== null && (
              <span data-ord="" aria-hidden="true">
                {ordinal}
              </span>
            )}
            <h3>
              {name}
              {ordinal !== null && (
                <>
                  <span className="sr-only">, story </span>
                  <span className="sr-only">{`${ordinal} of ${count}`}</span>
                </>
              )}
            </h3>
          </div>
          {isDraftCard && phase === "planning" && (
            <span className="tt-badge tt-badge-outline justify-self-start self-start">Draft</span>
          )}
          {story.isRemainder && <span data-slip-note="">Leftover scope</span>}
          {phase === "drafting" && story.notes && (
            <span data-slip-note="" data-clamp="">
              {story.notes}
            </span>
          )}
          {isStandingShown &&
            (canSetEstimate ? (
              <div data-stand="" data-can-set="">
                <EstimateCard story={story} isOnTable={isOnTable} cardRef={slotRef} />
                <StandingWords story={story} isOnTable={isOnTable} />
                <button
                  ref={estimateTrigger}
                  type="button"
                  data-stand-set=""
                  aria-label={`${story.estimate ? "Change" : "Set"} estimate for ${name}`}
                  aria-expanded={openMenu === "estimate"}
                  onClick={() => setOpenMenu(openMenu === "estimate" ? null : "estimate")}
                >
                  <span data-stand-cue="">{story.estimate ? "Change" : "Set"}</span>
                </button>
              </div>
            ) : (
              <div data-stand="">
                <EstimateCard story={story} isOnTable={isOnTable} cardRef={slotRef} />
                <StandingWords story={story} isOnTable={isOnTable} />
              </div>
            ))}
          <DependencyChips links={links} />
          {receipt && (
            <span data-receipt={receipt.state}>
              <TtIcon name={receipt.state === "confirmed" ? "check" : receipt.state === "failed" ? "alert" : "info"} size={16} />
              {receiptStateText[receipt.state] ?? "Unavailable"}
              {receipt.state === "confirmed" && receipt.remoteId && (
                <>
                  {" "}
                  <b>#{receipt.remoteId}</b>
                </>
              )}
            </span>
          )}
        </>
      )}

      {canWrite && !draft && isConfirmingRemoval && (
        <div ref={removalQuestion} role="group" aria-label={`Remove ${name}?`} data-ask="">
          <p>
            Remove this story?
            {isOnTable && ` The round on ${briefNameOf(name)} ends. Its votes are kept.`}
            {affectedLinkCount > 0 &&
              ` Its ${affectedLinkCount === 1 ? "link stays" : `${affectedLinkCount} links stay`} on record for review.`}
          </p>
          <div data-btns="">
            <button type="button" data-lead="" className="tt-btn tt-btn-danger" aria-label={`Confirm removing ${name}`} onClick={() => void remove()}>
              <TtIcon name="trash" size={16} />
              Remove
            </button>
            <button type="button" className="tt-btn tt-btn-quiet" aria-label={`Keep ${name}`} autoFocus onClick={keepStory}>
              Keep
            </button>
          </div>
        </div>
      )}

      {removalError && !draft && (
        <p role="alert" data-split-alert="">
          {removalError}
        </p>
      )}

      {canSetEstimate && !draft && estimateToConfirm !== null && (
        <div ref={estimateQuestion} role="group" aria-labelledby={estimateQuestionId} data-ask="">
          <p id={estimateQuestionId} data-q="">
            Set {faceOf(estimateToConfirm)} while this round is live?
          </p>
          <p>It is recorded as set by the facilitator. The round on {briefNameOf(name)} ends and its votes are discarded.</p>
          <div data-btns="">
            <button
              type="button"
              className="tt-btn tt-btn-piece tt-btn-flat"
              aria-label={`Confirm estimating ${name} at ${faceOf(estimateToConfirm)}`}
              onClick={() => answerEstimateQuestion(true)}
            >
              Set {faceOf(estimateToConfirm)}
            </button>
            <button type="button" className="tt-btn tt-btn-quiet" autoFocus onClick={() => answerEstimateQuestion(false)}>
              Keep voting
            </button>
          </div>
        </div>
      )}

      {estimateError && !draft && (
        <p role="alert" data-split-alert="">
          {estimateError}
        </p>
      )}

      {canWrite && !draft && !isConfirmingRemoval && estimateToConfirm === null && (
        <>
          {isDraftingCard ? (
            <button
              key="remove"
              ref={removeTrigger}
              type="button"
              className="tt-btn tt-btn-ghost"
              data-slip-corner=""
              data-danger=""
              aria-label={`Remove ${name}`}
              onClick={requestRemoval}
            >
              <TtIcon name="x" />
            </button>
          ) : (
            <button
              key="more"
              ref={moreTrigger}
              type="button"
              className="tt-btn tt-btn-ghost"
              data-slip-corner=""
              aria-label={`More for ${name}`}
              aria-expanded={openMenu === "more"}
              onClick={() => setOpenMenu(openMenu === "more" ? null : "more")}
            >
              <TtIcon name="more" />
            </button>
          )}
          <div data-slip-acts="">
            <button
              ref={blockedByTrigger}
              type="button"
              className="tt-btn tt-btn-quiet"
              aria-label={`Set what ${name} is blocked by`}
              aria-expanded={openMenu === "blocked-by"}
              onClick={() => setOpenMenu(openMenu === "blocked-by" ? null : "blocked-by")}
            >
              <TtIcon name="link" size={16} />
              Blocked by…
            </button>
            {isDraftingCard ? (
              <button
                key="rename"
                ref={editTrigger}
                type="button"
                className="tt-btn tt-btn-ghost tt-btn-icon"
                aria-label={`Rename or add notes to ${name}`}
                onClick={startEditing}
              >
                <TtIcon name="pencil" size={16} />
              </button>
            ) : (
              !isOnTable &&
              onDeal && (
                <button
                  key="deal"
                  type="button"
                  className="tt-btn tt-btn-ghost"
                  data-fan-deal=""
                  data-deal-hint=""
                  aria-label={`Deal ${name}`}
                  onClick={onDeal}
                >
                  <TtIcon name="play" size={16} />
                  Deal
                </button>
              )
            )}
          </div>
        </>
      )}

      {canWrite && openMenu === "blocked-by" && (
        <BlockedByMenu fan={fan} story={story} error={linkError} onToggle={onToggleLink} onClose={closeMenu} />
      )}
      {canSetEstimate && openMenu === "estimate" && (
        <CardMenu heading={`Estimate for ${name}`} onClose={closeMenu} footer="Set by the facilitator, not a team vote">
          <div data-deck="">
            {estimateCards?.map((card) => (
              <button
                key={card}
                type="button"
                data-pcard="face"
                aria-label={`Estimate ${name} at ${faceOf(card)}`}
                aria-pressed={story.estimate === card}
                aria-current={story.estimate === card ? "true" : undefined}
                onClick={() => chooseEstimate(card)}
              >
                {faceOf(card)}
              </button>
            ))}
          </div>
        </CardMenu>
      )}
      {canWrite && openMenu === "more" && (
        <CardMenu heading={name} onClose={closeMenu}>
          <button type="button" className="tt-menu-item" onClick={startEditing}>
            <TtIcon name="pencil" size={16} />
            Rename or add notes
          </button>
          {canSetEstimate && (
            <button type="button" className="tt-menu-item" onClick={() => setOpenMenu("estimate")}>
              <TtIcon name="check" size={16} />
              Set estimate
            </button>
          )}
          {whyNotRemovable ? (
            <>
              <p className="tt-menu-foot">{whyNotRemovable}</p>
              {onUndoSplit && (
                <button
                  type="button"
                  className="tt-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onUndoSplit();
                  }}
                >
                  <TtIcon name="replay" size={16} />
                  Undo split instead
                </button>
              )}
            </>
          ) : (
            <button type="button" className="tt-menu-item tt-menu-item-danger" onClick={requestRemoval}>
              <TtIcon name="trash" size={16} />
              Remove from the split
            </button>
          )}
        </CardMenu>
      )}
    </li>
  );
}
