import { type CSSProperties, type ReactNode, useEffect, useId, useRef } from "react";
import { TOUCH_HIT } from "../lib/breakpoints";

/**
 * Whether a pointer event landed outside the dialog's own box. A click on the
 * backdrop is dispatched at the <dialog> element itself, so the target alone
 * cannot tell the backdrop from the dialog's padding — the coordinates can.
 */
function onBackdrop(el: HTMLDialogElement, e: { clientX: number; clientY: number }) {
  const r = el.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

/**
 * A native <dialog>: focus trapping, Escape-to-close and inertness of the rest
 * of the page all come from the platform. Backdrop-click-to-close is the one
 * dismissal <dialog> does not offer, so it is added here — people expect the
 * dim area to be dead space they can click out through.
 */
export function Modal({
  title,
  children,
  onClose,
  width = "26rem",
  opaque = false,
  anchor = "center",
  passThrough = false,
  focusClose = false,
}: {
  title: string;
  children: ReactNode;
  onClose?: () => void;
  width?: string;
  /** Solid cover — use when the dialog sits over secrets (passcode, roster)
   *  that a translucent scrim would leave shoulder-readable. */
  opaque?: boolean;
  /** "top" pins the top edge so a dialog whose height changes does not
   *  re-center under the pointer. "side" is a panel on the right edge, and a
   *  bottom sheet on a narrow screen. */
  anchor?: "center" | "top" | "side";
  /** A backdrop click that lands on a [data-row-open] control behind the
   *  dialog closes it and then activates that control: one click, not two. */
  passThrough?: boolean;
  /** Start on the ✕ instead of the first field. */
  focusClose?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  /* The press must have started on the backdrop too: a drag-select that begins
     in a field and ends past the edge is not a dismissal. */
  const pressedBackdrop = useRef(false);
  const titleId = useId();
  useEffect(() => {
    const active = document.activeElement as HTMLElement | null;
    // Whoever had focus before the dialog took it. Never a control inside the
    // dialog: React remounts this effect without tearing the dialog down, and
    // by then focus already sits on the close button — recording that would
    // hand focus to a node that is about to be removed.
    if (!opener.current && active && !ref.current?.contains(active)) {
      opener.current = active;
    }
    // Only if it is not already open: a real <dialog> throws InvalidStateError
    // on a second showModal(), and the throw would abandon the cleanup below.
    if (ref.current && !ref.current.open) {
      ref.current.showModal();
      // showModal() focuses the first focusable element, which is the ✕, and
      // it runs after React's autoFocus. Start on the marked safe action or
      // the first field instead.
      const usable = (el: HTMLElement) =>
        !(el as HTMLInputElement).disabled &&
        (el as HTMLInputElement).type !== "hidden" &&
        !el.classList.contains("sr-only") &&
        // jsdom has no layout and no checkVisibility; treat it as visible there.
        (el.checkVisibility?.() ?? true);
      const d = ref.current;
      const first = (sel: string) => [...d.querySelectorAll<HTMLElement>(sel)].find(usable);
      (first("[data-autofocus]") ?? first("input, textarea, select"))?.focus();
    }
    // Unmounting the dialog drops focus to <body> instead of restoring it,
    // so hand it back to whatever opened the modal.
    return () => {
      if (opener.current?.isConnected) opener.current.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      /* A nested dialog's cancel and close reach this one through React;
         only this dialog's own events are its dismissal. */
      onClose={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      /* Escape fires cancel and then, once the dialog actually closes, close.
         Reporting both handed the caller one dismissal twice — a duplicate
         write under commit-on-close — so cancel only performs the close, and
         the close event alone reports it.

         With no onClose there is no ✕ and nowhere for a dismissal to be
         reported, so closing would only strand the user behind a blank page.
         Such a modal is simply not dismissable. Cancelling the cancel is not
         enough on its own: Chromium ignores it on a second Escape, so
         closedby="none" turns the request off where it is supported. */
      closedby={onClose ? undefined : "none"}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (onClose) e.currentTarget.close();
      }}
      onMouseDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget && onBackdrop(e.currentTarget, e);
      }}
      onClick={(e) => {
        if (!onClose || !pressedBackdrop.current) return;
        if (e.target === e.currentTarget && onBackdrop(e.currentTarget, e)) {
          onClose();
          if (!passThrough) return;
          const { clientX: x, clientY: y } = e;
          // The page behind is inert until the dialog is gone, so look once it is.
          setTimeout(() => {
            const hit = document.elementFromPoint?.(x, y)?.closest<HTMLElement>("[data-row-open]");
            // Focus first, so the panel it opens hands focus back to this row.
            hit?.focus();
            hit?.click();
          });
        }
      }}
      aria-labelledby={titleId}
      data-modal={opaque ? "opaque" : ""}
      data-anchor={anchor}
      className={
        "relative rounded-panel border border-(color:--tt-line) bg-(color:--tt-raised) text-(color:--tt-ink) shadow-lift " +
        (anchor === "side" ? "p-0 " : "p-6 ") +
        (anchor === "top"
          ? "mx-auto mb-auto mt-[12dvh] max-h-[calc(100dvh-12dvh-1rem)] overflow-y-auto "
          : anchor === "side"
            ? /* Below md, a bottom sheet: edge to edge, square at the bottom. */
              "mx-0 mb-0 mt-auto max-h-[90dvh] w-full max-w-full overflow-y-auto max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:w-full md:mr-0 md:ml-auto md:my-0 md:h-dvh md:max-h-dvh md:w-(--modal-w) "
            : "m-auto ") +
        (opaque
          ? "backdrop:bg-(color:--tt-ground) backdrop:backdrop-blur-none"
          : "backdrop:bg-(color:--tt-scrim)")
      }
      style={{
        ...(anchor === "side" ? { "--modal-w": `min(92vw, ${width})` } : { width: `min(92vw, ${width})` }),
        animation: "modal-drop 280ms var(--ease-settle)",
      } as CSSProperties}
    >
      {anchor === "side" ? (
        <>
          {/* A side panel scrolls, so its title and ✕ sit on a solid bar the
              content passes under, rather than scrolling away. */}
          <div data-dialog-head="" className="sticky top-0 z-10 flex items-center gap-2 bg-(color:--tt-raised) px-6 pb-2 pt-4">
            <h2 id={titleId} className="min-w-0 flex-1 text-[19px] font-bold tracking-tight">
              {title}
            </h2>
            {onClose && (
              <button
                onClick={onClose}
                aria-label="Close"
                data-autofocus={focusClose || undefined}
                className={`${TOUCH_HIT} tt-btn tt-btn-ghost tt-btn-icon shrink-0`}
              >
                <CloseIcon />
              </button>
            )}
          </div>
          <div className="px-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">{children}</div>
        </>
      ) : (
        <>
      <h2 id={titleId} className={`wrap-anywhere mb-1 text-[19px] font-bold tracking-tight ${onClose ? "pr-10" : ""}`}>
        {title}
      </h2>
      {onClose && (
        <button
          onClick={onClose}
          aria-label="Close"
          data-autofocus={focusClose || undefined}
          className={`${TOUCH_HIT} tt-btn tt-btn-ghost tt-btn-icon absolute right-2 top-2`}
        >
          <CloseIcon />
        </button>
      )}
      {children}
        </>
      )}
    </dialog>
  );
}

/** The one drawn close mark: 16px, in the text color. */
export function CloseIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
      <path d="m4 4 8 8M12 4l-8 8" />
    </svg>
  );
}

