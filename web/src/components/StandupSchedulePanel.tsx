import { useId, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorText } from "../lib/api";
import { standupScheduleApi } from "../lib/paths";
import { useToast } from "../lib/ui";

/** The schedule as the server stores it. Weekdays count from 0, Sunday. */
export type StandupSchedule = {
  weekdays: number[];
  openTime: string;
  timezone: string;
  windowMinutes: number;
  enabled: boolean;
};

// Shown Monday first, the way a working week reads, but sent as the server
// numbers them.
const DAYS = [
  { n: 1, name: "Mon" },
  { n: 2, name: "Tue" },
  { n: 3, name: "Wed" },
  { n: 4, name: "Thu" },
  { n: 5, name: "Fri" },
  { n: 6, name: "Sat" },
  { n: 0, name: "Sun" },
];

/** The browser's own zone: what a new schedule is most likely meant to be in. */
function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

// Suggestions, not a fence: a zone this browser does not list can still be
// typed, and the server decides whether it knows it. Safari before 15.4 has
// no Intl.supportedValuesOf at all, and calling it unguarded threw and
// blanked the whole page there — an absent or throwing implementation just
// means no suggestions; the input still works as free text either way.
// Computed once at module load rather than on every render: the supported
// zone list cannot change during a session.
export function supportedZones(): string[] {
  try {
    if (typeof Intl.supportedValuesOf === "function") return Intl.supportedValuesOf("timeZone");
  } catch {
    // fall through to []
  }
  return [];
}
const ZONES = supportedZones();
const DEFAULT_DAYS = [1, 2, 3, 4, 5];

