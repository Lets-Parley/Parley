import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { buttonPrimary, buttonQuiet, inputClass } from "./Modal";
import { ActionMenu, menuItem } from "./ActionMenu";

/** One open commitment, exactly as the session state sends it. */
export type Commitment = {
  id: string;
  userId: string;
  text: string;
  carried: number;
  /** Computed by the server so every screen agrees on what stalled means. */
  stuck: boolean;
  /**
   * True when this commitment was opened in the session on screen. It comes off
   * the row (`opened_session_id`, which is null once that room has been
   * deleted), not from `carried === 0`: a commitment opened weeks ago and
   * never answered also has a carry count of zero, so the
   * count cannot tell "just typed" from "carried in unanswered". Reading it off
   * the wire also means it survives a reconnect, which a client-side "things I
   * added since the page loaded" set would not.
   */
  openedHere: boolean;
};

/**
 * What you have said about this commitment in this sitting. Three states, so
 * the null is written out: `boolean | undefined` collapses "not answered yet"
 * and "answered no" under one truthiness check, and a commitment nobody has
 * touched then renders as Still on it.
 */
type Closure = "landed" | "dropped";
type Answer = Closure | "carried" | null;
export type CommitmentReceipt = { closedAt: string };
type AnswerResult = boolean | CommitmentReceipt;

type RetainedCommitment = { c: Commitment; at: number; outcome: Closure | "closing"; receipt?: CommitmentReceipt };

/**
 * An answered row settles into place rather than snapping: the one moment on
 * this surface worth animating is something being set down. `set-down` has no
 * overshoot, and the global reduced-motion rule kills it outright.
 */
const SETTLE = "animate-[set-down_200ms_var(--ease-settle)]";
const UNDO_MS = 5000;

/**
 * The beat a landed row is held for before it leaves the list. Answering yes
 * closes the commitment server-side, so the very next broadcast drops it from
 * `commitments` — about a tenth of a second later on a local connection, which
 * made the resolved line a flash nobody could read. The row is held for one
 * `let-go` beat instead: --dur-flip of stillness, then --dur-flip of lifting
 * away. Kept in step with the keyframe in tokens.css.
 */
const LET_GO_MS = 600;

/** The one authored moment on the way out. Reduced motion kills the animation
 *  globally; the row then simply disappears at the end of the same beat. */
const LEAVING = "animate-[let-go_var(--dur-flip)_var(--ease-settle)_var(--dur-flip)_both]";

/**
 * A quiet control one step below the follow-through chips: a pill with a real hit area and no
 * border. It is only ever used outside the answer group — a bare pill sitting
 * beside the chips still reads as another answer, whatever its weight.
 */
/* All three answers are outlined until one is chosen, so the undecided row does
   not look like a pre-selected "Done"; green arrives on hover and focus only. */
const buttonGoOutline =
  "touch-hit inline-flex items-center gap-1.5 rounded-full bg-go px-4 py-2 text-sm font-bold text-accent-ink transition hover:brightness-110 disabled:opacity-50";

