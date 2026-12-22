import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { cancelMotion, motionReduced, squash, track } from "../lib/motion/impact";
import { PUSH_EASE } from "../lib/motion/baton";
import { CONTACT_MS, slide } from "./RetroRoomMotion";
import { laneItems, type Destination, type Move, type Piece, type RetroState } from "./RetroRoomModel";

const SLOP_PX = 5;
const STACK_DWELL_MS = 150;
const TAB_DWELL_MS = 400;
const EDGE_PX = 64;

export type Drag = {
  piece: Piece;
  /** Where the slot is open. Absent until the piece leaves its own place. */
  to?: Destination;
  /** The note this one would be stacked with. */
  onto?: string;
};

type Options = {
  root: RefObject<HTMLElement | null>;
  view: RetroState;
  enabled: boolean;
  /** Lanes one person has sorted privately: a drop there goes to the end. */
  sorted: (columnId: string) => boolean;
  drop: (move: Move) => void;
  stack: (cardId: string, onto: string) => void;
  link: (id: string) => void;
  show: (pane: string) => void;
  lost: () => void;
};

type Held = {
  piece: Piece; el: HTMLElement; x: number; y: number; startX: number; startY: number;
  clone?: HTMLElement; dx: number; dy: number; tilt: number; lastX: number;
  frame: number; frames: number; moved: boolean; over?: { id: string; since: number }; action?: HTMLElement;
};

/** The id that follows `id` in its lane or group, skipping the piece being carried. */
function after(view: RetroState, card: { columnId: string; groupId: string | null }, id: string, carried: string) {
  const lane = laneItems(view, card.columnId);
  const row = card.groupId ? lane.find(i => i.id === card.groupId)?.cards ?? [] : lane;
  const ids = row.map(i => i.id).filter(i => i !== carried);
  return ids[ids.indexOf(id) + 1];
}

/**
 * Picks a note or group up and carries it. The carried piece is a copy moved
 * by transform alone; the real one stays in the list as the open slot, so the
 * board under it is always the true layout, whatever other people do to it.
 */
