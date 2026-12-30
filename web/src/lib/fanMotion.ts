import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { SPRING_FRAME_MS, eulerStep, springSamples, type SpringTuning } from "./motion/spring";
import { FRAME_MS, slideIn } from "./motion/baton";
import { GRAVITY, SNAPPY_G_SCALE } from "./motion/world";
import { flinchFor, motionReduced, stretchAlong } from "./motion/impact";

/** Snappy: the estimate falls and slaps flat under the shared gravity times SNAPPY_G_SCALE. */
const STAMP_G = GRAVITY * SNAPPY_G_SCALE;

// The sampler moved to lib/motion/spring; re-exported for existing callers.
export { springDurationMs, springEasing, springSamples, type SpringTuning } from "./motion/spring";

const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
const CAPTION_MS = 320;
const FLIP_ID = "fan-reflow";
const GHOST_PREFIX = "ghost:";
/** An estimate card falls this far onto its slot under constant gravity. */
export const ESTIMATE_DROP_PX = 34;
const ESTIMATE_TILT_DEG = -7;

export type LayoutBox = { left: number; top: number; width: number; height: number };

const DEAL_SPRING: SpringTuning = { stiffness: 230, damping: 19 };
const REFLOW_SPRING: SpringTuning = { stiffness: 320, damping: 32 };
const MARKER_SPRING: SpringTuning = { stiffness: 250, damping: 21 };
const STAMP_SPRING: SpringTuning = { stiffness: 520, damping: 20 };
/** Paper skidding on the felt: its spin slows under this constant friction, deg/s². */
const SKID_DEG_PER_S2 = 200;
/** Turns `element` from `from`deg to `to`deg as a skid: no overshoot, spin slowing to rest. */
function animateSkid(element: Element, from: number, to: number, delayMs = 0): Animation {
  const offsets = slideIn(Math.abs(to - from), SKID_DEG_PER_S2);
  const sign = Math.sign(from - to);
  return element.animate(offsets.map((o) => ({ rotate: `${(to + sign * o).toFixed(3)}deg` })), {
    duration: (offsets.length - 1) * FRAME_MS,
    delay: delayMs,
    easing: "linear",
  });
}

function animateSpring(
  element: Element,
  tuning: SpringTuning,
  keyframeAt: (progress: number, frameIndex: number) => Keyframe,
  delayMs = 0,
): Animation {
  const samples = springSamples(tuning);
  return element.animate(samples.map(keyframeAt), {
    duration: (samples.length - 1) * SPRING_FRAME_MS,
    delay: delayMs,
    easing: "linear",
  });
}

function canAnimate(element: Element): boolean {
  return typeof element.animate === "function";
}

