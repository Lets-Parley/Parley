import { useId, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorText } from "../lib/api";
import { awayApi } from "../lib/paths";
import { useToast } from "../lib/ui";
import { TOUCH_HIT } from "../lib/breakpoints";
import { buttonQuiet, inputClass } from "./Modal";

export type AwayRange = { id: string; startsOn: string; endsOn: string };

/** A YYYY-MM-DD date as the viewer reads one. The date is a calendar day, not an instant. */
function day(iso: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * The viewer's own away days. While away, a person is not listed under "Not
 * yet" in today's async digest, and is not counted in a trend day frozen
 * while the range covered it — a range set after a day is over does not count
 * for that day. Only the viewer's own ranges are ever read or written here:
 * the server has no way to name anyone else. Rendered in an open async room
 * and beside the trend on the space page.
 */
export function AwayDays() {
  const qc = useQueryClient();
  const say = useToast();
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [busy, setBusy] = useState(false);
  const hintId = useId();
  const firstId = useId();
  const lastId = useId();
  // Adding disables the button just pressed and removing unmounts it, and
  // either one drops a keyboard user's focus to the top of the page. Focus
  // comes back to the form's first field, and the toast says what happened —
  // whether it worked or not.
  const firstRef = useRef<HTMLInputElement>(null);

  const ranges = useQuery({
    queryKey: ["away"],
    queryFn: () => api<{ ranges: AwayRange[] }>("GET", awayApi()),
    retry: false,
  });

  async function change(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["away"] });
      say(done);
      firstRef.current?.focus();
      return true;
    } catch (e) {
      // The button was disabled for the request either way, so a refusal
      // drops focus just as a success does. The fields keep what was typed.
      say(errorText(e));
      firstRef.current?.focus();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    if (!startsOn || !endsOn) return;
    if (await change(() => api("POST", awayApi(), { startsOn, endsOn }), "Away days added")) {
      setStartsOn("");
      setEndsOn("");
    }
  }

  const list = ranges.data?.ranges ?? [];

  return (
    <details className="group flex flex-col gap-2">
      <summary
        className={`${TOUCH_HIT} inline-flex cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-[var(--tt-ink-soft)] hover:text-[var(--tt-ink)] [&::-webkit-details-marker]:hidden`}
      >
        <svg
          aria-hidden="true"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          className="shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        >
          <path d="M4.5 2.5 8 6l-3.5 3.5" />
        </svg>
        Away days
      </summary>
      <p className="mt-2 text-sm text-[var(--tt-ink-mute)]">
        Days you are off. We won't count you as missing on these days. Add them ahead of time:
        a day that has already passed stays as it was counted.
      </p>
      <form onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void add();
      }} className="mt-3 flex flex-wrap items-end gap-3">
        <label htmlFor={firstId} className="flex flex-col gap-1 text-sm">
          First day away
          <input
            id={firstId}
            ref={firstRef}
            type="date"
            className={inputClass}
            value={startsOn}
            onChange={(e) => setStartsOn(e.target.value)}
            required
          />
        </label>
        <label htmlFor={lastId} className="flex flex-col gap-1 text-sm">
          Last day away
          <input
            id={lastId}
            type="date"
            className={inputClass}
            value={endsOn}
            min={startsOn || undefined}
            onChange={(e) => setEndsOn(e.target.value)}
            required
          />
        </label>
        <button
          type="submit"
          className={buttonQuiet}
          disabled={busy || !startsOn || !endsOn}
          aria-describedby={hintId}
        >
          Add away days
        </button>
        <span id={hintId} className="basis-full text-[13px] text-[var(--tt-ink-mute)] empty:hidden">
          {!startsOn || !endsOn ? "Pick both the first and the last day to add them." : ""}
        </span>
      </form>
      {ranges.isPending && <p aria-busy="true" className="text-sm text-[var(--tt-ink-mute)]">Loading away days…</p>}
      {ranges.error && (
        <div role="alert" className="tt-alert flex flex-wrap items-center gap-2">
          <span>{errorText(ranges.error)}</span>
          <button type="button" className={buttonQuiet} disabled={ranges.isFetching} onClick={() => void ranges.refetch()}>Retry away days</button>
        </div>
      )}
      {list.length > 0 && (
        <ul className="flex flex-col gap-1">
          {list.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-[var(--tt-ink)]">
                {r.startsOn === r.endsOn ? day(r.startsOn) : `${day(r.startsOn)} – ${day(r.endsOn)}`}
              </span>
              <button
                type="button"
                className={buttonQuiet}
                disabled={busy}
                aria-label={`Remove away days ${r.startsOn} to ${r.endsOn}`}
                onClick={() => void change(() => api("DELETE", awayApi(r.id)), "Away days removed")}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
