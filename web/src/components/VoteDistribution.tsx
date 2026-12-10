import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { resultStats, tally } from "../lib/tally";
import { FRAME_MS, fallFrames, motionReduced, springSettle } from "../lib/motion";
import { Avatar } from "./Avatar";
import { CardFace } from "./PlayingCard";

export type VotePerson = { name: string; hue: number; icon?: string };

const SPECIALS = new Set(["?", "coffee"]);
const num = (f: string) => (f === "½" ? 0.5 : Number(f));
const first = (name: string) => name.trim().split(/\s+/)[0] ?? name;
/** Px between stacked avatars (md disc 38 + 3 gap). */
const ROW = 41;
/** Every avatar is let go from this far above the top of the strip. */
const RELEASE = 72;
/** Gravity and bounce of the drop, the same constants as `fallFrames`. */
const G = 4200;

/** Fractional step of `v` on the numeric faces, so a median between two cards lands between them. */
function stepOf(faces: string[], v: number): number {
  const vals = faces.map(num);
  if (v <= vals[0]) return 0;
  for (let i = 0; i < vals.length - 1; i++) if (v <= vals[i + 1]) return i + (v - vals[i]) / (vals[i + 1] - vals[i]);
  return vals.length - 1;
}

/**
 * The revealed round as a people strip: the whole deck is the axis, every vote
 * is the person who cast it stacked on their card, a recessed lane spans Min to
 * Max with a Median rule and a Mean diamond, and the most-voted card is the big
 * numeral beside it. Coffee, unsure and away sit apart. One component for the
 * landing demo and the poker room.
 *
 * On mount each avatar drops onto its stack under gravity and bounces to rest,
 * bottom of a stack first; the Median and Mean slide in on a damped spring and
 * the numeral drops last. `delay` holds all of it (hidden) until the cards are
 * face up. `still` or reduced motion draws the resting state.
 */
