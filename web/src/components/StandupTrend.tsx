import { TOUCH_HIT } from "../lib/breakpoints";
import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { standupTrendApi } from "../lib/paths";
import { AwayDays } from "./AwayDays";
import { RailError } from "./RailPanel";

type TrendWeek = { weekStart: string; ratio?: number; suppressed?: boolean };

function weekOf(iso: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * How much of the team answered its scheduled async standups, week by week.
 * A team ratio to one decimal and nothing else: the server sends no names,
 * ids or counts, each day is counted once when it is over, and a day with
 * fewer than four eligible people is left out. Nothing here is colored as
 * good or bad. The viewer's own away days sit here too, so they can be set
 * without waiting for a standup to open.
 */
export function StandupTrend({ org, slug }: { org: string; slug: string }) {
  const headingId = useId();
  const trend = useQuery({
    queryKey: ["standup-trend", org, slug],
    queryFn: () => api<{ weeks: TrendWeek[] }>("GET", standupTrendApi(org, slug)),
    retry: false,
  });
  const weeks = (trend.data?.weeks ?? []).slice(-6);
  const pctOf = (w?: TrendWeek) => (!w || w.suppressed || w.ratio === undefined ? null : Math.min(100, Math.max(0, Math.round(w.ratio * 100))));
  const shown = weeks.some((w) => pctOf(w) !== null);
  const last = pctOf(weeks[weeks.length - 1]);
  const before = pctOf(weeks[weeks.length - 2]);

  return (
    <section aria-labelledby={headingId} data-aside-sec="">
      <h2 id={headingId}>Standup rhythm</h2>
      <p data-aside-sub="">Share of the team who answered, by week</p>
      {trend.isLoading ? null : trend.isError && !trend.data ? (
        <RailError
          what="the participation trend"
          onRetry={() => void trend.refetch()}
          busy={trend.isFetching}
        />
      ) : !shown ? (
        <p data-aside-sub="">No weeks to show yet.</p>
      ) : (
        <>
          {/* One series on a fixed 0-100 scale, a date under every week. The
              latest week carries a tick at the week before's height. */}
          <div data-rhythm="">
            <div data-rhythm-y="" aria-hidden="true">
              <span style={{ top: "0%" }}>100</span>
              <span style={{ top: "50%" }}>50</span>
              <span style={{ top: "100%" }}>0</span>
            </div>
            <ul data-rhythm-plot="">
              {weeks.map((w, i) => {
                const pct = pctOf(w);
                const isLast = i === weeks.length - 1;
                return (
                  <li key={w.weekStart} data-rhythm-week={pct === null ? "miss" : isLast ? "now" : undefined}>
                    <span data-rhythm-col="" aria-hidden="true">
                      <span data-rhythm-bar="" style={pct === null ? undefined : { height: `${pct}%` }} />
                      {isLast && before !== null && <i data-rhythm-prev="" style={{ bottom: `calc(${before}% - 1px)` }} />}
                    </span>
                    <span data-rhythm-x="">
                      <b>{pct === null ? "n/a" : `${pct}%`}</b>
                      <span className="sr-only">{pct === null ? " Not shown — fewer than four people, week of" : ", week of"}</span>
                      {` ${weekOf(w.weekStart)}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          {last !== null && <p data-rhythm-summary="">{summary(last, before)}</p>}
          <p data-rhythm-legend="">
            <span><i data-k="bar" aria-hidden="true" />Share who answered</span>
            {before !== null && last !== null && <span><i data-k="prev" aria-hidden="true" />Week before</span>}
            <span><i data-k="miss" aria-hidden="true" />Under four people, not shown</span>
          </p>
        </>
      )}
      {/* The full rule is a click away: it is read once. */}
      <details data-aside-details="" className="group">
        <summary className={`${TOUCH_HIT} inline-flex cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden`}>
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" className="shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none">
            <path d="M4.5 2.5 8 6l-3.5 3.5" />
          </svg>
          How it is counted
        </summary>
        <p>
          The share of the team who answered each week, to the nearest 10%. Only scheduled
          standups count, and a week shows once a day in it had at least four people who could
          answer. Spectators and people who were away are not counted, and each day is counted
          once, when it is over. There is no per-person figure.
        </p>
      </details>
      <div data-aside-away="">
        <AwayDays />
      </div>
    </section>
  );
}

/** "Last week everyone answered, up 10 points." from two hand-read percents. */
function summary(last: number, before: number | null): string {
  const what = last === 100 ? "everyone answered" : `${last}% answered`;
  if (before === null) return `Last week ${what}.`;
  const d = last - before;
  return `Last week ${what}, ${d === 0 ? "the same as the week before" : `${d > 0 ? "up" : "down"} ${Math.abs(d)} points`}.`;
}
