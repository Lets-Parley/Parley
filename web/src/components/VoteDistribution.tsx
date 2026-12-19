import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ballotIds, cardNumber as num, resultStats, tally } from "../lib/tally";
import { FRAME_MS, fallFrames, motionReduced, springSettle } from "../lib/motion";
import { VOTE_BARS_GRAVITY } from "../lib/motion/world";
import { MK_GAP, marksRow } from "../lib/marksRow";
import { Avatar } from "./Avatar";
import { CardFace } from "./PlayingCard";

export type VotePerson = { name: string; hue: number; icon?: string };

const first = (name: string) => name.trim().split(/\s+/)[0] ?? name;
/** Px between stacked avatars (md disc 38 + 3 gap). */
const ROW = 41;
/** Every avatar is let go from this far above the top of the strip. */
const RELEASE = 72;
/** Gravity and restitution of the drop, the same constants as `fallFrames`. */
const E = 0.34;
/** The tallest stack drawn; past it the top disc is "+n". */
const CAP = 6;
/** Ms from release to first touch, falling `h` px under gravity. */
const hitMs = (h: number) => Math.sqrt((2 * h) / VOTE_BARS_GRAVITY) * 1000;

/**
 * When each voted column lets go, in ms after the first: the most-voted
 * column first, then outward by distance, each gap longer the farther that
 * column sits from the mode. Empty columns take no turn.
 */
export function columnStarts(cols: number[], mode: number): Map<number, number> {
  const out = new Map<number, number>();
  let at = 0;
  for (const c of [...cols].sort((a, b) => Math.abs(a - mode) - Math.abs(b - mode) || a - b)) {
    if (out.size) at += 45 + 15 * Math.abs(c - mode);
    out.set(c, at);
  }
  return out;
}

/** The Mean lets go after the Median by how far apart they sit on the axis, in steps. */
export const meanLag = (medianStep: number, meanStep: number) => Math.round(60 + 40 * Math.abs(meanStep - medianStep));

/**
 * Fractional step of `v` on the faces by value, interpolated between the two
 * faces that bracket it, so a median between two cards lands between them.
 * Undefined when the faces do not rise strictly (an unsorted deck, a card
 * played off it) or `v` falls outside steps `lo`..`hi`: no marker beats a
 * marker over the wrong card, and the stats row still carries the number.
 */
export function stepOf(faces: string[], v: number, lo = 0, hi = faces.length - 1): number | undefined {
  const vals = faces.map(num);
  if (!vals.every((x, i) => Number.isFinite(x) && (i === 0 || x > vals[i - 1]))) return undefined;
  for (let i = lo; i <= hi; i++) {
    if (v === vals[i]) return i;
    if (i < hi && v > vals[i] && v < vals[i + 1]) return i + (v - vals[i]) / (vals[i + 1] - vals[i]);
  }
  return undefined;
}

/** The md avatar's drawn width at a strip container `rootWidth` wide (its zoom by container size). */
const avatarPx = (rootWidth: number) => 38 * (rootWidth <= 520 ? 0.72 : rootWidth >= 1000 ? 1.3 : 1);
/**
 * A column narrower than one avatar would overlap its neighbors' stacks, so
 * the strip draws a count chip per face instead.
 */
export const isDense = (stripWidth: number, rootWidth: number, n: number) => stripWidth > 0 && n > 0 && stripWidth / n < avatarPx(rootWidth);

/** Narrowest column a face label and an md avatar fit in, px. */
const MIN_COL = 46;
/**
 * The faces drawn at `width`: the whole deck when every column gets
 * MIN_COL, otherwise only the voted faces, so the strip never clips sideways.
 */
export const fitFaces = (faces: string[], counts: Record<string, number>, width: number) =>
  !width || width >= faces.length * MIN_COL ? faces : faces.filter((f) => counts[f]);