function layoutBoxOf(element: HTMLElement, scope: HTMLElement): LayoutBox {
  let left = 0;
  let top = 0;
  let node: HTMLElement | null = element;
  while (node && node !== scope) {
    left += node.offsetLeft;
    top += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return { left, top, width: element.offsetWidth, height: element.offsetHeight };
}

function translationInFlight(element: HTMLElement): { x: number; y: number } {
  const isReflowing = element.getAnimations().some((animation) => animation.id === FLIP_ID);
  if (!isReflowing) return { x: 0, y: 0 };
  const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
  return { x: matrix.m41, y: matrix.m42 };
}

function isInStackedRow(element: HTMLElement): boolean {
  const row = element.parentElement;
  return Boolean(row && getComputedStyle(row).gridTemplateColumns.trim().split(/\s+/).length <= 1);
}

function playEntrance(element: HTMLElement, box: LayoutBox, origin: LayoutBox | null) {
  const entrance = element.dataset.fanEnter;
  if (entrance === "deal" && origin && isInStackedRow(element)) {
    animateSpring(element, DEAL_SPRING, (progress, frameIndex) => ({
      transform: `translateX(${-22 * (1 - progress)}px)`,
      opacity: Math.min(1, frameIndex / 4),
    }));
  } else if (entrance === "deal" && origin) {
    const offsetX = origin.left + origin.width / 2 - (box.left + box.width / 2);
    const offsetY = origin.top + origin.height - (box.top + box.height / 2);
    const tilt = Math.abs(offsetX) < 8 ? -3 : Math.sign(offsetX) * -Math.min(9, 3 + Math.abs(offsetX) / 60);
    animateSpring(element, DEAL_SPRING, (progress, frameIndex) => {
      const remaining = 1 - progress;
      return {
        transform: `translate(${offsetX * remaining}px, ${offsetY * remaining}px) scale(${0.3 + 0.7 * progress})`,
        opacity: Math.min(1, frameIndex / 3),
      };
    });
    animateSkid(element, tilt, 0);
  } else if (entrance === "rise") {
    // No fade: a rising panel can carry the view's lead, and its edge snaps on (#1315).
    animateSpring(element, REFLOW_SPRING, (progress) => ({ transform: `translateY(${-14 * (1 - progress)}px)` }));
  }
}

function playInkSetting(element: HTMLElement) {
  animateSpring(element, DEAL_SPRING, (progress) => ({ scale: String(1.045 - 0.045 * progress) }));
}

// A box with no width was measured while hidden: it has no place to move from.
export function previousBox(
  element: HTMLElement,
  before: Map<string, LayoutBox>,
  presentKeys: Set<string>,
  claimedKeys: Set<string>,
): LayoutBox | undefined {
  const ownBox = before.get(element.dataset.fanItem ?? "");
  return ownBox?.width ? ownBox : inheritedBox(element, before, presentKeys, claimedKeys);
}

export function inheritedBox(
  element: HTMLElement,
  before: Map<string, LayoutBox>,
  presentKeys: Set<string>,
  claimedKeys: Set<string>,
): LayoutBox | undefined {
  const heirOf = element.dataset.fanHeir;
  if (heirOf && (before.get(heirOf)?.width ?? 0) > 0 && !presentKeys.has(heirOf) && !claimedKeys.has(heirOf)) {
    claimedKeys.add(heirOf);
    return before.get(heirOf);
  }
  if (element.dataset.fanGhost === undefined) return undefined;
  for (const [key, box] of before) {
    if (key.startsWith(GHOST_PREFIX) && box.width > 0 && !presentKeys.has(key) && !claimedKeys.has(key)) return box;
  }
  return undefined;
}

function reflow(scope: HTMLElement, before: Map<string, LayoutBox>, shouldAnimate: boolean): Map<string, LayoutBox> {
  const after = new Map<string, LayoutBox>();
  const shifts = new Map<HTMLElement, { x: number; y: number }>();
  const originElement = scope.querySelector<HTMLElement>("[data-fan-origin]");
  const origin = originElement ? layoutBoxOf(originElement, scope) : null;
  const elements = [...scope.querySelectorAll<HTMLElement>("[data-fan-item]")];
  const presentKeys = new Set(elements.map((element) => element.dataset.fanItem ?? ""));
  const claimedKeys = new Set<string>();
  for (const element of elements) {
    const key = element.dataset.fanItem ?? "";
    const box = layoutBoxOf(element, scope);
    after.set(key, box);
    if (!shouldAnimate || !canAnimate(element)) continue;
    const previous = previousBox(element, before, presentKeys, claimedKeys);
    if (!previous) {
      if (!element.closest("[data-fan-quiet]")) playEntrance(element, box, origin);
      continue;
    }
    const isSetFromGhost = !before.get(key)?.width && element.dataset.fanGhost === undefined;
    if (isSetFromGhost) playInkSetting(element);
    const carrier = element.parentElement?.closest<HTMLElement>("[data-fan-item]");
    const carried = (carrier && shifts.get(carrier)) || { x: 0, y: 0 };
    const drift = translationInFlight(element);
    const layoutShift = { x: previous.left - box.left, y: previous.top - box.top };
    shifts.set(element, layoutShift);
    const shiftX = layoutShift.x - carried.x + drift.x;
    const shiftY = layoutShift.y - carried.y + drift.y;
    const isMarker = element.dataset.fanItem === "table-marker";
    const tuning = isMarker ? MARKER_SPRING : REFLOW_SPRING;
    // The marker stretches as it travels: one element, so there is never a frame with two rings or none.
    const widthRatio = isMarker && box.width > 0 ? previous.width / box.width : 1;
    const heightRatio = isMarker && box.height > 0 ? previous.height / box.height : 1;
    const isResized = Math.abs(widthRatio - 1) > 0.01 || Math.abs(heightRatio - 1) > 0.01;
    if (Math.abs(shiftX) > 1 || Math.abs(shiftY) > 1 || isResized) {
      element.getAnimations().forEach((animation) => {
        if (animation.id === FLIP_ID) animation.cancel();
      });
      const animation = animateSpring(element, tuning, (progress) => {
        const remaining = 1 - progress;
        const travel = `translate(${shiftX * remaining}px, ${shiftY * remaining}px)`;
        return {
          transform: isMarker
            ? `${travel} scale(${widthRatio + (1 - widthRatio) * progress}, ${heightRatio + (1 - heightRatio) * progress})`
            : travel,
        };
      });
      animation.id = FLIP_ID;
    }
  }
  return after;
}

export function useFanReflow(scopeRef: RefObject<HTMLElement | null>, isMotionHeld: () => boolean): () => void {
  const boxes = useRef(new Map<string, LayoutBox>());
  const hasSettled = useRef(false);
  const measuredWidth = useRef(0);
  const holdCheck = useRef(isMotionHeld);
  const hasRunThisCommit = useRef(false);
  const run = useCallback(() => {
    const scope = scopeRef.current;
    if (!scope || hasRunThisCommit.current) return;
    hasRunThisCommit.current = true;
    queueMicrotask(() => {
      hasRunThisCommit.current = false;
    });
    const shouldAnimate = hasSettled.current && !holdCheck.current() && !motionReduced();
    boxes.current = reflow(scope, boxes.current, shouldAnimate);
    measuredWidth.current = scope.offsetWidth;
    hasSettled.current = true;
  }, [scopeRef]);
  useLayoutEffect(() => {
    holdCheck.current = isMotionHeld;
    run();
  });
  useEffect(() => {
    const scope = scopeRef.current;
    if (!scope || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (scope.offsetWidth === measuredWidth.current) return;
      measuredWidth.current = scope.offsetWidth;
      boxes.current = reflow(scope, boxes.current, false);
    });
    observer.observe(scope);
    return () => observer.disconnect();
  }, [scopeRef]);
  return run;
}