/* Bridge constants: every call site that imports these draws the Tabletop
   control (tabletop.css, inside the data-world scope). touch-hit keeps the
   44px tap floor on phones. */
export const buttonPrimary = "tt-btn tt-btn-piece tt-btn-flat touch-hit";
export const buttonQuiet = "tt-btn tt-btn-quiet touch-hit";
export const buttonDanger = "tt-btn tt-btn-danger tt-btn-flat touch-hit";
export const buttonGo = "tt-btn tt-btn-go tt-btn-flat touch-hit";
/* The one primary of a view: the only button that wears the piece edge. */
export const buttonLead = "tt-btn tt-btn-piece touch-hit";
export const inputClass = "tt-input tt-input-lg";
/* The label spec itself, with no spacing opinion — for labels that sit inside
   a flex column where the stack, not the margin, owns the rhythm. */
export const labelText = "font-sans text-[13px] font-semibold text-(color:--tt-ink)";
export const labelClass = "mb-2 mt-4 block " + labelText;

/** What failed, where it failed, and how to try it again. */
export type Fail = { msg: string; retry?: () => Promise<unknown> };

/**
 * An error row that sits with the control that failed. One string in the middle
 * of the page meant a failed "Deal" in the right-hand aside printed its reason
 * in the left column, often below the fold.
 */
export function ErrorRow({
  fail,
  onDismiss,
  onRetry,
  retryLocked,
  retryDescribedBy,
}: {
  fail: Fail;
  onDismiss: () => void;
  onRetry?: () => void;
  retryLocked?: boolean;
  retryDescribedBy?: string;
}) {
  return (
    <div
      role="alert"
      className="flex items-center gap-2 rounded-chip px-3 py-2 text-[13px] font-bold text-(color:--tt-stop)"
      style={{ background: "var(--tt-stop-wash)" }}
    >
      <span className="min-w-0 flex-1">{fail.msg}</span>
      {fail.retry && onRetry && (
        <button onClick={retryLocked ? undefined : onRetry} aria-disabled={retryLocked || undefined} aria-describedby={retryDescribedBy} className="tt-link touch-hit -my-2 inline-flex shrink-0 items-center">
          Try again
        </button>
      )}
      <button
        onClick={onDismiss}
        aria-label="Dismiss error"
        className="tt-btn tt-btn-ghost tt-btn-icon touch-hit -my-2 -mr-2 shrink-0"
      >
        <CloseIcon />
      </button>
    </div>
  );
}
