import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { flip, motionReduced } from "../lib/motion";
import { TableIcon } from "./TableIcon";

export type CardState = "back" | "face" | "slot";

/** The face of a card: the coffee card carries the drawn cup, everything else its value. */
export function CardFace({ value }: { value?: string }) {
  if (!value) return <>—</>;
  return value === "coffee" ? <TableIcon name="coffee" className="tt-card-icon" /> : <>{value}</>;
}

/**
 * One card on the felt. Turning a face-down card face up runs the shared
 * perspective flip, which swaps the face edge-on and lands with a squash; the
 * reduced-motion path inside `flip` swaps at once.
 */
export function PlayingCard({
  state, value, width = 46, flipMs, settle = true, onTurned,
}: { state: CardState; value?: string; width?: number; flipMs?: number; settle?: boolean; /** After a turn face up ends, finished or cut short. */ onTurned?: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(state);
  const prev = useRef(state);
  const latest = useRef(state);
  // Read when a turn starts: a new pace never restarts or cuts short a turn already under way.
  const pace = useRef({ ms: flipMs, settle });
  const turnedRef = useRef(onTurned);
  useLayoutEffect(() => {
    latest.current = state;
    pace.current = { ms: flipMs, settle };
    turnedRef.current = onTurned;
  }, [state, flipMs, settle, onTurned]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const el = ref.current;
    return () => {
      mounted.current = false;
      // A superseded turn stops with its card.
      el?.getAnimations?.().forEach((x) => x.cancel());
    };
  }, []);
  useEffect(() => {
    const from = prev.current;
    prev.current = state;
    if (from === "back" && state === "face" && ref.current) {
      // The swap and a cancelled flip both settle on whatever the card is now,
      // not on the state that started the turn.
      // The callback of the round that started this turn, not of a later one.
      const done = turnedRef.current;
      void flip(ref.current, { swap: () => setShown(latest.current), ...pace.current }).then((status) => {
        if (!mounted.current) return;
        if (status === "cancelled") setShown(latest.current);
        done?.();
      });
    } else {
      setShown(state);
      // A card already face up, mounted that way, has no turn to wait for.
      if (state === "face") turnedRef.current?.();
    }
  }, [state]);
  // Under reduced motion there is no turn to wait for: the face shows with the state.
  const face = motionReduced() ? state : shown;
  const label =
    state === "face" ? (value === "coffee" ? "card Coffee break" : `card ${value ?? "none"}`) : state === "back" ? "face-down card" : "empty slot";
  return (
    <span ref={ref} role="img" aria-label={label} data-pcard={face} style={{ "--w": `${width}px` } as CSSProperties}>
      {face === "face" && <CardFace value={value} />}
    </span>
  );
}
