import { useCallback, useEffect, useRef } from "react";
import { THROW_MS, cancelMotion, flip, landingSpeed, motionReduced, squash, throwTo } from "./motion";

/** The flip starts this long into a flight, so the card is face-down well before it lands. */
const FLIP_DELAY_MS = 120;
/** A changed vote: the old card leaves first, the new one this much later. */
const CHANGE_STAGGER_MS = 80;
/** Markup of a seat's face-down card (Table's SeatCard back), so the landing hands off pixel for pixel. */
const BACK_CLASS = "flex items-center justify-center rounded-chip bg-(color:--tt-card-back) shadow-(--tt-shadow-card-play)";
const BACK_HTML = '<span class="h-3 w-3 rotate-45 border-2 border-[var(--tt-felt-ink-soft)] opacity-55"></span>';

type Flight = { el: HTMLElement; value: string; out: boolean; token: number; faceClass: string; faceHTML: string };

/**
 * The card you play flies from your hand to your seat's slot. Purely
 * cosmetic: the vote is sent at click time, before any of this runs.
 *
 * - A pick while a card is in the air retargets that card: it becomes the new
 *   pick and the first one never lands.
 * - A change after landing sends the old card home and the new one out at the
 *   same time, the new one a beat later.
 * - `null` sends your card home for good (a vote the room never took).
 * - A new `round` key (story, round version) drops every card in the air, so
 *   a stale throw never lands on the next story. A reveal does not: the card
 *   already thrown finishes its flight.
 *
 * The copy turns face-down in the air and lands at the slot card's own angle
 * (`data-rot`) dressed as the slot's own back, so when it goes the real card
 * underneath is the same picture. Your seat's real card is hidden while a card
 * is on its way. Reduced motion: no copy is made; the seat shows its card
 * at once. Only a phone, where the hand tray is fixed, scrolls the seat into
 * view first.
 */
export function useCardThrow(round: string, meId: string, revealed = false) {
  const open = useRef(!revealed);
  const want = useRef<string | null>(null);
  const shown = useRef<string | null>(null);
  const outbound = useRef<Flight | null>(null);
  const homebound = useRef(new Set<Flight>());
  const replay = useRef<(value: string | null) => void>(() => {});

  const slotEl = useCallback(
    () => document.querySelector<HTMLElement>(`[data-seat-user="${CSS.escape(meId)}"] [data-seat-slot]`),
    [meId],
  );

  useEffect(() => {
    const home = homebound.current;
    return () => {
      for (const f of [outbound.current, ...home]) {
        if (!f) continue;
        cancelMotion(f.el);
        f.el.remove();
      }
      outbound.current = null;
      home.clear();
      want.current = shown.current = null;
      for (const s of document.querySelectorAll<HTMLElement>("[data-seat-slot][data-throwing]")) {
        cancelMotion(s, "squash");
        delete s.dataset.throwing;
      }
    };
  }, [round]);

  // Revealed mid-flight: the card in the air is now public, so it lands face-up.
  useEffect(() => {
    open.current = !revealed;
    const f = outbound.current;
    if (!revealed || !f) return;
    cancelMotion(f.el, "flip");
    if (f.el.dataset.flyer === "back") void flip(f.el, { settle: false, swap: () => dress(f, false) });
  }, [revealed]);

  const play = useCallback(
    (value: string | null) => {
      want.current = value;
      const slot = slotEl();
      if (!slot) return;
      const settle = () => {
        if (!outbound.current && shown.current === want.current) delete slot.dataset.throwing;
      };
      const fly = async (f: Flight, to: Element) => {
        const token = ++f.token;
        const status = await throwTo(f.el, to, f.out ? { land: false, endRotate: Number(slot.dataset.rot) || 0 } : { land: false, arc: 50, endRotate: 0 });
        if (f.token !== token) return; // retargeted: the newer flight owns this card
        f.el.remove();
        if (status === "cancelled") return;
        if (f.out) {
          outbound.current = null;
          shown.current = f.value;
          if (want.current !== shown.current) replay.current(want.current);
        } else homebound.current.delete(f);
        settle();
        // The flight's speed goes into the seat's card as it lands: a squash
        // that springs back, not a dead stop.
        if (f.out && !slot.dataset.throwing) void squash(slot, { speed: landingSpeed.get(f.el) });
      };
      const launch = (v: string, out: boolean) => {
        const face = card(v);
        if (!face) return;
        // Reduced motion: no copy at all; the seat's own card shows the vote.
        if (motionReduced()) {
          if (out) shown.current = v;
          return;
        }
        const seated = slot.querySelector<HTMLElement>("[role=img]") ?? slot;
        const f: Flight = { el: flyer(seated, (out ? face : slot).getBoundingClientRect(), face, !out), value: v, out, token: 0, faceClass: face.className, faceHTML: face.innerHTML };
        const k = seated.offsetWidth ? face.offsetWidth / seated.offsetWidth : 1;
        if (out) outbound.current = f;
        else homebound.current.add(f);
        if (k !== 1 && typeof f.el.animate === "function") {
          f.el.animate([{ scale: out ? k : 1 }, { scale: out ? 1 : k }], { duration: THROW_MS, easing: "linear", fill: "forwards" });
        }
        void flip(f.el, { delay: FLIP_DELAY_MS, settle: false, swap: () => dress(f, out && open.current) });
        void fly(f, out ? slot : face);
      };

      slot.dataset.throwing = "";
      clearOfTray(slot);
      const air = outbound.current;
      if (air) {
        if (value === air.value) return;
        if (value === null) {
          // Turn it around: the card goes home.
          outbound.current = null;
          air.out = false;
          homebound.current.add(air);
          cancelMotion(air.el, "flip");
          dress(air, false);
          const face = card(air.value);
          if (face) void fly(air, face);
          return;
        }
        // Retarget the card in the air; it carries the new pick. Still face-up,
        // it turns face-down now (edge-on swap) rather than repainting its face.
        air.value = value;
        const face = card(value);
        if (face) Object.assign(air, { faceClass: face.className, faceHTML: face.innerHTML });
        if (air.el.dataset.flyer === "") {
          cancelMotion(air.el, "flip");
          void flip(air.el, { settle: false, swap: () => dress(air, true) });
        }
        void fly(air, slot);
        rescale(air.el);
        return;
      }
      const leaving = shown.current;
      if (leaving && leaving !== value) {
        shown.current = null;
        launch(leaving, false);
      }
      if (value && value !== shown.current) {
        if (leaving && leaving !== value && !motionReduced()) {
          window.setTimeout(() => {
            if (want.current === value && !outbound.current && slotEl() === slot) launch(value, true);
          }, CHANGE_STAGGER_MS);
        } else launch(value, true);
      }
      settle();
    },
    [slotEl],
  );
  useEffect(() => {
    replay.current = play;
  }, [play]);
  return play;
}

