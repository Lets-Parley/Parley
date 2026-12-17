import type { Envelope, Person, SessionProgress, Story } from "./api";
import { provenanceText } from "./splitFan";
import { cardNumber } from "./tally";

const DECK_LABELS: Record<string, string> = {
  fibonacci: "Fibonacci",
  "modified-fibonacci": "Modified Fibonacci",
  tshirt: "T-shirt",
  "powers-of-2": "Powers of 2",
};

/** A deck for people: the built-ins are slugs on the wire, a custom deck is already named. */
export function deckLabel(name: string): string {
  return DECK_LABELS[name] ?? name;
}

/** How long a stranded table waits before anyone may take the chair. */
export const GRACE_SECONDS = 60;

/**
 * "N of M voted", where M is who could plausibly still vote.
 *
 * Away seats show "zzz" and cannot vote, so counting them in the denominator
 * means "N of N" never arrives while someone is disconnected. Anyone who
 * already voted still counts, even if they dropped afterwards.
 */
export function voteTally(
  seated: Person[],
  online: Set<string>,
  votedUserIds: string[],
  votes: Map<string, string>,
): { votedCount: number; canVote: number; voted: Set<string>; waiting: Person[]; away: number } {
  // One rule for "has voted", shared by the count and by each seat's card —
  // two copies of it can disagree, and then the footer contradicts the table.
  const voted = new Set(votedUserIds);
  for (const userId of votes.keys()) voted.add(userId);
  // And one rule for "is in this round", shared by the denominator and by the
  // "waiting on" line. The line used to restate only the "has not voted" half
  // of it and named away seats the denominator had already left out, so
  // "0 of 1 voted" sat above "Waiting on Dana Whitfield, skippy" — a person
  // whose own card said zzz. `waiting` is the same set minus whoever voted.
  const inRound = seated.filter((p) => online.has(p.userId) || voted.has(p.userId));
  return {
    votedCount: seated.filter((p) => voted.has(p.userId)).length,
    canVote: inRound.length,
    voted,
    waiting: inRound.filter((p) => !voted.has(p.userId)),
    // Seated but gone and not voted: the people the denominator left out.
    away: seated.length - inRound.length,
  };
}

/**
 * Whether to offer the facilitator chair, and how long the grace period has
 * left. `graceLeft` reaching 0 is the claimable moment, not a falsy nothing —
 * see the button's `=== null` test.
 */
export function claimState(
  env: Pick<
    Envelope,
    "facilitatorConnected" | "facilitatorOfflineSince" | "serverTime" | "endedAt"
  >,
  isFacilitator: boolean,
): { showClaim: boolean; offlineFor: number | null; graceLeft: number | null } {
  const offlineFor = env.facilitatorOfflineSince
    ? Math.floor((Date.parse(env.serverTime) - Date.parse(env.facilitatorOfflineSince)) / 1000)
    : null;
  const showClaim =
    !env.facilitatorConnected && !isFacilitator && offlineFor !== null && env.endedAt === null;
  return {
    showClaim,
    offlineFor,
    graceLeft: showClaim ? Math.max(0, GRACE_SECONDS - (offlineFor as number)) : null,
  };
}

/** Historical flat stories omit role; removed and proposed stories never count. */
export function isPlanningStory(story: Story): boolean {
  return (!story.planningRole || story.planningRole === "planning") && !story.removedAt;
}

export function isSettledStory(story: Story): boolean {
  return Boolean(story.estimate) && !story.estimateNeedsReview;
}

/** Sum the decimal values before rounding. Decimal halves go toward positive
 * infinity, matching the queue's Math.round policy, independent of row order. */
function roundedStoryPoints(cards: number[]): number | null {
  if (cards.length === 0 || !cards.every(Number.isFinite)) return null;
  // Use each finite card's canonical decimal, including scientific notation.
  // An integer coefficient and power of ten keep addition exact.
  const decimalCards = cards.map((card) => {
    const [mantissa, exponent = "0"] = String(card).split("e");
    const [whole, fraction = ""] = mantissa.split(".");
    return { coefficient: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
  });
  const scale = decimalCards.reduce((smallest, card) => Math.min(smallest, card.exponent), -1);
  const sum = decimalCards.reduce(
    (total, card) => total + card.coefficient * 10n ** BigInt(card.exponent - scale),
    0n,
  );
  const perTenth = 10n ** BigInt(-1 - scale);
  const remainder = sum % perTenth;
  let tenths = sum / perTenth;
  if (remainder * 2n >= perTenth) tenths += 1n;
  if (remainder * 2n < -perTenth) tenths -= 1n;
  const points = Number(`${tenths}e-1`);
  return Number.isFinite(points) ? points : null;
}

/** A room has a points total only when all of its settled estimates are numeric. */
export function sessionTally(stories: Story[]) {
  const planning = stories.filter(isPlanningStory);
  const estimated = planning.filter(isSettledStory);
  const points = roundedStoryPoints(estimated.map((story) => cardNumber(story.estimate!)));
  return { planning, estimated, points };
}

/** A story with no number: dealt and left reads "Not estimated", never dealt reads "To go". */
export const openEstimateWord = (story: Story) => (story.status === "voting" ? "Not estimated" : "To go");

export function estimateLabel(story: Story): string {
  if (story.estimate == null) return openEstimateWord(story);
  if (story.estimateNeedsReview) return `Needs review · previous ${story.estimate}`;
  return [story.estimate, provenanceText(story.estimateProvenance)].filter(Boolean).join(" · ");
}

/**
 * How far a room has got, or "" when there is nothing to count: a kind that
 * reports no progress, or a room with no stories and nobody queued yet.
 * `ended` drops the poker total — the logbook's question is what the room
 * came to, not what it left undone.
 */
export function progressText(p: SessionProgress | null, ended = false): string {
  if (p?.kind === "core.retro") {
    return `${p.notes} ${p.notes === 1 ? "note" : "notes"} · ${p.actions} ${p.actions === 1 ? "action" : "actions"}`;
  }
  if (!p || p.total === 0) return "";
  if (p.kind === "standup") return `${p.answered} of ${p.total} answered`;
  return ended ? `${p.settled} settled` : `${p.settled} of ${p.total} settled`;
}
