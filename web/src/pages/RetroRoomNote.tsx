import { memo, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ActionMenu, MenuDivider, menuItem } from "../components/ActionMenu";
import { buttonPrimary, buttonQuiet } from "../components/Modal";
import { TableIcon } from "../components/TableIcon";
import { TtIcon } from "../components/TtIcon";
import { useCopy } from "../lib/ui";
import { MEANINGS, stickerName } from "./RetroRoomArt";
import { useBoard, useRoom, type Draft, type Vote } from "./RetroRoomBoard";
import { UNNAMED, type Card, type Destination, type Group, type Stamp } from "./RetroRoomModel";
import { Sticker } from "./RetroRoomStickers";

const tool = "tt-btn tt-btn-ghost tt-btn-icon retro-tool";
/** Marks a tool that waits for the pointer or focus on a desk. Touch screens always show it. */
const quiet = " retro-quiet";

/** The grip: drag it, press Alt and an arrow, or open it and choose a place. */
export function MoveMenu({ item, order, waits = false, children }: { item: Group | Card; order: string[]; waits?: boolean; children?: (close: () => void) => ReactNode }) {
  const board = useBoard();
  const { columns, groups } = useRoom();
  const elsewhere = groups.filter(g => g.id !== UNNAMED && g.id !== (item as Card).groupId);
  const isCard = "text" in item;
  const kind = isCard ? "card" : "group";
  const at = order.indexOf(item.id);
  const home: Destination = { columnId: item.columnId, groupId: isCard ? item.groupId : null };
  const go = (to: Destination) => board.move({ kind, id: item.id, to });
  function shift(by: number) {
    if (at < 0 || at + by < 0 || at + by >= order.length) return;
    go({ ...home, beforeId: order[by < 0 ? at - 1 : at + 2] });
  }
  function shortcuts(e: KeyboardEvent) {
    if (!e.altKey || !e.key.startsWith("Arrow")) return;
    // Before the menu sees it: a plain arrow opens the list.
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "ArrowUp" || e.key === "ArrowDown") shift(e.key === "ArrowUp" ? -1 : 1);
    else {
      const lane = columns[columns.findIndex(c => c.id === item.columnId) + (e.key === "ArrowLeft" ? -1 : 1)];
      if (lane) go({ columnId: lane.id, groupId: null });
    }
  }
  return <span className={"retro-grip" + (waits ? quiet : "")} data-retro-focus={`move-${item.id}`} onKeyDownCapture={shortcuts}
    onPointerDown={e => { if (!(e.target as Element).closest("[data-menu]")) board.grab(e, { kind, id: item.id }); }}>
    <ActionMenu menu label={isCard ? "Move note" : "Group options"} triggerTip={isCard ? "Drag, or Alt + arrows" : undefined}
      triggerClassName={tool} trigger={<TtIcon name="grip" />}
      footer={order.length ? undefined : "Show the shared order to move this up or down."}>
      {close => {
        const pick = (label: string, run: () => void, disabled = false) =>
          <button key={label} type="button" className={menuItem} disabled={disabled} onClick={() => { close(); run(); }}>{label}</button>;
        return <>
          {children?.(close)}
          {order.length > 1 && <>
            {pick("Move up", () => shift(-1), at <= 0)}
            {pick("Move down", () => shift(1), at >= order.length - 1)}
          </>}
          {columns.filter(c => c.id !== item.columnId).map(c => pick(`Move to ${c.title}`, () => go({ columnId: c.id, groupId: null })))}
          {isCard && item.groupId && pick("Remove from group", () => go({ columnId: item.columnId, groupId: null }))}
          {isCard && elsewhere.length > 0 && <>
            <MenuDivider />
            {elsewhere.map(g =>
              <button key={g.id} type="button" className={menuItem} onClick={() => { close(); go({ columnId: g.columnId, groupId: g.id }); }}>
                Add to “{g.title}”
              </button>)}
          </>}
        </>;
      }}
    </ActionMenu>
  </span>;
}

export type NoteProps = {
  card: Card;
  order: string[];
  stamps: Stamp[];
  /** This tab sent it. Otherwise its author is not known before the reveal. */
  mine?: boolean;
  vote?: Vote;
  draft: Draft | null;
  /** Another note is being edited. */
  busy: boolean;
  selected: boolean;
  selecting: boolean;
  lifted: boolean;
  target: boolean;
};

