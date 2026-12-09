import { useCallback, useEffect, useRef } from "react";
import { THROW_MS, cancelMotion, flip, motionReduced, throwTo } from "./motion";

/** The flip starts this long into a flight, so the card is face-down well before it lands. */
const FLIP_DELAY_MS = 120;

/**
 * The card you play flies from your hand to your seat's slot; changing your
 * vote flies the old card home first, and `null` sends it home for good.
 * Purely cosmetic: the vote is sent at click time, before any of this runs.
 * Clicks during a flight collapse to the latest pick. A new `round` key
 * (story, round version, reveal) cancels every flight, so a stale throw never
 * lands on the next story.
 *
 * The copy turns over in the air (face-down onto the felt, face-up on the way
 * home) and lands at the slot card's own angle, so when it goes the real card
 * underneath is already in its place. Your seat's real card is hidden while
 * cards are in the air.
 */
export function useCardThrow(round: string, meId: string) {
  const live = useRef(round);
  const want = useRef<string | null>(null);
  const shown = useRef<string | null>(null);
  const busy = useRef(false);
  const ghosts = useRef(new Set<HTMLElement>());

  useEffect(() => {
    live.current = round;
    const flying = ghosts.current;
    return () => {
      for (const g of flying) {
        cancelMotion(g);
        g.remove();
      }
      flying.clear();
      want.current = shown.current = null;
      for (const s of document.querySelectorAll<HTMLElement>("[data-seat-slot][data-throwing]")) {
        cancelMotion(s, "squash");
        delete s.dataset.throwing;
      }
    };
  }, [round]);

  return useCallback(
    async (value: string | null) => {
      want.current = value;
      if (busy.current) return;
      busy.current = true;
      const at = live.current;
      const slot = document.querySelector<HTMLElement>(`[data-seat-user="${CSS.escape(meId)}"] [data-seat-slot]`);
      const card = (v: string) => document.querySelector<HTMLElement>(`[data-hand-fan] [data-value="${CSS.escape(v)}"]`);
      try {
        if (slot) {
          slot.dataset.throwing = "";
          clearOfTray(slot);
        }
        while (slot && live.current === at && shown.current !== want.current) {
          const back = shown.current;
          const going = want.current;
          const face = card(back ?? going!);
          if (!face) break;
          const seated = slot.querySelector<HTMLElement>("[role=img]") ?? slot;
          const ghost = flyer(seated, (back ? slot : face).getBoundingClientRect(), back ? "back" : "", face);
          ghosts.current.add(ghost);
          // Hand size at the hand, slot size at the slot: the scale rides with the flight.
          const k = seated.offsetWidth ? face.offsetWidth / seated.offsetWidth : 1;
          if (k !== 1 && !motionReduced() && typeof ghost.animate === "function") {
            ghost.animate([{ scale: back ? 1 : k }, { scale: back ? k : 1 }], { duration: THROW_MS, easing: "linear", fill: "forwards" });
          }
          const [flew, turned] = await Promise.all([
            throwTo(ghost, back ? face : slot, { land: false, ...(back ? { arc: 50, endRotate: 0 } : { endRotate: angleOf(slot) }) }),
            flip(ghost, { delay: FLIP_DELAY_MS, swap: () => (ghost.dataset.flyer = back ? "" : "back") }),
          ]);
          ghosts.current.delete(ghost);
          ghost.remove();
          if (flew === "cancelled" || turned === "cancelled" || live.current !== at) break;
          shown.current = back ? null : going;
        }
      } finally {
        if (slot && live.current === at) delete slot.dataset.throwing;
        busy.current = false;
      }
    },
    [meId],
  );
}

/** The angle the slot's resting card is drawn at, in degrees. */
function angleOf(slot: HTMLElement): number {
  const el = slot.querySelector<HTMLElement>("[role=img]") ?? slot;
  const m = /matrix\(([^,]+),\s*([^,]+)/.exec(getComputedStyle(el).transform);
  return m ? +((Math.atan2(+m[2], +m[1]) * 180) / Math.PI).toFixed(2) : 0;
}

/** On a phone the hand tray is fixed over the page bottom: bring the seat above it before throwing. */
function clearOfTray(slot: HTMLElement) {
  const tray = document.querySelector("[data-poker-hand]")?.getBoundingClientRect();
  const r = slot.getBoundingClientRect();
  if (tray?.height && r.bottom > tray.top) window.scrollBy({ top: r.bottom - tray.top + 16 });
}

/** A copy of hand card `face`, sized like `size` and fixed over `rect`, that nobody can click or hear. */
function flyer(size: HTMLElement, rect: DOMRect, side: "" | "back", face: HTMLElement) {
  const g = face.cloneNode(true) as HTMLElement;
  g.removeAttribute("data-value");
  g.setAttribute("aria-hidden", "true");
  g.tabIndex = -1;
  g.dataset.flyer = side;
  Object.assign(g.style, {
    position: "fixed",
    left: `${rect.left + rect.width / 2 - size.offsetWidth / 2}px`,
    top: `${rect.top + rect.height / 2 - size.offsetHeight / 2}px`,
    width: `${size.offsetWidth}px`,
    height: `${size.offsetHeight}px`,
    margin: "0",
    translate: "",
    rotate: "",
    transform: "none",
    pointerEvents: "none",
    zIndex: "60",
  });
  (face.closest("[data-world]") ?? document.body).append(g);
  return g;
}
