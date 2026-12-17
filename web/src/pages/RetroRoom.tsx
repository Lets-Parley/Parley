import {
  createContext, useContext, useEffect, useLayoutEffect, useRef, useState,
  type KeyboardEvent, type PointerEvent, type ReactNode,
} from "react";
import { action, ApiError, errorText, NetworkError } from "../lib/api";
import type { RoomProps } from "../lib/kinds";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { MEANINGS, stickerName } from "./RetroRoomArt";
import { Sticker } from "./RetroRoomStickers";
import "./RetroRoom.css";

type Column = { id: string; title: string };
type Group = Column & { columnId: string };
type Card = {
  id: string; columnId: string; groupId: string | null; text: string;
  up: number; down: number; edited?: boolean; authorId?: string; authorName?: string;
};
type Stamp = { id: string; cardId: string; kind: string; x: number; y: number; rot: number };
type Item = { id: string; text: string; owner: string; sourceIds: string[]; done: boolean };
type FollowUp = Pick<Item, "id" | "text" | "owner"> & { status: "open" | "carry" | "done" };
type Timer = { rev: number; mode: "running" | "paused"; remainingMs: number; durationMs: number };
export type RetroState = {
  columns: Column[]; cards: Card[]; groups: Group[]; stamps: Stamp[]; stage: number;
  revealed: boolean; timer: Timer | null; actionItems: Item[]; fromLastRetro?: FollowUp[];
};

type Draft = { cardId: string; text: string; columnId: string };
type Queued = { id: number; text: string; columnId: string; failure?: "refused" | "unknown" };
type Vote = "up" | "down" | "none";
type Board = {
  state: RetroState; live: boolean; lead: boolean; me: string;
  send: (name: string, body?: object) => Promise<boolean>;
  enqueue: (columnId: string, text: string) => void;
  draft: Draft | null; edit: React.Dispatch<React.SetStateAction<Draft | null>>;
  selected: string[]; select: (ids: string[]) => void;
  votes: Record<string, Vote>; vote: (cardId: string, way: Vote) => void;
  link: (id: string) => void;
  confirm: (question: { title: string; label: string; text: string; run: () => void }) => void;
};
const BoardContext = createContext<Board | null>(null);
function useBoard() {
  return useContext(BoardContext)!;
}
const stages = ["Write", "Group", "Vote", "Decide"];
const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id];

export function RetroRoom(props: RoomProps) {
  return <BoardView key={JSON.stringify([props.env.id, props.me.id, !!props.guest])} {...props} />;
}