// By value: every broadcast is parsed afresh, so no object survives one.
const same = (a: unknown, b: unknown) =>
  Object.is(a, b) || typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b);
const sameProps = (a: NoteProps, b: NoteProps) =>
  (Object.keys(a) as (keyof NoteProps)[]).every(k => same(a[k], b[k]));

export const Note = memo(function Note({ card, order, stamps, mine, vote, draft, busy, selected, selecting, lifted, target }: NoteProps) {
  const board = useBoard();
  const { open, live, lead, stage, revealed, me } = useRoom();
  const copy = useCopy();
  const cardId = card.id;
  const textId = useId();
  const tallyId = useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  const wasEditing = useRef(!!draft);
  useLayoutEffect(() => {
    if (!wasEditing.current && draft) editor.current?.focus();
    wasEditing.current = !!draft;
  }, [draft]);
  const own = revealed ? card.authorId === me : mine;
  const voted = card.up + card.down > 0 || vote === "up" || vote === "down";
  const naming = card.groupId === UNNAMED;
  const remove = () => board.confirm({
    title: own ? "Delete your note?" : lead ? "Remove this note for everyone?" : "Delete this note?",
    label: "Delete note", text: card.text,
    run: () => void board.send(lead ? "moderate-card" : "delete-card", { cardId }),
  });
  function grab(e: PointerEvent<HTMLElement>) {
    // The paper itself is the handle for a mouse. A finger scrolls, and drags by the grip.
    if (e.pointerType !== "mouse" || !open || draft || naming || (e.target as Element).closest("button,a,input,textarea,label,form,[data-menu]")) return;
    board.grab(e, { kind: "card", id: cardId });
  }
  return <article data-card={cardId} data-lifted={lifted || undefined} data-target={target || undefined} data-selected={selected || undefined}
    aria-labelledby={textId} className="retro-paper" onPointerDown={grab}>
    {draft && open ? <form onSubmit={e => {
      e.preventDefault();
      void board.send("edit-card", { cardId, text: draft.text.trim(), authorsHidden: !revealed && !draft.exposed }).then(ok => {
        if (ok) board.edit(now => now === draft ? null : now);
      });
    }} onKeyDown={e => { if (e.key === "Escape") board.edit(null); }}>
      <textarea ref={editor} id={textId} className="tt-input" data-retro-focus={`edit-${cardId}`} aria-label="Edit note" maxLength={500} value={draft.text}
        onChange={e => board.edit({ ...draft, text: e.target.value })} />
      {draft.exposed && <small role="alert">Not saved. Authors are visible now, so it would show your name.</small>}
      <div className="retro-row">
        <button className={buttonPrimary} disabled={!live || !draft.text.trim()}>{draft.exposed ? "Save with my name" : "Save"}</button>
        <button type="button" className={buttonQuiet} onClick={() => board.edit(null)}>Cancel</button>
      </div>
    </form> : <p id={textId} dir="auto">{card.text}</p>}
    {(revealed || card.edited) && <small className="retro-by">
      {revealed && <bdi>{card.authorName || "Author unavailable"}</bdi>}{revealed && card.edited && " · "}{card.edited && "Edited"}
    </small>}
    <Stamps stamps={stamps} />
    {!naming && <div className="retro-foot">
      <span id={tallyId} className="sr-only">{card.up} up, {card.down} down</span>
      <span className={"retro-votes" + (voted || stage === 2 ? "" : quiet)}>
        {(["up", "down"] as const).map(way => <button key={way} type="button" className="tt-btn tt-btn-ghost retro-vote" data-retro-focus={`${way}-${cardId}`} aria-label={`Vote ${way}`} aria-describedby={tallyId}
          aria-pressed={vote === way} disabled={!live} onClick={() => board.vote(cardId, way)}>
          <TtIcon name={way === "up" ? "arrow-u" : "arrow-d"} size={16} />{card[way]}
        </button>)}
      </span>
      {open && <span className="retro-tools">
        <StickerMenu cardId={cardId} stamps={stamps} />
        {(stage === 1 || selecting) && <label className="retro-pick">
          <input type="checkbox" data-retro-focus={`pick-${cardId}`} aria-label="Select for grouping" checked={selected} onChange={() => board.select(cardId)} />
        </label>}
        <MoveMenu item={card} order={order} waits={stage !== 1} />
        {stage === 3 && !card.groupId && <button type="button" className="tt-btn tt-btn-quiet retro-act" onClick={() => board.link(cardId)}>Add action</button>}
        <span data-retro-focus={`more-${cardId}`}><ActionMenu menu label="Note options" triggerClassName={tool} trigger={<TtIcon name="more" />}>
          {close => <>
            <button type="button" className={menuItem} onClick={() => { close(); board.link(cardId); }}>Add action</button>
            <button type="button" className={menuItem} onClick={() => { close(); board.select(cardId); }}>{selected ? "Remove from selection" : "Select for grouping"}</button>
            {selected && <button type="button" className={menuItem} onClick={() => { close(); document.getElementById("retro-group-name")?.focus(); }}>Name the group</button>}
            <button type="button" className={menuItem} onClick={() => { close(); void copy(card.text, "Note copied"); }}>Copy text</button>
            {own !== false && <button type="button" className={menuItem} disabled={busy || !live}
              onClick={() => { close(); board.edit({ cardId, columnId: card.columnId, text: card.text }); }}>{own ? "Edit note" : "Edit if it’s yours"}</button>}
            {(own !== false || lead) && <button type="button" className={menuItem + " tt-menu-item-danger"} disabled={!live} onClick={() => { close(); remove(); }}>{own || lead ? "Delete note" : "Delete if it’s yours"}</button>}
          </>}
        </ActionMenu></span>
      </span>}
    </div>}
  </article>;
}, sameProps);

