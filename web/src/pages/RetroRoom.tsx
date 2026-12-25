import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { action, ApiError, errorCode, errorText, NetworkError } from "../lib/api";
import { safeDisplayName } from "../lib/displayName";
import type { RoomProps } from "../lib/kinds";
import { useMotionPreference } from "../lib/motionPreference";
import { ActionMenu, menuItem } from "../components/ActionMenu";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useFacilitatorAnnouncement } from "../components/FacilitatorControls";
import { Felt } from "../components/Felt";
import { buttonPrimary, buttonQuiet } from "../components/Modal";
import { TtIcon } from "../components/TtIcon";
import {
  BoardContext, keep, recall, RoomContext, useBoard, useRoom,
  type Board, type Draft, type Memory, type Question, type Room, type Vote,
} from "./RetroRoomBoard";
import { useBoardDrag } from "./RetroRoomDrag";
import {
  applyMove, clean, landed, laneItems, MAX_SOURCES, rank, refusal, STAGES, topItems, UNNAMED,
  type Column, type FollowUp, type Item, type Destination, type LaneItem, type Move, type RetroState, type Stamp, type Timer,
} from "./RetroRoomModel";
import { BoardMotion, press } from "./RetroRoomMotion";
import { MoveMenu, Note } from "./RetroRoomNote";
import "./RetroRoom.css";

/** A note on its way to the board. It stays in the lane until the board shows the real one. */
type Queued = {
  id: number; text: string; columnId: string; phase: "waiting" | "sending" | "sent" | "refused" | "unknown" | "held";
  /** Written while authors were hidden. */
  hidden: boolean;
  /** The board as last seen when it was sent. A held note is not sent again until that changes. */
  tried?: RetroState;
  /** The note on the board that looks like this one, until the server has answered. */
  cardId?: string;
};
type Pending = Move & { key: number; acked?: boolean };
type Stack = { cardId: string; onto: string };
type Ranking = Record<string, Map<string, number> | undefined>;

const HINTS = [
  "One thought per note. Names stay hidden until the reveal.",
  "Drag a note onto another to stack them.",
  "Vote on the notes that matter most.",
  "Turn the top notes into action items.",
];
const PROMPTS: Record<string, string> = {
  "Went well": "What worked?",
  "To improve": "What got in the way?",
  Puzzles: "What are you still wondering about?",
};
const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id];
/** Long enough for a slow connection. After it, a write has no known outcome. */
const PATIENCE_MS = 20000;
/** An action that fails, instead of waiting forever for a server that does not answer. */
const attempt = (id: string, name: string, body: object): Promise<unknown> => Promise.race([
  action(id, name, body),
  new Promise<never>((_, reject) => setTimeout(reject, PATIENCE_MS, new NetworkError())),
]);
const NO_STAMPS: Stamp[] = [];
const NO_IDS: string[] = [];

export function RetroRoom(props: RoomProps) {
  return <BoardView key={JSON.stringify([props.env.id, props.me.id, !!props.guest])} {...props} />;
}

