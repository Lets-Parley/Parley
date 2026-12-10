import type { Story } from "../lib/api";
import { resultStats, tally } from "../lib/tally";
import { Felt } from "./Felt";
import { PlayingCard } from "./PlayingCard";

const nameOf = (s: Story) => s.title || s.ref || "ad hoc round";
const estimated = (s: Story) => Boolean(s.estimate) && !s.estimateNeedsReview;

/**
 * The ended poker room's record (prototype `renderSummary`): what the room
 * produced on the felt, one card per story, then a row per story with its
 * estimate and final votes as labeled stats. `points` comes from
 * sessionTally, so ½ counts as 0.5 there and here alike.
 */
export function PokerSummary({
  stories,
  points,
  deck,
  nameOf: personName,
}: {
  stories: Story[];
  points: number;
  deck: string[];
  nameOf: (userId: string) => string;
}) {
  const done = stories.filter(estimated);
  // Votes survive only on some stories; no column of "No votes" when none do.
  const hasVotes = stories.some((s) => s.votes?.length);
  const skipped = stories.filter((s) => !estimated(s) && s.status === "voting");
  const never = stories.length - done.length - skipped.length;
  const headline = done.length
    ? `${points} ${points === 1 ? "point" : "points"} across ${done.length} ${done.length === 1 ? "story" : "stories"}`
    : "Nothing was estimated";
  const parts = [skipped.length && `${skipped.length} left unestimated`, never && `${never} never dealt`].filter(Boolean);
  return (
    <div className="mt-5 flex flex-col gap-6 text-left">
      <Felt variant="slim" aria-label="What the room produced" role="region" className="flex flex-col gap-5" style={{ padding: "24px clamp(20px, 4vw, 32px)" }}>
        <div>
          <h2 className="font-display text-[30px] leading-[34px] font-bold tracking-[-0.025em] text-[var(--tt-felt-ink)]">{headline}</h2>
          <p className="mt-1 text-[15px] font-medium text-[var(--tt-felt-ink-soft)]">{parts.join(" · ") || (stories.length ? "Every story was estimated." : "No stories were in this room.")}</p>
        </div>
        {stories.length > 0 && (
          <ul aria-label="Cards played" className="flex flex-wrap gap-5">
            {stories.map((s) => (
              <li key={s.id} className="flex w-[92px] flex-col items-center gap-2 text-center">
                {estimated(s) ? <PlayingCard state="face" value={s.estimate!} width={58} /> : <PlayingCard state="slot" width={58} />}
                <span className="w-full truncate text-xs font-semibold text-[var(--tt-felt-ink)]" title={nameOf(s)}>{s.ref || nameOf(s)}</span>
                <span className="text-xs font-medium text-[var(--tt-felt-ink-soft)]">
                  {estimated(s) ? "estimated" : skipped.includes(s) ? "left unestimated" : "not dealt"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Felt>
      {stories.length > 0 && (
        <div>
          <h2 id="poker-stories" className="mb-3 font-display text-lg font-bold">Stories</h2>
          <div className="overflow-x-auto rounded-panel border border-line bg-surface shadow-rest">
            <table aria-labelledby="poker-stories" className="w-full text-left text-[13px]">
              <thead className="text-xs font-semibold text-ink-soft">
                <tr><th className="px-4 py-2.5">Story</th><th className="px-4 py-2.5">Estimate</th>{hasVotes && <th className="px-4 py-2.5">Final votes</th>}</tr>
              </thead>
              <tbody>
                {stories.map((s) => {
                  const votes = Object.fromEntries((s.votes ?? []).map((v) => [v.userId, v.value]));
                  const r = s.votes?.length ? resultStats(tally(votes, Object.keys(votes), deck), personName) : null;
                  return (
                    <tr key={s.id} className="border-t border-line align-top">
                      <td className="max-w-[320px] px-4 py-3">
                        {s.ref && <span className="block font-mono text-[11px] text-ink-faint">{s.ref}</span>}
                        <span className="block font-semibold wrap-anywhere">{s.title || nameOf(s)}</span>
                      </td>
                      <td className="px-4 py-3">
                        {estimated(s) ? <span className="font-display text-[22px] leading-none font-extrabold">{s.estimate}</span>
                          : <span className="text-ink-soft">{skipped.includes(s) ? "Unestimated" : "Not dealt"}</span>}
                      </td>
                      {hasVotes && <td className="px-4 py-3">
                        {!r ? <span className="text-ink-soft">No votes</span> : r.headline ? <span className="font-semibold">{r.headline}</span> : (
                          <dl className="flex flex-wrap gap-x-3 gap-y-0.5">
                            {r.stats.map((x) => <div key={x.label} className="flex gap-1"><dt className="text-ink-soft">{x.label}</dt><dd className="font-semibold tabular-nums">{x.value}</dd></div>)}
                          </dl>
                        )}
                        {r?.note && <span className="block text-xs text-ink-soft">{r.note}</span>}
                      </td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