function BoardView({ env, me, guest, status = "live" }: RoomProps) {
  const state = env.state as unknown as RetroState;
  const live = !env.endedAt && status === "live";
  const lead = live && !guest && env.facilitatorId === me.id;
  const [question, confirm] = useState<Parameters<Board["confirm"]>[0] | null>(null);
  const [message, report] = useState("");
  const [selected, select] = useState<string[]>([]);
  const [draft, edit] = useState<Draft | null>(null);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [votes, setVotes] = useState<Record<string, Vote>>({});
  const [notice, announce] = useState("");
  const [sources, setSources] = useState<string[]>([]);
  const actionField = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const sending = useRef(false);
  const pendingVotes = useRef(new Set<string>());
  const lastVote = useRef({ cardId: "", way: "", time: 0 });
  const available = useRef(live);
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef(live);
  const focused = useRef<HTMLElement | null>(null);
  // Moving between lanes reparents a note. Restore its handle or editor
  // only when the old control vanished and nothing else has taken focus.
  useLayoutEffect(() => {
    const former = focused.current;
    if (!live || !former || former.isConnected) return;
    if (document.activeElement !== document.body && document.activeElement !== root.current) return;
    const next = Array.from(root.current!.querySelectorAll<HTMLElement>("[data-retro-focus]"))
      .find(el => el.dataset.retroFocus === former.dataset.retroFocus);
    next?.focus();
  });
  useLayoutEffect(() => {
    available.current = live;
    if (previous.current !== live) {
      previous.current = live;
      confirm(null);
      if (document.activeElement === document.body) root.current?.focus();
    }
    return () => { available.current = false; };
  }, [live]);

  async function send(name: string, body: object = {}) {
    if (!available.current) return false;
    report("");
    try {
      try {
        await action(env.id, name, body);
      } catch (err) {
        const transient = err instanceof NetworkError || err instanceof ApiError && (err.status === 429 || err.status >= 500);
        if (name !== "vote" || !transient) throw err;
        await new Promise(resolve => setTimeout(resolve, 600));
        if (!available.current) return false;
        await action(env.id, name, body);
      }
      return true;
    } catch (err) {
      report(errorText(err));
      return false;
    }
  }

  async function vote(cardId: string, way: Vote) {
    const last = lastVote.current;
    const time = Date.now();
    if (pendingVotes.current.has(cardId) || (last.cardId === cardId && last.way === way && time - last.time < 400)) return;
    lastVote.current = { cardId, way, time };
    pendingVotes.current.add(cardId);
    const value = votes[cardId] === way ? "none" : way;
    announce("");
    if (await send("vote", { cardId, value })) {
      setVotes(all => ({ ...all, [cardId]: value }));
      announce(value === "none" ? "Vote taken back." : `Voted ${value}.`);
    }
    pendingVotes.current.delete(cardId);
  }

  function enqueue(columnId: string, text: string) {
    const id = ++sequence.current;
    setQueue(q => [...q, { id, columnId, text }]);
  }
  function retry(item: Queued) {
    const run = () => setQueue(q => q.map(i => i === item ? { ...i, failure: undefined } : i));
    if (item.failure === "unknown") {
      confirm({
        title: "Send this note again?", label: "Send another copy",
        text: "The server may have saved the first copy. Check the board before sending another.", run,
      });
    } else run();
  }
  // One write at a time, including across lanes. A failed note stays recoverable.
  useEffect(() => {
    const next = queue.find(item => !item.failure);
    if (!live || sending.current || !next) return;
    sending.current = true;
    report("");
    void action(env.id, "add-card", { columnId: next.columnId, text: next.text }).then(() => {
      sending.current = false;
      setQueue(q => q.filter(i => i !== next));
    }, (error: unknown) => {
      sending.current = false;
      const refused = error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408;
      if (refused) report(errorText(error));
      setQueue(q => q.map(i => i === next ? { ...i, failure: refused ? "refused" : "unknown" } : i));
    });
  }, [env.id, live, queue]);

  const rescued = draft && !state.cards.some(c => c.id === draft.cardId);
  const context: Board = {
    state, live, lead, me: me.id, send, vote: (id, way) => void vote(id, way), votes, enqueue, draft, edit, confirm, select,
    selected: selected.filter(id => state.cards.some(c => c.id === id)),
    link(id) {
      setSources(ids => ids.includes(id) ? ids : [...ids, id]);
      actionField.current?.focus();
    },
  };
  return <BoardContext.Provider value={context}>
    <div className="retro" ref={root} tabIndex={-1} aria-label="Retrospective board" role="region"
      onFocusCapture={e => {
        if (e.target !== root.current) focused.current = e.target.dataset.retroFocus ? e.target : null;
      }}>
      <StageBar />
      <div role="alert">{message}</div>
      <span className="sr-only" role="status">{notice}</span>
      {!guest && !!state.fromLastRetro?.length && <FollowUps items={state.fromLastRetro} />}
      {rescued && <section className="retro-panel">
        <h3>That note was removed. Your draft is still here.</h3>
        <textarea data-retro-focus={`edit-${draft.cardId}`} aria-label="Recovered note" value={draft.text} maxLength={500} readOnly={!live}
          onChange={e => edit({ ...draft, text: e.target.value })} />
        {live && <div className="retro-row">
          <button disabled={!draft.text.trim()} onClick={() => { enqueue(draft.columnId, draft.text.trim()); edit(null); }}>Post as new note</button>
          <button onClick={() => edit(null)}>Discard draft</button>
        </div>}
      </section>}
      {live && <Grouping />}
      <div className="retro-felt">
        {state.columns.map(column => <Lane key={column.id} column={column}>
          {queue.filter(item => item.columnId === column.id).map(item => (
            <div key={item.id} className="retro-paper">
              <p>{item.text}</p>
              <span role="status">{item.failure === "unknown" ? "Save unconfirmed. Check the board before sending again." : item.failure ? "Not saved" : "Saving…"}</span>
              {live && item.failure && <>
                <button onClick={() => retry(item)}>Send again</button>
                <button onClick={() => setQueue(q => q.filter(i => i !== item))}>Discard</button>
              </>}
            </div>
          ))}
        </Lane>)}
      </div>
      <Actions field={actionField} sources={sources} setSources={setSources} />
    </div>
    {live && question && <ConfirmDialog title={question.title} action={question.label}
      onCancel={() => confirm(null)} onConfirm={() => { confirm(null); question.run(); }}>
      {question.text}
    </ConfirmDialog>}
  </BoardContext.Provider>;
}

