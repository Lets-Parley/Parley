import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import type { Envelope, Story } from "../lib/api";
import { deckLabel } from "../lib/derive";
import { safeDisplayName } from "../lib/displayName";
import { spacePath } from "../lib/paths";
import { cardNumber, resultStats, tally } from "../lib/tally";
import { Avatar } from "./Avatar";
import { endedAtText } from "./EndedBanner";
import { Felt } from "./Felt";
import { buttonPrimary, buttonQuiet } from "./Modal";
import { PlayingCard } from "./PlayingCard";
import { TtIcon } from "./TtIcon";

const nameOf = (s: Story) => s.title || s.ref || "ad hoc round";
const estimated = (s: Story) => Boolean(s.estimate) && !s.estimateNeedsReview;
type Fate = "estimated" | "review" | "skipped" | "never";
/** From the story's own status, never by elimination. */
const fateOf = (s: Story): Fate =>
  estimated(s) ? "estimated" : s.estimateNeedsReview ? "review" : s.status === "voting" ? "skipped" : "never";
const CAPTION: Record<Fate, string> = { estimated: "estimated", review: "needs review", skipped: "left unestimated", never: "not dealt" };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The ended poker room (prototype .summary/.sum-head, renderSummary): the
 * room's name and when it ended, what it produced on the felt, a row per
 * story, who was here, and the way out. The server keeps votes only for the
 * story revealed when the room ended, so that row alone shows them, as its
 * last round.
 */
