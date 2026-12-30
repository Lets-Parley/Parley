import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";

// An engine without the popover API would hide a [popover] for good; there the
// list is an ordinary positioned box that Escape, an outside press, or the
// trigger closes.
const canPopover = () => typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";

/**
 * A button that opens a short list of actions, on the platform's own popover:
 * top layer, light dismiss and Escape come free. A disclosure, not an ARIA
 * menu: the items are ordinary links and buttons in the tab order. With `menu`
 * it is the ARIA menu-button pattern instead, for lists of commands only: the
 * items become menuitems and arrows, Home and End move between them. Escape
 * always hands focus back to the trigger. Items close
 * the popover after they run so a modal they open is never stacked under it,
 * and tabbing out closes it. The list is only mounted while open, so closed
 * it is out of the tab order and the tree.
 */
export function ActionMenu({
  label,
  trigger,
  triggerClassName,
  triggerRef,
  triggerDescriptionId,
  triggerTip,
  children,
  menu = false,
  heading,
  footer,
  anchorRef,
  beside = false,
}: {
  /** Accessible name of the trigger and of the list. */
  label: string;
  trigger: ReactNode;
  triggerClassName: string;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  triggerDescriptionId?: string;
  /** Tooltip for an icon-only trigger (`data-tip`, drawn by the Tabletop CSS). */
  triggerTip?: string;
  children: (close: () => void) => ReactNode;
  /** A list of commands (no links, no fields): use the ARIA menu pattern. */
  menu?: boolean;
  /** A line above the items (what the list is for). */
  heading?: ReactNode;
  /** A line below the items (a note, a hint). Text only: Tab dismisses the list, so a link here is unreachable by keyboard. */
  footer?: ReactNode;
  /** Place the list against this element (a card) instead of the trigger. */
  anchorRef?: RefObject<HTMLElement | null>;
  /** Open to the right of the trigger, for one in a column. */
  beside?: boolean;
}) {
  const id = useId();
  const triggerId = `${id}-trigger`;
  const pop = useRef<HTMLDivElement>(null);
  const localTrigger = useRef<HTMLButtonElement>(null);
  const button = triggerRef ?? localTrigger;
  const [isOpen, setIsOpen] = useState(false);
  const focusLast = useRef(false);
  const dismiss = () => {
    if (canPopover() && pop.current?.matches(":popover-open")) pop.current.hidePopover();
    setIsOpen(false);
  };
  const close = () => {
    dismiss();
    button.current?.focus();
  };

  useLayoutEffect(() => {
    const el = pop.current;
    if (!isOpen || !el || !button.current) return;
    if (canPopover() && !el.matches(":popover-open")) el.showPopover();
    // Positioned by hand until CSS anchor positioning ships in every engine.
    const r = (anchorRef?.current ?? button.current).getBoundingClientRect();
    const w = el.offsetWidth;
    const below = Math.max(0, window.innerHeight - r.bottom - 14);
    const above = Math.max(0, r.top - 14);
    const placeAbove = el.offsetHeight > below && above > below;
    const available = placeAbove ? above : below;
    const height = Math.min(el.offsetHeight, available);
    el.style.maxHeight = `${available}px`;
    el.style.overflowY = "auto";
    el.style.top = `${Math.max(8, placeAbove ? r.top - height - 6 : r.bottom + 6)}px`;
    // Right-aligned to the trigger, unless that runs off the left edge (a
    // trigger near the left of a phone): then left-aligned.
    const x = r.right - w < 8 ? r.left : r.right - w;
    el.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
    if (beside) {
      el.style.maxHeight = `${window.innerHeight - 16}px`;
      el.style.top = `${Math.max(8, Math.min(r.top, window.innerHeight - el.offsetHeight - 8))}px`;
      el.style.left = `${r.right + 8}px`;
    }
    const items = enabledItems(el);
    (focusLast.current ? items[items.length - 1] : items[0])?.focus({ preventScroll: true });
    focusLast.current = false;
  }, [isOpen, beside]);

  // Every render, so items the caller renders later get the role too. Roving
  // focus: no item is in the tab order, so Tab leaves the menu (and closes it).
  useLayoutEffect(() => {
    if (!menu || !pop.current) return;
    pop.current.querySelectorAll("a[href], button").forEach((item) => {
      if (item.closest(SLOT)) return;
      // A checkbox or radio item keeps its role.
      if (!["menuitemcheckbox", "menuitemradio"].includes(item.getAttribute("role") ?? "")) item.setAttribute("role", "menuitem");
      item.setAttribute("tabindex", "-1");
    });
  });

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (menu && e.key === "Tab") {
      dismiss();
      return;
    }
    // Both modes rove with the arrows; an unhandled arrow would scroll the
    // page, and the scroll listener below would close the list.
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const items = enabledItems(e.currentTarget);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const n = e.key === "Home" || (i < 0 && e.key === "ArrowDown") ? 0 : e.key === "End" || i < 0 ? items.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[n]?.focus();
  };

  useLayoutEffect(() => {
    if (!isOpen || !button.current) return;
    const at = button.current.getBoundingClientRect();
    const width = window.innerWidth;
    const onMove = (event: Event) => {
      if (event.type === "scroll" && event.target instanceof Node && pop.current?.contains(event.target)) return;
      // Only a move of the trigger strands the list: a scroll that leaves it
      // put, or a height-only resize (a phone's URL bar), keeps it open.
      if (event.type === "resize" && window.innerWidth === width) return;
      const now = button.current?.getBoundingClientRect();
      if (event.type === "scroll" && now && now.top === at.top && now.left === at.left) return;
      if (pop.current?.contains(document.activeElement)) close();
      else dismiss();
    };
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [isOpen]);

  // Without the popover API nothing else dismisses the list.
  useLayoutEffect(() => {
    if (!isOpen || canPopover()) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onPress = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !button.current?.contains(t)) dismiss();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, [isOpen]);

  return (
    <>
      <button
        ref={button}
        id={triggerId}
        type="button"
        aria-label={label}
        aria-describedby={triggerDescriptionId}
        data-tip={triggerTip}
        aria-haspopup={menu ? "menu" : undefined}
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        onClick={() => (isOpen ? close() : setIsOpen(true))}
        onKeyDown={(e) => {
          // Menu button: the arrows open it on the first or the last item.
          if (!menu || isOpen || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
          e.preventDefault();
          focusLast.current = e.key === "ArrowUp";
          setIsOpen(true);
        }}
        className={triggerClassName}
      >
        {trigger}
      </button>
      {isOpen && (
        <div
          ref={pop}
          id={id}
          popover={canPopover() ? "auto" : undefined}
          role={menu ? "menu" : "group"}
          aria-label={label}
          data-menu=""
          onKeyDown={onKeyDown}
          onToggle={(e) => {
            if ((e as unknown as ToggleEvent).newState === "closed") setIsOpen(false);
          }}
          onBlur={(e) => {
            const next = e.relatedTarget as HTMLElement | null;
            // The trigger toggles the list itself; closing here too would reopen it.
            if (next && !e.currentTarget.contains(next) && next.id !== triggerId) dismiss();
          }}
          className="tt-menu fixed z-[60] m-0 w-max min-w-56 max-w-[calc(100vw-16px)]"
        >
          {heading && <div className="tt-menu-head">{heading}</div>}
          {children(close)}
          {footer && <div className="tt-menu-foot">{footer}</div>}
        </div>
      )}
    </>
  );
}

// The heading and footer slots are notes, not items: a link there keeps its
// own role and tab stop and stays out of arrow-key roving.
const SLOT = ".tt-menu-head, .tt-menu-foot";

function enabledItems(root: HTMLElement) {
  // Items a breakpoint hides (display: none) cannot take focus; skip them.
  return [...root.querySelectorAll<HTMLElement>("a[href], button:not(:disabled)")].filter((el) => !el.closest(SLOT) && getComputedStyle(el).display !== "none");
}

export const menuItem = "tt-menu-item";

export function MenuDivider() {
  return <hr role="separator" className="my-1 border-(color:--tt-line)" />;
}
