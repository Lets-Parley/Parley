import type { ReactNode } from "react";

// Marigold is me/now only (DESIGN.md); a kind icon is neither, so its accent is ink.
// The poker icon is a card back, framed like the table's face-down card.
const signal = { fill: "currentColor", stroke: "none" };

/** The prototype's icon set (design/tabletop/js/proto.js), as far as the shell needs it. */
const PATHS = {
  spaces: (
    <>
      <rect x="3" y="3" width="6" height="6" rx="1.5" />
      <rect x="11" y="3" width="6" height="6" rx="1.5" />
      <rect x="3" y="11" width="6" height="6" rx="1.5" />
      <rect x="11" y="11" width="6" height="6" rx="1.5" />
    </>
  ),
  catalog: (
    <>
      <path d="M4 7.2 10 3.8l6 3.4v5.6L10 16.2l-6-3.4z" />
      <path d="M4 7.2 10 10.6l6-3.4M10 10.6v5.6" />
    </>
  ),
  admin: (
    <>
      <path d="M10 3.5 15.5 5.5v4c0 3.4-2.3 6-5.5 7-3.2-1-5.5-3.6-5.5-7v-4z" />
      <path d="m7.6 10 1.7 1.7 3.2-3.4" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 6h7M15 6h1M4 14h2M10 14h6" />
      <circle cx="13" cy="6" r="2" />
      <circle cx="8" cy="14" r="2" />
    </>
  ),
  check: <path d="m4.5 10.5 3.5 3.5 7.5-8" />,
  plus: <path d="M10 4.5v11M4.5 10h11" />,
  chev: <path d="m8 5 5 5-5 5" />,
  "chev-l": <path d="m12 5-5 5 5 5" />,
  "arrow-r": <path d="M4.5 10h11M11 5l5 5-5 5" />,
  "arrow-u": <path d="M10 15.5v-11M5 9.5l5-5 5 5" />,
  "arrow-d": <path d="M10 4.5v11M5 10.5l5 5 5-5" />,
  grip: (
    <>
      <circle cx="7.5" cy="5" r="1" fill="currentColor" />
      <circle cx="12.5" cy="5" r="1" fill="currentColor" />
      <circle cx="7.5" cy="10" r="1" fill="currentColor" />
      <circle cx="12.5" cy="10" r="1" fill="currentColor" />
      <circle cx="7.5" cy="15" r="1" fill="currentColor" />
      <circle cx="12.5" cy="15" r="1" fill="currentColor" />
    </>
  ),
  shuffle: <path d="M4 6h2.5c3 0 4 8 7 8H16M4 14h2.5c1.2 0 2-1.2 2.7-2.6M11 8.5c.7-1.4 1.5-2.5 2.5-2.5H16M14 4l2 2-2 2M14 12l2 2-2 2" />,
  link: <path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.9.9M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.9-.9" />,
  replay: <path d="M15.5 10a5.5 5.5 0 1 1-1.6-3.9M15.5 3.5v3h-3" />,
  more: (
    <>
      <circle cx="5" cy="10" r="1" fill="currentColor" />
      <circle cx="10" cy="10" r="1" fill="currentColor" />
      <circle cx="15" cy="10" r="1" fill="currentColor" />
    </>
  ),
  clock: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="M10 6.5V10l2.5 1.5" />
    </>
  ),
  pause: <path d="M7.5 5v10M12.5 5v10" />,
  play: <path d="M7 5.2v9.6l7.6-4.8z" />,
  "chev-d": <path d="m5 8 5 5 5-5" />,
  panel: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2" />
      <path d="M8 4v12" />
    </>
  ),
  sun: (
    <>
      <circle cx="10" cy="10" r="3.2" />
      <path d="M10 2.5v1.6M10 15.9v1.6M2.5 10h1.6M15.9 10h1.6M4.7 4.7l1.1 1.1M14.2 14.2l1.1 1.1M4.7 15.3l1.1-1.1M14.2 5.8l1.1-1.1" />
    </>
  ),
  moon: <path d="M15.5 12.5A6 6 0 0 1 7.5 4.5a6 6 0 1 0 8 8z" />,
  user: (
    <>
      <circle cx="10" cy="7" r="3" />
      <path d="M4.5 16.5c.7-3 3-4.6 5.5-4.6s4.8 1.6 5.5 4.6" />
    </>
  ),
  "k-poker": (
    <>
      <rect x="5" y="2.5" width="10" height="15" rx="2.2" style={{ fill: "var(--tt-card-back)", stroke: "var(--tt-felt-ink-soft)" }} strokeWidth="1.5" />
      <path d="M10 6.6 12.6 10 10 13.4 7.4 10z" style={{ fill: "var(--tt-felt-ink-soft)", stroke: "none" }} />
    </>
  ),
  "k-standup": (
    <>
      <circle cx="10" cy="10" r="6.6" />
      <circle cx="10" cy="3.4" r="2.1" style={signal} />
      <circle cx="15.7" cy="13.3" r="2.1" fill="currentColor" stroke="none" />
      <circle cx="4.3" cy="13.3" r="2.1" fill="currentColor" stroke="none" />
    </>
  ),
  "k-retro": (
    <>
      <rect x="3" y="4" width="6" height="12" rx="1.5" />
      <rect x="11" y="4" width="6" height="7" rx="1.5" style={signal} />
      <path d="M11 14h6" />
    </>
  ),
  "k-board": (
    <>
      <rect x="3" y="3.5" width="6.5" height="6.5" rx="1.5" style={signal} />
      <circle cx="13.8" cy="13.6" r="3" />
      <path d="M12.5 6.5h3a1 1 0 0 1 1 1v.6M6.2 13v.6a1.5 1.5 0 0 0 1.5 1.5h.4" />
    </>
  ),
  door: (
    <>
      <path d="M3.5 16.5h13M6 16.5V4.5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v12" />
      <path d="M11.3 10.2v.1" />
    </>
  ),
  lock: (
    <>
      <rect x="4.5" y="9" width="11" height="7.5" rx="1.5" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </>
  ),
  monitor: (
    <>
      <rect x="3" y="4" width="14" height="9" rx="1.5" />
      <path d="M10 13v3M7 16.5h6" />
    </>
  ),
  volume: (
    <>
      <path d="M4 8h2.5L10 5v10l-3.5-3H4z" />
      <path d="M13 7.5a3.5 3.5 0 0 1 0 5M15 5.5a6.5 6.5 0 0 1 0 9" />
    </>
  ),
  signout: (
    <>
      <path d="M11 4H5.5A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H11" />
      <path d="M14 13l3-3-3-3M8.5 10H17" />
    </>
  ),
  download: <path d="M10 4v8M6.5 8.5 10 12l3.5-3.5M4.5 15.5h11" />,
  upload: <path d="M10 13V5M6.5 8.5 10 5l3.5 3.5M4.5 15.5h11" />,
  refresh: (
    <>
      <path d="M15.5 8A6 6 0 0 0 4.6 7M4.5 12a6 6 0 0 0 10.9 1" />
      <path d="M15.5 4v4h-4M4.5 16v-4h4" />
    </>
  ),
  sort: <path d="M7 4v12M4 7l3-3 3 3M13 16V4M10 13l3 3 3-3" />,
  search: (
    <>
      <circle cx="9" cy="9" r="4.75" />
      <path d="m12.5 12.5 3.5 3.5" />
    </>
  ),
  unlock: (
    <>
      <rect x="4.5" y="9" width="11" height="7.5" rx="1.5" />
      <path d="M7 9V6.5a3 3 0 0 1 5.8-1" />
    </>
  ),
  copy: (
    <>
      <rect x="7" y="7" width="9" height="9" rx="2" />
      <path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 10S5 5 10 5s7.5 5 7.5 5-2.5 5-7.5 5-7.5-5-7.5-5z" />
      <circle cx="10" cy="10" r="2.2" />
    </>
  ),
  "eye-off": <path d="M4 4l12 12M8.2 5.3A7 7 0 0 1 10 5c5 0 7.5 5 7.5 5a12 12 0 0 1-2 2.6M5.5 7A12 12 0 0 0 2.5 10S5 15 10 15a7 7 0 0 0 3-.7" />,
  trash: <path d="M4.5 6h11M8 6V4.5h4V6M6 6l.7 9.5a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9L14 6" />,
  users: (
    <>
      <circle cx="8" cy="7" r="2.75" />
      <path d="M3 16c.6-2.8 2.6-4.3 5-4.3s4.4 1.5 5 4.3" />
      <path d="M13 4.6a2.6 2.6 0 0 1 0 5M14.5 11.9c1.3.6 2.2 1.9 2.5 4.1" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="4.5" width="13" height="12" rx="2" />
      <path d="M3.5 8.5h13M7 3v3M13 3v3" />
    </>
  ),
  key: (
    <>
      <circle cx="7" cy="12" r="3" />
      <path d="M9.2 9.8 15.5 3.5M13 6l2 2" />
    </>
  ),
  alert: <path d="M10 3.5 17 16H3z M10 8.5v3.5M10 14.2v.1" />,
  note: <path d="M4.5 4h11v7.5l-4 4.5h-7zM15.5 11.5h-4V16" />,
  text: <path d="M4.5 6.5v-2h11v2M10 4.5v11M7.8 15.5h4.4" />,
  shapes: (
    <>
      <rect x="3.5" y="3.5" width="8" height="8" rx="1" />
      <path d="m12.5 9 4 4-4 4-4-4" />
    </>
  ),
  sticker: <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h9A1.5 1.5 0 0 1 16 5.5V11l-5 5H5.5A1.5 1.5 0 0 1 4 14.5zM16 11h-3.5a1.5 1.5 0 0 0-1.5 1.5V16M7.5 8.5h.1M12 8.5h.1" />,
  pencil: <path d="M4 16l1-4 8.5-8.5a2.1 2.1 0 0 1 3 3L8 15z M12 5l3 3" />,
  coffee: <path d="M4 8h10v4a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z M14 9h1.5a2 2 0 0 1 0 4H14M7 3.5c0 1 1 1 1 2M10 3.5c0 1 1 1 1 2" />,
  x: <path d="m5.5 5.5 9 9M14.5 5.5l-9 9" />,
  plug: <path d="M7.5 3v4M12.5 3v4M5.5 7h9v2.5a4.5 4.5 0 0 1-9 0zM10 14v3" />,
  info: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="M10 9.5v4M10 6.8v.1" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type TtIconName = keyof typeof PATHS;

/** A decorative Tabletop icon: the label always rides on the control. */
export function TtIcon({ name, size = 20 }: { name: TtIconName; size?: 16 | 20 }) {
  return (
    <svg
      aria-hidden
      data-icon={name}
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {PATHS[name]}
    </svg>
  );
}