function StageBar() {
  const { state, lead, send, confirm } = useBoard();
  return <div className="retro-panel retro-row">
    <div className="retro-row" role="group" aria-label="Stage">
      {stages.map((name, stage) => <button key={name} disabled={!lead || stage === state.stage}
        aria-current={stage === state.stage ? "step" : undefined}
        onClick={() => void send("set-stage", { stage })}>{stage + 1} · {name}</button>)}
    </div>
    <Clock timer={state.timer} />
    <div className="retro-row">
      <span>{state.revealed ? "Authors visible" : "Authors hidden"}</span>
      {lead && (state.revealed ? <button onClick={() => void send("conceal")}>Hide authors</button> :
        <button onClick={() => confirm({
          title: "Reveal authors?", label: "Reveal to everyone",
          text: "Everyone in this room will see who wrote each note. Hiding names later cannot undo what people have seen.",
          run: () => void send("reveal"),
        })}>Reveal authors</button>)}
    </div>
  </div>;
}

function Clock({ timer }: { timer?: Timer | null }) {
  const { send, lead } = useBoard();
  const deadline = useRef<{ rev: number; at: number } | null>(null);
  const [seconds, setSeconds] = useState(300);
  const [left, setLeft] = useState(0);
  const { rev, remainingMs, mode } = timer ?? {};
  useEffect(() => {
    if (remainingMs === undefined || rev === undefined) return;
    if (mode === "paused") {
      setLeft(Math.ceil(remainingMs / 1000));
      return;
    }
    const proposed = performance.now() + remainingMs;
    const at = deadline.current?.rev === rev ? Math.min(proposed, deadline.current.at) : proposed;
    deadline.current = { rev, at };
    const tick = () => setLeft(Math.max(0, Math.ceil((at - performance.now()) / 1000)));
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [rev, remainingMs, mode]);
  return <div className="retro-row">
    {timer && <>
      <strong role="timer">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</strong>
      <span role="status">{!left ? "Time’s up" : timer.mode === "paused" ? "Paused" : ""}</span>
      {lead && <>
        <button onClick={() => void send("timer", { op: timer.mode === "paused" ? "resume" : "pause" })}>
          {timer.mode === "paused" ? "Resume" : "Pause"}
        </button>
        <button onClick={() => void send("timer", { op: "add" })}>+1 min</button>
        <button onClick={() => void send("timer", { op: "clear" })}>Clear timer</button>
      </>}
    </>}
    {lead && !timer && <form className="retro-row" onSubmit={e => {
      e.preventDefault();
      void send("timer", { op: "start", durationMs: seconds * 1000 });
    }}>
      <label><input type="number" required min={10} max={10800} value={seconds || ""}
        onChange={e => setSeconds(Number(e.target.value))} /> seconds</label>
      <button>Start timer</button>
    </form>}
  </div>;
}

function Grouping() {
  const { selected, state, select, send } = useBoard();
  const [title, setTitle] = useState("");
  if (!selected.length) return null;
  const mixed = new Set(state.cards.filter(c => selected.includes(c.id)).map(c => c.columnId)).size > 1;
  return <form className="retro-panel retro-row" onSubmit={e => {
    e.preventDefault();
    void send("group-cards", { cardIds: selected, title: title.trim() }).then(ok => {
      if (!ok) return;
      select([]);
      setTitle("");
    });
  }}>
    {selected.length} selected {mixed && "· Select notes from one lane"}
    <input placeholder="Group name" aria-label="Group name" value={title} maxLength={80} onChange={e => setTitle(e.target.value)} />
    <button disabled={mixed || selected.length < 2 || selected.length > 50}>Group notes</button>
    <button type="button" onClick={() => select([])}>Cancel</button>
  </form>;
}

function rank(a: { up: number; down: number }, b: { up: number; down: number }) {
  return (b.up - b.down) - (a.up - a.down) || b.up - a.up;
}

function laneItems(state: RetroState, columnId: string) {
  const items = new Map<string, { id: string; cards: Card[]; up: number; down: number }>();
  for (const card of state.cards) {
    if (card.columnId !== columnId) continue;
    const id = card.groupId || card.id;
    const item = items.get(id) ?? { id, cards: [], up: 0, down: 0 };
    item.cards.push(card);
    item.up += card.up;
    item.down += card.down;
    items.set(id, item);
  }
  return [...items.values()];
}

function Lane({ column, children }: { column: Column; children: ReactNode }) {
  const { live, lead, state, send, enqueue, link } = useBoard();
  const [ranking, sort] = useState<Map<string, number> | null>(null);
  const sorted = ranking !== null;
  const [text, write] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const items = laneItems(state, column.id);
  const order = sorted ? [] : items.map(i => i.id);
  function rankLocally() {
    const ids = items.toSorted(rank).flatMap(item => [item.id, ...item.cards.toSorted(rank).map(card => card.id)]);
    sort(new Map(ids.map((id, i) => [id, i])));
  }
  function byRanking(a: { id: string }, b: { id: string }) {
    return (ranking?.get(a.id) ?? Infinity) - (ranking?.get(b.id) ?? Infinity);
  }
  if (sorted) items.sort(byRanking);
  function submit() {
    if (!text.trim()) return;
    enqueue(column.id, text.trim());
    write("");
    field.current?.focus();
  }
  return <section className="retro-lane" data-lane={column.id} data-sorted={sorted || undefined} aria-label={column.title}>
    <h2>{column.title} <small>{items.reduce((n, i) => n + i.cards.length, 0)}</small></h2>
    <div className="retro-row">
      <button aria-pressed={sorted} onClick={() => sorted ? sort(null) : rankLocally()}>{sorted ? "Show shared order" : "Sort by votes for me"}</button>
      {sorted && <button onClick={rankLocally}>Re-sort</button>}
      {lead && items.length > 0 && <button onClick={() => void send("order-by-votes", { columnId: column.id })}>Rank for everyone</button>}
    </div>
    {live && <div className="retro-compose">
      <textarea data-retro-focus={`compose-${column.id}`} rows={2} ref={field} aria-label={`New note in ${column.title}`} placeholder="Write a note…" maxLength={500}
        value={text} onChange={e => write(e.target.value)} onKeyDown={e => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          submit();
        }} />
      <button disabled={!text.trim()} onClick={submit}>Add note</button>
    </div>}
    {items.map(item => {
      const group = state.groups.find(g => g.id === item.id);
      if (!group) return <Note key={item.id} card={item.cards[0]} order={order} />;
      const members = sorted ? [] : item.cards.map(c => c.id);
      if (sorted) item.cards.sort(byRanking);
      return <section key={group.id} data-group={group.id} className="retro-group">
        <div className="retro-row">
          <h3>{group.title} · {item.up - item.down} net</h3>
          {live && <>
            <Move item={group} order={order} />
            <button onClick={() => link(group.id)}>Add action</button>
          </>}
        </div>
        {item.cards.map(card => <Note key={card.id} card={card} order={members} />)}
      </section>;
    })}
    {children}
  </section>;
}