function BoardView({ env, me, guest, status = "live", seats, catchUp = false }: RoomProps) {
  const state = env.state as unknown as RetroState;
  const open = !env.endedAt;
  const live = open && status === "live";
  const lead = open && !guest && env.facilitatorId === me.id;
  const { calm } = useMotionPreference();
  useFacilitatorAnnouncement(env, me.id);

  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const actionField = useRef<HTMLInputElement>(null);
  const [pane, setPane] = useState(() => env.endedAt && state.actionItems.length ? "actions" : state.columns[0]?.id);
  const [question, confirm] = useState<Question | null>(null);
  const [message, report] = useState("");
  const [notice, announce] = useState("");
  const [picked, setSelected] = useState<string[]>([]);
  const [draft, edit] = useState<Draft | null>(null);
  const [sources, setSources] = useState<string[]>([]);
  const [ranking, setRanking] = useState<Ranking>({});

  const key = `parley:retro:${env.id}:${me.id}`;
  const [memory, setMemory] = useState(() => recall<Memory>(key, { votes: {}, mine: {} }));
  useEffect(() => keep(key, memory), [key, memory]);

  const available = useRef(live);
  useLayoutEffect(() => {
    available.current = live;
    return () => { available.current = false; };
  }, [live]);

  const layout = useRef<Promise<unknown>>(Promise.resolve());
  const send = useCallback((name: string, body: object = {}): Promise<boolean> => {
    const offline = () => {
      if (!available.current) report("You are offline. Try again once the room reconnects.");
      return !available.current;
    };
    if (offline()) return Promise.resolve(false);
    report("");
    const run = async (post: typeof attempt) => {
      try {
        try {
          await post(env.id, name, body);
        } catch (err) {
          const transient = err instanceof NetworkError || err instanceof ApiError && (err.status === 429 || err.status >= 500);
          if (name !== "vote" || !transient) throw err;
          await new Promise(resolve => setTimeout(resolve, 600));
          if (!available.current) return false;
          await post(env.id, name, body);
        }
        return true;
      } catch (err) {
        const { cardId } = body as { cardId?: string };
        if (errorCode(err) === "authors_revealed") edit(now => now?.cardId === cardId ? { ...now!, exposed: true } : now);
        else report(err instanceof ApiError && refusal(name, err.status, err.message) || errorText(err));
        return false;
      }
    };
    if (!["move-card", "move-group", "group-cards"].includes(name)) return run(action);
    // In the order they were made: the last one decides where a note ends up.
    const sent = layout.current.then(() => !offline() && run(attempt));
    layout.current = sent;
    return sent;
  }, [env.id]);

  // Votes show once the server has them.
  const voting = useRef(new Set<string>());
  const lastVote = useRef({ cardId: "", way: "", time: 0 });
  async function vote(cardId: string, way: Vote) {
    const last = lastVote.current;
    const time = Date.now();
    if (voting.current.has(cardId) || (last.cardId === cardId && last.way === way && time - last.time < 400)) return;
    lastVote.current = { cardId, way, time };
    voting.current.add(cardId);
    const value = memory.votes[cardId] === way ? "none" : way;
    announce("");
    if (await send("vote", { cardId, value })) {
      setMemory(m => ({ ...m, votes: { ...m.votes, [cardId]: value } }));
      announce(value === "none" ? "Vote taken back." : `Voted ${value}.`);
    }
    voting.current.delete(cardId);
  }

  // Notes on their way.
  const [queue, setQueue] = useState<Queued[]>([]);
  const [arrived, setArrived] = useState<Record<string, number>>({});
  const sequence = useRef(0);
  const line = useRef(queue);
  line.current = queue;
  const mark = (id: number, phase: Queued["phase"]) => setQueue(q => q.map(i => i.id === id ? { ...i, phase } : i));
  const discard = (id: number) => setQueue(q => q.filter(i => i.id !== id));
  function enqueue(columnId: string, written: string) {
    const text = clean(written);
    if (text) setQueue(q => [...q, { id: ++sequence.current, columnId, text, phase: "waiting", hidden: !state.revealed }]);
  }
  function retry(item: Queued) {
    report("");
    if (item.phase === "held") return setQueue(q => q.map(i => i.id === item.id ? { ...i, hidden: false, phase: "waiting" } : i));
    if (item.phase !== "unknown") return mark(item.id, "waiting");
    confirm({
      title: "Send this note again?", label: "Send another copy", danger: false,
      text: "The server may have saved the first copy. Check the board before sending another.",
      run: () => mark(item.id, "waiting"),
    });
  }
  // One write at a time, including across lanes. A failed note stays recoverable.
  useEffect(() => {
    const next = queue.find(i => i.phase === "waiting" || i.phase === "held" && !state.revealed && i.tried !== state);
    if (!live || !next || queue.some(i => i.phase === "sending")) return;
    // It was written in confidence and would now appear with a name on it.
    if (next.hidden && state.revealed) return mark(next.id, "held");
    setQueue(q => q.map(i => i.id === next.id ? { ...i, phase: "sending", tried: state } : i));
    void attempt(env.id, "add-card", { columnId: next.columnId, text: next.text, authorsHidden: next.hidden }).then(() => {
      if (line.current.find(i => i.id === next.id)?.cardId) return discard(next.id);
      mark(next.id, "sent");
      // The board normally shows it first. This covers a note that was removed at once.
      setTimeout(() => discard(next.id), PATIENCE_MS);
    }, (err: unknown) => {
      const refused = err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408;
      // Authors were revealed while it was on its way.
      const exposed = errorCode(err) === "authors_revealed";
      if (refused && !exposed) report(refusal("add-card", err.status, err.message) ?? errorText(err));
      // Then the note that looked like this one was someone else's.
      const cardId = line.current.find(i => i.id === next.id)?.cardId;
      if (cardId) {
        setMemory(m => ({ ...m, mine: Object.fromEntries(Object.entries(m.mine).filter(([id]) => id !== cardId)) }));
        setArrived({});
      }
      setQueue(q => q.map(i => i.id === next.id ? { ...i, cardId: undefined, phase: exposed ? "held" : refused ? "refused" : "unknown" } : i));
    });
  }, [env.id, live, queue, state]);

  // Moves and stacks show at once and give way to the board when it agrees.
  const [pending, setPending] = useState<Pending[]>([]);
  const [stack, setStack] = useState<Stack | null>(null);
  const has = (id: string) => state.cards.some(c => c.id === id);
  const waiting = pending.filter(m => !(m.acked && landed(state, m)));
  if (waiting.length !== pending.length) setPending(waiting);
  if (stack) {
    const [a, b] = [stack.cardId, stack.onto].map(id => state.cards.find(c => c.id === id));
    if (!open || !a || !b || a.groupId && a.groupId === b.groupId) setStack(null);
  }

  // Which new notes are yours. Authors are secret until the reveal, so a tab
  // knows only what it sent. The rest may still be yours, from another tab.
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (draft?.exposed && !state.revealed) edit({ ...draft, exposed: false });
    const claimed: Record<string, number> = {};
    for (const card of state.cards) {
      if (seen.cards.some(c => c.id === card.id)) continue;
      const own = queue.find(i => (i.phase === "sending" || i.phase === "sent") && !i.cardId &&
        i.columnId === card.columnId && i.text === card.text && !Object.values(claimed).includes(i.id));
      if (own) claimed[card.id] = own.id;
    }
    const ids = Object.values(claimed);
    if (ids.length) {
      const mine = Object.fromEntries(Object.keys(claimed).map(id => [id, true as const]));
      setMemory(m => ({ ...m, mine: { ...m.mine, ...mine } }));
      setArrived(claimed);
      setQueue(q => q.filter(i => i.phase !== "sent" || !ids.includes(i.id))
        .map(i => ({ ...i, cardId: i.cardId ?? Object.keys(claimed).find(id => claimed[id] === i.id) })));
    }
  }

  const base = useMemo(() => {
    let board = pending.reduce<RetroState>(applyMove, state);
    const onto = stack && board.cards.find(c => c.id === stack.onto);
    if (!stack || !onto) return board;
    const next = board.cards[board.cards.indexOf(onto) + 1]?.id;
    board = applyMove(board, { kind: "card", id: stack.cardId, to: { columnId: onto.columnId, beforeId: next === stack.cardId ? undefined : next } });
    return {
      ...board,
      cards: board.cards.map(c => c.id === stack.cardId || c.id === stack.onto ? { ...c, groupId: UNNAMED } : c),
      groups: [...board.groups, { id: UNNAMED, title: "", columnId: onto.columnId }],
    };
  }, [state, pending, stack]);

  function moveTo(to: Move) {
    const at = to.kind === "card" ? base.cards.find(c => c.id === to.id) : base.groups.find(g => g.id === to.id);
    if (!at || landed(base, to)) return;
    const { columnId, groupId = null, beforeId } = to.to;
    // A lane in your own order has no shared position to drop into.
    if (ranking[at.columnId] && columnId === at.columnId && (to.kind === "group" || groupId === (at as { groupId?: string | null }).groupId)) return;
    if (columnId !== at.columnId && pane !== "actions") setPane(columnId);
    const after = applyMove(base, to);
    const items = laneItems(after, columnId);
    const group = base.groups.find(g => g.id === groupId);
    announce(group ? `In ${group.title}.`
      : `${base.columns.find(c => c.id === columnId)!.title}, ${items.findIndex(i => i.id === to.id) + 1} of ${items.length}.`);
    const move: Pending = { ...to, key: ++sequence.current };
    const drop = () => setPending(all => all.filter(m => m.key !== move.key));
    setPending(all => [...all, move]);
    void (to.kind === "card"
      ? send("move-card", { cardId: to.id, columnId, groupId, beforeId })
      : send("move-group", { groupId: to.id, columnId, beforeId })).then(ok => {
      if (!ok) return drop();
      setPending(all => all.map(m => m.key === move.key ? { ...m, acked: true } : m));
      setTimeout(drop, 2000);
    });
  }

  /** Where a stacked note was, once it has changed lanes and is not grouped yet. */
  const cameFrom = useRef<Destination | null>(null);
  async function nameStack(title: string | null) {
    if (!stack) return true;
    const back = cameFrom.current;
    if (title === null) {
      setStack(null);
      cameFrom.current = null;
      return !back || await send("move-card", { cardId: stack.cardId, ...back });
    }
    const [card, onto] = [stack.cardId, stack.onto].map(id => state.cards.find(c => c.id === id)!);
    if (card.columnId !== onto.columnId) {
      const peers = card.groupId ? state.cards.filter(c => c.groupId === card.groupId) : laneItems(state, card.columnId);
      if (!await send("move-card", { cardId: card.id, columnId: onto.columnId, groupId: null })) return false;
      cameFrom.current = { columnId: card.columnId, groupId: peers.length > 1 ? card.groupId : null, beforeId: peers[peers.findIndex(c => c.id === card.id) + 1]?.id };
    }
    const ok = await send("group-cards", { cardIds: [onto.id, card.id], title });
    if (ok) cameFrom.current = null;
    if (ok) setTimeout(() => setStack(now => now === stack ? null : now), 2000);
    return ok;
  }

  function link(id: string) {
    if (!sources.includes(id) && sources.length >= MAX_SOURCES) return report(`An action item links to ${MAX_SOURCES} notes at most.`);
    // The field must be on screen before it can take focus.
    flushSync(() => {
      setSources(ids => ids.includes(id) ? ids : [...ids, id]);
      setPane("actions");
    });
    actionField.current?.focus();
  }

  const stackTitleRef = useRef<string>(undefined);
  const { drag, start } = useBoardDrag({
    root, view: base, enabled: open && !stack,
    sorted: id => !!ranking[id],
    drop: moveTo, link, show: setPane,
    stack(cardId, onto) {
      stackTitleRef.current = undefined;
      cameFrom.current = null;
      setStack({ cardId, onto });
    },
    lost: () => report("Someone removed what you were holding."),
  });
  const view = drag?.to ? applyMove(base, { ...drag.piece, to: drag.to }) : base;

  // Handlers change every render and readers do not: one object looks up the latest.
  const latest = useRef<Board>(null);
  latest.current = {
    send, move: moveTo, edit, confirm, link, vote: (id, way) => void vote(id, way), grab: start,
    select: id => setSelected(toggle(picked, id)),
    nameStack, stackTitleRef,
  };
  const [board] = useState(() => new Proxy({} as Board, { get: (_, name: string) => latest.current![name as keyof Board] }));
  const facts = JSON.stringify({ columns: view.columns, groups: view.groups, stage: state.stage, revealed: state.revealed, open, live, lead, me: me.id });
  const room = useMemo(() => JSON.parse(facts) as Room, [facts]);

  // Moving between lanes reparents a note. Restore its handle or editor
  // only when the old control vanished and nothing else has taken focus.
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const former = focused.current;
    if (!open || !former || former.isConnected) return;
    if (document.activeElement !== document.body && document.activeElement !== root.current) return;
    const next = [...root.current!.querySelectorAll<HTMLElement>("[data-retro-focus]")]
      .find(el => el.dataset.retroFocus === former.dataset.retroFocus);
    (next?.matches("button,textarea,input") ? next : next?.querySelector("button"))?.focus();
  });
  // A press elsewhere leaves the old place for good.
  useEffect(() => {
    const leave = (e: PointerEvent) => { if (!(e.target as Element).closest("[data-retro-focus]")) focused.current = null; };
    document.addEventListener("pointerdown", leave);
    return () => document.removeEventListener("pointerdown", leave);
  }, []);
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    confirm(null);
    if (document.activeElement === document.body) root.current?.focus();
  }, [open]);

  const told = useRef({ stage: state.stage, revealed: state.revealed });
  useEffect(() => {
    const before = told.current;
    told.current = { stage: state.stage, revealed: state.revealed };
    if (before.stage !== state.stage) announce(`${STAGES[state.stage]}. ${HINTS[state.stage]}`);
    else if (before.revealed !== state.revealed) announce(state.revealed ? "Authors are now visible." : "Authors are now hidden.");
  }, [state.stage, state.revealed]);

  // Lane heads and the side column stick below the bar, whatever height it wraps to.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const el = bar.current!;
    const measure = () => root.current?.style.setProperty("--retro-pinned", `${el.offsetHeight}px`);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const selected = picked.filter(has);
  const stamps = useMemo(() => {
    const byCard = new Map<string, Stamp[]>();
    for (const s of state.stamps) byCard.set(s.cardId, [...byCard.get(s.cardId) ?? [], s]);
    return byCard;
  }, [state.stamps]);
  const rescued = draft && !has(draft.cardId);
  const note = (item: LaneItem["cards"][number], order: string[]) => {
    const stuck = stamps.get(item.id) ?? NO_STAMPS;
    return <Note key={item.id} card={item} order={order} stamps={stuck}
      mine={memory.mine[item.id]} vote={memory.votes[item.id]} draft={draft?.cardId === item.id ? draft : null} busy={!!draft}
      selected={selected.includes(item.id)} selecting={selected.length > 0}
      lifted={drag?.piece.id === item.id} target={drag?.onto === item.id} />;
  };
  const tab = (id: string, label: string, count: number, className?: string, on = pane === id) =>
    <button key={id} type="button" data-pane={id} aria-pressed={on} className={"tt-btn " + (className ?? "")} onClick={() => setPane(id)}>
      {label} <small>{count}</small>
    </button>;

  const followUps = !guest && !!state.fromLastRetro?.length && <FollowUps key="last" items={state.fromLastRetro} />;
  const actions = <Actions key="actions" state={state} field={actionField} sources={sources} setSources={setSources}
    people={env.participants.map(p => safeDisplayName(p.name))} report={report} />;

  return <BoardContext.Provider value={board}><RoomContext.Provider value={room}>
    <div className="retro" ref={root} tabIndex={-1} aria-label="Retrospective board" role="region" data-open={open || undefined} data-dragging={drag ? "" : undefined}
      onFocusCapture={e => {
        if (e.target !== root.current) focused.current = (e.target as HTMLElement).closest<HTMLElement>("[data-retro-focus]");
      }}>
      <BoardMotion root={root} view={view} order={ranking} live={live && !catchUp} calm={calm} ended={!open}
        lifted={drag?.piece.id} posted={id => arrived[id]} />
      <div className="retro-bar" ref={bar}>
        <StageBar timer={state.timer} />
        <div className="retro-tabs" data-btn-group="" role="group" aria-label="Show">
          {tab(pane === "actions" ? state.columns[0]?.id : pane, "Board", state.cards.length, "retro-tab-board", pane !== "actions")}
          {state.columns.map(c => tab(c.id, c.title, state.cards.filter(i => i.columnId === c.id).length, "retro-tab-lane"))}
          {tab("actions", "Actions", state.actionItems.length + (guest ? 0 : state.fromLastRetro?.filter(i => i.status === "open").length ?? 0))}
        </div>
        <div role="alert">{message}</div>
        <span className="sr-only" role="status">{notice}</span>
      </div>
      <div className="retro-body" data-show={pane === "actions" ? "actions" : "board"}>
        <Felt className="retro-felt">
          {seats && <div className="retro-seats" role="group" aria-label="People in the room">{seats}</div>}
          <div className="retro-lanes">
            {state.columns.map(column => {
              const items = laneItems(view, column.id);
              return <Lane key={column.id} column={column} items={items} shown={pane === column.id} storage={`${key}:${column.id}`}
                ranking={ranking[column.id]} enqueue={text => enqueue(column.id, text)} note={note} lifted={drag?.piece.id}
                posted={Object.keys(arrived).findLast(id => state.cards.some(c => c.id === id && c.columnId === column.id))}
                sort={on => setRanking(all => ({
                  ...all,
                  [column.id]: on ? new Map(items.toSorted(rank).flatMap(i => [i.id, ...i.cards.toSorted(rank).map(c => c.id)]).map((id, i) => [id, i])) : undefined,
                }))}>
                {queue.filter(i => i.columnId === column.id && !i.cardId).map(i => <div key={i.id} data-queued={i.id} className="retro-paper retro-queued">
                  <p dir="auto">{i.text}</p>
                  <small role="status">{
                    i.phase === "unknown" ? "Not confirmed. Check the board before you send it again."
                    : i.phase === "refused" ? "Not saved"
                    : (i.phase === "waiting" || i.phase === "held") && !open ? "Not saved. The retro ended first."
                    : i.phase === "held" ? "Not sent. Authors are visible now, so it would show your name."
                    : live || i.phase !== "waiting" ? "Saving…" : "Waiting to reconnect…"}</small>
                  {(i.phase === "refused" || i.phase === "unknown" || i.phase === "held" || i.phase === "waiting" && !open) && <div className="retro-row">
                    {open && <button type="button" className={buttonQuiet} onClick={() => retry(i)}>{i.phase === "held" ? "Send with my name" : "Send again"}</button>}
                    <button type="button" className={buttonQuiet} onClick={() => discard(i.id)}>Discard</button>
                  </div>}
                </div>)}
              </Lane>;
            })}
          </div>
        </Felt>
        <aside className="retro-aside" aria-label="Follow-up">
          {state.stage === 3 ? [actions, followUps] : [followUps, actions]}
        </aside>
      </div>
      {(rescued || open && selected.length > 0) && <div className="retro-dock" data-show={pane === "actions" ? "actions" : undefined}>
        {rescued && <section className="retro-panel">
          <h2>That note was removed. Your draft is still here.</h2>
          <textarea className="tt-input" data-retro-focus={`edit-${draft.cardId}`} aria-label="Recovered note" value={draft.text} maxLength={500} readOnly={!open}
            onChange={e => edit({ ...draft, text: e.target.value })} />
          <div className="retro-row">
            {open && <button type="button" className={buttonPrimary} disabled={!draft.text.trim()} onClick={() => { enqueue(draft.columnId, draft.text); edit(null); }}>Post as new note</button>}
            <button type="button" className={buttonQuiet} onClick={() => edit(null)}>Discard draft</button>
          </div>
        </section>}
        {open && selected.length > 0 && <Grouping selected={selected} state={state} clear={() => setSelected([])} />}
      </div>}
    </div>
    {open && question && <ConfirmDialog title={question.title} action={question.label} danger={question.danger}
      onCancel={() => confirm(null)} onConfirm={() => { confirm(null); question.run(); }}>
      {question.text}
    </ConfirmDialog>}
  </RoomContext.Provider></BoardContext.Provider>;
}

