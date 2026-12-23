import { useId, useState } from "react";
import type { Story } from "../lib/api";
import { openEstimateWord } from "../lib/derive";
import { CardMenu, type MenuCloseCause } from "./CardMenu";
import { TtIcon } from "./TtIcon";
import {
  blockReason,
  blockerLinks,
  isLinked,
  linkChipText,
  provenanceText,
  storyName,
  type BlockerLink,
  type SplitFan,
} from "../lib/splitFan";

export const DEPENDENCY_NOTICE = "Planning dependency · Completion not checked";

export function BlockedByMenu({
  fan,
  story,
  error,
  onToggle,
  onClose,
}: {
  fan: SplitFan;
  story: Story;
  error: string;
  onToggle: (blockerId: string, shouldLink: boolean) => Promise<void> | void;
  onClose: (cause: MenuCloseCause) => void;
}) {
  const reasonPrefix = useId();
  const [pendingChoices, setPendingChoices] = useState<Record<string, boolean>>({});
  async function toggle(blockerId: string, shouldLink: boolean) {
    setPendingChoices((choices) => ({ ...choices, [blockerId]: shouldLink }));
    try {
      await onToggle(blockerId, shouldLink);
    } finally {
      setPendingChoices((choices) => {
        const remaining = { ...choices };
        delete remaining[blockerId];
        return remaining;
      });
    }
  }
  const siblings = fan.children.filter((sibling) => sibling.id !== story.id);
  const unavailable = blockerLinks(fan, story.id).filter(
    (link) => !siblings.some((sibling) => sibling.id === link.blockerId),
  );
  return (
    <CardMenu heading={`${storyName(story)} is blocked by`} onClose={onClose} footer={DEPENDENCY_NOTICE}>
      {siblings.length === 0 && unavailable.length === 0 && (
        <p className="tt-menu-foot">Add another story first.</p>
      )}
      {siblings.map((sibling) => {
        const isSavedLink = isLinked(fan, story.id, sibling.id);
        const isChecked = pendingChoices[sibling.id] ?? isSavedLink;
        const reason = isSavedLink ? "" : blockReason(fan, story.id, sibling.id);
        const reasonId = `${reasonPrefix}-${sibling.id}`;
        return (
          <label key={sibling.id} data-m-choice="" data-refused={reason ? "" : undefined}>
            <input
              type="checkbox"
              className="tt-check"
              checked={isChecked}
              aria-disabled={reason ? true : undefined}
              aria-describedby={reason ? reasonId : undefined}
              onChange={(event) => {
                if (reason) return;
                void toggle(sibling.id, event.target.checked);
              }}
            />
            <span>
              {storyName(sibling)}
              {reason && <small id={reasonId}>{reason}</small>}
            </span>
          </label>
        );
      })}
      {unavailable.map((link) => (
        <label key={link.edgeId} data-m-choice="">
          <input type="checkbox" className="tt-check" checked={pendingChoices[link.blockerId] ?? true} onChange={() => void toggle(link.blockerId, false)} />
          <span>
            {link.title}
            <small>No longer in this split · needs review. Untick to drop the link.</small>
          </span>
        </label>
      ))}
      {error && (
        <p role="alert" data-split-alert="">
          {error}
        </p>
      )}
    </CardMenu>
  );
}

export function DependencyChips({ links }: { links: BlockerLink[] }) {
  if (links.length === 0) return null;
  return (
    <ul data-waits="" aria-label="Waits on">
      {links.map((link) => (
        <li key={link.edgeId} data-edge-id={link.edgeId} data-unavailable={link.isUnavailable ? "" : undefined}>
          <TtIcon name="arrow-r" size={16} />
          {linkChipText(link)}
        </li>
      ))}
    </ul>
  );
}

export function TicketEstimate({ story }: { story: Story }) {
  if (story.estimate == null) return <>{openEstimateWord(story)}</>;
  const points = <span className="font-mono font-bold text-(color:--tt-ink)">{story.estimate}</span>;
  if (story.estimateNeedsReview) return <>Needs review · previous {points}</>;
  return (
    <>
      {points}{provenanceText(story.estimateProvenance) && ` · ${provenanceText(story.estimateProvenance)}`}
    </>
  );
}
