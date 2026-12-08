import { useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { labelClass } from "./Modal";

/** The join-code alphabet; mirrors passcodeAlphabet in internal/api/passcode.go. */
const CODE_ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679";

/** Uppercased, with anything outside the alphabet (spaces, dashes) dropped. */
function cleanCode(text: string): string {
  return [...text.toUpperCase()].filter((c) => CODE_ALPHABET.includes(c)).join("");
}

/**
 * One cell per character of a join code. Typing advances, Backspace on an
 * empty cell steps back, a paste spreads across the cells. `onComplete` fires
 * when every cell is filled, when a pasted code has one of `acceptLengths`, or
 * on Enter at one of those lengths (so a legacy 6-character code can go
 * through an 8-cell input). `error` is announced and marks every cell invalid.
 */
export function CodeInput({
  label,
  length = 8,
  acceptLengths = [length],
  onComplete,
  error,
  disabled = false,
}: {
  label: string;
  length?: number;
  acceptLengths?: number[];
  onComplete: (code: string) => void;
  error?: string;
  disabled?: boolean;
}) {
  const [chars, setChars] = useState<string[]>(() => Array(length).fill(""));
  const cells = useRef<(HTMLInputElement | null)[]>([]);
  const labelId = useId();
  const errorId = useId();

  const fill = (text: string, from: number) => {
    const add = cleanCode(text).slice(0, length - from);
    if (!add) return;
    const next = [...chars];
    [...add].forEach((c, k) => (next[from + k] = c));
    setChars(next);
    const empty = next.indexOf("");
    cells.current[empty < 0 ? length - 1 : empty]?.focus();
    if (empty < 0) onComplete(next.join(""));
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const code = cleanCode(e.clipboardData.getData("text")).slice(0, length);
    if (!code) return;
    const next = Array<string>(length).fill("");
    [...code].forEach((c, k) => (next[k] = c));
    setChars(next);
    cells.current[Math.min(code.length, length - 1)]?.focus();
    if (code.length === length || acceptLengths.includes(code.length)) onComplete(code);
  };

  const onKeyDown = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !chars[i] && i > 0) {
      e.preventDefault();
      setChars(chars.map((c, k) => (k === i - 1 ? "" : c)));
      cells.current[i - 1]?.focus();
    } else if (e.key === "ArrowLeft" && i > 0) cells.current[i - 1]?.focus();
    else if (e.key === "ArrowRight" && i < length - 1) cells.current[i + 1]?.focus();
    else if (e.key === "Enter") {
      const code = chars.join("");
      if (acceptLengths.includes(code.length)) onComplete(code);
    }
  };

  return (
    <div>
      <span id={labelId} className={labelClass}>
        {label}
      </span>
      <div
        role="group"
        aria-labelledby={labelId}
        aria-describedby={error ? errorId : undefined}
        data-code-cells=""
        className="flex gap-1.5"
        onPaste={onPaste}
      >
        {chars.map((c, i) => (
          <input
            key={i}
            ref={(el) => {
              cells.current[i] = el;
            }}
            value={c}
            onChange={(e) => {
              if (e.target.value === "") setChars(chars.map((x, k) => (k === i ? "" : x)));
              else fill(e.target.value.replace(c, ""), i);
            }}
            onKeyDown={(e) => onKeyDown(i, e)}
            aria-label={`Character ${i + 1} of ${length}`}
            aria-invalid={error ? true : undefined}
            autoComplete={i === 0 ? "one-time-code" : "off"}
            autoCapitalize="characters"
            spellCheck={false}
            disabled={disabled}
            data-filled={c ? "" : undefined}
            className="h-12 w-10 rounded-chip border border-line-strong bg-surface-hi p-0 text-center font-mono text-xl font-semibold uppercase text-ink focus-visible:border-accent"
          />
        ))}
      </div>
      <p id={errorId} role="alert" className="mt-2 text-[13px] font-bold text-stop empty:hidden">
        {error}
      </p>
    </div>
  );
}
