import { TouchHint } from "./Throws";
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { BATON_G, FRAME_MS, batonFlight, flinchFor, motionReduced, springKick, squash } from "../lib/motion";
import { Felt } from "./Felt";
import { Seat } from "./Seat";

export type CircleSeatState = "ready" | "writing" | "speaking" | "spoken" | "skipped" | "waiting" | "absent" | "away";
export type CircleSeat = {
  id: string;
  name: string;
  hue: number;
  icon?: string;
  state: CircleSeatState;
  label: string;
  me?: boolean;
  facilitator?: boolean;
};

/**
 * Seat positions on the felt, in percent. The seats sit on the two side arcs of
 * an ellipse, 130 degrees each, leaving the top and bottom 50 degrees free for
 * the middle of the table and the "Next" pill; the first seat is upper right and
 * the rest go clockwise. The arcs are wide so seats at 3 and 9 o'clock on a
 * short, wide felt keep a name's height apart.
 */
export function ringSpots(n: number): { x: number; y: number }[] {
  const step = 200 / Math.max(1, n);
  return Array.from({ length: n }, (_, i) => {
    const s = (i + 0.5) * step;
    const deg = s < 100 ? -65 + 1.3 * s : 115 + 1.3 * (s - 100);
    const a = (deg * Math.PI) / 180;
    return { x: Math.round((50 + 42 * Math.cos(a)) * 10) / 10, y: Math.round((50 + 40 * Math.sin(a)) * 10) / 10 };
  });
}

/** The talking piece: a marigold disc with five dots, authored for 20×20. */
export function BatonArt() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="5.8" fill="none" stroke="var(--tt-signal-on)" strokeWidth="1.9" />
      <circle cx="10" cy="4.2" r="2.3" fill="var(--tt-signal-on)" />
      <circle cx="15" cy="12.9" r="1.8" fill="var(--tt-signal-on)" />
      <circle cx="5" cy="12.9" r="1.8" fill="var(--tt-signal-on)" />
    </svg>
  );
}

/** Snappy: the catcher's avatar dips this many px per unit of flinch, so 6 to 17 px as the catch hardens. */
const CATCH_DIP_PX = 50;

function kick(el: Element | null | undefined, y: number) {
  if (!el || motionReduced() || typeof (el as HTMLElement).animate !== "function") return;
  const k = springKick();
  (el as HTMLElement).animate(k.map((v) => ({ transform: `translateY(${(y * v).toFixed(2)}px)` })), {
    duration: (k.length - 1) * FRAME_MS,
    easing: "linear",
    composite: "add",
  });
}

/**
 * The standup circle: everyone's seat around the felt and one talking piece.
 * When `holder` changes, the piece is thrown from wherever it is (mid-flight
 * included) to the new holder on a simulated arc; the receiver takes the
 * weight and the piece squashes on the catch. Nothing in the layout moves.
 */