function StageBar({ timer }: { timer: Timer | null }) {
  const { lead, live, open, revealed, stage } = useRoom();
  const { send, confirm } = useBoard();
  const steps = STAGES.map((name, i) => ({ label: `${i + 1} · ${name}`, current: i === stage ? "step" as const : undefined }));
  return <div className="retro-status" data-lead={lead || undefined}>
    {lead ? <div className="retro-stages" data-btn-group="" role="group" aria-label="Stage">
      {steps.map(({ label, current }, i) => <button key={label} type="button" className="tt-btn" aria-current={current} disabled={!live}
        onClick={() => { if (!current) void send("set-stage", { stage: i }); }}>{label}</button>)}
    </div> : <ol className="retro-stages" data-btn-group="" aria-label="Stage">
      {steps.map(({ label, current }) => <li key={label} className="tt-btn" aria-current={current}>{label}</li>)}
    </ol>}
    <p className="retro-hint">{open ? HINTS[stage] : "This retro has ended."}</p>
    <Clock timer={timer} />
    <div className="retro-names" data-tools={lead || undefined}>
      <span>{revealed ? "Authors visible" : "Authors hidden"}</span>
      {lead && (revealed ? <button type="button" className={buttonQuiet} disabled={!live} onClick={() => void send("conceal")}>Hide authors</button> :
        <button type="button" className={buttonQuiet} disabled={!live} onClick={() => confirm({
          title: "Reveal authors?", label: "Reveal to everyone", danger: false,
          text: "Everyone in this room will see who wrote each note. Hiding names later cannot undo what people have seen.",
          run: () => void send("reveal"),
        })}>Reveal authors</button>)}
    </div>
  </div>;
}

