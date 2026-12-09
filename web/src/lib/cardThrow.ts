import { useCallback, useEffect, useRef } from "react";
import { cancelMotion, throwTo } from "./motion";

/**
 * The card you play flies from your hand to your seat's slot; changing your
 * vote flies the old card home first. Purely cosmetic: the vote is sent at
 * click time, before any of this runs. Clicks during a flight collapse to the
 * latest pick. A new `round` key (story, round version, reveal) cancels every
 * flight, so a stale throw never lands on the next story.
 *
 * Your seat's real card is hidden while cards are in the air, so the ghost is
 * the only card you see moving.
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
      for (const s of document.querySelectorAll<HTMLElement>("[data-seat-slot][data-throwing]")) delete s.dataset.throwing;
    };
  }, [round]);

  return useCallback(
    async (value: string) => {
      want.current = value;
      if (busy.current) return;
      busy.current = true;
      const at = live.current;
      const slot = document.querySelector<HTMLElement>(`[data-seat-user="${CSS.escape(meId)}"] [data-seat-slot]`);
      const card = (v: string) => document.querySelector<HTMLElement>(`[data-hand-fan] [data-value="${CSS.escape(v)}"]`);
      try {
        if (slot) slot.dataset.throwing = "";
        while (slot && live.current === at && shown.current !== want.current) {
          const back = shown.current;
          const from = back ? slot : card(want.current!);
          const to = back ? card(back) : slot;
          if (!from || !to) break;
          const ghost = flyer(back ? card(back)! : from, from.getBoundingClientRect());
          ghosts.current.add(ghost);
          const status = await throwTo(ghost, to, back ? { arc: 50, land: false } : {});
          ghosts.current.delete(ghost);
          ghost.remove();
          if (status === "cancelled" || live.current !== at) break;
          shown.current = back ? null : want.current;
        }
      } finally {
        if (slot && live.current === at) delete slot.dataset.throwing;
        busy.current = false;
      }
    },
    [meId],
  );
}

/** A copy of a hand card, fixed over `rect`, that nobody can click or hear. */
function flyer(face: HTMLElement, rect: DOMRect) {
  const g = face.cloneNode(true) as HTMLElement;
  g.removeAttribute("data-value");
  g.setAttribute("aria-hidden", "true");
  g.tabIndex = -1;
  g.dataset.flyer = "";
  Object.assign(g.style, {
    position: "fixed",
    left: `${rect.left + rect.width / 2 - face.offsetWidth / 2}px`,
    top: `${rect.top + rect.height / 2 - face.offsetHeight / 2}px`,
    width: `${face.offsetWidth}px`,
    height: `${face.offsetHeight}px`,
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
