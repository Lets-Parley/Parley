import { Fragment, useEffect, useId, useImperativeHandle, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from "react";
import { labelClass } from "./Modal";
import { TtIcon } from "./TtIcon";

/** The join-code alphabet; mirrors passcodeAlphabet in internal/api/passcode.go. */
const CODE_ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679";

/** Uppercased, with anything outside the alphabet (spaces, dashes) dropped. */
function cleanCode(text: string): string {
  return [...text.toUpperCase()].filter((c) => CODE_ALPHABET.includes(c)).join("");
}

/**
 * What a paste holds. A link is never cleaned character by character: only an
 * invite link (lib/invite.ts puts the code in the fragment as `#c=`) yields a
 * code, and any other link yields null.
 */
function pastedCode(text: string): string | null {
  const t = text.trim();
  // The fragment first: a link copied without its scheme is still a link.
  const m = /#(?:[^#]*&)?c=([^&\s]+)/.exec(t);
  if (m) {
    try {
      return cleanCode(decodeURIComponent(m[1]));
    } catch {
      return null; // malformed percent-encoding
    }
  }
  return /^[a-z][a-z0-9+.-]*:\/\/|^\/|^[^\s/]+\.[^\s/]+\//i.test(t) ? null : cleanCode(t);
}

/** An org's own invite (lib/invite.ts) opens a page of its own and holds no code. */
const isOrgInvite = (text: string) => /\/invite#(?:[^#]*&)?t=/.test(text);

/** `reset()` clears the cells, forgets the last code sent and focuses the first cell. */
export type CodeInputHandle = { reset: () => void; value: () => string };

/**
 * One cell per character of a join code, in two groups. Typing advances to the
 * cell after the one edited, Backspace on an empty cell steps back, a paste of
 * a code or an invite link spreads across the cells.
 *
 * `onComplete` fires once for each distinct full code: when the last empty
 * cell is filled, or when a paste has one of `acceptLengths` (so a legacy
 * 6-character code goes through an 8-cell input). The same code fires again
 * once it has stopped being full (a cell cleared), after `error` changes, or
 * after `reset()`. Enter submits again, but
 * only a gapless code of an accepted length. `error` is announced and marks
 * the cells invalid; `found` shows the code was recognized.
 */
export function CodeInput({
  label,
  labelledBy,
  length = 8,
  acceptLengths = [length],
  onComplete,
  error,
  found = false,
  disabled = false,
  autoFocus = false,
  errorKey,
  hint,
  ref,
}: {
  /** Visible label. Omit it when `labelledBy` points at a page heading. */
  label?: string;
  labelledBy?: string;
  length?: number;
  acceptLengths?: number[];
  onComplete: (code: string) => void;
  error?: string;
  found?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  /** A new key re-mounts the alert, so a repeated refusal is announced again. */
  errorKey?: number;
  /** Shown under the cells while there is no message. */
  hint?: string;
  ref?: Ref<CodeInputHandle>;
}) {
  const [chars, setChars] = useState<string[]>(() => Array(length).fill(""));
  const [badPaste, setBadPaste] = useState("");
  const cells = useRef<(HTMLInputElement | null)[]>([]);
  const fired = useRef("");
  const labelId = useId();
  const errorId = useId();
  const short = chars.slice(0, 6).every(Boolean) && !chars.slice(6).some(Boolean) && length > 6 && acceptLengths.includes(6);
  const hintId = useId();
  const message = error ?? (badPaste || undefined);
  useImperativeHandle(ref, () => ({
    reset: () => {
      setChars(Array<string>(length).fill(""));
      setBadPaste("");
      fired.current = "";
      cells.current[0]?.focus();
    },
    value: () => chars.join(""),
  }), [length, chars]);
  // A new verdict on the last code (a wrong code, say) lets it be sent again.
  useEffect(() => {
    fired.current = "";
  }, [error]);
  const half = length >= 6 && length % 2 === 0 ? length / 2 : -1;

  /** The code if the filled cells run without a gap from the first, else null. */
  const gapless = (next: string[]) => {
    const n = next.indexOf("");
    return n >= 0 && next.slice(n).some(Boolean) ? null : next.join("");
  };
  const submit = (code: string) => {
    if (code === fired.current) return;
    fired.current = code;
    onComplete(code);
  };

  const fill = (text: string, from: number) => {
    const add = cleanCode(text).slice(0, length - from);
    if (!add) return;
    const next = [...chars];
    [...add].forEach((c, k) => (next[from + k] = c));
    setChars(next);
    setBadPaste("");
    cells.current[Math.min(from + add.length, length - 1)]?.focus();
    if (!next.includes("")) submit(next.join(""));
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text");
    const raw = isOrgInvite(text) ? null : pastedCode(text);
    setBadPaste(
      raw !== null
        ? ""
        : isOrgInvite(text)
          ? "That's an invite to an org, not a join code. Open the link in your browser instead."
          : "That link has no join code in it. Paste the code or the invite link.",
    );
    const code = raw?.slice(0, length);
    if (!code) return;
    const next = Array<string>(length).fill("");
    [...code].forEach((c, k) => (next[k] = c));
    setChars(next);
    cells.current[Math.min(code.length, length - 1)]?.focus();
    if (code.length === length || acceptLengths.includes(code.length)) submit(code);
    else fired.current = "";
  };

  const onKeyDown = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !chars[i] && i > 0) {
      e.preventDefault();
      setChars(chars.map((c, k) => (k === i - 1 ? "" : c)));
      fired.current = "";
      cells.current[i - 1]?.focus();
    } else if (e.key === "ArrowLeft" && i > 0) cells.current[i - 1]?.focus();
    else if (e.key === "ArrowRight" && i < length - 1) cells.current[i + 1]?.focus();
    else if (e.key === "Enter") {
      const code = gapless(chars);
      if (code && acceptLengths.includes(code.length)) {
        fired.current = code;
        onComplete(code);
      }
    }
  };

  return (
    <div>
      {!labelledBy && (
        <span id={labelId} className={labelClass} data-label="">
          {label}
        </span>
      )}
      <div
        role="group"
        aria-labelledby={labelledBy ?? labelId}
        aria-describedby={message ? errorId : hint ? hintId : undefined}
        data-code-cells=""
        data-state={found ? "ok" : undefined}
        className="flex gap-1.5"
        onPaste={onPaste}
      >
        {chars.map((c, i) => (
          <Fragment key={i}>
            {i === half && <span aria-hidden="true" data-code-gap="" className="w-1 flex-none" />}
            <input
              ref={(el) => {
                cells.current[i] = el;
              }}
              value={c}
              onChange={(e) => {
                if (e.target.value === "") {
                  setChars(chars.map((x, k) => (k === i ? "" : x)));
                  fired.current = "";
                }
                else fill(e.target.value.replace(c, ""), i);
              }}
              onKeyDown={(e) => onKeyDown(i, e)}
              aria-label={`Character ${i + 1} of ${length}`}
              aria-invalid={message ? true : undefined}
              autoComplete={i === 0 ? "one-time-code" : "off"}
              autoCapitalize="characters"
              spellCheck={false}
              disabled={disabled}
              autoFocus={autoFocus && i === 0}
              data-filled={c ? "" : undefined}
              className="h-12 w-10 min-w-0 rounded-(--tt-r-control) border border-(color:--tt-line-strong) bg-(--tt-raised) p-0 text-center font-mono text-xl font-semibold uppercase text-(color:--tt-ink) "
            />
          </Fragment>
        ))}
      </div>
      <p key={errorKey} id={errorId} role="alert" className="mt-2 flex items-start gap-1.5 text-[13px] font-bold text-(color:--tt-stop) empty:hidden">
        {message && (
          <>
            <TtIcon name="alert" size={16} />
            <span>{message}</span>
          </>
        )}
      </p>
      {short && <button type="button" disabled={disabled} className="tt-btn tt-btn-quiet touch-hit mt-2" onClick={() => submit(chars.join(""))}>Use six-character code</button>}
      {hint && !message && <p id={hintId} className="mt-2 text-[13px] text-(color:--tt-ink-soft)">{hint}</p>}
    </div>
  );
}