/**
 * The revealed round as a people strip: the whole deck is the axis, every vote
 * is the person who cast it stacked on their card, a Median tick and a Mean
 * diamond sit under the axis, and the most-voted card is the big numeral
 * centered over it. Coffee, unsure and away sit apart. One component for the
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
  ordinal = false,
  onSettled,
}: {
  votes: Record<string, string | null | undefined>;
  voterIds: string[];
  deck: string[];
  person: (id: string) => VotePerson;
  me?: string;
  still?: boolean;
  delay?: number;
  paused?: boolean;
  /** The deck is an order, not numbers: Most and range only. */
  ordinal?: boolean;
  /** Called once every piece has come to rest (never under `still` or reduced motion). */
  onSettled?: () => void;
}) {
  const t = tally(votes, voterIds, deck);
  const s = resultStats(t, (id) => first(person(id).name), ordinal);
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [rootWidth, setRootWidth] = useState(0);
  const [markW, setMarkW] = useState<number[]>([]);
  useLayoutEffect(() => {
    const el = root.current?.querySelector("[data-vd-strip]");
    if (!el || !root.current || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      setWidth(el.getBoundingClientRect().width);
      setRootWidth(root.current?.getBoundingClientRect().width ?? 0);
      setMarkW([...(root.current?.querySelectorAll<HTMLElement>("[data-vd-mk]") ?? [])].map((m) => m.offsetWidth));
    };
    // Measured before the first paint, so the drop animates the faces that fit.
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(root.current);
    return () => ro.disconnect();
  }, []);
  // The deck, then any card played off it, as the tally orders them.
  const deckFaces = t.faces;
  const faces = fitFaces(deckFaces, t.counts, width);
  const numeric = !ordinal && faces.every((f) => Number.isFinite(num(f)));
  const n = faces.length;
  const x = (step: number) => `${((step + 0.5) / n) * 100}%`;
  const stat = (label: string) => s.stats.find((q) => q.label === label)?.value;
  const median = numeric && stat("Median") !== undefined ? num(stat("Median")!) : undefined;
  const mean = numeric && stat("Mean") !== undefined ? num(stat("Mean")!) : undefined;
  const dense = isDense(width, rootWidth, faces.length);
  const rows = dense ? 1 : Math.min(CAP, Math.max(1, ...Object.values(t.counts)));
  const spread = t.kind === "Spread";
  const tie = t.modes.length > 1 && !spread;
  // A long face (a custom deck allows 8 characters) takes the smaller numeral, as a tie does.
  const hero = tie ? t.modes.join(" / ") : (s.card ?? t.modes[0] ?? "");
  const voters = (f: string) => ballotIds(votes, voterIds).filter((id) => votes[id] === f);
  const hasStrip = t.modes.length > 0;
  const loI = t.lo ? faces.indexOf(t.lo) : -1;
  const hiI = t.hi ? faces.indexOf(t.hi) : -1;
  // Min and Max are exactly the stats' (the screen reader hears the same):
  // by number, so an off-deck 0 is the Min though it sits last, ∞ is never
  // the Max, and one value is never labeled both.
  const minS = stat("Min");
  const maxS = stat("Max");
  // The face by its label first: 1 and 1.0 are two faces.
  const at = (v?: string) => (v === undefined ? undefined : faces.includes(v) ? v : faces.find((f) => num(f) === num(v)));
  const minF = at(minS);
  const maxF = at(maxS);
  // A stacked label is centered on its mark, held in by its own half-width.
  const half = (i: number) => (markW[i] ?? 88) / 2;
  const label = (step: number, i: number) => `clamp(${half(i)}px, ${x(step)}, calc(100% - ${half(i)}px))`;
  const voted = faces.flatMap((f, i) => (t.counts[f] ? [i] : []));
  const starts = columnStarts(voted, Math.max(0, faces.indexOf(t.modes[0] ?? "")));
  const medianStep = median === undefined ? undefined : stepOf(faces, median, loI, hiI);
  const meanStep = mean === undefined ? undefined : stepOf(faces, mean, loI, hiI);
  const cols = `repeat(${n}, minmax(0, 1fr))`;
  const row = medianStep === undefined || meanStep === undefined ? undefined : marksRow(medianStep, meanStep, n, width, markW);
  const beside = (left?: boolean) => (left ? "calc(-100% - 8px) 0" : "8px 0");
  // What the strip shows, said once, politely, when it appears: the stats and
  // how many votes each card took.
  const counts = deckFaces.filter((f) => t.counts[f]).map((f) => `${f}: ${t.counts[f]} ${t.counts[f] === 1 ? "vote" : "votes"}`);
  const summary = [s.sentence, counts.length && `${counts.join(", ")}.`, s.note && `${s.note}.`].filter(Boolean).join(" ");
  // Once per reveal: a seat joining afterwards changes the summary, not what was said.
  const [said, setSaid] = useState(() => (still ? summary : ""));
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  useEffect(() => {
    const id = setTimeout(() => setSaid((was) => was || summaryRef.current), still ? 0 : delay);
    return () => clearTimeout(id);
  }, [still, delay]);
  // The faces that fit are known once the strip is measured: animating before
  // would miss markers that only appear on the collapsed axis.
  const measured = width > 0 || !hasStrip || typeof ResizeObserver === "undefined";
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !measured || still || motionReduced() || typeof el.animate !== "function") return;
    const anims: Animation[] = [];
    const fadeIn = (k: number) => (k < 5 ? k / 5 : 1);
    const run = (e: Element, frames: Keyframe[], at: number) =>
      anims.push(e.animate(frames, { duration: frames.length * FRAME_MS, delay: at, easing: "linear", fill: "backwards" }));
    const drop = (e: Element, h: number, at: number, bounce?: number) =>
      run(e, fallFrames(h, VOTE_BARS_GRAVITY, bounce).map((y, k) => ({ transform: `translateY(${y.toFixed(1)}px)`, opacity: fadeIn(k) })), at);
    const rise = (e: Element, at: number) =>
      run(e, springSettle(220, 20).map((u, k) => ({ transform: `translateY(${(u * 10).toFixed(1)}px)`, opacity: fadeIn(k) })), at);
    // Every disc is let go from one line above the strip, so the bottom of a
    // stack falls farthest; inside a column a disc lets go only once the one
    // beneath it will have landed.
    const firstLand = delay + hitMs(RELEASE + (rows - 1) * ROW);
    let last = firstLand;
    el.querySelectorAll<HTMLElement>("[data-vd-col]").forEach((col) => {
      // A disc lands as the one beneath comes back down from its first
      // rebound, so the gap shrinks up the stack with the shorter falls.
      let next = -Infinity;
      col.querySelectorAll<HTMLElement>("[data-vd-dot]").forEach((dot, j) => {
        const h = RELEASE + (rows - 1 - j) * ROW;
        const start = Math.max(delay + Number(col.dataset.vdStart), next - hitMs(h));
        next = start + hitMs(h) * (1 + 2 * E);
        drop(dot, h, start);
        last = Math.max(last, start + fallFrames(h, VOTE_BARS_GRAVITY).length * FRAME_MS);
      });
    });
    // The deck comes up to catch the first disc; what the round says (the
    // lane, Min and Max, the bold mode, what sat out) arrives as it lands.
    el.querySelectorAll("[data-vd-axis]").forEach((a) => rise(a, delay));
    el.querySelectorAll("[data-vd-axis] small, [data-vd-aside]").forEach((a) => rise(a, firstLand));
    el.querySelectorAll("[data-vd-axis] [data-on]").forEach((a) =>
      anims.push(a.animate([{ color: "var(--tt-felt-ink-soft)", fontWeight: 600 }, {}], { duration: 260, delay: firstLand, easing: "cubic-bezier(.16,1,.3,1)", fill: "backwards" })),
    );
    // From the start of the axis to its step on a spring, the Median rule with
    // its label, the Mean after it by how far apart the two sit.
    const w = el.querySelector("[data-vd-marks]")?.getBoundingClientRect().width ?? 0;
    const slide = (e: Element, to: number, stiffness: number, at: number) =>
      run(e, springSettle(170, stiffness).map((u, k) => ({ transform: `translateX(${(-u * to * w / 100).toFixed(1)}px)`, opacity: fadeIn(k) })), at);
    const marks = el.querySelectorAll<HTMLElement>("[data-vd-slide]");
    // Where a label rests (beside its mark on one row, or centered and
    // held in by its half-width) follows the row rule at the strip's width now.
    const mkW = [...el.querySelectorAll<HTMLElement>("[data-vd-mk]")].map((m) => m.offsetWidth);
    const lay = medianStep === undefined || meanStep === undefined ? undefined : marksRow(medianStep, meanStep, n, w, mkW);
    // Both labels slide with their marks on their own springs, the Mean's
    // late by meanLag: frame by frame, a label shows only while it is wholly
    // inside the strip and, on one row, clear of the other label and mark.
    const lag = Math.round(meanLag(medianStep ?? 0, meanStep ?? 0) / FRAME_MS);
    const springs = [springSettle(170, 17), springSettle(170, 20)];
    const to = [...marks].map((m) => (Number(m.dataset.vdSlide) * w) / 100);
    // How far back toward the axis start mark i still is at median frame f.
    const back = (i: number, f: number) => {
      const k = f - (i ? lag : 0);
      return (k < 0 ? 1 : (springs[i][k] ?? 0)) * to[i];
    };
    const span = (i: number, f: number) => {
      const rest = !lay ? Math.min(Math.max(mkW[i] / 2, to[i]), w - mkW[i] / 2) - mkW[i] / 2 : (i ? lay.mean : lay.med) ? to[i] - MK_GAP - mkW[i] : to[i] + MK_GAP;
      return [rest - back(i, f), rest - back(i, f) + mkW[i]];
    };
    const shows = (i: number, f: number) => {
      const [l, r] = span(i, f);
      if (l < -0.5 || r > w + 0.5) return false;
      if (!lay || marks.length < 2) return true;
      const [ol, or] = span(1 - i, f);
      const mark = to[1 - i] - back(1 - i, f);
      return (r + 4 <= ol || or + 4 <= l) && (mark < l - 2 || mark > r + 2);
    };
    marks.forEach((m, i) => {
      const at = firstLand + (i ? lag * FRAME_MS : 0);
      slide(m, Number(m.dataset.vdSlide), 17 + i * 3, at);
      let on = -1;
      const frames = springs[i].map((_, k) => {
        if (!shows(i, k + (i ? lag : 0))) on = -1;
        else if (on < 0) on = k;
        return { opacity: on < 0 ? 0 : Math.min(1, (k - on + 1) / 4) };
      });
      frames[frames.length - 1] = { opacity: 1 };
      m.querySelectorAll("[data-vd-mk]").forEach((mk) => run(mk, frames, at));
    });
    // The numeral lands last, its Most line and badge with it.
    // A short drop: from higher it would pass through a seat on the ring.
    el.querySelectorAll("[data-vd-hero]").forEach((h) => drop(h, 12, last, 0.3));
    el.querySelectorAll("[data-vd-hero-lab]").forEach((h) => drop(h, 8, last, 0.3));
    el.querySelectorAll("[data-vd-headline]").forEach((h) => drop(h, 28, delay, 0.3));
    let live = true;
    Promise.all(anims.map((a) => a.finished)).then(() => live && onSettled?.(), () => {});
    return () => {
      live = false;
      anims.forEach((a) => a.cancel());
    };
    // A new round remounts; the votes of one round never change after reveal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [still, delay, measured]);
  useLayoutEffect(() => {
    // A piece that has landed stays landed: play() would rewind it.
    root.current
      ?.getAnimations?.({ subtree: true })
      .forEach((a) => a.playState !== "finished" && (paused ? a.pause() : a.play()));
  }, [paused]);

  const aside = (t.coffee > 0 || t.unsure > 0 || t.missing.length > 0) && (
    <div data-vd-aside>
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
      <p data-vd-sr role="status" aria-live="polite">{said}</p>
      {/* Who played each value, for screen readers (it is visually hidden); the faces carry it as a title for the mouse. */}
      <ul data-vd-names className="sr-only">
        {deckFaces.filter((f) => voters(f).length).map((f) => (
          <li key={f}>{`${f}: ${voters(f).map((id) => person(id).name).join(", ")}`}</li>
        ))}
      </ul>
      <div data-vd-body aria-hidden="true">
        {hasStrip ? (
          <div data-vd-people>
            <div data-vd-hero-row>
              {!spread && (
                <div data-vd-hero data-vd-small={tie || hero.length > 3 ? "" : undefined}>
                  {hero}
                </div>
              )}
              <div data-vd-hero-lab>
                {s.headline && !s.card ? (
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
            <div data-vd-strip data-vd-dense={dense ? "" : undefined}>
              <div data-vd-slots style={{ gridTemplateColumns: cols, "--rows": rows } as CSSProperties}>
                {faces.map((f, i) => {
                  const all = voters(f);
                  if (dense)
                    return (
                      <div key={f} data-vd-col data-vd-start={starts.get(i)}>
                        {all.length > 0 && (
                          <span data-vd-dot data-vd-chip data-me={me && all.includes(me) ? "" : undefined}>
                            {all.length}
                          </span>
                        )}
                      </div>
                    );
                  let shown = all.length > CAP ? all.slice(0, CAP - 1) : all;
                  // The viewer is never folded into the +n.
                  if (me && all.includes(me) && !shown.includes(me)) shown = [...shown.slice(0, -1), me];
                  return (
                    <div key={f} data-vd-col data-vd-start={starts.get(i)}>
                      {shown.map((id) => {
                        const p = person(id);
                        return (
                          <span key={id} data-vd-dot data-me={id === me ? "" : undefined} title={p.name}>
                            <Avatar name={p.name} hue={p.hue} icon={p.icon} size="md" decorative />
                          </span>
                        );
                      })}
                      {all.length > shown.length && (
                        <span data-vd-dot data-vd-more>
                          +{all.length - shown.length}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
              <div data-vd-axis style={{ gridTemplateColumns: cols }}>
                {faces.map((f) => (
                  <div key={f} data-on={t.modes.includes(f) && !spread ? "" : undefined}>
                    {f}
                    {f === minF && <small>Min</small>}
                    {f === maxF && <small>Max</small>}
                  </div>
                ))}
              </div>
              {medianStep !== undefined && meanStep !== undefined && (
                <div data-vd-marks data-vd-one-row={row ? "" : undefined}>
                  <span data-vd-slide={((medianStep + 0.5) / n) * 100}>
                    <span data-vd-tick style={{ left: x(medianStep) }} />
                    <span data-vd-mk style={row ? { left: x(medianStep), top: 0, translate: beside(row.med) } : { left: label(medianStep, 0), top: 14 }}>
                      Median <b>{stat("Median")}</b>
                    </span>
                  </span>
                  <span data-vd-slide={((meanStep + 0.5) / n) * 100}>
                    {/* Equal values share the Median's tick. */}
                    {meanStep !== medianStep && <span data-vd-dia style={{ left: x(meanStep), top: row ? 2 : 38 }} />}
                    <span data-vd-mk style={row ? { left: x(meanStep), top: 0, translate: beside(row.mean) } : { left: label(meanStep, 1), top: 52 }}>
                      Mean <b>{stat("Mean")}</b>
                    </span>
                  </span>
                </div>
              )}
              {(medianStep === undefined || meanStep === undefined) && stat("Median") !== undefined && (
                // No place on this axis to point at (an unsorted deck, a card
                // off it): the values stay, labeled, without a marker.
                <div data-vd-vals>
                  <span>
                    Median <b>{stat("Median")}</b>
                  </span>
                  <span>
                    Mean <b>{stat("Mean")}</b>
                  </span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div data-vd-headline>
            {t.kind === "No votes" ? "No votes" : s.headline}
          </div>
        )}
        {aside}
      </div>
    </div>
  );
}