function millisecondsNow(): number {
  return performance.now();
}

export function useMotionHold(shouldHold: boolean, holdMs: number): () => boolean {
  const heldUntil = useRef(0);
  useEffect(() => {
    if (shouldHold) heldUntil.current = millisecondsNow() + holdMs;
  }, [shouldHold, holdMs]);
  return useCallback(() => millisecondsNow() < heldUntil.current, []);
}

/**
 * The keyframes of an estimate card falling onto its slot. In the air nothing turns it, so it falls at its tilt,
 * accelerating under constant gravity. Its low corner lands first (the transform origin, so the corner stays on
 * the slot); the impact's angular momentum about that corner, m*v*(W/2)*cos(tilt) over I = m*W²/3, sets the card
 * turning, and gravity's torque about the corner, alpha = 3*g*cos(angle)/(2W), slaps it flat. `slapSpeed` is the
 * middle of its bottom edge at that slap, px/s: the squash's impact.
 */
export function estimateFallFrames(width = 0): { frames: Keyframe[]; slapSpeed: number } {
  const fallSeconds = Math.sqrt((2 * ESTIMATE_DROP_PX) / STAMP_G);
  const steps = Math.ceil((fallSeconds * 1000) / SPRING_FRAME_MS);
  const origin = ESTIMATE_TILT_DEG < 0 ? "0% 100%" : "100% 100%";
  const frames: Keyframe[] = Array.from({ length: steps + 1 }, (_, frameIndex) => {
    const seconds = Math.min((frameIndex * SPRING_FRAME_MS) / 1000, fallSeconds);
    const drop = -ESTIMATE_DROP_PX + 0.5 * STAMP_G * seconds * seconds;
    return {
      // Stretched along its fall (straight down), volume kept.
      transform: `translateY(${Number(drop.toFixed(2))}px)${stretchAlong({ x: 0, y: STAMP_G * seconds })} rotate(${ESTIMATE_TILT_DEG}deg)`,
      transformOrigin: origin,
      opacity: Math.min(1, frameIndex / 2),
    };
  });
  if (!(width > 0)) {
    frames.push({ transform: "translateY(0px) rotate(0deg)", transformOrigin: origin, opacity: 1 });
    return { frames, slapSpeed: STAMP_G * fallSeconds };
  }
  let angle = Math.abs(ESTIMATE_TILT_DEG) * (Math.PI / 180);
  let omega = (3 * STAMP_G * fallSeconds * Math.cos(angle)) / (2 * width);
  const dt = SPRING_FRAME_MS / 1000 / 10;
  for (let i = 1; angle > 0; i++) {
    // Angle falls at omega, so step the turn toward flat on -omega under -alpha.
    let turn: number;
    [angle, turn] = eulerStep(angle, -omega, -(3 * STAMP_G * Math.cos(angle)) / (2 * width), dt);
    omega = -turn;
    if (i % 10 === 0 || angle <= 0) {
      const deg = Math.sign(ESTIMATE_TILT_DEG) * Math.max(0, angle) * (180 / Math.PI);
      frames.push({ transform: `translateY(0px) rotate(${Number(deg.toFixed(2))}deg)`, transformOrigin: origin, opacity: 1 });
    }
  }
  return { frames, slapSpeed: (omega * width) / 2 };
}