const glyph = (d: string) => () => (
  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
const CheckGlyph = glyph("M5 10.5l3.2 3.2L15 6.8");
const ArrowGlyph = glyph("M4 10h11M11 6l4 4-4 4");
const CrossGlyph = glyph("M6 6l8 8M14 6l-8 8");
const PlusGlyph = glyph("M10 4.5v11M4.5 10h11");
const DotsGlyph = () => (
  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor">
    <circle cx="4.5" cy="10" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle cx="15.5" cy="10" r="1.6" />
  </svg>
);

const buttonBare =
  "touch-hit inline-flex items-center justify-center whitespace-nowrap rounded-full px-3 py-2 text-[13px] font-semibold text-ink-faint transition hover:bg-felt-deep hover:text-ink disabled:opacity-50";

/**
 * Both lists are peers under "Before your turn" (h2), so they take the same
 * level and the same weight. One constant rather than two hand-rolled strings,
 * so the two headings cannot drift apart.
 */
const sectionHeading = "text-[15px] font-bold text-ink";

/**
 * Your open commitments, in two lists, because they are owed two different
 * things. What carried in from an earlier sitting is asked the way round that
 * makes the answer mean something — "did that land?", where Still on it is the one that
 * carries. What you take on in this sitting is only listed back: it has carried
 * from nowhere, so there is nothing yet to answer, and a Still on it there would move a
 * carry count towards a stuck state it never earned.
 *
 * Only your own rows appear; the wire carries the whole room's, because one
 * payload is broadcast to every socket.
 */
export function Commitments({
  commitments,
  meId,
  onAdd,
  onAnswer,
  onRemove,
  onDrop,
  onUndo,
  onNote,
}: {
  commitments: Commitment[];
  meId: string;
  onAdd: (text: string) => Promise<boolean>;
  onAnswer: (id: string, done: boolean) => Promise<AnswerResult>;
  onRemove: (id: string) => Promise<boolean>;
  /** Closes a commitment that will not land. It leaves the list like a landed
   *  one, and the server records it as dropped, never as landed. */
  onDrop: (id: string) => Promise<AnswerResult>;
  onUndo: (id: string, closedAt: string) => Promise<boolean>;
  /** Routed into the page's single polite region. Never a second live region:
   *  a third would queue serially behind the two that already exist. */
  onNote?: (msg: string) => void;
}) {
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLInputElement>(null);
  const countId = useId();
  const mine = useMemo(() => commitments.filter((c) => c.userId === meId), [commitments, meId]);
  // Two different questions, so two different lists. Which list a row belongs
  // to is the server's answer, never a guess from the carry count.
  const carriedOver = useMemo(() => mine.filter((c) => !c.openedHere), [mine]);
  const takenOnNow = useMemo(() => mine.filter((c) => c.openedHere), [mine]);
  const left = 500 - text.length;

  const [retained, setRetained] = useState<RetainedCommitment[]>([]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const holdClosing = (c: Commitment, at: number) => {
    setRetained((prev) => [...prev.filter((r) => r.c.id !== c.id), { c, at, outcome: "closing" }]);
  };

  const held = (c: Commitment, at: number, outcome: Closure, result: AnswerResult, sentAt: number) => {
    if (!result) {
      setRetained((prev) => prev.filter((r) => r.c.id !== c.id));
      return;
    }
    const remaining = UNDO_MS - (Date.now() - sentAt);
    const receipt = remaining > 0 && typeof result === "object" ? result : undefined;
    setClosed((prev) => new Set(prev).add(c.id));
    setRetained((prev) => [...prev.filter((r) => r.c.id !== c.id), { c, at, outcome, receipt }]);
    timers.current.set(c.id, setTimeout(() => {
      timers.current.delete(c.id);
      setRetained((prev) => prev.filter((r) => r.c.id !== c.id));
    }, receipt ? remaining : LET_GO_MS));
  };

  // Once a broadcast has removed the closed row, a later broadcast can restore it.
  const openIds = new Set(carriedOver.map((c) => c.id));
  if ([...closed].some((id) => !openIds.has(id))) {
    setClosed(new Set([...closed].filter((id) => openIds.has(id))));
  }

  // Keep the row's place across the closing broadcast and until an undo is received.
  const retainedByID = new Map(retained.map((r) => [r.c.id, r]));
  const rows = carriedOver.filter((c) => retainedByID.has(c.id) || !closed.has(c.id));
  for (const r of retained) {
    if (!rows.some((c) => c.id === r.c.id)) rows.splice(Math.min(r.at, rows.length), 0, r.c);
  }

  const undo = async (id: string, closedAt: string) => {
    if (!await onUndo(id, closedAt)) return false;
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setClosed((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setRetained((prev) => prev.filter((r) => r.c.id !== id));
    return true;
  };

  // A row that leaves — landed and let go, or removed — takes the focused
  // control with it. Whoever was standing there gets the add box rather than
  // <body>.
  const catchFocus = useCallback(() => addRef.current?.focus(), []);

  return (
    <div data-testid="carrying-over" className="flex flex-col gap-3">
      <div>
        <h3 className={sectionHeading}>Carrying over</h3>
        {/* Only true once there was a last time. On a space's first standup the
            line asserted a history the empty state below immediately denied. */}
        {rows.length > 0 && (
          <p className="text-sm text-ink-faint">What you took on last time. Did that land?</p>
        )}
      </div>
      {rows.length === 0 ? (
        <p data-testid="carrying-over-empty" className="text-sm text-ink-faint">
          Nothing carrying over. Anything you take on here will be waiting for you next time.
        </p>
      ) : (
        <ul data-testid="carrying-over-list" className="flex flex-col gap-2">
          {rows.map((c, i) => (
            <CommitmentRow
              key={c.id}
              c={c}
              retained={retainedByID.get(c.id)}
              onAnswer={onAnswer}
              onDrop={onDrop}
              onRemove={onRemove}
              onNote={onNote}
              onClosing={() => holdClosing(c, i)}
              onLanded={(outcome, result, sentAt) => held(c, i, outcome, result, sentAt)}
              onUndo={(closedAt) => undo(c.id, closedAt)}
              onLeave={catchFocus}
            />
          ))}
        </ul>
      )}
      {/* Only when there is something in it: an empty "Taking on now" would be
          a heading announcing nothing, directly above the field that is the
          way to fill it. */}
      {takenOnNow.length > 0 && (
        <div data-testid="taking-on-now" className="flex flex-col gap-3">
          <div>
            <h3 className={sectionHeading}>Taking on now</h3>
            <p className="text-sm text-ink-faint">
              What you are picking up this standup. Nothing to answer yet — it will be here next
              time.
            </p>
          </div>
          <ul className="flex flex-col gap-2">
            {takenOnNow.map((c) => (
              <CommitmentRow
                key={c.id}
                c={c}
                /* No question was asked, so there is no answer to offer. It is
                   still yours to withdraw, with the same two-step confirm, the
                   same focus handling and the same behavior at 375px as a
                   carried-over row. */
                answerable={false}
                onAnswer={onAnswer}
                onDrop={onDrop}
                onRemove={onRemove}
                onNote={onNote}
                onClosing={NOTHING_TO_LAND}
                onLanded={NOTHING_TO_LAND}
                onUndo={(closedAt) => onUndo(c.id, closedAt)}
                onLeave={catchFocus}
              />
            ))}
          </ul>
        </div>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const t = text.trim();
          if (!t || adding) return;
          setAdding(true);
          void onAdd(t)
            .then((ok) => {
              if (!ok) return;
              setText("");
              onNote?.("Commitment added.");
            })
            // Without this a rejection would leave `adding` set and the Add
            // button permanently disabled.
            .catch(() => {})
            .finally(() => setAdding(false));
        }}
      >
        <label className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="tt-su-label">Add a commitment</span>
          <input
            ref={addRef}
            className={inputClass}
            value={text}
            maxLength={500}
            aria-describedby={left <= 50 ? countId : undefined}
            onChange={(e) => setText(e.target.value)}
            placeholder="What will you get done?"
          />
        </label>
        {/* The section's one submit, and a different task from answering a row:
            it gets the primary weight, not the same quiet pill as everything. */}
        <button type="submit" className={buttonPrimary} disabled={!text.trim() || adding}>
          <PlusGlyph />
          Add
        </button>
        {/* Typing that simply stops at the ceiling reads as a broken field, so
            say how much room is left — but only once it is close enough to
            matter, and with the numeral as data. */}
        {left <= 50 && (
          <span id={countId} className="w-full text-[13px] text-ink-faint">
            <span className="tabular-nums">{left}</span> characters left
          </span>
        )}
      </form>
    </div>
  );
}

/**
 * One row: the commitment as prose, the answer as three chips. Done is `go`,
 * because landing something is a confirm that closes a state; Still on it and
 * Dropped stay transparent, because not landing something is not a failure and
 * must never be dressed as one.
 *
 * The answers resolve differently because the server treats them differently.
 * Still on it keeps the commitment open, so the row settles in place and offers a way back — the previous one-way No could only be undone by
 * reloading. Done and Dropped close it for good: `answer` only matches rows with
 * `closed_at is null`, so nothing on the wire can reopen one. A "Change" there
 * would be a button that could only ever 404, so those paths say what
 * happened, holds still long enough to be read, and leaves.
 */
/** A row with no answer group can never land, so there is no beat to hold. */
const NOTHING_TO_LAND = () => {};

function CommitmentRow({
  c,
  answerable = true,
  retained,
  onAnswer,
  onDrop,
  onRemove,
  onNote,
  onClosing,
  onLanded,
  onUndo,
  onLeave,
}: {
  c: Commitment;
  /**
   * False for a commitment opened in this sitting: "did that land?" is not a
   * question anyone can answer about a sentence typed ninety seconds ago, so
   * the row carries no answer group at all.
   */
  answerable?: boolean;
  /** Answered yes and on its way out: resolved, and no longer answerable. */
  retained?: RetainedCommitment;
  onAnswer: (id: string, done: boolean) => Promise<AnswerResult>;
  onDrop: (id: string) => Promise<AnswerResult>;
  onUndo: (closedAt: string) => Promise<boolean>;
  onRemove: (id: string) => Promise<boolean>;
  onNote?: (msg: string) => void;
  onClosing: () => void;
  onLanded: (outcome: Closure, result: AnswerResult, sentAt: number) => void;
  onLeave: () => void;
}) {
  const [answer, setAnswer] = useState<Answer>(null);
  const closing = retained?.outcome === "closing";
  const shownAnswer = retained && retained.outcome !== "closing" ? retained.outcome : answer;
  const leaving = !closing && Boolean(retained?.outcome);
  const closedAt = retained?.receipt?.closedAt;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // Two clicks in the same tick both read stale state, so the ref is the guard
  // and the state only dims the control.
  const busyRef = useRef(false);
  // A remove that succeeded leaves the row on screen until the broadcast drops
  // it. Nothing about the confirm changes in that gap, so the guard stays
  // latched rather than arming a second Remove it that could only 404.
  const latched = useRef(false);
  const li = useRef<HTMLLIElement>(null);
  // Focus is moved onto Keep it when the confirm opens, so the second step is a
  // step for a keyboard too, and the control it lands on is the harmless one.
  const keep = useRef<HTMLButtonElement>(null);
  const actions = useRef<HTMLButtonElement>(null);
  const backOut = useRef(false);
  const textId = useId();
  // The hairline is the seam between two groups of controls, not an edge of
  // its own — `line`, not `line-strong`, because no control here is bounded by
  // it. With no answer group beside it there is nothing to divide, so a row
  // that cannot be answered draws none.
  const divider = answerable ? "sm:border-l sm:border-line sm:pl-3" : "";

  // The row can be swept away by a broadcast at any moment. If it goes while it
  // holds focus, hand focus on rather than let it fall to <body>.
  //
  // Layout, not passive: React detaches the ref and takes the node out of the
  // document before passive cleanup runs, so by then `li.current` is null and
  // the active element is already <body> — the guard could never be true.
  // Layout cleanup runs while the node is still attached and still holds focus.
  useLayoutEffect(
    () => () => {
      if (li.current?.contains(document.activeElement)) onLeave();
    },
    [onLeave],
  );

  // The catch is not decoration. The call site resolves rather than rejects
  // today, but a rejection with no catch here would leave busyRef set and the
  // control dead for the life of the row, with nothing on screen saying so.
  useEffect(() => {
    if (confirming) {
      keep.current?.focus();
    } else if (backOut.current) {
      backOut.current = false;
      actions.current?.focus();
    }
  }, [confirming]);

  // Keep it, or Escape. Either way the row goes back to its first step and the
  // control that opened the confirm takes focus again.
  const cancel = useCallback(() => {
    backOut.current = true;
    setConfirming(false);
  }, []);

  const send = (run: () => Promise<AnswerResult>, after: (result: AnswerResult) => void) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void run()
      .then(after, () => after(false))
      .finally(() => {
        busyRef.current = latched.current;
        setBusy(false);
      });
  };

  const answered = (next: Exclude<Answer, null>) => {
    const sentAt = Date.now();
    send(
      () => {
        if (next !== "carried") onClosing();
        return next === "dropped" ? onDrop(c.id) : onAnswer(c.id, next === "landed");
      },
      (result) => {
        if (next !== "carried") onLanded(next, result, sentAt);
        if (!result) return;
        setAnswer(next);
        // The control that was clicked has just gone. The row it belonged to is
        // the nearest thing that still exists and still reads as the answer.
        li.current?.focus();
        onNote?.(
          next === "landed"
            ? "Marked as landed."
            : next === "dropped"
              ? "Dropped — it will not carry over."
              : "Still open — it carries over to the next standup.",
        );
      },
    );
  };

  return (
    <li
      ref={li}
      tabIndex={-1}
      aria-labelledby={textId}
      /* Outlined paper on a surface panel, not a felt well: `bg-felt-deep` is
         the page ground and the hand tray, and a row inside a panel that wears
         it reads as a well without the inset that would justify one. Stacked
         below sm, where 216px of content cannot hold text and controls on one
         line without orphaning the controls onto their own row. */
      className={`flex flex-col gap-2 rounded-card border border-line px-3 py-2.5 ${
        leaving && !retained?.receipt ? LEAVING : ""
      }`}
    >
      <span className="min-w-0 flex-1">
        <span id={textId} className="block font-semibold wrap-anywhere">
          {c.text}
        </span>
        {/* A sentence, not a badge. On a projected screen a red chip arrives
            before the words, which is the reprimand this feature exists to
            avoid — and the fact is about the work carrying, never a mark
            against whoever is keeping it. The numeral is the only data in the
            line, so it alone is mono and tabular.

            No token carries this state, and that is the decision. `stop` is
            reserved for destructive and stop actions, and a stuck commitment
            is neither. `accent` would be defensible — it is a live state of
            the work — but accent on every stuck row turns the list into a wall
            of pills, and the state is not a call to act on the row. `settled`
            is wrong in the other direction: settled is a decision at rest, and
            this is the opposite of at rest. So it is quiet ink, and the words
            carry the fact. */}
        {c.stuck && (
          <span
            data-testid="stuck-badge"
            className="mt-0.5 block text-[13px] leading-snug text-ink-soft"
          >
            Carried over <span className="tabular-nums">{c.carried}</span> times — this
            one looks stuck.
          </span>
        )}
      </span>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {answerable && (
          <span
            data-testid="answer-group"
            role={shownAnswer === null ? "group" : undefined}
            aria-label={shownAnswer === null ? "How did it go?" : undefined}
            className="flex flex-wrap items-center gap-2 max-sm:[&>button]:px-2"
          >
            {shownAnswer === null ? (
              <>
                {/* Short labels with the commitment attached by description: the
                    old aria-label read up to 500 characters of the person's own
                    text before the operative word, three times per row. */}
                <button
                  type="button"
                  className={buttonGoOutline}
                  disabled={busy}
                  aria-describedby={textId}
                  onClick={() => answered("landed")}
                >
                  <CheckGlyph />
                  Done
                </button>
                <button
                  type="button"
                  className={buttonQuiet}
                  disabled={busy}
                  aria-describedby={textId}
                  onClick={() => answered("carried")}
                >
                  <ArrowGlyph />
                  Still on it
                </button>
                {/* Quiet like Still on it: letting go of a piece of work is a
                    decision, not a failure, so it is never dressed as one. */}
                <button
                  type="button"
                  className={buttonQuiet}
                  disabled={busy}
                  aria-describedby={textId}
                  onClick={() => answered("dropped")}
                >
                  <CrossGlyph />
                  Dropped
                </button>
              </>
            ) : (
              <span className={`flex items-center gap-1 ${SETTLE}`}>
                <span className="text-sm font-semibold text-ink-soft">
                  {shownAnswer === "carried"
                    ? "Not yet — it carries over."
                    : shownAnswer === "dropped"
                      ? "Dropped."
                      : "Landed."}
                </span>
                {closedAt && (
                  <button
                    type="button"
                    className={buttonBare + " aria-disabled:opacity-50"}
                    aria-describedby={textId}
                    aria-disabled={busy}
                    onClick={() => {
                      send(() => onUndo(closedAt), (ok) => {
                        if (ok) {
                          setAnswer(null);
                          if (li.current?.contains(document.activeElement)) li.current.focus();
                          onNote?.("Answer undone.");
                        }
                      });
                    }}
                  >
                    Undo
                  </button>
                )}
                {shownAnswer === "carried" && (
                  <button
                    type="button"
                    className={buttonBare}
                    aria-describedby={textId}
                    onClick={() => setAnswer(null)}
                  >
                    Change
                  </button>
                )}
              </span>
            )}
          </span>
        )}
        {/* Nothing to withdraw once it has landed: the row is on its way out. */}
        {!leaving && !closing &&
          (confirming ? (
            <span
              key="confirm"
              className={`flex items-center gap-1 ${divider}`}
              /* Scoped to the row on purpose: a document listener here would
                 also swallow Escape from the page's native <dialog>, which
                 closes itself. The stop keeps this Escape from traveling on
                 to any surface above the row. */
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.stopPropagation();
                cancel();
              }}
            >
              {/* Keep it leads: the safe choice is the one the keyboard reaches
                  first, and the one focus lands on. */}
              <button
                ref={keep}
                type="button"
                className={buttonBare}
                onClick={cancel}
              >
                Keep it
              </button>
              <button
                type="button"
                className={buttonBare}
                disabled={busy}
                aria-describedby={textId}
                onClick={() =>
                  send(
                    () => onRemove(c.id),
                    (ok) => {
                      if (!ok) {
                        cancel();
                        return;
                      }
                      latched.current = true;
                      onNote?.("Commitment removed.");
                    },
                  )
                }
              >
                Remove it
              </button>
            </span>
          ) : (
            <div className={`flex items-center ${divider}`}>
              <ActionMenu
                label="Commitment actions"
                trigger={<DotsGlyph />}
                triggerClassName={buttonBare + " touch-hit whitespace-nowrap"}
                triggerRef={actions}
                triggerDescriptionId={textId}
              >
                {(close) => (
                  <button
                    type="button"
                    className={menuItem}
                    aria-describedby={textId}
                    onClick={() => {
                      close();
                      setConfirming(true);
                      onNote?.("Remove this commitment? Confirm or keep it.");
                    }}
                  >
                    Remove
                  </button>
                )}
              </ActionMenu>
            </div>
          ))}
      </div>
    </li>
  );
}
