import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SEAT_EMOTES, type SeatEmote } from "../lib/socket";
import { EMOTE_HOLD_MS, EMOTE_REDUCED_MS, EMOTE_SINK_MS, motionReduced, simulateEmote } from "../lib/motion";
import { Avatar } from "./Avatar";
import type { AvatarSize } from "../lib/avatar";
import { TableIcon } from "./TableIcon";

export const EMOTE_LABELS: Record<SeatEmote, string> = {
  "thumbs-up": "Thumbs up",
  party: "Party",
  laugh: "Laughing",
  thinking: "Thinking",
  heart: "Heart",
};

export type Emote = { emote: SeatEmote; id: number };

const BADGE = 38;
/** Reduced motion still fades: in at a glance, out faster. */
const FADE_IN_MS = 140;
const FADE_OUT_MS = 90;
/** The reaction bar: opens over 150ms, gets out of the way faster. */
const BAR_IN_MS = 150;
const BAR_OUT_MS = 100;
/** Resting y relative to the launch point: badge just clear of the avatar's top edge, so the D chip stays visible. */
const FLOOR = -BADGE - 2;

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
      if (typeof el.animate !== "function") {
        const t = window.setTimeout(() => onDone(), EMOTE_REDUCED_MS);
        return () => clearTimeout(t);
      }
      // Still in place, but faded on and off rather than popped.
      const running = [el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_IN_MS, easing: "ease-out" })];
      const t = window.setTimeout(() => {
        const out = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_OUT_MS, easing: "ease-in", fill: "forwards" });
        running.push(out);
        out.finished.then(() => onDone(), () => {});
      }, EMOTE_REDUCED_MS - FADE_OUT_MS);
      return () => {
        clearTimeout(t);
        for (const a of running) a.cancel();
      };
    }
    const frames = simulateEmote({ vx: (Math.random() - 0.5) * 1.6, vy: -9.2 - Math.random() * 1.4, va: (Math.random() - 0.5) * 6, floor: FLOOR });
    const last = frames[frames.length - 1];
    el.style.transform = at(last.x, last.y, 0, 1);
    const arrive = el.animate(frames.map((f) => ({ transform: at(f.x, f.y, f.ang, f.sc) })), { duration: frames.length * 16.7, easing: "linear" });
    const running = [arrive];
    const hold = window.setTimeout(() => {
      // Lifts off and shrinks away above the avatar (clear of the D chip), fading over its last 40%.
      const sink = el.animate([
        { transform: at(last.x, last.y, 0, 1), opacity: 1 },
        { transform: at(last.x, last.y - 14 * 0.6, 0, 1 - 0.8 * 0.6), opacity: 1, offset: 0.6 },
        { transform: at(last.x, last.y - 14, 0, 0.2), opacity: 0 },
      ], {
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
    <span ref={ref} data-emote role="img" aria-label={`${name}: ${EMOTE_LABELS[emote.emote].toLowerCase()}`}>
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
  reactClosing = false,
  avatarStyle,
  size = "lg",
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
  /** Close an open reaction bar with its exit (the room is leaving). */
  reactClosing?: boolean;
  /** Style on the avatar's box, for table animations that move the face. */
  avatarStyle?: CSSProperties;
  /** The avatar's size: the shared screen seats people at xl. */
  size?: AvatarSize;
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
        <Avatar name={name} hue={hue} icon={icon} size={size} dim={offline} facilitator={facilitator} decorative />
        {shown && <EmoteBadge key={shown.id} emote={shown} name={name} onDone={clear} />}
        {onReact && <ReactControl onReact={onReact} closing={reactClosing} />}
      </span>
      <span data-seat-name>
        <span data-seat-name-text title={name}>{name}</span>
        {me && <span data-seat-dot aria-hidden="true" />}
        {facilitator && <span className="sr-only">, facilitator</span>}
      </span>
      {/* Always reserved, so seats with and without a state line up their cards. */}
      <span data-seat-state data-testid="seat-state">{shownState}</span>
      {children}
    </div>
  );
}

/**
 * Prototype .react-btn and .emote-bar: a click path, keyboard and pointer
 * alike. Picking an emote, Escape and an outside click all close it; Escape
 * and a pick return focus to the button. The bar is kept on screen.
 */
function ReactControl({ onReact, closing }: { onReact: (emote: SeatEmote) => void; closing: boolean }) {
  const [state, setState] = useState<"closed" | "open" | "closing">("closed");
  const button = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const close = useCallback((refocus: boolean) => {
    if (refocus) button.current?.focus();
    const el = bar.current;
    if (!el || typeof el.animate !== "function") return setState("closed");
    setState("closing");
    el.animate(motionReduced() ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(.96)" }], {
      duration: BAR_OUT_MS, easing: "ease-in", fill: "forwards",
    });
    timer.current = window.setTimeout(() => setState((s) => (s === "closing" ? "closed" : s)), BAR_OUT_MS);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (closing && state === "open") close(false);
  }, [closing, state, close]);
  useLayoutEffect(() => {
    const el = bar.current;
    if (state !== "open" || !el) return;
    // Centered on the avatar it can overhang a phone's edge: slide it back inside.
    const r = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const shift = r.left < 8 ? 8 - r.left : vw && r.right > vw - 8 ? vw - 8 - r.right : 0;
    el.style.marginLeft = `${shift}px`;
    if (typeof el.animate === "function") {
      el.animate(motionReduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "scale(1)" }], {
        duration: BAR_IN_MS, easing: "cubic-bezier(.2,.8,.2,1)",
      });
    }
    el.querySelector("button")?.focus();
  }, [state]);
  useEffect(() => {
    if (state !== "open") return;
    const onEvent = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target instanceof Node && (bar.current?.contains(e.target) || button.current?.contains(e.target)))) {
        close(e instanceof KeyboardEvent);
      }
    };
    document.addEventListener("keydown", onEvent);
    document.addEventListener("pointerdown", onEvent);
    return () => {
      document.removeEventListener("keydown", onEvent);
      document.removeEventListener("pointerdown", onEvent);
    };
  }, [state, close]);
  const open = state === "open";
  return (
    <>
      <button ref={button} type="button" data-react-btn aria-label="React" aria-expanded={open} onClick={() => (open ? close(false) : setState("open"))}>
        <TableIcon name="smile" />
      </button>
      {state !== "closed" && (
        <div ref={bar} data-emote-bar role="group" aria-label="Reactions">
          {SEAT_EMOTES.map((e) => (
            <button key={e} type="button" aria-label={EMOTE_LABELS[e]} title={EMOTE_LABELS[e]} disabled={!open} onClick={() => { onReact(e); close(true); }}>
              <TableIcon name={e} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
