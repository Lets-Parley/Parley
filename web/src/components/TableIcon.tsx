/**
 * The Tabletop's drawn icons that pieces carry: the coffee card face and the
 * seat emotes, and the seat menu's mute and no-throws marks. Paths are the prototype's (design/tabletop), on a 20px grid,
 * stroked in currentColor.
 */
const PATHS = {
  coffee: ["M4 8h10v4a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z", "M14 9h1.5a2 2 0 0 1 0 4H14M7 3.5c0 1 1 1 1 2M10 3.5c0 1 1 1 1 2"],
  eye: ["M2.5 10S5 5 10 5s7.5 5 7.5 5-2.5 5-7.5 5-7.5-5-7.5-5z", "M7.8 10a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0"],
  "thumbs-up": ["M6.5 9v7.5H4V9z", "M6.5 9 9.3 3.6c1 0 2 .8 2 2.1V8h3.5a1.6 1.6 0 0 1 1.6 1.9l-1.1 5.3a1.7 1.7 0 0 1-1.7 1.3H6.5"],
  party: ["M3.5 16.5 7 6.8l6.2 6.2z", "M8.6 11.4 5.9 9.8M10 3.5c.7.8.7 1.8 0 2.6M16.5 10c-.8-.7-1.8-.7-2.6 0M13.3 3.4v.1M16.6 6.7v.1M12.4 7.6l2.2-2.2"],
  laugh: ["M3.5 10a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0", "M6.6 8.4q1-1.3 2 0M11.4 8.4q1-1.3 2 0", "M6.6 11.2h6.8a3.4 3.4 0 0 1-6.8 0z"],
  thinking: ["M15.9 11.6A6.3 6.3 0 1 0 9.6 16", "M7.5 8.1h.1M12.5 8.1h.1M8.3 11.3h2.4", "M11 17.6l1.4-3.1a1.2 1.2 0 0 1 2.2 1l-.5 1.1h2.4"],
  smile: ["M3.5 10a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0", "M7.3 11.6a3.3 3.3 0 0 0 5.4 0M7.6 8h.1M12.4 8h.1"],
  heart: ["M10 15.5S4 12 4 8a3 3 0 0 1 6-1 3 3 0 0 1 6 1c0 4-6 7.5-6 7.5z"],
  mute: ["M3.3 7.9h2.9L10 4.6v10.8l-3.8-3.3H3.3z", "M13.3 7.9l4.2 4.2M17.5 7.9l-4.2 4.2"],
  "no-throws": ["M3.3 10a6.7 6.7 0 1 0 13.4 0a6.7 6.7 0 1 0-13.4 0", "M5.4 14.6l9.2-9.2"],
} as const;

export type TableIconName = keyof typeof PATHS;

export function TableIcon({ name, className }: { name: TableIconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden
      data-icon={name}
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
