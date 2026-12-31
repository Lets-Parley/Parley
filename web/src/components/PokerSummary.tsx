import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Envelope, Story } from "../lib/api";
import { deckLabel, isSettledStory, sessionTally } from "../lib/derive";
import { safeDisplayName } from "../lib/displayName";
import { spacePath } from "../lib/paths";
import { resultStats, tally } from "../lib/tally";
import { Avatar } from "./Avatar";
import { endedAtText } from "./EndedBanner";
import { Felt } from "./Felt";
import { buttonLead, buttonPrimary, buttonQuiet } from "./Modal";
import { PlayingCard } from "./PlayingCard";
import { TtIcon } from "./TtIcon";
import { FRAME_MS, motionReduced, springSettle } from "../lib/motion";

/** Rises 48px into place and settles with a little overshoot. */
const ENTER_SPRING = springSettle(260, 24);

const nameOf = (s: Story) => s.title || s.ref || "ad hoc round";
type Fate = "estimated" | "review" | "skipped" | "never";
/** From the story's own status, never by elimination. */
const fateOf = (s: Story): Fate =>
  isSettledStory(s) ? "estimated" : s.estimateNeedsReview ? "review" : s.status === "voting" ? "skipped" : "never";
const CAPTION: Record<Fate, string> = { estimated: "estimated", review: "needs review", skipped: "not estimated", never: "to go" };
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
  stories: allStories,
  guest,
  isFacilitator,
  jiraWrite,
  onDownload,
  announce = false,
  enter = false,
  ready = true,
  lead = false,
  tools,
  onReopen,
}: {
  /** The room toolbar (Present, options): it sits in the summary's header row, not above it. */
  tools?: ReactNode;
  env: Envelope;
  stories: Story[];
  guest: boolean;
  isFacilitator: boolean;
  jiraWrite?: ReactNode;
  onDownload?: () => void;
  /** From useJustEnded: this tab watched the room end. */
  announce?: boolean;
  /** The live table just left: rise into place on a spring (a short fade under reduced motion). */
  enter?: boolean;
  /** False while the live table is still leaving over it: focus waits for this. */
  ready?: boolean;
  /** The facilitator's view: Download CSV is the room's one lead. */
  lead?: boolean;
  onReopen: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!enter || !el || typeof el.animate !== "function") return;
    // Reduced motion: an instant swap. Download CSV's edge is never faded in.
    if (motionReduced()) return;
    // No fade: Download CSV leads from the first frame, its edge at full strength (#1325).
    el.animate(ENTER_SPRING.map((x) => ({ transform: `translateY(${(48 * x).toFixed(1)}px)` })), {
      duration: ENTER_SPRING.length * FRAME_MS, easing: "linear",
    });
    // Mount only: the entrance plays once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Watched it end: the controls in use are gone, so focus lands on what replaced them.
  useEffect(() => {
    if (announce && ready) heading.current?.focus();
  }, [announce, ready]);
  const person = (id: string) => env.participants.find((p) => p.userId === id);
  const personName = (id: string) => safeDisplayName(person(id)?.name ?? "someone");
  const deck = env.state.deck;
  const { planning: stories, estimated: done, points } = sessionTally(allStories);
  const count = (f: Fate) => stories.filter((s) => fateOf(s) === f).length;
  const headline = !done.length ? "Nothing was estimated"
    : points !== null ? `${plural(points, "point", "points")} across ${plural(done.length, "story", "stories")}`
    : `${plural(done.length, "story", "stories")} estimated`;
  const parts = [
    count("review") && `${count("review")} ${count("review") === 1 ? "needs" : "need"} review`,
    count("skipped") && `${count("skipped")} not estimated`,
    count("never") && `${count("never")} to go`,
  ].filter(Boolean);
  const facilitator = person(env.facilitatorId);
  const voters = new Set(stories.flatMap((s) => (s.votes ?? []).map((v) => v.userId)));
  const hasVotes = voters.size > 0;
  // Someone who voted and then left the room is still someone who was here.
  const attendees = env.participants;
  const gone = [...voters].filter((id) => !person(id)).length;
  const meta = [`Ended ${endedAtText(env.endedAt!)}`, facilitator && `Facilitated by ${safeDisplayName(facilitator.name)}`, deckLabel(deck.name)]
    .filter(Boolean).join(" · ");
  return (
    <section ref={root} data-summary data-enter={enter || undefined} aria-labelledby="poker-summary-title" className="flex flex-col gap-6 pb-8">
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex min-w-0 flex-1 basis-[280px] flex-col gap-1.5">
          <h1 id="poker-summary-title" ref={heading} tabIndex={-1} className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] wrap-anywhere">
            {env.title || "Planning poker"}
          </h1>
          <p className="flex flex-nowrap items-start gap-2 text-[13px] font-medium text-(color:--tt-ink-soft)">
            {facilitator && <span className="mt-0.5 shrink-0"><Avatar name={facilitator.name} hue={facilitator.avatarHue} icon={facilitator.avatarIcon} size="xs" decorative /></span>}
            <span className="min-w-0">{meta}</span>
          </p>
        </div>
        {!guest && (
          <a href={`/api/sessions/${env.id}/export.csv`} download onClick={onDownload && ((event) => {
            event.preventDefault();
            onDownload();
          })} data-lead={lead || undefined} className={(lead ? buttonLead : buttonPrimary) + " inline-flex items-center gap-1.5"}>
            <TtIcon name="download" size={16} />Download CSV
          </a>
        )}
        {tools}
      </div>
      {announce && <p role="status" className="sr-only">This room has ended.</p>}

      <Felt variant="slim" aria-label="What the room produced" role="region" data-played className="flex flex-col gap-5" style={{ padding: "24px clamp(16px, 4vw, 32px)", "--n": stories.length } as CSSProperties}>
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

      {isFacilitator && !guest && jiraWrite}
      <div data-sum-lower className="flex flex-col gap-6">
      {stories.length > 0 && (
        <div className="min-w-0">
          <h2 id="poker-stories" className="mb-3 font-display text-lg font-bold">Stories</h2>
          <div className="tt-card overflow-hidden">
            <table aria-labelledby="poker-stories" className="w-full table-fixed text-left text-[13px]">
              <colgroup><col /><col className="w-[124px] sm:w-[160px]" />{hasVotes && <col className="w-[34%] sm:w-[38%]" />}</colgroup>
              <thead className="text-xs font-semibold text-(color:--tt-ink-soft)">
                <tr><th className="px-4 py-2.5">Story</th><th className="py-2.5 pr-3 pl-2 sm:px-4">Estimate</th>{hasVotes && <th className="px-4 py-2.5">Last round</th>}</tr>
              </thead>
              <tbody>
                {stories.map((s) => {
                  const f = fateOf(s);
                  const votes = Object.fromEntries((s.votes ?? []).map((v) => [v.userId, v.value]));
                  const r = s.votes?.length ? resultStats(tally(votes, Object.keys(votes), deck.values), personName, deck.ordinal) : null;
                  return (
                    <tr key={s.id} className="border-t border-(color:--tt-line) align-top">
                      <td className="px-4 py-3">
                        {s.ref && <span className="block font-mono text-[12px] text-(color:--tt-ink-mute)">{s.ref}</span>}
                        <span className="block truncate font-semibold" title={nameOf(s)}>{nameOf(s)}</span>
                        {f !== "estimated" && (env.state.dependencies ?? []).filter((d) => d.dependentId === s.id && !d.retiredAt).map((d) => (
                          <span key={d.id} className="mt-1 block text-xs text-(color:--tt-ink-soft)">
                            Blocked by {env.state.stories.find((b) => b.id === d.blockerId)?.title || "Unavailable sibling"} · {d.reviewState === "planning" ? "Planning dependency · Completion not checked" : "Needs review · blocker unavailable or changed"}
                          </span>
                        ))}
                      </td>
                      <td className="py-3 pr-3 pl-2 sm:px-4">
                        {f === "estimated" ? <span className="font-display text-[22px] leading-none font-extrabold">{s.estimate}</span>
                          : f === "review" ? <span className="text-(color:--tt-ink-soft)">Needs review · previous {s.estimate}</span>
                          : f === "skipped" ? <span className="tt-badge tt-badge-outline">Not estimated</span>
                          : <span className="text-(color:--tt-ink-soft)">To go</span>}
                      </td>
                      {hasVotes && <td className="px-4 py-3">
                        {r && (
                          <div data-last-round className="text-xs">
                            {r.headline ? <span className="font-semibold">{r.headline}</span> : (
                              <dl className="flex flex-wrap gap-x-3 gap-y-0.5">
                                {r.stats.map((x) => <div key={x.label} className="flex gap-1"><dt className="text-(color:--tt-ink-soft)">{x.label}</dt><dd className="font-semibold tabular-nums">{x.value}</dd></div>)}
                              </dl>
                            )}
                            {r.note && <span className="block text-(color:--tt-ink-soft)">{r.note}</span>}
                          </div>
                        )}
                      </td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}


      {(attendees.length > 0 || gone > 0) && (
        <div>
          <h2 id="poker-attend" className="mb-3 font-display text-lg font-bold">Who was here</h2>
          <ul aria-labelledby="poker-attend" className="flex flex-wrap gap-5">
            {attendees.map((p) => {
              const roles = [p.userId === env.facilitatorId && "facilitated", p.guest && "guest", voters.has(p.userId) ? "voted" : p.spectator && "watched"].filter(Boolean);
              if (!roles.length) roles.push("joined");
              return (
                <li key={p.userId} className="flex min-w-[200px] items-center gap-2.5">
                  <Avatar name={p.name} hue={p.avatarHue} icon={p.avatarIcon} size="md" decorative />
                  <span>
                    <span className="block text-sm font-semibold">{safeDisplayName(p.name)}</span>
                    <span className="block text-xs font-medium text-(color:--tt-ink-soft)">{roles.join(" · ")}</span>
                  </span>
                </li>
              );
            })}
          </ul>
          {gone > 0 && <p className="mt-3 text-xs font-medium text-(color:--tt-ink-soft)">{gone === 1 ? "1 other voted, then left" : `${gone} others voted, then left`}</p>}
        </div>
      )}
      </div>

      {!guest && (
        <div className="flex flex-wrap gap-2.5">
          <Link to={spacePath(env.orgSlug, env.spaceSlug)} className={buttonQuiet + " inline-flex items-center justify-center"}>Back to the space</Link>
          {isFacilitator && <button className={buttonQuiet} onClick={onReopen}>Reopen it</button>}
        </div>
      )}
    </section>
  );
}
