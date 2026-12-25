import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Avatar } from "./Avatar";
import { ConfirmDialog } from "./ConfirmDialog";
import { TtIcon } from "./TtIcon";

export type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * The profile's save point for name and face only, shown only when it has
 * something to say: not saved yet (Discard, Save), Saving, Profile saved, or
 * the error. Preferences save instantly and never reach it. An error has
 * one retry point, here: Save becomes Try again. Not role=alert; the page's
 * polite live region says the same words once. While it holds edits, leaving
 * the page asks first.
 */
export function SaveBar({
  state,
  dirty,
  error,
  name,
  face,
  onDiscard,
  onSave,
}: {
  state: SaveState;
  dirty: boolean;
  /** The error copy, shown when `state` is "error". */
  error?: string;
  name: string;
  face: string;
  onDiscard: () => void;
  onSave: () => void;
}) {
  if (!dirty && state === "idle") return null;
  const saving = state === "saving";
  let msg = (
    <>
      <span data-dot="" />
      <span data-tx="">{saving ? "Saving…" : "Name and face not saved yet"}</span>
    </>
  );
  let tone: string | undefined;
  if (state === "error") {
    tone = "bad";
    msg = (
      <>
        <TtIcon name="alert" size={16} />
        <span data-tx="">{error}</span>
      </>
    );
  } else if (state === "saved" && !dirty) {
    tone = "ok";
    msg = (
      <>
        <TtIcon name="check" size={16} />
        <span data-tx="">Profile saved</span>
      </>
    );
  }
  return (
    <>
      {dirty && <LeaveGuard />}
      <div data-savebar="" data-err={state === "error" ? "" : undefined}>
        <span data-msg={tone ?? ""}>
          <span data-mini="">
            <Avatar name={name} icon={face} size="md" decorative />
          </span>
          {msg}
        </span>
        <button type="button" className="tt-btn" data-line="" disabled={!dirty || saving} onClick={onDiscard}>
          <TtIcon name="replay" size={16} />
          Discard
        </button>
        {/* Saving, it stays the lead and keeps its edge, pending (#1317): the page never drops to no edge. */}
        <button
          type="button"
          className="tt-btn tt-btn-piece"
          data-lead={dirty || saving || undefined}
          data-pending={saving || undefined}
          aria-disabled={saving || undefined}
          disabled={!dirty && !saving}
          onClick={() => {
            if (!saving) onSave();
          }}
        >
          {saving ? "Saving…" : state === "error" ? "Try again" : "Save"}
        </button>
      </div>
    </>
  );
}

/**
 * Asks before a link or a full-page leave drops the edits. The browser's own
 * Back and Forward are not held: only a data router can do that, and it would
 * add 17 KB to the first load of every page.
 */
function LeaveGuard() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [to, setTo] = useState<string>();
  useEffect(() => {
    const hold = (e: BeforeUnloadEvent) => e.preventDefault();
    // In the capture phase, so the router's link sees the click as handled.
    const ask = (e: MouseEvent) => {
      const link = e.target instanceof Element && e.target.closest<HTMLAnchorElement>("a[href]");
      if (!link || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if ((link.target && link.target !== "_self") || link.origin !== window.location.origin || link.pathname === pathname) return;
      e.preventDefault();
      setTo(link.pathname + link.search + link.hash);
    };
    window.addEventListener("beforeunload", hold);
    window.addEventListener("click", ask, true);
    return () => {
      window.removeEventListener("beforeunload", hold);
      window.removeEventListener("click", ask, true);
    };
  }, [pathname]);
  if (!to) return null;
  return (
    <ConfirmDialog title="Leave without saving?" action="Discard and leave" cancel="Stay" onConfirm={() => void navigate(to)} onCancel={() => setTo(undefined)}>
      Your name and face changes are not saved yet.
    </ConfirmDialog>
  );
}