type Destination = { columnId: string; groupId?: string | null; beforeId?: string };
function Move({ item, order }: { item: Group | Card; order: string[] }) {
  const { send, state } = useBoard();
  const isCard = "text" in item;
  const at = order.indexOf(item.id);
  const column = state.columns.findIndex(c => c.id === item.columnId);
  const dragged = useRef(false);
  const drag = useRef<{ x: number; y: number; target?: HTMLElement } | null>(null);
  function move({ columnId, groupId = null, beforeId }: Destination) {
    if (!order.length && columnId === item.columnId && (!isCard || groupId === item.groupId)) return;
    if (isCard) void send("move-card", { cardId: item.id, columnId, groupId, beforeId });
    else void send("move-group", { groupId: item.id, columnId, beforeId });
  }
  function shift(direction: number) {
    if (at + direction < 0 || at + direction >= order.length) return;
    move({ columnId: item.columnId, groupId: isCard ? item.groupId : null, beforeId: order[direction < 0 ? at - 1 : at + 2] });
  }
  function shortcuts(e: KeyboardEvent) {
    if (!e.altKey || !e.key.startsWith("Arrow")) return;
    e.preventDefault();
    if (e.key === "ArrowUp" || e.key === "ArrowDown") shift(e.key === "ArrowUp" ? -1 : 1);
    else {
      const lane = state.columns[column + (e.key === "ArrowLeft" ? -1 : 1)];
      if (lane) move({ columnId: lane.id });
    }
  }
  function clearDrag() {
    drag.current?.target?.removeAttribute("data-drop");
    drag.current = null;
  }
  useEffect(() => clearDrag, []);
  function track(e: PointerEvent) {
    const d = drag.current;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
    d.target?.removeAttribute("data-drop");
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const target = hit?.closest<HTMLElement>("[data-card],[data-group],[data-lane]");
    d.target = (!isCard && target?.closest<HTMLElement>("[data-group]")) || target || undefined;
    d.target?.setAttribute("data-drop", "");
    const pane = e.currentTarget.closest<HTMLElement>("[data-main]");
    if (pane) {
      const bounds = pane.getBoundingClientRect();
      if (e.clientY < bounds.top + 48) pane.scrollBy(0, -24);
      else if (e.clientY > bounds.bottom - 48) pane.scrollBy(0, 24);
    }
  }
  function drop(e: PointerEvent) {
    const target = drag.current?.target;
    clearDrag();
    if (!target) return;
    dragged.current = true;
    e.preventDefault();
    const columnId = target.closest<HTMLElement>("[data-lane]")?.dataset.lane;
    const groupId = target.closest<HTMLElement>("[data-group]")?.dataset.group;
    const beforeId = target.dataset.card ?? (isCard ? undefined : groupId);
    if (!columnId || beforeId === item.id) return;
    move({ columnId, groupId, beforeId: target.closest("[data-sorted]") ? undefined : beforeId });
  }
  const options: [string, Destination][] = [
    ...state.columns.map<[string, Destination]>(c => [c.title, { columnId: c.id }]),
  ];
  if (isCard) {
    for (const g of state.groups) options.push([`Group · ${g.title}`, { columnId: g.columnId, groupId: g.id }]);
  }
  return <details className="retro-move">
    <summary data-retro-focus={`move-${item.id}`} onKeyDown={shortcuts} title="Drag, use Alt + arrow keys, or choose a destination"
      onClick={e => { if (dragged.current && e.detail) e.preventDefault(); }}
      onPointerDown={e => {
        dragged.current = false;
        if (e.button !== 0) return;
        drag.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }} onPointerMove={track} onPointerUp={drop} onPointerCancel={clearDrag}>
      Move {isCard ? "note" : "group"}
    </summary>
    <div className="retro-row">
      <button disabled={at <= 0} onClick={() => shift(-1)}>Up</button>
      <button disabled={at >= order.length - 1} onClick={() => shift(1)}>Down</button>
      <select aria-label="Move to" value="" onChange={e => move(options[Number(e.target.value)][1])}>
        <option disabled value="">Move to…</option>
        {options.map(([name], i) => <option value={i} key={i}>{name}</option>)}
      </select>
    </div>
  </details>;
}