const card = (v: string) => document.querySelector<HTMLElement>(`[data-hand-fan] [data-value="${CSS.escape(v)}"]`);

/** A retargeted flight is shorter: bring the scale to 1 over what is left of the new throw, so it lands at slot size. */
function rescale(el: HTMLElement) {
  if (typeof el.getAnimations !== "function") return;
  const anims = el.getAnimations();
  const scale = anims.find((a) => (a.effect as KeyframeEffect | null)?.getKeyframes?.().some((k) => "scale" in k));
  const throwAnim = anims.find((a) => (a.effect as KeyframeEffect | null)?.getKeyframes?.().some((k) => "translate" in k));
  if (!scale || !throwAnim) return;
  const now = getComputedStyle(el).scale;
  const left = Number(throwAnim.effect?.getComputedTiming().duration ?? 0) - Number(throwAnim.currentTime ?? 0);
  scale.cancel();
  el.animate([{ scale: now === "none" ? "1" : now }, { scale: "1" }], { duration: Math.max(1, left), easing: "linear", fill: "forwards" });
}

/** Face-down as the slot's own back, or face-up as the hand card it came from. */
function dress(f: Flight, back: boolean) {
  f.el.className = back ? BACK_CLASS : f.faceClass;
  f.el.innerHTML = back ? BACK_HTML : f.faceHTML;
  f.el.dataset.flyer = back ? "back" : "";
}

/** On a phone the hand tray is fixed over the page bottom: bring the seat above it before throwing. From lg up the hand is docked in the flow, so nothing scrolls. */
function clearOfTray(slot: HTMLElement) {
  if (window.matchMedia("(min-width: 1024px)").matches) return;
  const tray = document.querySelector("[data-poker-hand]")?.getBoundingClientRect();
  const r = slot.getBoundingClientRect();
  if (tray?.height && r.bottom > tray.top) window.scrollBy({ top: r.bottom - tray.top + 16 });
}

/** A copy of hand card `face` (or its back), sized like `size` and fixed over `rect`, that nobody can click or hear. */
function flyer(size: HTMLElement, rect: DOMRect, face: HTMLElement, back: boolean) {
  const g = face.cloneNode(true) as HTMLElement;
  g.removeAttribute("data-value");
  g.removeAttribute("aria-pressed");
  g.setAttribute("aria-hidden", "true");
  g.tabIndex = -1;
  // Dressed before it is in the document, so its first paint is the side it travels on.
  if (back) {
    g.className = BACK_CLASS;
    g.innerHTML = BACK_HTML;
  }
  g.dataset.flyer = back ? "back" : "";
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
    transition: "none",
    zIndex: "60",
  });
  (face.closest("[data-world]") ?? document.body).append(g);
  return g;
}