/** "11:30 AM" for an HH:MM time plus `add` minutes, or "" while either is unusable. */
function clock(time: string, add = 0): string {
  const m = /^(\d{2}):(\d{2})/.exec(time);
  if (!m || !Number.isInteger(add) || add < 0) return "";
  const total = (Number(m[1]) * 60 + Number(m[2]) + add) % 1440;
  const h = Math.floor(total / 60);
  return `${h % 12 || 12}:${String(total % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
const closesAt = (openTime: string, windowMinutes: number) => (windowMinutes >= 1 ? clock(openTime, windowMinutes) : "");
/** A window for reading: half hours as hours, anything finer to the minute. */
function duration(minutes: number): string {
  if (minutes % 30) return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
}

/**
 * When the space's scheduled async standups open, and for how long.
 *
 * Members see it and owners change it. Hiding the form is a courtesy: the
 * server answers 403 to a member's PUT whatever this renders. The zone list is
 * the browser's, but the server has the last word — Go and Postgres each carry
 * their own zone database, and a name either one lacks is refused with a 400
 * that is shown here as written.
 */
export function StandupSchedulePanel({
  org,
  slug,
  canManage,
}: {
  org: string;
  slug: string;
  canManage: boolean;
}) {
  const schedule = useQuery({
    queryKey: ["standup-schedule", org, slug],
    queryFn: () => api<{ schedule: StandupSchedule | null }>("GET", standupScheduleApi(org, slug)),
    retry: false,
  });

  const current = schedule.data?.schedule ?? null;

  return (
    <div data-row="">
      <div data-row-head="">
        <h3 id="h-standup">Standup schedule</h3>
        <p className="tt-hint">Opens an async standup on the days below and closes it when the window runs out. Changes apply from the next standup.</p>
      </div>
      <div data-row-body="">
        {schedule.error && (
          <div role="alert" data-acts="">
            <span className="tt-alert">{errorText(schedule.error)}</span>
            <button type="button" className="tt-btn tt-btn-quiet" disabled={schedule.isFetching} onClick={() => void schedule.refetch()}>Retry schedule</button>
          </div>
        )}
        {schedule.isLoading ? (
          <p role="status" data-plain="">Checking the calendar…</p>
        ) : schedule.isError && !schedule.data ? null : canManage ? (
          <ScheduleForm org={org} slug={slug} saved={current} />
        ) : current ? (
          <dl data-kv="">
            <dt>Days</dt>
            <dd>{DAYS.filter((d) => current.weekdays.includes(d.n)).map((d) => d.name).join(", ")}</dd>
            <dt>Opens</dt>
            <dd>{clock(current.openTime) || current.openTime} {current.timezone}</dd>
            <dt>Window</dt>
            <dd>{duration(current.windowMinutes)}</dd>
            <dt>Status</dt>
            <dd>{current.enabled ? "On" : "Paused"}</dd>
          </dl>
        ) : (
          <p data-plain="">No schedule. Standups here are started by hand.</p>
        )}
      </div>
    </div>
  );
}

function ScheduleForm({ org, slug, saved }: { org: string; slug: string; saved: StandupSchedule | null }) {
  const qc = useQueryClient();
  const say = useToast();
  const id = useId();
  const [defaultZone] = useState(browserZone);
  const savedMinutes = saved?.windowMinutes ?? 240;
  const baseline = {
    days: saved?.weekdays ?? DEFAULT_DAYS,
    openTime: saved?.openTime ?? "09:00",
    timezone: saved?.timezone ?? defaultZone,
    // Shown to two places. Untouched, the stored minutes are sent, not this.
    hours: String(Math.round((savedMinutes / 60) * 100) / 100),
    enabled: saved?.enabled ?? false,
  };
  const [edits, setEdits] = useState<Partial<typeof baseline>>({});
  const { days, openTime, timezone, hours, enabled } = { ...baseline, ...edits };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function edit<K extends keyof typeof baseline>(key: K, value: (typeof baseline)[K]) {
    const savedValue = baseline[key];
    const unchanged = Array.isArray(value) && Array.isArray(savedValue)
      ? value.length === savedValue.length && value.every((day) => savedValue.includes(day))
      : value === savedValue;
    setEdits((previous) => {
      const next = { ...previous };
      if (unchanged) delete next[key];
      else next[key] = value;
      return next;
    });
  }

  const zones = ZONES;
  const next: StandupSchedule = {
    weekdays: [...days].sort((a, b) => a - b),
    openTime: openTime.slice(0, 5),
    timezone,
    windowMinutes: edits.hours === undefined ? savedMinutes : Math.round(Number(hours) * 60),
    enabled,
  };
  const dirty = days.length !== baseline.days.length || !baseline.days.every((day) => days.includes(day))
    || next.openTime !== baseline.openTime
    || timezone !== baseline.timezone
    || next.windowMinutes !== savedMinutes
    || enabled !== baseline.enabled;
  const closes = closesAt(openTime, next.windowMinutes);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!dirty || busy) return;
    setError("");
    // Caught here so the message lands beside the form, in the field's own unit.
    if (!(next.windowMinutes >= 1 && next.windowMinutes <= 1440)) {
      setError("The window has to be from 1 minute to 24 hours.");
      return;
    }
    setBusy(true);
    try {
      await api("PUT", standupScheduleApi(org, slug), next);
      qc.setQueryData(["standup-schedule", org, slug], { schedule: next });
      setEdits({});
      say("Schedule saved — it applies from the next standup");
    } catch (err) {
      setError(errorText(err));
      say(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    // noValidate: min/max/step on the window field are a hint for the
    // spinner, not a native gate — the range check runs in save() so its
    // message lands in this form's own alert line instead of a browser
    // validation bubble.
    <form onSubmit={(e) => void save(e)} data-sched-form="" data-dirty={dirty ? "" : undefined} noValidate>
      <div data-switch-row="">
        <label>
          <input type="checkbox" role="switch" className="tt-switch" disabled={busy} checked={enabled} onChange={(e) => edit("enabled", e.target.checked)} />
          Start an async standup on schedule
        </label>
        {/* What the server holds, named as such, so it never reads as the switch's echo. */}
        <span aria-live="polite" className="tt-badge">{saved ? (saved.enabled ? "Saved: Active" : "Saved: Paused") : "Not saved"}</span>
      </div>
      <div className="tt-field">
        <span id={`${id}-days`}>Days</span>
        <div data-days="" data-off={enabled ? undefined : ""} role="group" aria-labelledby={`${id}-days`}>
          {DAYS.map((d) => (
            <button
              key={d.n}
              type="button"
              // Off, the days are a record of what was chosen, not a control.
              disabled={busy || !enabled}
              aria-pressed={days.includes(d.n)}
              onClick={() => edit("days", days.includes(d.n) ? days.filter((x) => x !== d.n) : [...days, d.n])}
            >
              {d.name}
            </button>
          ))}
        </div>
      </div>
      <div data-sched="">
        <label className="tt-field" htmlFor={`${id}-time`}>
          Opens
          <input id={`${id}-time`} type="time" disabled={busy} step={60} className="tt-input" value={openTime} onChange={(e) => edit("openTime", e.target.value)} />
        </label>
        <label className="tt-field" htmlFor={`${id}-zone`}>
          Time zone
          <input
            id={`${id}-zone`}
            disabled={busy}
            className="tt-input"
            list={`${id}-zones`}
            value={timezone}
            onChange={(e) => edit("timezone", e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <datalist id={`${id}-zones`}>
          {zones.map((z) => <option key={z} value={z} />)}
        </datalist>
        <label className="tt-field" htmlFor={`${id}-window`}>
          Window (hours)
          <input
            id={`${id}-window`}
            type="number"
            disabled={busy}
            inputMode="decimal"
            min={0}
            max={24}
            step={0.5}
            className="tt-input"
            value={hours}
            onChange={(e) => edit("hours", e.target.value)}
          />
        </label>
        {closes && (
          <p data-closes="">
            Closes at {closes} {timezone}{next.windowMinutes % 30 ? `, after ${duration(next.windowMinutes)}` : ""}
          </p>
        )}
      </div>
      {error && <p role="alert" className="tt-alert">{error}</p>}
      <div>
        <button type="submit" className="tt-btn tt-btn-piece" data-lead="" aria-busy={busy || undefined} disabled={!dirty}>
          {busy ? "Saving schedule…" : "Save schedule"}
        </button>
        {dirty && !busy && <span className="tt-hint" data-unsaved="" style={{ marginLeft: "var(--tt-s3)" }}>Unsaved changes</span>}
      </div>
    </form>
  );
}
