import { useEffect, useRef, useState, type CSSProperties } from "react";
import { flip } from "../lib/motion";
import { faceOf } from "./Table";

export type CardState = "back" | "face" | "slot";

/**
 * One card on the felt. Turning a face-down card face up runs the shared
 * perspective flip, which swaps the face edge-on and lands with a squash; the
 * reduced-motion path inside `flip` swaps at once.
 */
export function PlayingCard({ state, value, width = 46 }: { state: CardState; value?: string; width?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(state);
  const prev = useRef(state);
  useEffect(() => {
    const from = prev.current;
    prev.current = state;
    if (from === "back" && state === "face" && ref.current) {
      void flip(ref.current, { swap: () => setShown("face") });
    } else {
      setShown(state);
    }
  }, [state]);
  const label = state === "face" ? `card ${value ?? "none"}` : state === "back" ? "face-down card" : "empty slot";
  return (
    <span ref={ref} role="img" aria-label={label} data-pcard={shown} style={{ "--w": `${width}px` } as CSSProperties}>
      {shown === "face" && (value ? faceOf(value) : "—")}
    </span>
  );
}
