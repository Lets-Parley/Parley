import { useEffect, useId, useRef, type CSSProperties } from "react";
import { TOUCH_HIT } from "../lib/breakpoints";
import type { ConnectionStatus } from "../lib/socket";
import { deckLabel } from "../lib/derive";
import { faceOf } from "./Table";

const SPECIAL_NAMES = new Map([["coffee", "Coffee break"], ["?", "Unsure"]]);

// Your hand sits in a felt well at the bottom of the table. On a phone it
// becomes the bottom sheet: same cards, gridded so every one is thumb-reachable.
export function Hand({
  values,
  deckName,
  openVoting = false,
  selected,
  played,
  disabled,
  spectating,
  canSpectate,
  status,
  onPick,
  onToggleSpectate,
}: {
  values: string[];
  deckName: string;
  openVoting?: boolean;
  selected: string | null;
  /**
   * The card the room has on record for you, once the reveal makes votes
   * public. It comes from the envelope rather than from `selected`, which is
   * optimistic local state the reveal deliberately clears.
   */
  played?: string | null;
  disabled?: boolean;
  spectating: boolean;
  canSpectate: boolean;
  status: ConnectionStatus;
  onPick: (value: string) => void;
  onToggleSpectate: () => void;
}) {
  const mid = (values.length - 1) / 2;
  const headingId = useId();
  // The pick is optimistic — the card lifts before the round-trip. That is the
  // right trade while the socket is up and a lie while it is down, so the
  // status line says "holding" rather than confirming in `go` a vote that
  // reached nobody. A live state is accent; go means a state actually changed.
  const live = status === "live";

  return (
    <section
      aria-labelledby={headingId}
      data-hand
      className="mx-auto w-full max-w-[780px] rounded-panel bg-felt-deep px-4 pt-4 shadow-well sm:px-6"
      style={{ paddingBottom: "calc(1.5rem + var(--safe-bottom))" }}
    >
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <h2 id={headingId} className="font-mono text-[11px] tracking-[0.06em] text-ink-faint">
          YOUR HAND · {deckLabel(deckName)}
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <span
            data-hand-status
            className="font-mono text-[13px]"
            style={{
              color: !selected
                ? "var(--color-ink-faint)"
                : live
                  ? "var(--color-go)"
                  : "var(--color-accent)",
            }}
          >
            {spectating
              ? "Watching this round"
              : disabled
                ? "Votes revealed"
                : !selected
                  ? openVoting
                  ? "Async · hidden until reveal"
                    : "Hidden until reveal"
                  : live
                    ? `picked ${faceOf(selected)}`
                    : `holding ${faceOf(selected)} · reconnecting`}
          </span>
          {canSpectate && (
            <button
              onClick={onToggleSpectate}
              className={
                `${TOUCH_HIT} inline-flex items-center rounded-full border border-line px-4 font-mono text-[11px] text-ink-soft ` +
                (spectating ? "bg-accent-soft" : "hover:bg-surface")
              }
            >
              {spectating ? "SPECTATING · REJOIN" : "SPECTATE"}
            </button>
          )}
        </div>
      </div>

      {spectating ? (
        <p className="py-5 text-center text-sm text-ink-faint">
          You're at the rail — watching this round, no hand. Your seat is kept warm.
        </p>
      ) : (
        <div
          role="group"
          aria-label="Your vote"
          data-hand-fan
          style={{ "--n": values.length } as CSSProperties}
          className="grid grid-cols-5 gap-2 pb-2 pt-3 sm:flex sm:p-0 sm:flex-wrap sm:justify-center sm:gap-2.5">
          {values.map((v, i) => {
            const isSel = selected === v && !disabled;
            // The reveal flips `disabled` on, which drops isSel — and it also
            // clears the optimistic pick, so `selected` cannot be the mark of
            // what you played. The room's own record of your vote can, and it
            // is still there after a reload. Your card stays committed instead
            // of sinking back into the fan as an anonymous thirteenth. It rests
            // rather than lifting: lift means hovered, selected, or modal.
            const isPlayed = played === v;
            return (
              <button
                key={v}
                onClick={() => onPick(v)}
                disabled={disabled}
                aria-pressed={isSel}
                aria-label={SPECIAL_NAMES.get(v)}
                data-played={isPlayed || undefined}
                className={
                  "hand-card flex h-11 min-w-0 w-full shrink-0 items-center justify-center rounded-card border bg-surface font-mono text-ink shadow-rest " +
                  "sm:h-[90px] sm:w-16 " +
                  (isSel
                    ? "border-2 border-accent bg-accent-soft shadow-lift"
                    : isPlayed
                      ? "border-2 border-accent bg-accent-soft shadow-rest"
                      : disabled
                        ? // A spent card is disabled, and a disabled control
                          // holds its shadow at rest. hover:shadow-lift used to
                          // stay on every card after the reveal, so the whole
                          // hand still rose under the cursor.
                          "border-ink-faint"
                        : "border-line hover:shadow-lift") +
                  // opacity-45 composited the face down to 2.77:1 in the light theme;
                  // 70% still reads as spent without falling under AA. The
                  // border goes to ink-faint underneath it because line at 70%
                  // over felt-deep lands at 1.26:1 and the cards merge into one
                  // gray slab.
                  (disabled ? " cursor-not-allowed opacity-70" : "")
                }
                style={
                  {
                    fontSize: v.length > 5 ? ".6rem" : v.length > 3 ? ".85rem" : v.length > 2 ? "1.1rem" : v.length > 1 ? "1.4rem" : "1.9rem",
                    "--rot": `${((i - mid) * 1.6).toFixed(1)}deg`,
                  } as CSSProperties
                }
              >
                {faceOf(v)}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** The hand once votes are public: it has no job left, so it gives the stage back. */
export function HandStrip({
  played,
  spectating,
  takeFocus = false,
}: {
  played?: string | null;
  spectating: boolean;
  /** Focus was on a card when the hand collapsed; keep it from falling to the page. */
  takeFocus?: boolean;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (takeFocus) ref.current?.focus({ preventScroll: true });
  }, [takeFocus]);
  return (
    <p
      ref={ref}
      role="status"
      tabIndex={-1}
      className="mx-auto w-full max-w-[780px] rounded-panel bg-felt-deep px-4 py-3.5 text-center font-mono text-[13px] text-ink-soft shadow-well outline-none"
    >
      {spectating
        ? "Watching this round"
        : played
          ? `You played ${faceOf(played)}`
          : "You did not vote"}{" "}
      · votes revealed
    </p>
  );
}