/** An estimate lands: it falls onto its slot, slaps flat, squashes on its bottom edge as hard as it hit and rebounds, and its words wipe in from the left. */
export function playEstimateStamp(card: HTMLElement | null) {
  if (!card || !canAnimate(card) || motionReduced()) return;
  const { frames: fall, slapSpeed } = estimateFallFrames(card.offsetWidth);
  // Snappy: it gives as hard as it slapped, SNAPPY_FLINCH times the emote throws' squash.
  const amount = flinchFor(slapSpeed);
  const rebound: Keyframe[] = springSamples(STAMP_SPRING).map((progress) => ({
    transform: `scale(${1 + amount * 0.6 * (1 - progress)}, ${1 - amount * (1 - progress)})`,
    transformOrigin: "50% 100%",
  }));
  card.animate([...fall, ...rebound], {
    duration: (fall.length + rebound.length - 1) * SPRING_FRAME_MS,
    easing: "linear",
    fill: "backwards",
  });
  const words = card.nextElementSibling;
  if (words && canAnimate(words)) {
    words.animate(
      [
        { clipPath: "inset(0 100% 0 0)", transform: "translateX(-8px)" },
        { clipPath: "inset(0 0 0 0)", transform: "none" },
      ],
      { duration: CAPTION_MS, delay: (fall.length - 1) * SPRING_FRAME_MS, easing: EASE_OUT, fill: "backwards" },
    );
  }
}

/** The split is made: the slips' ordinals stamp in. Slips sit square throughout; nothing turns them. */
export function playSquaring(cards: HTMLElement[], isAdopted: boolean) {
  if (motionReduced()) return;
  cards.forEach((card, index) => {
    if (!canAnimate(card)) return;
    const ordinal = card.querySelector("[data-ord]");
    if (isAdopted && ordinal && canAnimate(ordinal)) {
      animateSpring(ordinal, STAMP_SPRING, (progress) => ({ transform: `scale(${0.4 + 0.6 * progress})` }), 120 + index * 70);
    }
  });
}

export function playArrival(element: Element | null) {
  if (!element || !canAnimate(element) || motionReduced()) return;
  animateSpring(element, DEAL_SPRING, (progress, frameIndex) => ({
    scale: String(0.82 + 0.18 * progress),
    opacity: Math.min(1, frameIndex / 3),
  }));
}


export function coveredHeight(content: { bottom: number }, cover: { top: number }): number {
  return Math.max(0, content.bottom - cover.top);
}

export const TRAY_CLEARANCE_PX = 12;
export const TRAY_SETTLE_MS = 320;

type VerticalSpan = { top: number; bottom: number };

export function permittedScroll(wanted: number, keptInView: VerticalSpan[], area: VerticalSpan): number {
  let distance = wanted;
  for (const kept of keptInView) {
    if (distance > 0) distance = Math.min(distance, Math.max(0, kept.top - area.top - TRAY_CLEARANCE_PX));
    else if (distance < 0 && kept.top >= area.top && kept.bottom <= area.bottom) {
      distance = Math.max(distance, -Math.max(0, area.bottom - kept.bottom - TRAY_CLEARANCE_PX));
    }
  }
  return distance;
}

