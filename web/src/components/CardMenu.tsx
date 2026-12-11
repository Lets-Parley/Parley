import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { trayFreeArea } from "../lib/fanMotion";

export type MenuCloseCause = "escape" | "outside-press";

const MENU_STEPS: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/**
 * A menu anchored to a card rather than to its trigger: the caller owns the
 * open state and the trigger, so one card can switch between menus. It sits
 * inside the card (card-relative, clear of the hand tray), takes focus itself,
 * roves its buttons and checkboxes with the arrows, and closes on Escape, on a
 * press outside the card, or when the card leaves the free area. Restoring
 * focus is the caller's: `onClose` says why it closed.
 */
export function CardMenu({
  heading,
  onClose,
  children,
  footer,
}: {
  heading: string;
  onClose: (cause: MenuCloseCause) => void;
  children: ReactNode;
  footer?: string;
}) {
  const headingId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const position = () => {
      const card = element.parentElement?.getBoundingClientRect();
      if (!card) return;
      const area = trayFreeArea();
      if (card.bottom < area.top || card.top > area.bottom) {
        close.current("escape");
        return;
      }
      const below = Math.max(0, area.bottom - card.bottom - 14);
      const above = Math.max(0, card.top - area.top - 14);
      const naturalHeight = Math.max(element.offsetHeight, element.scrollHeight + 2);
      const placeAbove = naturalHeight > below && above > below;
      const available = placeAbove ? above : below;
      const height = Math.min(naturalHeight, available);
      const left = Math.max(8, Math.min(card.left + 6, window.innerWidth - element.offsetWidth - 8));
      element.style.maxHeight = `${available}px`;
      element.style.overflowY = "auto";
      element.style.top = `${Math.max(area.top + 8, placeAbove ? card.top - height - 6 : card.bottom + 6) - card.top}px`;
      element.style.left = `${left - card.left}px`;
    };
    const onMove = (event: Event) => {
      if (event.type === "scroll" && event.target instanceof Node && element.contains(event.target)) return;
      position();
    };
    position();
    element.focus({ preventScroll: true });
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(position) : null;
    resize?.observe(element);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      resize?.disconnect();
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, []);

  useEffect(() => {
    function closeOnOutsidePress(event: PointerEvent) {
      const card = menu.current?.parentElement;
      if (card && event.target instanceof Node && !card.contains(event.target)) close.current("outside-press");
    }
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, []);

  return (
    <div
      ref={menu}
      role="group"
      aria-labelledby={headingId}
      tabIndex={-1}
      data-slip-menu=""
      className="tt-menu"
      onKeyDown={(event) => {
        const step = MENU_STEPS[event.key];
        if (step !== undefined) {
          const options = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])")];
          if (options.length === 0) return;
          event.preventDefault();
          const focusedIndex = options.indexOf(document.activeElement as HTMLElement);
          const nextIndex = focusedIndex < 0 ? (step > 0 ? 0 : options.length - 1) : (focusedIndex + step + options.length) % options.length;
          options[nextIndex].focus({ preventScroll: true });
          return;
        }
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose("escape");
      }}
    >
      <p id={headingId} className="tt-menu-head">
        {heading}
      </p>
      {children}
      {footer && <p className="tt-menu-foot">{footer}</p>}
    </div>
  );
}
