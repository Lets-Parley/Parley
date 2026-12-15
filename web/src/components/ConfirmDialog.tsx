import { useId, useState, type ReactNode } from "react";
import { TtIcon, type TtIconName } from "./TtIcon";
import { Modal, buttonLead, buttonQuiet, inputClass, labelClass } from "./Modal";

/**
 * The one confirm dialog: a Modal with a body, a safe way out and one action.
 * `word` makes the action wait until that word is typed; `blocked` keeps it
 * disabled outright (say why in the body). Focus starts on the field, or on
 * the safe choice, never on the action.
 */
export function ConfirmDialog({
  title,
  children,
  action,
  cancel = "Cancel",
  danger = true,
  word,
  blocked = false,
  describedBy,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  action: string;
  cancel?: string;
  danger?: boolean;
  word?: string;
  blocked?: boolean;
  /** Id of the text saying why the action is blocked. */
  describedBy?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  const fieldId = useId();
  const ready = !blocked && (!word || typed.trim() === word);
  return (
    <Modal title={title} onClose={onCancel}>
      <div className="mt-2 text-sm leading-relaxed text-(color:--tt-ink-soft)" data-dialog-body="">
        {children}
      </div>
      {word && (
        <>
          <label htmlFor={fieldId} className={labelClass} data-label="">
            Type <code className="select-all whitespace-pre-wrap rounded-[6px] bg-(--tt-sunken) px-1.5 py-0.5 font-(family-name:--tt-font-mono) font-medium normal-case tracking-normal text-(color:--tt-ink)">{word}</code> to confirm
          </label>
          <input
            id={fieldId}
            className={inputClass}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            data-autofocus
            aria-describedby={`${fieldId}-hint`}
          />
          <p id={`${fieldId}-hint`} aria-live="polite" className="mt-1 text-[13px] text-(color:--tt-ink-mute)">
            {typed && typed.trim() !== word ? "Doesn't match yet" : ""}
          </p>
        </>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2.5 max-sm:flex-col-reverse max-sm:[&>button]:h-auto max-sm:[&>button]:min-h-11 max-sm:[&>button]:whitespace-normal">
        <button className={buttonQuiet} data-autofocus={word ? undefined : true} onClick={onCancel}>
          {cancel}
        </button>
        <button className={danger ? "tt-btn tt-btn-danger touch-hit" : buttonLead} data-lead="" disabled={!ready} aria-describedby={describedBy} onClick={onConfirm}>
          {action}
        </button>
      </div>
    </Modal>
  );
}

/** A confirm body as the prototype draws it: one row per consequence, each with its icon. */
export function Impact({ rows }: { rows: Array<{ icon: TtIconName; text: ReactNode; tone?: "warn" }> }) {
  return (
    <ul data-impact="">
      {rows.map((r, i) => (
        <li key={i} data-tone={r.tone}>
          <TtIcon name={r.icon} size={16} />
          <span>{r.text}</span>
        </li>
      ))}
    </ul>
  );
}