export function VoteDistribution({
  votes,
  voterIds,
  deck,
  person,
  me,
  still = false,
  delay = 0,
  paused = false,
}: {
  votes: Record<string, string | null | undefined>;
  voterIds: string[];
  deck: string[];
  person: (id: string) => VotePerson;
  me?: string;
  still?: boolean;
  delay?: number;
  paused?: boolean;
}) {
  const t = tally(votes, voterIds, deck);
  const s = resultStats(t, (id) => first(person(id).name));
  const faces = deck.filter((f) => !SPECIALS.has(f));
  const numeric = faces.every((f) => Number.isFinite(num(f)));
  const n = faces.length;
  const x = (step: number) => `${((step + 0.5) / n) * 100}%`;
  const stat = (label: string) => s.stats.find((q) => q.label === label)?.value;
  const median = numeric && stat("Median") !== undefined ? Number(stat("Median")) : undefined;
  const mean = numeric && stat("Mean") !== undefined ? Number(stat("Mean")) : undefined;
  const rows = Math.max(1, ...Object.values(t.counts));
  const spread = t.kind === "Spread";
  const tie = t.modes.length > 1 && !spread;
  const voters = (f: string) => voterIds.filter((id) => votes[id] === f);
  const hasStrip = t.modes.length > 0;
  const loI = t.lo ? faces.indexOf(t.lo) : -1;
  const hiI = t.hi ? faces.indexOf(t.hi) : -1;
  const ends = t.lo !== t.hi;
  const label = (step: number) => `clamp(44px, ${x(step)}, calc(100% - 44px))`;

  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || still || motionReduced() || typeof el.animate !== "function") return;
    const anims: Animation[] = [];
    const fadeIn = (k: number) => (k < 5 ? k / 5 : 1);
    let last = delay;
    // Columns in deck order, each 70ms after the last; inside a column a disc
    // lets go only once the one beneath it will have landed.
    el.querySelectorAll<HTMLElement>("[data-vd-col]").forEach((col, c) => {
      let below = -Infinity;
      col.querySelectorAll<HTMLElement>("[data-vd-dot]").forEach((dot, j) => {
        const h = RELEASE + (rows - 1 - j) * ROW;
        const ys = fallFrames(h, G);
        const firstHit = Math.sqrt((2 * h) / G) * 1000;
        const start = Math.max(delay + c * 70, below + 60 - firstHit);
        below = start + firstHit;
        const ms = ys.length * FRAME_MS;
        last = Math.max(last, start + ms);
        anims.push(
          dot.animate(
            ys.map((y, k) => ({ transform: `translateY(${y.toFixed(1)}px)`, opacity: fadeIn(k) })),
            { duration: ms, delay: start, easing: "linear", fill: "backwards" },
          ),
        );
      });
    });
    const lane = el.querySelector<HTMLElement>("[data-vd-marks]");
    const w = lane?.getBoundingClientRect().width ?? 0;
    el.querySelectorAll<HTMLElement>("[data-vd-slide]").forEach((m, i) => {
      // From the start of the axis to its step, on a spring, the Mean a beat after the Median.
      const to = (Number(m.dataset.vdSlide) / 100) * w;
      const xs = springSettle(170, 17 + i * 3);
      anims.push(
        m.animate(
          xs.map((u, k) => ({ transform: `translateX(${(-u * to).toFixed(1)}px)`, opacity: fadeIn(k) })),
          { duration: xs.length * FRAME_MS, delay: delay + 120 + i * 90, easing: "linear", fill: "backwards" },
        ),
      );
    });
    el.querySelectorAll<HTMLElement>("[data-vd-hero]").forEach((h) => {
      const ys = fallFrames(28, G, 0.3);
      anims.push(
        h.animate(
          ys.map((y, k) => ({ transform: `translateY(${y.toFixed(1)}px)`, opacity: fadeIn(k) })),
          { duration: ys.length * FRAME_MS, delay: last, easing: "linear", fill: "backwards" },
        ),
      );
    });
    // The body is held (no layout shift) and shown in the same frame the first piece starts.
    el.querySelectorAll<HTMLElement>("[data-vd-fixed]").forEach((f) =>
      anims.push(f.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1, delay, fill: "backwards" })),
    );
    return () => anims.forEach((a) => a.cancel());
    // A new round remounts; the votes of one round never change after reveal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [still, delay]);
  useLayoutEffect(() => {
    root.current?.getAnimations?.({ subtree: true }).forEach((a) => (paused ? a.pause() : a.play()));
  }, [paused]);

  const aside = (t.coffee > 0 || t.unsure > 0 || t.missing.length > 0) && (
    <div data-vd-aside data-vd-fixed>
      <div data-vd-extras>
        {t.coffee > 0 && (
          <figure>
            <span data-pcard="face" style={{ "--w": "28px" } as CSSProperties}>
              <CardFace value="coffee" />
            </span>
            coffee ×{t.coffee}
          </figure>
        )}
        {t.unsure > 0 && (
          <figure>
            <span data-pcard="face" style={{ "--w": "28px" } as CSSProperties}>
              <CardFace value="?" />
            </span>
            unsure ×{t.unsure}
          </figure>
        )}
        {t.missing.map((id) => (
          <figure key={id}>
            <span data-pcard="slot" data-vd-ghost style={{ "--w": "28px" } as CSSProperties} />
            {first(person(id).name)}
          </figure>
        ))}
      </div>
    </div>
  );

  return (
    <div ref={root} data-vote-distribution data-kind={t.kind}>
      <p data-vd-sr>{[s.sentence, s.note && `${s.note}.`].filter(Boolean).join(" ")}</p>
      <div data-vd-body aria-hidden="true">
        {hasStrip ? (
          <div data-vd-people>
            <div data-vd-hero-row>
              {!spread && (
                <div data-vd-hero data-vd-small={tie ? "" : undefined}>
                  {tie ? t.modes.join(" / ") : (s.card ?? t.modes[0])}
                </div>
              )}
              <div data-vd-hero-lab data-vd-fixed>
                {s.headline ? (
                  <b>{s.headline}</b>
                ) : spread ? (
                  <span>
                    Most <b data-vd-none>No repeats</b>
                  </span>
                ) : (
                  <span>
                    Most <b>{tie ? `${t.top} each` : `${t.top} of ${t.n}`}</b>
                  </span>
                )}
                <span data-vd-badge data-consensus={t.kind === "Consensus" ? "" : undefined}>{t.kind}</span>
              </div>
            </div>
            <div data-vd-strip>
              <div data-vd-slots style={{ gridTemplateColumns: `repeat(${n}, 1fr)`, "--rows": rows } as CSSProperties}>
                {loI >= 0 && (
                  <span
                    data-vd-lane
                    data-vd-fixed
                    style={{ left: `calc(${(loI / n) * 100}% + 2px)`, width: `calc(${((hiI - loI + 1) / n) * 100}% - 4px)` }}
                  />
                )}
                {median !== undefined && <span data-vd-pin data-vd-fixed style={{ left: x(stepOf(faces, median)) }} />}
                {faces.map((f) => (
                  <div key={f} data-vd-col>
                    {voters(f).map((id) => {
                      const p = person(id);
                      return (
                        <span key={id} data-vd-dot data-me={id === me ? "" : undefined}>
                          <Avatar name={p.name} hue={p.hue} icon={p.icon} size="md" decorative />
                        </span>
                      );
                    })}
                  </div>
                ))}
              </div>
              <div data-vd-axis data-vd-fixed style={{ gridTemplateColumns: `repeat(${n}, 1fr)` }}>
                {faces.map((f) => (
                  <div key={f} data-on={t.modes.includes(f) && !spread ? "" : undefined}>
                    {f}
                    {ends && f === t.lo && <small>Min</small>}
                    {ends && f === t.hi && <small>Max</small>}
                  </div>
                ))}
              </div>
              {median !== undefined && mean !== undefined && (
                <div data-vd-marks>
                  <span data-vd-slide={((stepOf(faces, median) + 0.5) / n) * 100}>
                    <span data-vd-tick style={{ left: x(stepOf(faces, median)) }} />
                    <span data-vd-mk style={{ left: label(stepOf(faces, median)), top: 14 }}>
                      Median <b>{stat("Median")}</b>
                    </span>
                  </span>
                  <span data-vd-slide={((stepOf(faces, mean) + 0.5) / n) * 100}>
                    <span data-vd-dia style={{ left: x(stepOf(faces, mean)) }} />
                    <span data-vd-mk style={{ left: label(stepOf(faces, mean)), top: 52 }}>
                      Mean <b>{stat("Mean")}</b>
                    </span>
                  </span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div data-vd-headline data-vd-fixed>
            {t.kind === "No votes" ? "No votes" : s.headline}
          </div>
        )}
        {aside}
      </div>
    </div>
  );
}
