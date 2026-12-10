import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SEAT_EMOTES, type SeatEmote } from "../lib/socket";
import { EMOTE_HOLD_MS, EMOTE_REDUCED_MS, EMOTE_SINK_MS, motionReduced, simulateEmote } from "../lib/motion";
import { Avatar } from "./Avatar";
import { TableIcon } from "./TableIcon";

export const EMOTE_LABELS: Record<SeatEmote, string> = {
  "thumbs-up": "thumbs up",
  party: "party",
  laugh: "laughing",
  thinking: "thinking",
  heart: "heart",
};

export type Emote = { emote: SeatEmote; id: number };

const BADGE = 38;
/** Resting y relative to the launch point: badge bottom 10px into the avatar's top edge. */
const FLOOR = -BADGE + 10 - 4;

/**
 * One emote's life: arrive (simulated arc and bounce), hold, sink, gone.
 * Reduced motion shows it in place, still, and removes it later.
 */
function EmoteBadge({ emote, name, onDone }: { emote: Emote; name: string; onDone: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const at = (x: number, y: number, ang: number, sc: number) => `translate(${x}px, ${y}px) rotate(${ang}deg) scale(${sc})`;
    if (motionReduced() || typeof el.animate !== "function") {
      el.style.transform = at(0, FLOOR, 0, 1);
      const t = window.setTimeout(() => onDone(), EMOTE_REDUCED_MS);
      return () => clearTimeout(t);
    }
    const frames = simulateEmote({ vx: (Math.random() - 0.5) * 1.6, vy: -9.2 - Math.random() * 1.4, va: (Math.random() - 0.5) * 6, floor: FLOOR });
    const last = frames[frames.length - 1];
    el.style.transform = at(last.x, last.y, 0, 1);
    const arrive = el.animate(frames.map((f) => ({ transform: at(f.x, f.y, f.ang, f.sc) })), { duration: frames.length * 16.7, easing: "linear" });
    const running = [arrive];
    const hold = window.setTimeout(() => {
      const sink = el.animate([{ transform: at(last.x, last.y, 0, 1) }, { transform: at(last.x, last.y + 22, 0, 0.2) }], {
        duration: EMOTE_SINK_MS, easing: "cubic-bezier(.55,0,1,.45)", fill: "forwards",
      });
      running.push(sink);
      sink.finished.then(() => onDone(), () => {});
    }, frames.length * 16.7 + EMOTE_HOLD_MS);
    return () => {
      clearTimeout(hold);
      for (const a of running) a.cancel();
    };
  }, [onDone]);
  return (
    <span ref={ref} data-emote role="img" aria-label={`${name}: ${EMOTE_LABELS[emote.emote]}`}>
      <TableIcon name={emote.emote} />
    </span>
  );
}

/**
 * A person at the table: avatar, name, what they are doing, and the emote
 * slot. `emote.id` changes per frame, so the same emote sent twice shows twice.
 */
export function Seat({
  name,
  hue,
  icon,
  state,
  me = false,
  facilitator = false,
  offline = false,
  emote,
  onReact,
  avatarStyle,
  children,
}: {
  name: string;
  hue: number;
  icon?: string;
  state?: string;
  me?: boolean;
  facilitator?: boolean;
  /** Dims the avatar; says "Offline" unless `state` says something else. */
  offline?: boolean;
  emote?: Emote | null;
  /** Your own seat while the room is live: a React button opens the emote bar. */
  onReact?: (emote: SeatEmote) => void;
  /** Style on the avatar's box, for table animations that move the face. */
  avatarStyle?: CSSProperties;
  /** The seat's card, usually a PlayingCard. */
  children?: ReactNode;
}) {
  const [shown, setShown] = useState<Emote | null>(null);
  const id = emote?.id;
  useEffect(() => {
    if (emote) setShown(emote);
    // Only a new frame id starts a new emote; a re-render with the same id does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const clear = useCallback(() => setShown(null), []);
  const shownState = state ?? (offline ? "Offline" : undefined);
  return (
    <div data-seat data-me={me || undefined}>
      <span data-seat-av data-avatar className="relative" style={avatarStyle}>
        <Avatar name={name} hue={hue} icon={icon} size="lg" dim={offline} facilitator={facilitator} decorative />
        {shown && <EmoteBadge key={shown.id} emote={shown} name={name} onDone={clear} />}
        {onReact && <ReactControl onReact={onReact} />}
      </span>
      <span data-seat-name>
        <span data-seat-name-text>{name}</span>
        {me && <span data-seat-dot aria-hidden="true" />}
        {facilitator && <span className="sr-only">, facilitator</span>}
      </span>
      {/* Always reserved, so seats with and without a state line up their cards. */}
      <span data-seat-state data-testid="seat-state">{shownState}</span>
      {children}
    </div>
  );
}

/** Prototype .react-btn and .emote-bar: a click path, keyboard and pointer alike; Escape closes and returns focus. */
function ReactControl({ onReact }: { onReact: (emote: SeatEmote) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    bar.current?.querySelector("button")?.focus();
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target instanceof Node && (bar.current?.contains(e.target) || button.current?.contains(e.target)))) {
        setOpen(false);
        if (e instanceof KeyboardEvent) button.current?.focus();
      }
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", close);
    };
  }, [open]);
  return (
    <>
      <button ref={button} type="button" data-react-btn aria-label="React" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <TableIcon name="smile" />
      </button>
      {open && (
        <div ref={bar} data-emote-bar role="group" aria-label="Reactions">
          {SEAT_EMOTES.map((e) => (
            <button key={e} type="button" aria-label={EMOTE_LABELS[e]} title={EMOTE_LABELS[e]} onClick={() => onReact(e)}>
              <TableIcon name={e} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
