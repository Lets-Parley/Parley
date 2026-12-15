/**
 * The ended round's numbers, read the same way by the room, Present and the
 * summary: every seat not skipped spoke, a blocker or an update counts only
 * from someone who spoke, and an update is the Today line.
 */
export function roundTally<T extends { skipped?: boolean; blockers?: string; today?: string }>(entries: T[]) {
  const spoke = entries.filter((e) => !e.skipped);
  return {
    spoke,
    skipped: entries.filter((e) => e.skipped),
    blocked: spoke.filter((e) => e.blockers?.trim()),
    updates: spoke.filter((e) => e.today?.trim()),
  };
}

/** One word per seat state, for the room's table and the shared screen. */
export const SEAT_LABEL = {
  spoken: "Spoke",
  skipped: "Skipped",
  speaking: "Speaking",
  next: "Up next",
  ready: "Ready",
  writing: "Writing",
  absent: "Not here yet",
} as const;

/** What a commitment came to in this standup. */
export const OUTCOME = { landed: "Landed", dropped: "Dropped", carried: "Still on it" } as const;
