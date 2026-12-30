import { TtIcon } from "./TtIcon";
import { useContext, type CSSProperties, type ReactNode } from "react";
import { kindLabel } from "../lib/kinds";
import { KindOptions } from "../lib/kindIcon";

export function KindImage({ kind, png, size = 18, children }: {
  kind?: string;
  png?: string;
  size?: number;
  children?: ReactNode;
}) {
  const options = useContext(KindOptions);
  const icon = png ?? options?.find((o) => o.plugin && o.kind === kind)?.icon_png;
  return icon
    ? <img src={`data:image/png;base64,${icon}`} alt="" width={size} height={size} className="inline-block shrink-0 align-middle" />
    : children ?? null;
}

/*
 * How a session kind names itself: a small object taken from its own room,
 * then the label. Poker is the face-down card the table deals; standup is the
 * round of speakers with the current one marked. The label is a name, not
 * data, so it is sans — never mono.
 *
 * `label={false}` is for places where the word would repeat down a list (the
 * sidebar, a space filtered to one kind). The object then carries the kind's
 * name itself, as an image, so dropping the word never drops it from the
 * accessibility tree. `size="lg"` is the create dialog's picker: the same
 * objects scaled up, answering hover on the nearest `group` ancestor.
 *
 * An unregistered kind has no object (in the picker, a neutral plugin piece). It keeps a quiet text chip with its wire
 * id, whatever `label` says — never another kind's object, never nothing.
 */
type Size = "md" | "lg";
type Props = { kind: string; display?: string; label?: boolean; size?: Size };

export function KindChip({ kind, display, label = true, size = "md" }: Props) {
  const name = kindLabel(kind, display);
  const object =
    kind === "poker" ? (
      <Card size={size} />
    ) : kind === "standup" ? (
      <Round size={size} />
    ) : kind === "core.retro" ? (
      <TtIcon name="k-retro" size={size === "lg" ? 20 : 16} />
    ) : kind === "core.board" ? (
      <TtIcon name="k-board" size={size === "lg" ? 20 : 16} />
    ) : size === "lg" ? (
      <KindImage kind={kind} size={40}><Piece /></KindImage>
    ) : null;

  if (!object) {
    return (
      <span
        title={name}
        className="inline-block max-w-full min-w-0 truncate rounded-(--tt-r-badge) border border-(color:--tt-line) px-2 py-0.5 align-middle text-xs font-semibold text-(color:--tt-ink-soft)"
      >
        {name}
      </span>
    );
  }
  if (!label) {
    return (
      <span role="img" aria-label={name} className="inline-flex shrink-0 items-center">
        {object}
      </span>
    );
  }
  return (
    <span
      className={
        "inline-flex items-center " +
        // The picker's label sets its own size, weight and color (it bolds
        // the chosen kind); a row's token sets them here.
        (size === "lg" ? "min-w-0 max-w-full flex-col gap-2 text-center" : "shrink-0 gap-2 text-[13px] font-semibold text-(color:--tt-ink-soft)")
      }
    >
      {object}
      {/* The picker's tile has a fixed width: a long name wraps, even mid-word. */}
      <span className={size === "lg" ? "min-w-0 break-words" : undefined}>{name}</span>
    </span>
  );
}

/*
 * Only the picker moves. A session row is itself a link whose hover already
 * lifts the whole row; a second, smaller lift inside it would be noise. Motion
 * uses the hand's tokens, and the global reduced-motion rule in tokens.css
 * limits transitions to color and opacity, so the rotate/translate here
 * become instant changes.
 */
const MOTION = "transition-[rotate,translate] duration-[var(--dur-lift)] ease-[var(--ease-spring)]";

/*
 * The table's face-down card (`Table.tsx`, state "back"): card-back, its
 * diamond pip in the same Felt Ink Soft as the card's frame, dealt at an angle.
 * A kind icon is never marigold.
 */
function Card({ size }: { size: Size }) {
  return (
    <span
      data-token="card"
      aria-hidden="true"
      className={
        "grid shrink-0 -rotate-6 place-items-center bg-(--tt-card-back) shadow-(--tt-edge-card) " +
        (size === "lg"
          ? `h-[46px] w-[34px] rounded-[6px] ${MOTION} group-hover:rotate-0 group-hover:-translate-y-1`
          : "h-6 w-[18px] rounded-[4px]")
      }
    >
      <span
        className={
          "rotate-45 border-(color:--tt-felt-ink-soft) opacity-85 " +
          (size === "lg" ? "h-3 w-3 border-2" : "h-[7px] w-[7px] border-[1.5px]")
        }
      />
    </span>
  );
}

/*
 * Four seats in a round, and the speaker: a larger accent marker parked on one
 * of them. The marker is its own element, pushed out from the center by
 * `transform` and swung round by the separate `rotate` property — which
 * applies after `transform`, about the ring's center — so stepping to the next
 * seat is one rotate transition along the ring, and the seat it leaves is
 * still there underneath.
 */
const SEATS = [0, 90, 180, 270];
const SPEAKER_SEAT = "rotate-[270deg]";

function Round({ size }: { size: Size }) {
  const lg = size === "lg";
  const radius = lg ? 14 : 7.5;
  const dot = lg ? 7 : 5;
  const speaker = lg ? 10 : 7;
  const at = (d: number): CSSProperties => ({ width: d, height: d, margin: -d / 2 });
  return (
    <span
      data-token="round"
      aria-hidden="true"
      className={
        "relative shrink-0 rounded-full border-(color:--tt-ink-soft) " +
        (lg ? "h-10 w-10 border-2" : "h-[22px] w-[22px] border-[1.5px]")
      }
    >
      {SEATS.map((deg) => (
        <span
          key={deg}
          data-seat
          className="absolute left-1/2 top-1/2 rounded-full bg-(--tt-ink-soft)"
          style={{ ...at(dot), transform: `rotate(${deg}deg) translateY(-${radius}px)` }}
        />
      ))}
      <span
        data-speaker
        className={
          `absolute left-1/2 top-1/2 rounded-full bg-(--tt-action) ${SPEAKER_SEAT} ` +
          (lg ? `${MOTION} group-hover:rotate-[360deg]` : "")
        }
        style={{ ...at(speaker), transform: `translateY(-${radius}px)` }}
      />
    </span>
  );
}

/* A plugin kind in the picker: a neutral puzzle piece, never another kind's object. */
function Piece() {
  return (
    <svg
      data-token="plugin"
      aria-hidden="true"
      width="40"
      height="40"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
      className="shrink-0 text-(color:--tt-ink-soft)"
    >
      <path d="M5 8h3.5a2 2 0 1 1 4 0H16v3.5a2 2 0 1 1 0 4V19H5z" />
    </svg>
  );
}
