import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { flip } from "../lib/motion";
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
export function PlayingCard({ state, value, width = 46, flipMs }: { state: CardState; value?: string; width?: number; flipMs?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(state);
  const prev = useRef(state);
  const latest = useRef(state);
  useLayoutEffect(() => {
    latest.current = state;
  }, [state]);
  useEffect(() => {
    const from = prev.current;
    prev.current = state;
    if (from === "back" && state === "face" && ref.current) {
      // The swap and a cancelled flip both settle on whatever the card is now,
      // not on the state that started the turn.
      void flip(ref.current, { swap: () => setShown(latest.current), ms: flipMs }).then((status) => {
        if (status === "cancelled") setShown(latest.current);
      });
    } else {
      setShown(state);
    }
  }, [state, flipMs]);
  const label =
    state === "face" ? (value === "coffee" ? "card Coffee break" : `card ${value ?? "none"}`) : state === "back" ? "face-down card" : "empty slot";
  return (
    <span ref={ref} role="img" aria-label={label} data-pcard={shown} style={{ "--w": `${width}px` } as CSSProperties}>
      {shown === "face" && <CardFace value={value} />}
    </span>
  );
}