export function PokerSummary({
  env,
  stories,
  guest,
  isFacilitator,
  announce = false,
  onReopen,
}: {
  env: Envelope;
  stories: Story[];
  guest: boolean;
  isFacilitator: boolean;
  /** From useJustEnded: this tab watched the room end. */
  announce?: boolean;
  onReopen: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Watched it end: the controls in use are gone, so focus lands on what replaced them.
  useEffect(() => {
    if (announce) heading.current?.focus();
  }, [announce]);
  const person = (id: string) => env.participants.find((p) => p.userId === id);
  const personName = (id: string) => safeDisplayName(person(id)?.name ?? "someone");
  const deck = env.state.deck;
  const done = stories.filter(estimated);
  const count = (f: Fate) => stories.filter((s) => fateOf(s) === f).length;
  // A sum over T-shirt sizes or "?" would be a lie, so points only when every estimate is a number.
  const nums = done.map((s) => cardNumber(s.estimate!));
  const points = Math.round(nums.reduce((a, b) => a + b, 0) * 10) / 10;
  const headline = !done.length ? "Nothing was estimated"
    : nums.every(Number.isFinite) ? `${plural(points, "point", "points")} across ${plural(done.length, "story", "stories")}`
    : `${plural(done.length, "story", "stories")} estimated`;
  const parts = [
    count("review") && `${count("review")} need review`,
    count("skipped") && `${count("skipped")} left unestimated`,
    count("never") && `${count("never")} never dealt`,
  ].filter(Boolean);
  const facilitator = person(env.facilitatorId);
  const voters = new Set(stories.flatMap((s) => (s.votes ?? []).map((v) => v.userId)));
  const meta = [`Ended ${endedAtText(env.endedAt!)}`, facilitator && `Facilitated by ${safeDisplayName(facilitator.name)}`, deckLabel(deck.name)]
    .filter(Boolean).join(" · ");
  return (
    <section data-summary aria-labelledby="poker-summary-title" className="flex flex-col gap-6 pb-8">
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 id="poker-summary-title" ref={heading} tabIndex={-1} className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] wrap-anywhere">
            {env.title || "Planning poker"}
          </h1>
          <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-ink-soft">
            {facilitator && <Avatar name={facilitator.name} hue={facilitator.avatarHue} icon={facilitator.avatarIcon} size="xs" decorative />}
            <span>{meta}</span>
          </p>
        </div>
        {!guest && (
          <a href={`/api/sessions/${env.id}/export.csv`} download className={buttonPrimary + " inline-flex items-center gap-1.5"}>
            <TtIcon name="download" size={16} />Download CSV
          </a>
        )}
      </div>
      {announce && <p role="status" className="sr-only">This session has ended.</p>}

      <Felt variant="slim" aria-label="What the room produced" role="region" className="flex flex-col gap-5" style={{ padding: "24px clamp(20px, 4vw, 32px)" }}>
        <div>
          <h2 className="font-display text-[30px] leading-[34px] font-bold tracking-[-0.025em] text-[var(--tt-felt-ink)]">{headline}</h2>
          <p className="mt-1 text-[15px] font-medium text-[var(--tt-felt-ink-soft)]">{parts.join(" · ") || (stories.length ? "Every story was estimated." : "No stories were in this room.")}</p>
        </div>
        {stories.length > 0 && (
          <ul aria-label="Cards played" data-played-row className="flex flex-wrap">
            {stories.map((s) => {
              const f = fateOf(s);
              return (
                <li key={s.id} data-pl className="flex flex-col items-center gap-2 text-center">
                  {f === "estimated" ? <PlayingCard state="face" value={s.estimate!} width={58} />
                    : <span data-pl-blank={f === "never" ? "slot" : "skipped"} className="flex"><PlayingCard state={f === "never" ? "slot" : "back"} width={58} /></span>}
                  <span className="w-full truncate text-xs font-semibold text-[var(--tt-felt-ink)]" title={nameOf(s)}>{s.ref || nameOf(s)}</span>
                  <span className="text-xs font-medium text-[var(--tt-felt-ink-soft)]">{CAPTION[f]}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Felt>

      {stories.length > 0 && (
        <div>
          <h2 id="poker-stories" className="mb-3 font-display text-lg font-bold">Stories</h2>
          <div className="overflow-hidden rounded-panel border border-line bg-surface shadow-rest">
            <table aria-labelledby="poker-stories" className="w-full table-fixed text-left text-[13px]">
              <colgroup><col /><col className="w-[44%]" /></colgroup>
              <thead className="text-xs font-semibold text-ink-soft">
                <tr><th className="px-4 py-2.5">Story</th><th className="px-4 py-2.5">Estimate</th></tr>
              </thead>
              <tbody>
                {stories.map((s) => {
                  const f = fateOf(s);
                  const votes = Object.fromEntries((s.votes ?? []).map((v) => [v.userId, v.value]));
                  const r = s.votes?.length ? resultStats(tally(votes, Object.keys(votes), deck.values), personName) : null;
                  return (
                    <tr key={s.id} className="border-t border-line align-top">
                      <td className="px-4 py-3">
                        {s.ref && <span className="block font-mono text-[11px] text-ink-faint">{s.ref}</span>}
                        <span className="block truncate font-semibold" title={nameOf(s)}>{nameOf(s)}</span>
                        {f !== "estimated" && (env.state.dependencies ?? []).filter((d) => d.dependentId === s.id && !d.retiredAt).map((d) => (
                          <span key={d.id} className="mt-1 block text-xs text-ink-soft">
                            Blocked by {env.state.stories.find((b) => b.id === d.blockerId)?.title || "Unavailable sibling"} · {d.reviewState === "planning" ? "Planning dependency · Completion not checked" : "Needs review · blocker unavailable or changed"}
                          </span>
                        ))}
                      </td>
                      <td className="px-4 py-3">
                        {f === "estimated" ? <span className="font-display text-[22px] leading-none font-extrabold">{s.estimate}</span>
                          : f === "review" ? <span className="text-ink-soft">Needs review · previous {s.estimate}</span>
                          : f === "skipped" ? <span className="inline-flex rounded-full border border-line-strong px-2 py-0.5 text-xs font-semibold text-ink-soft">Unestimated</span>
                          : <span className="text-ink-soft">Not dealt</span>}
                        {r && (
                          <div data-last-round className="mt-2 text-xs">
                            <span className="block font-semibold text-ink-soft">Last round</span>
                            {r.headline ? <span className="font-semibold">{r.headline}</span> : (
                              <dl className="flex flex-wrap gap-x-3 gap-y-0.5">
                                {r.stats.map((x) => <div key={x.label} className="flex gap-1"><dt className="text-ink-soft">{x.label}</dt><dd className="font-semibold tabular-nums">{x.value}</dd></div>)}
                              </dl>
                            )}
                            {r.note && <span className="block text-ink-soft">{r.note}</span>}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {env.participants.length > 0 && (
        <div>
          <h2 id="poker-attend" className="mb-3 font-display text-lg font-bold">Who was here</h2>
          <ul aria-labelledby="poker-attend" className="flex flex-wrap gap-5">
            {env.participants.map((p) => {
              const roles = [p.userId === env.facilitatorId && "facilitated", p.guest && "guest", voters.has(p.userId) ? "voted" : p.spectator && "watched"].filter(Boolean);
              return (
                <li key={p.userId} className="flex min-w-[200px] items-center gap-2.5">
                  <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="md" decorative />
                  <span>
                    <span className="block text-sm font-semibold">{safeDisplayName(p.name)}</span>
                    {roles.length > 0 && <span className="block text-xs font-medium text-ink-soft">{roles.join(" · ")}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {!guest && (
        <div className="flex flex-wrap gap-2.5">
          <Link to={spacePath(env.orgSlug, env.spaceSlug)} className={buttonQuiet + " inline-flex items-center justify-center"}>Back to the space</Link>
          {isFacilitator && <button className={buttonQuiet} onClick={onReopen}>Reopen it</button>}
        </div>
      )}
    </section>
  );
}
