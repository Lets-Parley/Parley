import { useRef } from "react";

/**
 * A round boundary, detected client-side.
 *
 * NOT `env.version`: the server bumps that in six write paths — addStory,
 * patchStory, selectStory, castVote, reveal and reset — so keying anything
 * per-round to it resets on every vote cast. Verified in
 * internal/poker/routes.go. Do not re-derive this.
 *
 * What actually only happens at a boundary: the story changes, the reveal
 * flag flips, or the vote count DROPS to zero. Votes can be changed but never
 * withdrawn, so within one round the count only climbs; a fall to zero is a
 * reset and nothing else. That catches the pre-reveal Reset the old
 * `[currentStoryId, revealed]` effect missed entirely — it writes false over
 * false and leaves the story alone, so neither dependency moves.
 */
export function useRoundEpoch(
  storyId: string | null,
  revealed: boolean,
  votedCount: number,
): number {
  const prev = useRef({ storyId, revealed, votedCount, epoch: 0 });
  const p = prev.current;
  const boundary =
    p.storyId !== storyId || p.revealed !== revealed || (votedCount === 0 && p.votedCount > 0);
  if (boundary) prev.current = { storyId, revealed, votedCount, epoch: p.epoch + 1 };
  else prev.current = { ...p, votedCount };
  return prev.current.epoch;
}
