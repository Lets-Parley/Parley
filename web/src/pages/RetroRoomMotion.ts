import { Component } from "react";
import { cancelMotion, motionReduced, squash, track } from "../lib/motion/impact";
import { flip } from "../lib/motion/flip";
import { PUSH_EASE } from "../lib/motion/baton";
import { springDurationMs, springEasing, type SpringTuning } from "../lib/motion/spring";
import type { RetroState } from "./RetroRoomModel";

const SLIDE: SpringTuning = { stiffness: 320, damping: 32 };
const STAMP: SpringTuning = { stiffness: 520, damping: 20 };
// Past these the rest are placed: a facilitator's rank can move all 120.
const MAX_SLIDES = 40;
const MAX_DROPS = 6;

// An engine without linear() throws on the easing string.
const spring = (tuning: SpringTuning): KeyframeAnimationOptions => ({
  duration: springDurationMs(tuning),
  easing: typeof CSS !== "undefined" && CSS.supports?.("transition-timing-function", "linear(0, 1)") ? springEasing(tuning) : "ease-out",
});

/** When a slide looks home: the spring is within 2% and the rest is settling. */
export const CONTACT_MS = springDurationMs(SLIDE) * .7;

/** Slide a piece from an offset to where it now lies. */
export function slide(el: HTMLElement, dx: number, dy: number, rotate = 0) {
  cancelMotion(el, "layout");
  if (motionReduced()) return undefined;
  return track(el, "layout", [{ transform: `translate(${dx}px, ${dy}px) rotate(${rotate}deg)` }, { transform: "none" }],
    { ...spring(SLIDE), composite: "add" })?.status;
}

/** Press something onto the paper: it arrives large and settles. */
export function press(el: Element, from = 1.6) {
  if (motionReduced()) return;
  cancelMotion(el, "squash");
  track(el, "squash", [{ transform: `scale(${from})` }, { transform: "none" }], { ...spring(STAMP), composite: "add" });
}

/** Everyone's notes drop from just above their slot, never from a seat: nothing hints at who wrote them. */
function drop(el: HTMLElement, delay = 0) {
  if (motionReduced()) return;
  void track(el, "layout", [{ transform: "translateY(-18px) rotate(-1.2deg)" }, { transform: "none" }],
    { duration: 200, delay, easing: PUSH_EASE, fill: "backwards", composite: "add" })
    ?.status.then(done => { if (done === "finished") void squash(el, { amount: 0.06 }); });
}

/** Where a piece was: as seen, as laid out (which no animation changes), and in which lane and group. */
type Spot = { rect: DOMRect; at: string; home: string };
type Spots = Map<string, Spot>;
const PIECES = "[data-card],[data-group],[data-queued]";
const keyOf = (el: HTMLElement) => el.dataset.card ?? el.dataset.group ?? `queued:${el.dataset.queued}`;

const laidOut = (el: HTMLElement) => `${el.offsetLeft},${el.offsetTop}`;
const homeOf = (el: HTMLElement) =>
  `${el.closest<HTMLElement>("[data-lane]")?.dataset.lane}/${el.parentElement?.closest<HTMLElement>("[data-group]")?.dataset.group}`;

function measure(root: HTMLElement | null): Spots {
  const spots: Spots = new Map();
  root?.querySelectorAll<HTMLElement>(PIECES).forEach(el =>
    spots.set(keyOf(el), { rect: el.getBoundingClientRect(), at: laidOut(el), home: homeOf(el) }));
  return spots;
}

type Props = {
  root: React.RefObject<HTMLElement | null>;
  /** The board as drawn, with a drag or an unconfirmed move applied. */
  view: RetroState;
  /** Anything else that reorders notes. */
  order: unknown;
  /** False while disconnected, and for the first board after a reconnect. */
  live: boolean;
  calm: boolean;
  ended: boolean;
  /** The note or group being carried: its slot opens in place. */
  lifted?: string;
  /** The queued copy of a note this tab posted, so it leaves from its composer. */
  posted: (cardId: string) => number | undefined;
};

/**
 * Moves the board's pieces from where they were to where a commit put them.
 * A class for `getSnapshotBeforeUpdate`: the only hook that reads the old
 * layout, running animations included, before React changes it.
 */
export class BoardMotion extends Component<Props> {
  private turned = false;