function Note({ card, order }: { card: Card; order: string[] }) {
  const { state, live, lead, me, votes, vote, selected, select, send, draft, edit, link, confirm } = useBoard();
  const cardId = card.id;
  const editing = draft?.cardId === cardId;
  const editor = useRef<HTMLTextAreaElement>(null);
  const wasEditing = useRef(editing);
  useLayoutEffect(() => {
    if (!wasEditing.current && editing) editor.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const mayEdit = !state.revealed || card.authorId === me;
  const remove = (moderate: boolean) => confirm({
    title: moderate ? "Remove this note for everyone?" : "Delete your note?",
    label: "Delete note", text: card.text,
    run: () => void send(moderate ? "moderate-card" : "delete-card", { cardId }),
  });
  return <article data-card={cardId} className="retro-paper">
    {editing && live ? <form onSubmit={e => {
      e.preventDefault();
      void send("edit-card", { cardId, text: draft.text.trim() }).then(ok => {
        if (ok) edit(current => current === draft ? null : current);
      });
    }}>
      <textarea ref={editor} data-retro-focus={`edit-${cardId}`} aria-label="Edit note" maxLength={500} value={draft.text}
        onChange={e => edit({ ...draft, text: e.target.value })} />
      <div className="retro-row">
        <button disabled={!draft.text.trim()}>Save changes</button>
        <button type="button" onClick={() => edit(null)}>Cancel edit</button>
      </div>
    </form> : <p dir="auto">{card.text}</p>}
    {card.edited && <small>Edited </small>}
    {state.revealed && <small><bdi>{card.authorName || "Author unavailable"}</bdi></small>}
    <Stickers cardId={cardId} />
    <div className="retro-row">
      {(["up", "down"] as const).map(way => <button key={way} aria-label={`Vote ${way}`}
        aria-pressed={votes[cardId] === way} disabled={!live} onClick={() => vote(cardId, way)}>
        {way === "up" ? "↑" : "↓"} {card[way]}
      </button>)}
      <span>{card.up - card.down} net</span>
      {live && <>
        <label><input type="checkbox" checked={selected.includes(cardId)}
          onChange={() => select(toggle(selected, cardId))} /> Group</label>
        <Move item={card} order={order} />
        <details><summary>More</summary>
          <div className="retro-row">
            <button onClick={() => link(cardId)}>Add action</button>
            {mayEdit && <>
              <button disabled={!!draft} onClick={() => edit({ cardId, columnId: card.columnId, text: card.text })}>Edit note</button>
              <button onClick={() => remove(false)}>Delete my note</button>
            </>}
            {lead && <button onClick={() => remove(true)}>Remove as facilitator</button>}
          </div>
        </details>
      </>}
    </div>
  </article>;
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));

function Stickers({ cardId }: { cardId: string }) {
  const { state, send, live, lead } = useBoard();
  const stamps = state.stamps.filter(s => s.cardId === cardId);
  const [chosen, choose] = useState<string>();
  const [pixel, setPixel] = useState(false);
  const selected = stamps.find(s => s.id === chosen);
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const [moderating, moderateMoves] = useState(false);
  function change(s: Stamp, x: number, y: number, moderate = false) {
    void send(moderate ? "moderate-stamp" : "move-stamp", { stampId: s.id, x: clamp(x), y: clamp(y) });
  }
  function remove(s: Stamp, moderate = false) {
    if (moderate) void send("moderate-stamp", { stampId: s.id, remove: true });
    else void send("remove-stamp", { stampId: s.id });
  }
  function keys(e: KeyboardEvent, s: Stamp) {
    const delta = e.shiftKey ? .2 : .05;
    const moderate = lead && (e.altKey || moderating);
    switch (e.key) {
      case "ArrowUp": change(s, s.x, s.y - delta, moderate); break;
      case "ArrowDown": change(s, s.x, s.y + delta, moderate); break;
      case "ArrowLeft": change(s, s.x - delta, s.y, moderate); break;
      case "ArrowRight": change(s, s.x + delta, s.y, moderate); break;
      case "f": change(s, s.x, s.y, moderate); break;
      case "Delete": remove(s, moderate); break;
      default: return;
    }
    e.preventDefault();
  }
  return <>
    {!!stamps.length && <div className="retro-stamps" ref={area}>
      {stamps.map(s => <button key={s.id} className="retro-stamp" title={stickerName(s.kind)}
        aria-label={stickerName(s.kind)} aria-pressed={selected === s} disabled={!live}
        style={{ left: s.x * 100 + "%", top: s.y * 100 + "%", transform: `translate(-50%, -50%) rotate(${s.rot}deg)` }}
        onKeyDown={e => keys(e, s)} onClick={e => {
          if (!dragged.current || !e.detail) choose(selected === s ? undefined : s.id);
        }}
        onPointerDown={e => {
          if (e.button !== 0) return;
          dragged.current = false;
          drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerCancel={() => { drag.current = null; }}
        onPointerUp={e => {
          const start = drag.current;
          if (!start || start.pointer !== e.pointerId) return;
          drag.current = null;
          const dx = e.clientX - start.x;
          const dy = e.clientY - start.y;
          if (Math.hypot(dx, dy) < 5) return;
          dragged.current = true;
          const b = area.current!.getBoundingClientRect();
          change(s, s.x + dx / b.width, s.y + dy / b.height, lead && (e.altKey || moderating));
        }}><Sticker kind={s.kind} /></button>)}
    </div>}
    {live && stamps.length > 1 && <select aria-label="Choose a sticker" value={selected?.id ?? ""}
      onChange={e => choose(e.target.value)}>
      <option value="">Choose a sticker…</option>
      {stamps.map((s, i) => <option key={s.id} value={s.id}>{i + 1} · {stickerName(s.kind)}</option>)}
    </select>}
    {live && selected && <div className="retro-row">
      <span>{stickerName(selected.kind)} · Drag or use arrow keys to move.</span>
      <button onClick={() => change(selected, selected.x, selected.y, lead && moderating)}>Bring forward</button>
      <button onClick={() => remove(selected)}>Remove sticker</button>
      {lead && <>
        <label><input type="checkbox" checked={moderating} onChange={e => moderateMoves(e.target.checked)} /> Move as facilitator</label>
        <button onClick={() => remove(selected, true)}>Remove sticker as facilitator</button>
      </>}
    </div>}
    {live && <details><summary>Stickers</summary>
      <label><input type="checkbox" checked={pixel} onChange={e => setPixel(e.target.checked)} /> Pixel art</label>
      <div className="retro-row">
        {MEANINGS.map(([id]) => {
          const kind = (pixel ? "p-" : "") + id;
          return <button key={id} title={stickerName(kind)} aria-label={`Add ${stickerName(kind)} sticker`}
            onClick={() => void send("stamp", { cardId, kind, x: (stamps.length % 6 + .5) / 6, y: stamps.length < 6 ? .25 : .75, rot: 0 })}>
            <Sticker kind={kind} />
          </button>;
        })}
      </div>
    </details>}
  </>;
}

function FollowUps({ items }: { items: FollowUp[] }) {
  const { live, send } = useBoard();
  return <section className="retro-panel">
    <h2>From last retro</h2>
    {items.map(item => <div className="retro-row" key={item.id}>
      <span>{item.text}</span>
      <small>{item.owner || "Unassigned"}</small>
      {(["done", "carry"] as const).map(status => <button key={status} disabled={!live}
        aria-pressed={item.status === status} onClick={() => void send("set-follow-up", { actionId: item.id, status })}>
        {status === "done" ? "Done" : "Carry forward"}
      </button>)}
    </div>)}
  </section>;
}

function Sources({ ids, change }: { ids: string[]; change: (id: string) => void }) {
  const { state, live } = useBoard();
  const sources = [
    ...state.groups.map(g => ({ id: g.id, label: g.title })),
    ...state.cards.map(c => ({ id: c.id, label: c.text })),
  ];
  if (!sources.length || (!live && !ids.length)) return null;
  return <details>
    <summary>Linked notes and groups ({ids.length})</summary>
    {sources.map(s => live ? <label key={s.id} className="retro-row">
      <input type="checkbox" checked={ids.includes(s.id)} disabled={ids.length >= 12 && !ids.includes(s.id)}
        onChange={() => change(s.id)} />
      <span>{s.label}</span>
    </label> : ids.includes(s.id) && <p key={s.id}>{s.label}</p>)}
  </details>;
}

function Actions({ field, sources, setSources }: {
  field: React.RefObject<HTMLInputElement | null>; sources: string[]; setSources: (ids: string[]) => void;
}) {
  const { live, state, send } = useBoard();
  const [text, write] = useState("");
  const [owner, assign] = useState("");
  const [saving, setSaving] = useState(false);
  const ids = sources.filter(id => state.groups.some(g => g.id === id) || state.cards.some(c => c.id === id));
  return <section className="retro-panel">
    <h2>Action items</h2>
    {live && <form onSubmit={e => {
      e.preventDefault();
      setSaving(true);
      void send("add-action", { text: text.trim(), owner: owner.trim(), sourceIds: ids }).then(ok => {
        setSaving(false);
        if (!ok) return;
        write("");
        assign("");
        setSources([]);
      });
    }}>
      <div className="retro-row">
        <input ref={field} placeholder="What will change?" aria-label="Action item" maxLength={500} readOnly={saving}
          value={text} onChange={e => write(e.target.value)} />
        <input placeholder="Owner (optional)" aria-label="Action owner" maxLength={64} readOnly={saving}
          value={owner} onChange={e => assign(e.target.value)} />
        <button disabled={saving || !text.trim() || ids.length > 12}>Add action item</button>
      </div>
      <Sources ids={ids} change={id => setSources(toggle(ids, id))} />
    </form>}
    {state.actionItems.map(item => <ActionItem item={item} key={item.id} />)}
  </section>;
}

function ActionItem({ item }: { item: Item }) {
  const { send, live, confirm } = useBoard();
  const [owner, assign] = useState<string>();
  const actionId = item.id;
  return <div className="retro-item">
    <div className="retro-row">
      <label><input type="checkbox" checked={item.done} disabled={!live}
        onChange={() => void send("set-action-done", { actionId, done: !item.done })} /> {item.text}</label>
      {live ? <>
        <form className="retro-row" onSubmit={e => {
          e.preventDefault();
          void send("set-owner", { actionId, owner: owner?.trim() ?? item.owner }).then(ok => {
            if (ok) assign(current => current === owner ? undefined : current);
          });
        }}>
          <input aria-label={`Owner of ${item.text}`} placeholder="Unassigned" maxLength={64}
            value={owner ?? item.owner} onChange={e => assign(e.target.value)} />
          <button disabled={owner === undefined}>Save owner</button>
        </form>
        <button onClick={() => confirm({
          title: "Delete action item?", text: item.text, label: "Delete item",
          run: () => void send("delete-action", { actionId }),
        })}>Delete action</button>
      </> : <span>{item.owner || "Unassigned"}</span>}
    </div>
    <Sources ids={item.sourceIds} change={sourceId =>
      void send("link-action", { actionId, sourceId, linked: !item.sourceIds.includes(sourceId) })} />
  </div>;
}
