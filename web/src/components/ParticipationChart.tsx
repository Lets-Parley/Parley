import { useId, useLayoutEffect, useRef } from "react";
import { FRAME_MS, motionReduced, riseFrames } from "../lib/motion";

export type TrendWeek = { weekStart: string; ratio?: number; suppressed?: boolean };

const PLOT_PX = 120;

export function weekOf(iso: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

const pct = (w: TrendWeek) => (w.suppressed || w.ratio === undefined ? null : Math.round(w.ratio * 100));

/**
 * The share of the team who answered, week by week: one series on a 0–100
 * scale, a date under every bar, and the same numbers stated in text. A week
 * with fewer than four people who could answer is drawn as a dashed outline
 * and never given a height. There is no per-person figure.
 */
export function ParticipationChart({ weeks }: { weeks: TrendWeek[] }) {
  const titleId = useId();
  const plot = useRef<HTMLDivElement>(null);
  const shown = weeks.filter((w) => pct(w) !== null);
  // Bars rise from the axis on a speed-limited spring, so tall bars land last.
  useLayoutEffect(() => {
    if (motionReduced()) return;
    const bars = plot.current?.querySelectorAll<HTMLElement>("[data-bar]") ?? [];
    const running = [...bars].filter((b) => typeof b.animate === "function").map((b) => {
      const s = riseFrames(b.offsetHeight || 1);
      return b.animate(s.map((k) => ({ transform: `scaleY(${k.toFixed(4)})` })), { duration: (s.length - 1) * FRAME_MS, easing: "linear" });
    });
    return () => running.forEach((a) => a.cancel());
  }, [weeks.length]);

  const last = shown.at(-1);
  return (
    <section className="tt-trend" aria-labelledby={titleId}>
      <h3 id={titleId}>Standup rhythm</h3>
      <p className="tt-trend-hint">Share of the team who answered each week, to the nearest 10%.</p>
      {shown.length === 0 ? (
        <div className="tt-trend-empty">
          <b>No weeks to show yet</b>
          A week needs a day with four people who could answer.
        </div>
      ) : (
        <>
          <div
            className="tt-trend-plot"
            ref={plot}
            role="img"
            aria-label={`Share of the team who answered, by week, from 0 to 100 percent. ${weeks.map((w) => `Week of ${weekOf(w.weekStart)}: ${pct(w) === null ? "not shown" : `${pct(w)} percent`}`).join(", ")}.`}
          >
            <div className="tt-trend-y" aria-hidden="true">
              <span>100%</span>
              <span>50%</span>
              <span>0%</span>
            </div>
            <div className="tt-trend-bars" style={{ height: PLOT_PX }}>
              {weeks.map((w, i) => {
                const v = pct(w);
                // Past six weeks a figure over every bar collides: only the latest keeps one.
                const labeled = weeks.length <= 6 || i === weeks.length - 1;
                return (
                  <div key={w.weekStart} className="tt-trend-wk" data-thin={v === null || undefined}>
                    <span className="tt-trend-pct" aria-hidden="true">{labeled ? (v === null ? "n/a" : `${v}%`) : ""}</span>
                    {v === null ? <span className="tt-trend-gap" /> : <span data-bar style={{ height: (v / 100) * PLOT_PX }} />}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="tt-trend-x" aria-hidden="true">
            {/* Past six weeks a date under every bar no longer fits: every
                third, counted back from the latest, keeps the newest labeled. */}
            {weeks.map((w, i) => (
              <span key={w.weekStart}>{weeks.length <= 6 || (weeks.length - 1 - i) % 3 === 0 ? weekOf(w.weekStart) : ""}</span>
            ))}
          </div>
          {last && <p className="tt-trend-last">Week of {weekOf(last.weekStart)}: {pct(last) === 100 ? "everyone answered" : `${pct(last)}% answered`}.</p>}
          <div className="tt-trend-legend">
            <span><i data-key="bar" />Share who answered</span>
            {weeks.some((w) => pct(w) === null) && <span><i data-key="thin" />Under four people, not shown</span>}
          </div>
        </>
      )}
    </section>
  );
}