function Clock({ timer }: { timer?: Timer | null }) {
  const { lead, live } = useRoom();
  const { send } = useBoard();
  const deadline = useRef<{ rev: number; at: number } | null>(null);
  const face = useRef<HTMLSpanElement>(null);
  const [minutes, setMinutes] = useState(15);
  const [left, setLeft] = useState<number | null>(null);
  const { rev, remainingMs, mode } = timer ?? {};
  useLayoutEffect(() => {
    if (remainingMs === undefined || rev === undefined) return setLeft(null);
    if (mode === "paused") return setLeft(Math.ceil(remainingMs / 1000));
    const proposed = performance.now() + remainingMs;
    const at = deadline.current?.rev === rev ? Math.min(proposed, deadline.current.at) : proposed;
    deadline.current = { rev, at };
    const tick = () => setLeft(Math.max(0, Math.ceil((at - performance.now()) / 1000)));
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [rev, remainingMs, mode]);
  const before = useRef(left);
  useEffect(() => {
    if (before.current && left === 0 && face.current) press(face.current, 1.5);
    before.current = left;
  }, [left]);

  const begin = (mins: number) => void send("timer", { op: "start", durationMs: mins * 60000 });
  if (!timer) return lead ? <div key="idle" className="retro-clock" data-retro-focus="timer">
    <ActionMenu label="Start timer" triggerClassName={buttonQuiet} trigger="Start timer">
      {close => <>
        {[3, 5, 10].map(m => <button key={m} type="button" className={menuItem} disabled={!live} onClick={() => { close(); begin(m); }}>{m} minutes</button>)}
        <form className="retro-minutes" onSubmit={e => { e.preventDefault(); close(); begin(minutes); }}>
          <label>Minutes <input type="number" className="tt-input" required min={1} max={180} value={minutes || ""}
            onKeyDown={e => { if (e.key.startsWith("Arrow")) e.stopPropagation(); }} onChange={e => setMinutes(Number(e.target.value))} /></label>
          <button className={buttonPrimary} disabled={!live}>Start</button>
        </form>
      </>}
    </ActionMenu>
  </div> : null;
  const paused = timer.mode === "paused";
  return <div key="set" className="retro-clock" data-retro-focus="timer" data-up={left === 0 || undefined}>
    {left !== null && <span ref={face}><strong role="timer">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</strong></span>}
    <span role="status">{left === 0 ? "Time’s up" : paused ? "Paused" : ""}</span>
    {lead && <>
      {left !== 0 && <button type="button" className="tt-btn tt-btn-ghost tt-btn-icon" aria-label={paused ? "Resume timer" : "Pause timer"} disabled={!live}
        onClick={() => void send("timer", { op: paused ? "resume" : "pause" })}><TtIcon name={paused ? "play" : "pause"} /></button>}
      <ActionMenu menu label="Timer options" triggerClassName="tt-btn tt-btn-ghost tt-btn-icon" trigger={<TtIcon name="more" />}>
        {close => <>
          <button type="button" className={menuItem} disabled={!live} onClick={() => { close(); void send("timer", { op: "add" }); }}>Add 1 minute</button>
          <button type="button" className={menuItem} disabled={!live} onClick={() => { close(); void send("timer", { op: "clear" }); }}>Clear timer</button>
        </>}
      </ActionMenu>
    </>}
  </div>;
}

function Grouping({ selected, state, clear }: { selected: string[]; state: RetroState; clear: () => void }) {
  const { live } = useRoom();
  const { send } = useBoard();
  const [title, setTitle] = useState("");
  const mixed = new Set(state.cards.filter(c => selected.includes(c.id)).map(c => c.columnId)).size > 1;
  return <form className="retro-panel retro-row" aria-label="Group notes" data-retro-focus={`move-${selected[0]}`} onKeyDown={e => { if (e.key === "Escape") clear(); }} onSubmit={e => {
    e.preventDefault();
    void send("group-cards", { cardIds: selected, title: title.trim() }).then(ok => { if (ok) clear(); });
  }}>
    <span role="status">{selected.length} selected{mixed ? ". Choose notes from one lane." : selected.length < 2 ? ". Choose at least one more." : ""}</span>
    <input id="retro-group-name" className="tt-input" placeholder="Group name" aria-label="Group name" value={title} maxLength={80} onChange={e => setTitle(e.target.value)} />
    <button className={buttonPrimary} disabled={!live || mixed || !title.trim() || selected.length < 2 || selected.length > 50}>Group notes</button>
    <button type="button" className={buttonQuiet} onClick={clear}>Cancel</button>
  </form>;
}

function Lane({ column, items, shown, storage, ranking, posted, sort, enqueue, note, lifted, children }: {
  column: Column; items: LaneItem[]; shown: boolean; storage: string; ranking?: Map<string, number>; posted?: string; sort: (on: boolean) => void;
  enqueue: (text: string) => void; note: (card: LaneItem["cards"][number], order: string[]) => ReactNode; lifted?: string; children: ReactNode[];
}) {
  const { open, live, lead, groups, stage } = useRoom();
  const { send, confirm, link } = useBoard();
  const order = ranking ? NO_IDS : items.map(i => i.id);
  const byRanking = (a: { id: string }, b: { id: string }) => (ranking?.get(a.id) ?? Infinity) - (ranking?.get(b.id) ?? Infinity);
  const count = items.reduce((n, i) => n + i.cards.length, 0);
  const voted = items.length > 1 && items.some(i => i.up + i.down > 0);
  return <section className="retro-lane" data-lane={column.id} data-shown={shown || undefined} aria-label={column.title}>
    <header>
      <h2>{column.title} <small>{count}</small></h2>
      {(voted || ranking) && <ActionMenu menu label={`Sort ${column.title}`} triggerClassName="tt-btn" trigger={<><TtIcon name="sort" size={16} />{ranking ? "By votes" : "Sort"}</>}>
        {close => <>
          <button type="button" className={menuItem} onClick={() => { close(); sort(!ranking); }}>{ranking ? "Show shared order" : "Sort by votes, only for you"}</button>
          {ranking && <button type="button" className={menuItem} onClick={() => { close(); sort(true); }}>Re-sort</button>}
          {lead && <button type="button" className={menuItem} disabled={!live} onClick={() => {
            close();
            confirm({
              title: `Rank ${column.title} for everyone?`, label: "Rank for everyone", danger: false,
              text: "This puts the most-voted notes first on every screen. The order they are in now is lost.",
              run: () => void send("order-by-votes", { columnId: column.id }),
            });
          }}>Rank for everyone</button>}
        </>}
      </ActionMenu>}
    </header>
    {open && <Composer column={column} storage={storage} posted={posted} enqueue={enqueue} />}
    {children}
    {!items.length && !children.length && <p className="retro-empty">
      {open ? <>Nothing here yet. {PROMPTS[column.title]}</> : "No notes"}
    </p>}
    {(ranking ? items.toSorted(byRanking) : items).map(item => {
      const group = groups.find(g => g.id === item.id);
      if (!group) return note(item.cards[0], order);
      const score = item.up - item.down;
      const members = ranking ? NO_IDS : item.cards.map(c => c.id);
      return <section key={group.id} data-group={group.id} data-lifted={lifted === group.id || undefined} className="retro-group" aria-label={group.title || "New group"}>
        {group.id === UNNAMED ? <NameStack first={item.cards[0]} /> : <header>
          <h3>{group.title}</h3>
          {item.up + item.down > 0 && <small title="Votes up minus votes down">{score > 0 ? "+" : ""}{score} {Math.abs(score) === 1 ? "vote" : "votes"}</small>}
          {open && stage === 3 && <button type="button" className="tt-btn tt-btn-quiet retro-act" onClick={() => link(group.id)}>Add action</button>}
          {open && <MoveMenu item={group} order={order}>
            {close => <button type="button" className={menuItem} onClick={() => { close(); link(group.id); }}>Add action</button>}
          </MoveMenu>}
        </header>}
        {(ranking ? item.cards.toSorted(byRanking) : item.cards).map(card => note(card, members))}
      </section>;
    })}
  </section>;
}

function Composer({ column, storage, posted, enqueue }: { column: Column; storage: string; posted?: string; enqueue: (text: string) => void }) {
  const [text, write] = useState(() => recall(storage, ""));
  const field = useRef<HTMLTextAreaElement>(null);
  function change(next: string) {
    write(next);
    keep(storage, next);
  }
  function submit() {
    if (!text.trim()) return;
    enqueue(text.trim());
    change("");
    field.current?.focus();
  }
  function show() {
    const note = document.querySelector(`[data-card="${CSS.escape(posted!)}"]`);
    note?.scrollIntoView({ block: "center" });
    note?.querySelector<HTMLElement>("[data-retro-focus^=move] button")?.focus({ preventScroll: true });
  }
  return <div className="retro-compose">
    <textarea className="tt-input" data-retro-focus={`compose-${column.id}`} rows={1} ref={field} aria-label={`New note in ${column.title}`}
      placeholder="Write a note…" maxLength={500} value={text} onChange={e => change(e.target.value)} onKeyDown={e => {
        if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        submit();
      }} />
    <div className="retro-send">
      <small role="status">{text.length > 400 ? `${500 - text.length} left` : !text && posted
        ? <>Posted. <button type="button" className="retro-show" onClick={show}>Show note</button></> : ""}</small>
      <button type="button" className={buttonPrimary} disabled={!text.trim()} onClick={submit}>Add note</button>
    </div>
  </div>;
}

/** The label on a fresh stack: the first note's words, ready to type over. */
function NameStack({ first }: { first: LaneItem["cards"][number] }) {
  const { live } = useRoom();
  const { nameStack, stackTitleRef } = useBoard();
  const suggested = first.text.split("\n")[0].slice(0, 40).trim();
  const [title, setTitle] = useState(stackTitleRef.current ?? suggested);
  const [sent, setSent] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  // After the drop: a release still in progress would take focus back.
  useEffect(() => {
    const id = setTimeout(() => field.current?.select());
    return () => clearTimeout(id);
  }, []);
  function save() {
    if (sent) return;
    setSent(true);
    void nameStack(title.trim() || suggested).then(ok => { if (!ok) setSent(false); });
  }
  // Only this screen has the stack until it is saved, so leaving it saves it.
  // Focus goes on to the first note's grip.
  return <form className="retro-row" data-retro-focus={`move-${first.id}`} onSubmit={e => { e.preventDefault(); save(); }}
    onBlur={e => { if (live && document.hasFocus() && !e.currentTarget.contains(e.relatedTarget)) save(); }} onKeyDown={e => { if (e.key === "Escape" && !sent) void nameStack(null); }}>
    <input ref={field} className="tt-input" aria-label="Name this group" maxLength={80} value={title} readOnly={sent} onChange={e => setTitle(stackTitleRef.current = e.target.value)} />
    <button className={buttonPrimary} disabled={!live || sent}>Save</button>
    <button type="button" className="tt-btn" disabled={sent} onPointerDown={e => e.preventDefault()} onClick={() => void nameStack(null)}>Undo</button>
  </form>;
}

function FollowUps({ items }: { items: FollowUp[] }) {
  const { open, live } = useRoom();
  const { send } = useBoard();
  const count = (status: FollowUp["status"]) => items.filter(i => i.status === status).length;
  const left = count("open");
  return <section className="retro-panel retro-last" aria-labelledby="retro-last">
    <h2 id="retro-last">From last retro</h2>
    <ul>{items.map(item => <li key={item.id} data-settled={item.status !== "open" || undefined}>
      <p dir="auto">{item.text}</p>
      <small>{item.owner ? `Owner: ${item.owner}` : "Unassigned"}</small>
      {open ? <div data-btn-group="" role="group" aria-label={`Follow up on ${item.text}`}>
        {(["done", "carry"] as const).map(status => <button key={status} type="button" className="tt-btn" disabled={!live}
          aria-pressed={item.status === status} onClick={e => {
            const button = e.currentTarget;
            void send("set-follow-up", { actionId: item.id, status }).then(ok => { if (ok) press(button, 1.12); });
          }}>
          {status === "done" ? "Done" : "Carry forward"}
        </button>)}
      </div> : <small>{{ done: "Done", carry: "Carried forward", open: "Left open" }[item.status]}</small>}
    </li>)}</ul>
    {open && <p className="retro-foot-note" role="status">{left
      ? `${left} still open. Only items you carry forward reach the next retro.`
      : `All settled: ${count("done")} done, ${count("carry")} carried forward.`}</p>}
  </section>;
}

const labelOf = (state: RetroState, id: string) =>
  state.groups.find(g => g.id === id)?.title ?? state.cards.find(c => c.id === id)?.text;

function Sources({ state, ids, change, close }: { state: RetroState; ids: string[]; change: (id: string) => void; close: () => void }) {
  const { live } = useRoom();
  const full = ids.length >= MAX_SOURCES;
  const root = useRef<HTMLFieldSetElement>(null);
  // After the menu that opened this has given focus back.
  useEffect(() => {
    const id = setTimeout(() => root.current?.querySelector<HTMLElement>("input:enabled, button")?.focus());
    return () => clearTimeout(id);
  }, []);
  return <fieldset ref={root} className="retro-sources" onKeyDown={e => { if (e.key === "Escape") close(); }}>
    <legend>Linked notes ({ids.length} of {MAX_SOURCES})</legend>
    <div>{[...state.groups.map(g => ({ id: g.id, label: g.title })), ...state.cards.map(c => ({ id: c.id, label: c.text }))].map(s => <label key={s.id}>
      <input type="checkbox" checked={ids.includes(s.id)} disabled={!live || full && !ids.includes(s.id)} onChange={() => change(s.id)} />
      <span dir="auto">{s.label}</span>
    </label>)}</div>
    <button type="button" className={buttonQuiet} onClick={close}>Close</button>
  </fieldset>;
}

function Actions({ state, field, sources, setSources, people, report }: {
  state: RetroState; field: RefObject<HTMLInputElement | null>; sources: string[]; setSources: (ids: string[]) => void;
  people: string[]; report: (message: string) => void;
}) {
  const { open, live, stage } = useRoom();
  const { send, link } = useBoard();
  const [text, write] = useState("");
  const [owner, assign] = useState("");
  const [saving, setSaving] = useState(false);
  const ids = sources.filter(id => labelOf(state, id) !== undefined);
  const top = open && stage === 3 ? topItems(state) : [];
  return <section className="retro-panel retro-actions" aria-labelledby="retro-actions" data-action-drop={open ? "" : undefined}>
    <h2 id="retro-actions">Action items <small>{state.actionItems.length || ""}</small></h2>
    <datalist id="retro-people">{[...new Set(people)].map(name => <option key={name} value={name} />)}</datalist>
    {open && <form onSubmit={e => {
      e.preventDefault();
      if (saving || !text.trim()) return;
      setSaving(true);
      void send("add-action", { text: text.trim(), owner: owner.trim(), sourceIds: ids }).then(ok => {
        setSaving(false);
        if (!ok) return;
        write("");
        assign("");
        setSources([]);
        field.current?.focus();
      });
    }}>
      <input ref={field} className="tt-input" placeholder="What will change?" aria-label="Action item" maxLength={500} readOnly={saving}
        value={text} onChange={e => write(e.target.value)} />
      {ids.length > 0 && <ul className="retro-chips" aria-label="Linked notes">{ids.map(id => <li key={id}>
        <span dir="auto">{labelOf(state, id)}</span>
        <button type="button" className="tt-btn tt-btn-ghost tt-btn-icon" aria-label={`Unlink ${labelOf(state, id)}`} onClick={() => {
          setSources(ids.filter(i => i !== id));
          field.current?.focus();
        }}><TtIcon name="x" size={16} /></button>
      </li>)}</ul>}
      <div className="retro-row">
        <input className="tt-input" placeholder="Owner" aria-label="Action owner" list="retro-people" maxLength={64} readOnly={saving}
          value={owner} onChange={e => assign(e.target.value)} />
        <button className={buttonPrimary} disabled={!live || saving || !text.trim()}>Add action item</button>
      </div>
    </form>}
    {top.length > 0 && <div className="retro-top">
      <h3>Most votes, no action yet</h3>
      <ol>{top.map(i => <li key={i.id}>
        <span dir="auto">{i.text}</span><small>+{i.score}<span className="sr-only"> votes</span></small>
        <button type="button" className="tt-btn tt-btn-quiet retro-act" aria-label={`Add action for ${i.text}`} onClick={() => link(i.id)}>Add action</button>
      </li>)}</ol>
    </div>}
    {top.length > 0 && state.actionItems.length > 0 && <h3>Agreed</h3>}
    {state.actionItems.length > 0
      ? <ul className="retro-items">{state.actionItems.map(item => <ActionItem key={item.id} item={item} state={state} report={report} />)}</ul>
      : !ids.length && <p className="retro-foot-note">{open ? "Drag a note here, or write what the team will do next." : "No action items"}</p>}
    {!open && state.actionItems.some(i => !i.done) && <p className="retro-foot-note">Open items start the next retro in this space.</p>}
  </section>;
}

function ActionItem({ item, state, report }: { item: Item; state: RetroState; report: (message: string) => void }) {
  const { open, live } = useRoom();
  const { send, confirm } = useBoard();
  const [owner, assign] = useState<string>();
  const [linking, setLinking] = useState(false);
  const actionId = item.id;
  const row = useRef<HTMLLIElement>(null);
  function unlink() {
    setLinking(false);
    row.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
  }
  function save() {
    if (owner === undefined) return;
    if (owner.trim() === item.owner) return assign(undefined);
    void send("set-owner", { actionId, owner: owner.trim() }).then(ok => { if (ok) assign(now => now === owner ? undefined : now); });
  }
  const from = item.sourceIds.map(id => labelOf(state, id)).filter(Boolean);
  return <li ref={row} data-action-item="" data-done={item.done || undefined}>
    <label><input type="checkbox" checked={item.done} disabled={!live}
      onChange={() => void send("set-action-done", { actionId, done: !item.done })} /> <span dir="auto">{item.text}</span></label>
    {open && <ActionMenu menu label={`Options for ${item.text}`} triggerClassName="tt-btn tt-btn-ghost tt-btn-icon" trigger={<TtIcon name="more" />}>
      {close => <>
        <button type="button" className={menuItem} disabled={!state.cards.length} onClick={() => { close(); setLinking(true); }}>Link notes…</button>
        <button type="button" className={menuItem + " tt-menu-item-danger"} disabled={!live} onClick={() => {
          close();
          confirm({
            title: "Delete action item?", text: item.text, label: "Delete item",
            run: () => void send("delete-action", { actionId }),
          });
        }}>Delete action</button>
      </>}
    </ActionMenu>}
    {open ? <div className="retro-owned"><span aria-hidden="true">Owner</span><input className="tt-input retro-owner" aria-label={`Owner of ${item.text}`} placeholder="Add an owner" list="retro-people" maxLength={64}
      value={owner ?? item.owner} onChange={e => assign(e.target.value)} onBlur={save} onKeyDown={e => {
        if (e.key === "Enter") save();
        if (e.key === "Escape") assign(undefined);
      }} /></div> : <small>{item.owner ? `Owner: ${item.owner}` : "Unassigned"}</small>}
    {!open && from.length > 1 ? <details>
      <summary>From {from.length} notes</summary>
      <ul>{from.map((label, i) => <li key={i} dir="auto">{label}</li>)}</ul>
    </details> : from.length > 0 && !linking && <small className={open ? "retro-from" : undefined} title={from.join("\n")}>From “{from[0]}”{from.length > 1 && ` and ${from.length - 1} more`}</small>}
    {linking && open && <Sources state={state} ids={item.sourceIds} close={unlink} change={sourceId => {
      if (!item.sourceIds.includes(sourceId) && item.sourceIds.length >= MAX_SOURCES) return report(`An action item links to ${MAX_SOURCES} notes at most.`);
      void send("link-action", { actionId, sourceId, linked: !item.sourceIds.includes(sourceId) });
    }} />}
  </li>;
}
