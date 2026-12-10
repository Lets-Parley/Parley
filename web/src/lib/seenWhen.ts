/** "Today 11:40", "Yesterday 15:20", "Nov 30", or "Nov 30, 2025" outside this year; 24-hour time. */
export function seenWhen(s: string, now = new Date()) {
  const d = new Date(s);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  const time = d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return dayWhen(s, now);
}

/** "Nov 30", or "Nov 30, 2025" outside this year. */
export function dayWhen(s: string, now = new Date()) {
  const d = new Date(s);
  const year = d.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year });
}
