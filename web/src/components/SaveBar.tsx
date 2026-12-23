import { Avatar } from "./Avatar";
import { TtIcon } from "./TtIcon";

export type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * The profile's save point for name and face only, shown only when it has
 * something to say: not saved yet (Discard, Save), Saving, Profile saved, or
 * the error. Preferences save instantly and never reach it. An error has
 * one retry point, here: Save becomes Try again. Not role=alert; the page's
 * polite live region says the same words once.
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
  );
}