export function useBoardDrag(options: Options) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const latest = useRef(options);
  latest.current = options;
  const state = useRef<Drag | null>(null);
  const held = useRef<Held | null>(null);
  const stop = useRef<(() => void) | null>(null);

  function set(next: Drag | null) {
    const now = state.current;
    if (JSON.stringify(now) === JSON.stringify(next)) return;
    state.current = next;
    setDrag(next);
  }

  function find(piece: Piece) {
    return latest.current.root.current?.querySelector<HTMLElement>(`[data-${piece.kind}="${CSS.escape(piece.id)}"]`) ?? null;
  }

  function lift(h: Held) {
    const r = h.el.getBoundingClientRect();
    h.dx = h.startX - r.left;
    h.dy = h.startY - r.top;
    const clone = h.el.cloneNode(true) as HTMLElement;
    for (const el of [clone, ...clone.querySelectorAll<HTMLElement>("*")]) {
      el.removeAttribute("id");
      for (const name of ["data-card", "data-group", "data-retro-focus", "data-stamp"]) el.removeAttribute(name);
    }
    clone.inert = true;
    clone.setAttribute("aria-hidden", "true");
    clone.classList.add("retro-carried");
    clone.style.width = `${r.width}px`;
    h.clone = clone;
    place(h);
    (h.el.closest("[data-world]") ?? document.body).append(clone);
    set({ piece: h.piece });
  }

  function place(h: Held) {
    if (!h.clone) return;
    const lean = motionReduced() ? 0 : Math.max(-7, Math.min(7, (h.x - h.lastX) * .7));
    h.tilt += (lean - h.tilt) * .18;
    h.lastX = h.x;
    h.clone.style.transform = `translate(${h.x - h.dx}px, ${h.y - h.dy}px) rotate(${h.tilt.toFixed(2)}deg)`;
  }

  /** Scroll the room when the piece nears an edge, clear of the pinned bar and lane heads. */
  function scroll(h: Held) {
    const pane = latest.current.root.current?.closest<HTMLElement>("[data-main]");
    if (!pane) return false;
    const bounds = pane.getBoundingClientRect();
    const bar = parseFloat(latest.current.root.current!.style.getPropertyValue("--retro-pinned")) || 0;
    const up = bounds.top + bar + EDGE_PX - h.y;
    const down = h.y - (bounds.bottom - EDGE_PX);
    const by = down > 0 ? down : up > 0 ? -up : 0;
    if (!by) return false;
    pane.scrollBy(0, Math.sign(by) * Math.min(18, 3 + Math.abs(by) / 4));
    return true;
  }

  function dwell(h: Held, id: string, ms: number) {
    if (h.over?.id !== id) h.over = { id, since: performance.now() };
    return performance.now() - h.over.since >= ms;
  }

  function aim(h: Held) {
    const { view, sorted, show } = latest.current;
    const now = state.current!;
    const hit = document.elementFromPoint(h.x, h.y);
    const action = hit?.closest<HTMLElement>("[data-action-drop]") ?? undefined;
    if (action !== h.action) {
      h.action?.removeAttribute("data-over");
      action?.setAttribute("data-over", "");
      h.action = action;
    }
    if (action) return set({ piece: h.piece });
    const tab = hit?.closest<HTMLElement>("[data-pane]")?.dataset.pane;
    if (tab) {
      if (dwell(h, tab, TAB_DWELL_MS)) show(tab);
      const home = [...view.cards, ...view.groups].find(i => i.id === h.piece.id)?.columnId;
      // Let go here and it lands at the end of that lane. Its own tab changes nothing.
      return set(hit!.closest(".retro-tab-lane") && tab !== home ? { piece: h.piece, to: { columnId: tab, groupId: null } } : { piece: h.piece });
    }
    const lane = hit?.closest<HTMLElement>("[data-lane]");
    // A tab's offer ends when the pointer leaves it.
    if (!lane) return set(h.over && h.over.id === now.to?.columnId ? { piece: h.piece } : { ...now, onto: undefined });
    const columnId = lane.dataset.lane!;
    const flat = sorted(columnId);
    const groupEl = hit!.closest<HTMLElement>("[data-group]");
    const cardEl = hit!.closest<HTMLElement>("[data-card]");
    const isCard = h.piece.kind === "card";
    const target = isCard ? cardEl ?? groupEl : groupEl ?? cardEl;
    if (!target) {
      h.over = undefined;
      // Only past the last piece: the gaps between pieces keep the open slot.
      const pieces = lane.querySelectorAll("[data-card],[data-group]");
      const end = pieces[pieces.length - 1]?.getBoundingClientRect().bottom ?? 0;
      return set(h.y > end ? { piece: h.piece, to: { columnId, groupId: null } } : { ...now, onto: undefined });
    }
    // Over the open slot, or a piece still sliding aside: hold what we have.
    if (target.dataset[h.piece.kind] === h.piece.id) return set({ ...now, onto: undefined });
    if (target.getAnimations?.().length) return;
    const r = target.getBoundingClientRect();
    const at = (h.y - r.top) / r.height;
    const id = target.dataset.card ?? target.dataset.group!;
    const card = view.cards.find(c => c.id === target.dataset.card);
    if (isCard && !card) {
      // The group itself, by its header or its edge: join at the top.
      const first = view.cards.find(c => c.groupId === id && c.id !== h.piece.id);
      return set({ piece: h.piece, to: { columnId, groupId: id, beforeId: flat ? undefined : first?.id } });
    }
    const home = { columnId, groupId: isCard ? card!.groupId : null };
    const alone = isCard && !card!.groupId;
    if (alone && at > .25 && at < .75) {
      if (dwell(h, id, STACK_DWELL_MS)) set({ ...now, onto: id });
      return;
    }
    h.over = undefined;
    const beforeId = flat ? undefined : at < .5 ? id : after(view, home, id, h.piece.id);
    set({ piece: h.piece, to: { ...home, beforeId } });
  }

  function tick() {
    const h = held.current;
    if (!h?.clone) return;
    h.frame = requestAnimationFrame(tick);
    place(h);
    // A scroll slides the board under a still pointer. Looking again every
    // few frames keeps up with it.
    const scrolled = scroll(h);
    if (h.moved || (scrolled || h.over) && ++h.frames % 4 === 0) aim(h);
    h.moved = false;
  }

  /** Let go: the copy flies to the piece's place and the piece takes over. */
  function settle(h: Held) {
    const clone = h.clone!;
    const from = clone.getBoundingClientRect();
    clone.remove();
    // After React has drawn the drop.
    requestAnimationFrame(() => {
      const el = find(h.piece);
      if (!el) return;
      // The drop may already have it sliding from its old place.
      cancelMotion(el, "layout");
      const to = el.getBoundingClientRect();
      if (!to.width) return;
      // Centers, because the box around a tilted note is larger than the note.
      const dx = from.left + from.width / 2 - to.left - to.width / 2;
      const dy = from.top + from.height / 2 - to.top - to.height / 2;
      if (!slide(el, dx, dy, h.tilt)) return;
      const landing = el.dataset.landing = String(performance.now());
      setTimeout(() => {
        // Picked up and dropped again: the later landing ends itself.
        if (el.dataset.landing !== landing) return;
        delete el.dataset.landing;
        void squash(el, { amount: 0.05 });
      }, CONTACT_MS);
    });
  }

  function finish(commit: boolean, pressed = false) {
    const h = held.current;
    const now = state.current;
    held.current = null;
    stop.current?.();
    stop.current = null;
    h?.action?.removeAttribute("data-over");
    if (!h?.clone) return;
    cancelAnimationFrame(h.frame);
    const { drop, stack, link } = latest.current;
    if (commit && h.action) link(h.piece.id);
    else if (commit && now?.onto) stack(h.piece.id, now.onto);
    else if (commit && now?.to) drop({ ...h.piece, to: now.to });
    set(null);
    settle(h);
    // The press that ended a drag is not a click on what it started from.
    const swallow = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    const drain = () => window.removeEventListener("click", swallow, { capture: true });
    const end = () => setTimeout(drain);
    if (!pressed) return void end();
    // After Escape the button is still down, and its click is yet to come,
    // unless the release was lost and this is already the next press.
    window.addEventListener("pointerup", end, { once: true });
    window.addEventListener("pointerdown", drain, { once: true, capture: true });
  }

  function start(e: ReactPointerEvent<HTMLElement>, piece: Piece) {
    if (!options.enabled || e.button !== 0 || held.current) return;
    const el = find(piece);
    if (!el) return;
    const h: Held = {
      piece, el, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY,
      dx: 0, dy: 0, tilt: 0, lastX: e.clientX, frame: 0, frames: 0, moved: false,
    };
    held.current = h;
    const pointer = e.pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      h.x = ev.clientX;
      h.y = ev.clientY;
      h.moved = true;
      if (h.clone || Math.hypot(h.x - h.startX, h.y - h.startY) < SLOP_PX) return;
      lift(h);
      h.frame = requestAnimationFrame(tick);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      if (h.clone && h.moved) aim(h);
      finish(true);
    };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === pointer) finish(false); };
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !h.clone) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false, true);
    };
    const blur = () => finish(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", blur);
    stop.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", blur);
    };
  }

  // Someone removed the piece in your hand: it falls off the table.
  const { cards } = options.view;
  useEffect(() => {
    const h = held.current;
    if (!h?.clone || cards.some(c => (h.piece.kind === "card" ? c.id : c.groupId) === h.piece.id)) return;
    held.current = null;
    stop.current?.();
    cancelAnimationFrame(h.frame);
    h.action?.removeAttribute("data-over");
    set(null);
    latest.current.lost();
    const clone = h.clone;
    const run = motionReduced() ? null : track(clone, "layout", [{ translate: "0 0" }, { translate: `0 ${innerHeight}px` }], { duration: 480, easing: PUSH_EASE });
    if (run) void run.status.then(() => clone.remove());
    else clone.remove();
  }, [cards]);

  const { enabled } = options;
  useEffect(() => { if (!enabled) finish(false); }, [enabled]);
  useEffect(() => () => {
    stop.current?.();
    const clone = held.current?.clone;
    if (held.current) cancelAnimationFrame(held.current.frame);
    held.current = null;
    if (clone) { cancelMotion(clone); clone.remove(); }
  }, []);

  return { drag, start };
}