const pixelKey = "parley:retro-pixel";
const readPixel = () => { try { return localStorage.getItem(pixelKey) === "1"; } catch { return false; } };

/** Into the emptiest of six places, then six more in a second row, a little crooked, as a hand would. */
function scatter(stamps: Stamp[]) {
  // In steps between places, where one step away is far enough.
  const [free] = [.25, .75].flatMap(y => [0, 1, 2, 3, 4, 5].map(i => ({ x: (i + .5) / 6, y })))
    .map(p => ({ ...p, near: Math.min(.8, ...stamps.map(s => Math.hypot((s.x - p.x) * 6, (s.y - p.y) * 2))) }))
    .toSorted((a, b) => b.near - a.near);
  return { x: free.x + (Math.random() - .5) * .03, y: free.y + (Math.random() - .5) * .1, rot: Math.random() * 20 - 10 };
}

function StickerMenu({ cardId, stamps }: { cardId: string; stamps: Stamp[] }) {
  const board = useBoard();
  const { live } = useRoom();
  const [pixel, setPixel] = useState(readPixel);
  return <span className={"retro-seal" + quiet} data-retro-focus={`seal-${cardId}`}>
    <ActionMenu menu label="Stickers" triggerClassName={tool} trigger={<TableIcon name="smile" />}>
      {close => <>
        <div className="retro-tray" role="group" aria-label="Add a sticker">
          {MEANINGS.map(([id]) => {
            const kind = (pixel ? "p-" : "") + id;
            return <button key={id} type="button" title={stickerName(kind)} aria-label={`Add ${stickerName(kind)} sticker`} disabled={!live}
              onClick={() => { close(); void board.send("stamp", { cardId, kind, ...scatter(stamps) }); }}><Sticker kind={kind} /></button>;
          })}
        </div>
        <button type="button" role="menuitemcheckbox" aria-checked={pixel} className={menuItem} onClick={() => {
          setPixel(!pixel);
          try { localStorage.setItem(pixelKey, pixel ? "0" : "1"); } catch { /* This menu only, then. */ }
        }}>Pixel art<span className="retro-tick">{pixel ? "On" : "Off"}</span></button>
        {stamps.length > 0 && <>
          <MenuDivider />
          {stamps.map((s, i) => <button key={s.id} type="button" className={menuItem} onClick={() => {
            close();
            document.querySelector<HTMLElement>(`[data-stamp="${CSS.escape(s.id)}"]`)?.focus();
          }}>Select sticker {i + 1}: {stickerName(s.kind)}</button>)}
        </>}
      </>}
    </ActionMenu>
  </span>;
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));