export function StandupCircle({
  seats,
  holder,
  label = "The circle",
  children,
  footer,
  onThrow,
}: {
  seats: CircleSeat[];
  /** Who holds the talking piece; null hides it. */
  holder: string | null;
  label?: string;
  children?: ReactNode;
  footer?: ReactNode;
  /** Called on every holder change with the flight time in ms (0 when nothing flies). */
  onThrow?: (ms: number) => void;
}) {
  const ring = useRef<HTMLDivElement>(null);
  const baton = useRef<HTMLSpanElement>(null);
  /** The flight in the air, so a retarget starts at its vertical velocity. */
  const inAir = useRef<{ t0: number; vy: number; T: number } | null>(null);
  const spots = ringSpots(seats.length);

  const anchorOf = (id: string) => {
    const r = ring.current;
    const a = r?.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(id)}"]`);
    if (!r || !a) return null;
    const rr = r.getBoundingClientRect();
    const ar = a.getBoundingClientRect();
    return { x: ar.left - rr.left, y: ar.top - rr.top };
  };

  useLayoutEffect(() => {
    const el = baton.current;
    const r = ring.current;
    if (!el || !r) return;
    const to = holder ? anchorOf(holder) : null;
    if (!to) {
      el.hidden = true;
      onThrow?.(0);
      return;
    }
    // Where the piece is on screen right now, flight included.
    let from: { x: number; y: number } | null = null;
    if (!el.hidden) {
      const rr = r.getBoundingClientRect();
      const br = el.getBoundingClientRect();
      from = { x: br.left - rr.left, y: br.top - rr.top };
    }
    el.getAnimations?.().forEach((a) => a.cancel());
    el.hidden = false;
    el.style.left = `${to.x}px`;
    el.style.top = `${to.y}px`;
    const dist = from ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
    if (!from || dist < 2 || motionReduced() || typeof el.animate !== "function") {
      inAir.current = null;
      onThrow?.(0);
      return;
    }
    // Arc height grows with the distance, capped by the room above both seats.
    const rise = Math.max(40, Math.min(Math.min(from.y, to.y) + 20, Math.max(70, dist * 0.24)));
    const prev = inAir.current;
    const t = prev ? (performance.now() - prev.t0) / 1000 : Infinity;
    const vy0 = prev && t < prev.T ? prev.vy + BATON_G * t : undefined;
    const thrown = batonFlight(from, to, rise, { vy0, half: el.offsetWidth / 2 || undefined });
    const flight = el.animate(thrown.frames, { duration: thrown.ms, easing: "linear" });
    const mine = { t0: performance.now(), vy: thrown.vy, T: thrown.T };
    inAir.current = mine;
    onThrow?.(thrown.landMs);
    const receiver = holder;
    // Contact at touchdown, while the piece still spins down on the seat.
    const land = window.setTimeout(() => {
      if (inAir.current !== mine) return;
      void squash(el, { speed: thrown.landSpeed });
      kick(r.querySelector(`[data-spot="${CSS.escape(receiver!)}"] [data-seat-av]`), CATCH_DIP_PX * flinchFor(thrown.landSpeed));
    }, thrown.landMs);
    flight.finished.catch(() => window.clearTimeout(land));
    // The flight is cancelled only by the next throw, which starts from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holder]);

  // A resize moves the seats; the piece follows without a flight.
  useEffect(() => {
    const r = ring.current;
    if (!r || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => {
      const el = baton.current;
      const to = holder ? anchorOf(holder) : null;
      if (!el || !to || el.getAnimations?.().length) return;
      el.style.left = `${to.x}px`;
      el.style.top = `${to.y}px`;
    });
    ro.observe(r);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holder]);

  return (
    <>
    <Felt variant="table" className="tt-su-circle" role="region" aria-label={label}>
      <div className="tt-su-ring" ref={ring}>
        <div className="tt-su-orbit" aria-hidden="true" />
        {seats.map((s, i) => (
          <div
            key={s.id}
            className="tt-su-spot"
            data-spot={s.id}
            data-st={s.state}
            style={{ "--x": `${spots[i].x}%`, "--y": `${spots[i].y}%` } as CSSProperties}
          >
            <Seat
              userId={s.id}
              name={s.name}
              hue={s.hue}
              icon={s.icon}
              me={s.me}
              facilitator={s.facilitator}
              offline={s.state === "absent" || s.state === "away" || s.state === "skipped"}
              state={s.label}
            />
            {(s.state === "ready" || s.state === "spoken") && (
              <i className="tt-su-mark" aria-hidden="true">
                <svg viewBox="0 0 20 20"><path d="M5 10.5l3.2 3.2L15 6.8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </i>
            )}
            <i className="tt-su-anchor" data-anchor={s.id} aria-hidden="true" />
          </div>
        ))}
        <span className="tt-su-baton" ref={baton} hidden aria-hidden="true">
          <BatonArt />
        </span>
      </div>
      <div className="tt-su-center">{children}</div>
      {footer && <div className="tt-su-upnext">{footer}</div>}
    </Felt>
    <TouchHint />
    </>
  );
}