export function trayFreeArea(): VerticalSpan {
  // Only the demo page sticks anything above the room. The app has no such element, so its area starts at 0.
  const cover = document.querySelector("[data-covers-top]");
  const top = cover && getComputedStyle(cover).position === "sticky" ? cover.getBoundingClientRect().height : 0;
  const tray = document.querySelector("[data-poker-hand]");
  if (!tray) return { top, bottom: window.innerHeight };
  const trayBox = tray.getBoundingClientRect();
  if (trayBox.top >= 0 && trayBox.top <= window.innerHeight) return { top, bottom: trayBox.top };
  const position = getComputedStyle(tray).position;
  const isHeldToViewport = position === "fixed" || position === "sticky";
  return { top, bottom: window.innerHeight - (isHeldToViewport ? trayBox.height : 0) };
}

export function roundScroll(area: VerticalSpan, target: VerticalSpan, roundTop: VerticalSpan | null): number {
  let wanted = roundTop && roundTop.top < area.top ? roundTop.top - area.top - TRAY_CLEARANCE_PX : 0;
  if (target.bottom - wanted > area.bottom) wanted = target.bottom - area.bottom + TRAY_CLEARANCE_PX;
  if (target.top - wanted < area.top) wanted = target.top - area.top - TRAY_CLEARANCE_PX;
  return wanted;
}

export function primaryRoundControl(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-round-verdict] button");
}

function isPageHeldStill(): boolean {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) return false;
  const isTextField =
    focused.tagName === "INPUT" || focused.tagName === "TEXTAREA" || focused.tagName === "SELECT" || focused.isContentEditable;
  return isTextField || Boolean(focused.closest("dialog[open], [role='dialog']"));
}

export function scrollRoundBy(
  wanted: number,
  alsoKeptInView: (Element | null | undefined)[] = [],
  isFocusKeptInView = true,
  smooth = false,
  isPrimaryKeptInView = true,
): void {
  if (wanted === 0 || isPageHeldStill()) return;
  const focused = isFocusKeptInView ? document.activeElement : null;
  const kept = [isPrimaryKeptInView ? primaryRoundControl() : null, focused && focused !== document.body ? focused : null, ...alsoKeptInView]
    .filter((element): element is Element => Boolean(element))
    .map((element) => element.getBoundingClientRect());
  const distance = permittedScroll(wanted, kept, trayFreeArea());
  if (Math.abs(distance) >= 1) window.scrollBy(smooth && !motionReduced() ? { top: distance, behavior: "smooth" } : { top: distance });
}

export function bringRoundIntoView(roundTop: Element | null, region: Element | null = null): void {
  const anchor = primaryRoundControl() ?? region;
  if (!anchor) return;
  const area = trayFreeArea();
  const regionBox = region?.getBoundingClientRect();
  const doesRegionFit = Boolean(regionBox && regionBox.bottom - regionBox.top <= area.bottom - area.top);
  const target = doesRegionFit && regionBox ? regionBox : anchor.getBoundingClientRect();
  scrollRoundBy(roundScroll(area, target, roundTop?.getBoundingClientRect() ?? null), [], false);
}

export function scrollClearOfTray(content: Element | null): void {
  if (!content) return;
  const shown = content.getBoundingClientRect();
  const area = trayFreeArea();
  const hidden = Math.max(0, shown.bottom - area.bottom);
  const doesFit = shown.bottom - shown.top <= area.bottom - area.top;
  const roomAbove = Math.max(0, shown.top - area.top - TRAY_CLEARANCE_PX);
  if (hidden > 0) scrollRoundBy(doesFit ? Math.min(hidden + TRAY_CLEARANCE_PX, roomAbove) : hidden + TRAY_CLEARANCE_PX);
  else if (shown.top < area.top) scrollRoundBy(shown.top - area.top - TRAY_CLEARANCE_PX);
}

export function useClearOfTray(isShown: boolean, content: RefObject<Element | null>): void {
  useEffect(() => {
    if (!isShown) return;
    const timer = window.setTimeout(() => scrollClearOfTray(content.current), TRAY_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [isShown, content]);
}