  shouldComponentUpdate(next: Props) {
    const now = this.props;
    return next.view !== now.view || next.order !== now.order || next.live !== now.live || next.ended !== now.ended;
  }

  getSnapshotBeforeUpdate(prev: Props): Spots | null {
    return prev.live && !motionReduced() ? measure(prev.root.current) : null;
  }

  componentDidUpdate(prev: Props, _: unknown, first: Spots | null) {
    const { root, view, live, calm, lifted, ended } = this.props;
    const el = root.current;
    if (!el) return;
    if (prev.live && !prev.ended && ended && !calm) {
      el.querySelectorAll<HTMLElement>("[data-action-item]").forEach((row, i) => drop(row, Math.min(i * 90, 600)));
    }
    if (!first || !live) return;
    if (view.revealed && !prev.view.revealed && !this.turned) {
      this.turned = true;
      this.turnOver(el);
    }
    const known = new Set(prev.view.cards.map(c => c.id));
    const cards = new Map(view.cards.map(c => [c.id, c]));
    const top = -200;
    const bottom = innerHeight + 200;
    const near = (r: DOMRect) => r.width > 0 && r.bottom > top && r.top < bottom;
    const slides: { el: HTMLElement; dx: number; dy: number; over: boolean }[] = [];
    const drops: HTMLElement[] = [];
    const groups = new Map<string, { dx: number; dy: number }>();
    // A piece that stays put keeps whatever slide it is in: most updates move nothing.
    const pieces = [...el.querySelectorAll<HTMLElement>("[data-card],[data-group]")]
      .filter(piece => first.get(keyOf(piece))?.at !== laidOut(piece));
    pieces.forEach(piece => cancelMotion(piece, "layout"));
    const last = pieces.map(piece => piece.getBoundingClientRect());
    pieces.forEach((piece, i) => {
      const id = keyOf(piece);
      if (id === lifted) return;
      const to = last[i];
      const card = cards.get(id);
      const isNew = !!card && !known.has(id);
      const queued = isNew ? this.props.posted(id) : undefined;
      const spot = first.get(queued ? `queued:${queued}` : id);
      const from = spot?.rect;
      if (!from?.width) {
        if (isNew && near(to)) drops.push(piece);
        return;
      }
      // Zero width is a lane the phone is not showing.
      if (!to.width || !near(from) && !near(to)) return;
      let dx = from.left - to.left;
      let dy = from.top - to.top;
      if (piece.dataset.group) groups.set(id, { dx, dy });
      else {
        // A note rides its group, so it only makes up the difference.
        const ride = groups.get(piece.closest<HTMLElement>("[data-group]")?.dataset.group ?? "");
        if (ride) { dx -= ride.dx; dy -= ride.dy; }
      }
      if (Math.abs(dx) >= .5 || Math.abs(dy) >= .5) slides.push({ el: piece, dx, dy, over: !!queued || spot!.home !== homeOf(piece) || Math.abs(dy) > to.height * 1.5 });
    });
    slides.slice(0, MAX_SLIDES).forEach(({ el: piece, dx, dy, over }) => {
      const done = slide(piece, dx, dy);
      if (!over || !done) return;
      // Changing lanes or going far, it passes over the notes on its way.
      const passing = piece.dataset.passing = String(performance.now());
      void done.then(() => { if (piece.dataset.passing === passing) delete piece.dataset.passing; });
    });
    drops.slice(0, MAX_DROPS).forEach((note, i) => drop(note, i * 45));
    if (calm) return;
    const stuck = new Set(prev.view.stamps.map(s => s.id));
    view.stamps.filter(s => !stuck.has(s.id)).slice(0, MAX_DROPS).forEach(s => {
      const sticker = el.querySelector(`[data-stamp="${CSS.escape(s.id)}"]`);
      if (sticker) press(sticker, 1.8);
    });
  }

  /** The reveal: notes turn over down the board, in an order that says nothing about people. */
  private turnOver(root: HTMLElement) {
    const notes = [...root.querySelectorAll<HTMLElement>("[data-card]")]
      .map(el => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width && r.bottom > 0 && r.top < innerHeight)
      .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
    notes.forEach(({ el }, i) => {
      el.dataset.turning = "";
      const show = () => { delete el.dataset.turning; };
      void flip(el, { swap: show, delay: Math.min(i * 40, 500), ms: 300 }).then(show);
    });
  }

  render() {
    return null;
  }
}