function Stamps({ stamps }: { stamps: Stamp[] }) {
  const board = useBoard();
  const { live, lead } = useRoom();
  const [chosen, choose] = useState<string>();
  const area = useRef<HTMLDivElement>(null);
  const picked = stamps.find(s => s.id === chosen);
  if (!stamps.length) return null;
  // A facilitator may move anyone's sticker, and nothing says whose is whose.
  const change = (s: Stamp, x: number, y: number) =>
    board.send(lead ? "moderate-stamp" : "move-stamp", { stampId: s.id, x: clamp(x), y: clamp(y) });
  const remove = (s: Stamp) =>
    void (lead ? board.send("moderate-stamp", { stampId: s.id, remove: true }) : board.send("remove-stamp", { stampId: s.id }));
  return <div className="retro-stuck" onKeyDown={e => { if (e.key === "Escape") choose(undefined); }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) choose(undefined); }}>
    <div className="retro-stamps" data-full={stamps.length > 6 || undefined} ref={area}>
      {stamps.map(s => <PlacedSticker key={s.id} stamp={s} area={area} picked={picked === s} disabled={!live}
        choose={() => choose(s.id)} change={change} remove={remove} />)}
    </div>
    {live && picked && <div className="retro-row">
      <span className="sr-only">Drag or use the arrow keys to move.</span>
      <button type="button" className="tt-btn tt-btn-quiet retro-act" onClick={() => void change(picked, picked.x, picked.y)}>Bring forward</button>
      <button type="button" className="tt-btn tt-btn-quiet retro-act" onClick={() => remove(picked)}>Remove sticker</button>
    </div>}
  </div>;
}

/** Held where you put it until your last move is answered, then wherever the board says. */
function PlacedSticker({ stamp: s, area, picked, disabled, choose, change, remove }: {
  stamp: Stamp; area: React.RefObject<HTMLDivElement | null>; picked: boolean; disabled: boolean;
  choose: () => void; change: (s: Stamp, x: number, y: number) => Promise<boolean>; remove: (s: Stamp) => void;
}) {
  const [held, hold] = useState<{ x: number; y: number } | null>(null);
  const at = held ?? s;
  const moves = useRef(0);
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null);
  function to(x: number, y: number) {
    const move = ++moves.current;
    hold({ x: clamp(x), y: clamp(y) });
    // A refusal goes straight back. An acceptance waits a moment for the board to say it.
    void change(s, x, y).then(ok => setTimeout(() => { if (move === moves.current) hold(null); }, ok ? 1000 : 0));
  }
  function keys(e: KeyboardEvent) {
    const by = e.shiftKey ? .2 : .05;
    switch (e.key) {
      case "ArrowUp": to(at.x, at.y - by); break;
      case "ArrowDown": to(at.x, at.y + by); break;
      case "ArrowLeft": to(at.x - by, at.y); break;
      case "ArrowRight": to(at.x + by, at.y); break;
      case "Delete": case "Backspace": remove(s); break;
      default: return;
    }
    e.preventDefault();
  }
  function release(e: PointerEvent<HTMLElement>, commit: boolean) {
    const start = drag.current;
    if (!start || start.pointer !== e.pointerId) return;
    drag.current = null;
    e.currentTarget.style.translate = "";
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!commit || Math.hypot(dx, dy) < 5) return;
    const box = area.current!.getBoundingClientRect();
    to(at.x + dx / box.width, at.y + dy / box.height);
  }
  return <button type="button" data-stamp={s.id} data-retro-focus={`stamp-${s.id}`} className="retro-stamp" title={stickerName(s.kind)} aria-label={stickerName(s.kind)}
    aria-pressed={picked} disabled={disabled}
    style={{ left: at.x * 100 + "%", top: at.y * 100 + "%", transform: `translate(-50%, -50%) rotate(${s.rot}deg)` }}
    onFocus={choose} onClick={choose} onKeyDown={keys}
    onPointerDown={e => {
      if (e.button !== 0) return;
      drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY };
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e => {
      const start = drag.current;
      if (start?.pointer === e.pointerId) e.currentTarget.style.translate = `${e.clientX - start.x}px ${e.clientY - start.y}px`;
    }}
    onPointerCancel={e => release(e, false)} onPointerUp={e => release(e, true)}><Sticker kind={s.kind} /></button>;
}
