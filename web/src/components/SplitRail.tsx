import { forwardRef, useEffect, useRef } from "react";
import type { Story } from "../lib/api";
import { openEstimateWord } from "../lib/derive";
import { motionReduced } from "../lib/motion";
import { blockerLinks, storyName, type SplitFan } from "../lib/splitFan";
import { EstimateCard, StandingWords } from "./EstimateCard";
import { faceOf } from "./Table";
import { TtIcon } from "./TtIcon";

export type SplitRailProps = {
  fan: SplitFan;
  currentStoryId: string | null;
  /** Facilitators in the room deal from the rail; everyone else, and Present, only reads it. */
  canEdit: boolean;
  onDeal?: (story: Story) => void;
  /** Present is a shared display and sets this false; everyone else can open the story on the table. */
  showDetails?: boolean;
  /** Hands each estimate card to the caller, so a landing estimate can be played on it. */
  cardRef?: (storyId: string, element: HTMLSpanElement | null) => void;
};

/** Scrolls only the rail, never the page, until the card sits inside its visible box; false while it has no box. */
function revealInRail(card: HTMLElement) {
  const rail = card.parentElement;
  if (!rail?.clientWidth) return false;
  // Layout offsets, not the box: a FLIP transform mid-flight would put the card where it is leaving from.
  // The rail is position: relative, so offsetLeft is the card's start in the rail's scroll content.
  const left = card.offsetLeft;
  if (left >= rail.scrollLeft && left + card.offsetWidth <= rail.scrollLeft + rail.clientWidth) return true;
  const smooth = !motionReduced();
  // The card's own start is one of the rail's snap points, so the scroll ends where the snap would put it.
  rail.scrollTo({ left, behavior: smooth ? "smooth" : "auto" });
  return true;
}

/** The split folded to one row of stories while one of them is on the table. */
export const SplitRail = forwardRef<HTMLOListElement, SplitRailProps>(function SplitRail(
  { fan, currentStoryId, canEdit, onDeal, showDetails = true, cardRef },
  ref,
) {
  const count = fan.planning.length;
  const onTableRef = useRef<HTMLLIElement>(null);
  // Reveal once per deal. A deal made while the phone Queue pane hides the table waits for the card's box;
  // after that, a reflow or a swipe is the user's and the rail stays put.
  useEffect(() => {
    const card = onTableRef.current;
    if (!card || revealInRail(card) || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (revealInRail(card)) observer.disconnect();
    });
    observer.observe(card);
    return () => observer.disconnect();
  }, [currentStoryId]);
  return (
    <ol ref={ref} data-split-rail="" data-fan-rail="" aria-label="Stories in this split">
      {fan.planning.map((story, index) => {
        const name = storyName(story);
        const isOnTable = story.id === currentStoryId;
        const blockers = blockerLinks(fan, story.id).map((link) => link.title);
        const waitsOn = blockers.length > 0 ? `waits on ${blockers.join(", ")}` : "";
        const place = `story ${index + 1} of ${count}`;
        const standing = story.estimateNeedsReview ? "Needs review" : story.estimate != null ? faceOf(story.estimate) : openEstimateWord(story);
        return (
          <li
            key={story.id}
            ref={isOnTable ? onTableRef : undefined}
            data-rail-item=""
            data-fan-item={story.id}
            data-on-table={isOnTable ? "" : undefined}
            aria-current={isOnTable ? "true" : undefined}
          >
            {isOnTable && <span data-split-marker="" data-fan-item="table-marker" aria-hidden="true" />}
            <span data-ord="" aria-hidden="true">
              {index + 1}
            </span>
            <h3 title={name}>
              {name}
              <span className="sr-only">
                , {place}
                {isOnTable && ", on the table"}
              </span>
            </h3>
            {waitsOn && (
              <span data-rail-sub="">
                <TtIcon name="arrow-r" size={16} />
                <span>{waitsOn}</span>
              </span>
            )}
            <div data-rail-foot="">
              <EstimateCard story={story} isOnTable={isOnTable} cardRef={cardRef && ((element) => cardRef(story.id, element))} />
              <StandingWords story={story} isOnTable={isOnTable} />
              {canEdit && onDeal && !isOnTable && (
                <button
                  type="button"
                  className="tt-btn tt-btn-ghost"
                  data-deal-hint=""
                  aria-label={`Deal ${name}: ${place}, ${standing}${waitsOn ? `, ${waitsOn}` : ""}`}
                  onClick={() => onDeal(story)}
                >
                  <TtIcon name="play" size={16} />
                  Deal
                </button>
              )}
              {isOnTable && showDetails && (
                <button type="button" className="tt-btn tt-btn-ghost" data-details-trigger="" popoverTarget={`story-details-${story.id}`}>
                  Story details
                </button>
              )}
            </div>
            {isOnTable && showDetails && (
              <div
                id={`story-details-${story.id}`}
                popover="auto"
                tabIndex={-1}
                data-story-details=""
                role="dialog"
                aria-label={`Story details: ${name}`}
                onToggle={(event) => {
                  const panel = event.currentTarget;
                  if ((event.nativeEvent as ToggleEvent).newState === "open") panel.focus();
                  else if (panel.contains(document.activeElement) || document.activeElement === document.body)
                    panel.closest<HTMLElement>("[data-rail-item]")?.querySelector<HTMLElement>("[data-details-trigger]")?.focus();
                }}
              >
                <p data-detail-title="">{[story.ref, story.title].filter(Boolean).join(" ") || name}</p>
                {story.notes && <p>{story.notes}</p>}
                {waitsOn && <p>{waitsOn[0].toUpperCase() + waitsOn.slice(1)}</p>}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
});
