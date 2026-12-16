import type { Ref } from "react";
import type { Story } from "../lib/api";
import { openEstimateWord } from "../lib/derive";
import { estimateStanding, provenanceText } from "../lib/splitFan";
import { faceOf } from "./Table";

/** A story's estimate as a card piece: face, stale face, the marigold-framed back while on the table, or an empty slot. */
export function EstimateCard({ story, isOnTable, cardRef }: { story: Story; isOnTable: boolean; cardRef?: Ref<HTMLSpanElement> }) {
  const standing = estimateStanding(story, isOnTable);
  const face = story.estimate ? faceOf(story.estimate) : "";
  const isFace = standing === "accepted" || standing === "needs-review";
  return (
    <span
      ref={cardRef}
      aria-hidden="true"
      data-est=""
      data-pcard={isFace ? "face" : standing === "on-table" ? "back" : "slot"}
      data-stale={standing === "needs-review" ? "" : undefined}
      data-vacant={standing === "not-estimated" ? "" : undefined}
      data-long={face.length > 2 ? "" : undefined}
    >
      {isFace ? face : ""}
    </span>
  );
}

/** The words beside the card: provenance first, the face for screen readers. */
export function StandingWords({ story, isOnTable }: { story: Story; isOnTable: boolean }) {
  const standing = estimateStanding(story, isOnTable);
  const face = story.estimate ? faceOf(story.estimate) : "";
  return (
    <span data-stand-txt="">
      {standing === "accepted" && (
        <b>
          <span className="sr-only">Estimate {face}, </span>
          {provenanceText(story.estimateProvenance) || "Estimated"}
          <span data-stand-face="" aria-hidden="true">{` · ${face}`}</span>
        </b>
      )}
      {standing === "needs-review" && (
        <b>
          Needs review<span className="sr-only">, previous estimate {face}</span>
          <span data-was="" aria-hidden="true">{` · was ${face}`}</span>
        </b>
      )}
      {standing === "on-table" && <b>On the table</b>}
      {standing === "not-estimated" && <b>{openEstimateWord(story)}</b>}
    </span>
  );
}
