import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type RefObject, type TouchEvent } from "react";
import { Background, Controls, ReactFlow, useReactFlow, useViewportStore, type AriaLabelConfig, type CoordinateExtent, type FitViewOptions, type ReactFlowInstance, type Viewport } from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import "./BoardRoom.css";
import { BoardList } from "./BoardList";
import { ActionMenu, menuItem } from "../components/ActionMenu";
import { Felt } from "../components/Felt";
import { buttonDanger, buttonPrimary, buttonQuiet, Modal } from "../components/Modal";
import { TtIcon } from "../components/TtIcon";
import { safeDisplayName } from "../lib/displayName";
import type { RoomProps } from "../lib/kinds";
import { SEAT_EMOTES, type BoardElement, type BoardState, type SeatEmote } from "../lib/socket";
import { EMOTE_LABELS } from "../lib/throws";
import { useCopy, useMediaQuery, useToast } from "../lib/ui";
import { BoardHistoryTools, DeletedItems } from "./BoardHistoryTools";
import { BoardFormat } from "./BoardFormat";
import { BoardCursors } from "./BoardCursors";
import { colorOf, createEdits, MAX_COORD, MAX_TEXT, sectionAt, useBoardNavigationGuard, type Clash, type Edit, type Edits } from "./BoardRoomEdits";
import { createFlow, type BoardEdge, type BoardNode } from "./BoardRoomFlow";
import { BoardRelationships } from "./BoardRelationships";
import { Arrow, Art, Note, Outline, Preview, Section, Shape, Sticker, Text } from "./BoardRoomNodes";

// Outside the component: React Flow rebuilds every node when these change identity.
const nodeTypes = { note: Note, text: Text, shape: Shape, sticker: Sticker, section: Section };
const edgeTypes = { arrow: Arrow };
// Clear of the zoom buttons at the foot of the canvas, and of the tools at its left or, on a phone, under them.
const FIT: FitViewOptions = { padding: { left: "68px", right: "4%", top: "16px", bottom: "72px" }, maxZoom: 1 };
const PHONE_FIT: FitViewOptions = { padding: { x: "4%", top: "16px", bottom: "128px" }, maxZoom: 1 };
const EXTENT: CoordinateExtent = [[-MAX_COORD, -MAX_COORD], [MAX_COORD, MAX_COORD]];
const ARMED_MS = 3000;
const SLOW = "Saving is slow. Retrying…";
const DELETE_KEYS = ["Backspace", "Delete"];
const VIEW_LABELS: Partial<AriaLabelConfig> = {
  "node.a11yDescription.default": "Enter selects. For an item with text, Enter again opens it.",
  "edge.a11yDescription.default": "Enter selects the arrow. Enter again opens its label.",
  "controls.ariaLabel": "Zoom",
  "controls.zoomIn.ariaLabel": "Zoom in",
  "controls.zoomOut.ariaLabel": "Zoom out",
  "controls.fitView.ariaLabel": "Show the whole board",
};
const LABELS: Partial<AriaLabelConfig> = {
  ...VIEW_LABELS,
  "node.a11yDescription.default": "Enter selects. For an item with text, Enter again opens it. Arrow keys move it once it is selected.",
  "node.a11yDescription.ariaLiveMessage": ({ direction }) => `Moved ${direction}`,
};

/** Keeps the whole board in view as the canvas changes size, until someone moves it themselves or while it is on an open text. */
function Refit({ moved, back, fit }: { moved: RefObject<boolean>; back: RefObject<Viewport | null>; fit: FitViewOptions }) {
  const { fitView } = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  useEffect(() => {
    if (width && height && !moved.current && !back.current) void fitView(fit);
  }, [width, height, moved, back, fit, fitView]);
  // Unmounted when the board is emptied: the next element starts a fresh view.
  useEffect(() => () => { moved.current = false; }, [moved]);
  return null;
}

/** Dots a step apart, a wider step the farther out: at any zoom they are 20 to 40 pixels apart. */
function Grid() {
  const gap = useViewportStore((s) => 20 * 2 ** Math.ceil(-Math.log2(s.transform[2])));
  return <Background gap={gap} size={gap / 11} />;
}

function listPosition(elements: BoardElement[], section: BoardElement | undefined, w: number, h: number) {
  const columns = section ? Math.max(1, Math.floor((section.w - 16) / (w + 12))) : 4;
  const rows = section ? Math.max(1, Math.floor((section.h - 48) / (h + 12))) : Infinity;
  for (let i = 0; i < columns * rows; i++) {
    const x = (section?.x ?? 0) + 16 + (i % columns) * (w + 12);
    const y = (section?.y ?? 0) + 48 + Math.floor(i / columns) * (h + 12);
    if (!elements.some((e) => e !== section && e.type !== "arrow" && e.x < x + w && e.y < y + h && x < e.x + e.w && y < e.y + e.h)) return { x, y };
  }
  const offset = elements.filter((e) => e.parentId === section?.id).length % 8 * 16;
  return { x: section!.x + 16 + offset, y: section!.y + 48 + offset };
}

const TOOLS = {
  note: { type: "note", w: 180, h: 140 },
  text: { type: "text", w: 240, h: 60, props: { size: "m" } },
  shape: { type: "shape", w: 170, h: 140 },
  section: { type: "section", w: 500, h: 360, props: { color: "blue" } },
  sticker: { type: "sticker", w: 72, h: 72 },
};
type Tool = { tool: keyof typeof TOOLS; props?: Record<string, string> };
const KINDS = [["rect", "Rectangle"], ["ellipse", "Ellipse"], ["diamond", "Diamond"]];
const railButton = "tt-btn tt-btn-ghost tt-btn-icon";
const ALT_ARROWS: Record<string, [number, number]> = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] };

/** What the picked tool adds, at the pointer. It is moved by hand: nothing else is drawn again for it. */
function Held({ tool, props }: Tool) {
  const zoom = useViewportStore((s) => s.transform[2]);
  const piece = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const canvas = piece.current!.parentElement!;
    const follow = ({ target, clientX, clientY }: PointerEvent) => {
      const { x, y } = canvas.getBoundingClientRect();
      piece.current!.hidden = !(target as Element).matches(".react-flow__pane");
      piece.current!.style.translate = `${clientX - x}px ${clientY - y}px`;
    };
    const leave = () => { piece.current!.hidden = true; };
    canvas.addEventListener("pointermove", follow);
    canvas.addEventListener("pointerleave", leave);
    return () => { canvas.removeEventListener("pointermove", follow); canvas.removeEventListener("pointerleave", leave); };
  }, []);
  const { type, w, h, props: own } = TOOLS[tool] as { type: string; w: number; h: number; props?: Record<string, string> };
  return (
    <div ref={piece} className="board-preview" aria-hidden hidden style={{ width: w, height: h, transform: `scale(${zoom}) translate(-50%, -50%)` }}>
      <Preview type={type} props={{ ...own, ...props }} />
    </div>
  );
}

/** A touch on a note is a drag to the library, which keeps it from the canvas. Two fingers are a pinch wherever they land. */
function passPinch(e: TouchEvent<HTMLElement>) {
  const { target, touches, changedTouches, targetTouches, type } = e.nativeEvent;
  const canvas = e.currentTarget.querySelector(".react-flow__renderer");
  if (!canvas || !(target as Element).closest(".nopan") || (type === "touchstart" && touches.length < 2)) return;
  canvas.dispatchEvent(new window.TouchEvent(type, { cancelable: true, touches: [...touches], targetTouches: [...targetTouches], changedTouches: [...changedTouches] }));
}

/** The whiteboard: notes, text, shapes and stickers, placed and moved together. */
export function BoardRoom({ env, me, seats, cursors, deletedItemsOpen, onCloseDeletedItems, status = "live" }: RoomProps) {
  const { frozen, disabled } = env.state as unknown as BoardState;
  const say = useToast();
  const copy = useCopy();
  const [edits] = useState(() => createEdits(env, me.id, say));
  const view = useSyncExternalStore(edits.subscribe, edits.get);
  useLayoutEffect(() => edits.sync(env, status), [edits, env, status]);
  useEffect(() => edits.start(), [edits]);

  const lead = env.facilitatorId === me.id;
  const mayChange = !disabled && env.endedAt === null && (!frozen || lead);
  const isActive = mayChange && status === "live" && !view.historyBusy;
  const isMine = (el: BoardElement) => isActive && (lead || el.authorId === me.id);
  const { elements, batches, selected, edit, clashes, halted } = view;
  const unanswered = batches.filter((b) => b.version === undefined);
  const isUnconfirmed = halted !== null || (status !== "live" && unanswered.length > 0);
  const waiting = new Set(unanswered.flatMap((b) => b.ops.filter((op) => isUnconfirmed || op.op === "text").map((op) => op.id)));
  if (edit && edit.text !== edit.saved) waiting.add(edit.id);

  const dirty = unanswered.length > 0 || view.held.size > 0 || clashes.length > 0 || (!!edit && edit.text !== edit.saved);
  useBoardNavigationGuard(dirty);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const signature = (el: BoardElement) => {
    const person = env.participants.find((p) => p.userId === el.authorId);
    return person && { name: safeDisplayName(person.name), guest: person.guest };
  };
  const ownerOf = (el: BoardElement) => {
    const author = el.authorId === me.id ? undefined : env.participants.find((p) => p.userId === el.authorId);
    return author && `${safeDisplayName(author.name)}${author.guest ? " (guest)" : ""}'s ${el.type}`;
  };

  const [toFlow] = useState(createFlow);
  const { nodes, edges } = toFlow(elements, (el) => ({
    selected: selected.has(el.id),
    mayMove: isActive,
    mayEdit: isMine(el),
    open: edit?.id === el.id,
    signature: el.type === "note" ? signature(el) : undefined,
    mark: waiting.has(el.id) ? (isUnconfirmed ? "Not confirmed" : "Unsaved") : selected.has(el.id) ? ownerOf(el) : undefined,
  }));

  const root = useRef<HTMLElement>(null);
  const flow = useRef<ReactFlowInstance<BoardNode, BoardEdge>>(null);
  const moved = useRef(false);
  // On an empty board the library would keep its first fit for whatever is put down first, and move the view under it.
  const [hadAny, setHadAny] = useState(elements.length > 0);
  /** Where the view was before an open text or a draft moved it. */
  const back = useRef<Viewport>(null);
  /** Whether the board was last worked by pointer: a key pressed then is no sign of someone finding their way by keyboard. */
  const byPointer = useRef(false);
  const onMoved = () => { moved.current = true; back.current = null; };
  const focus = (selector: string) => root.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  function focusBoard() {
    root.current?.querySelector(".react-flow")?.toggleAttribute("data-quiet", byPointer.current);
    focus(".react-flow, .board-list");
  }
  function focusArrow(id: string) {
    requestAnimationFrame(() => {
      if (!edits.get().selected.has(id)) return;
      const edge = root.current?.querySelector<SVGElement>(`.react-flow__edge[data-id="${id}"]`);
      if (edge) edge.focus({ preventScroll: true });
      else focusBoard();
    });
  }

  const picked = elements.filter((el) => selected.has(el.id));
  const [one] = picked;
  const isWordy = picked.length === 1 && one.type !== "sticker";
  const doomed = picked.filter(isMine);

  const isPhone = useMediaQuery("(max-width: 760px)");
  const [list, setList] = useState(isPhone);
  const [viewport, saveViewport] = useState<Viewport>();
  const fit = isPhone ? PHONE_FIT : FIT;

  // What throws work away takes two presses: the first asks.
  const [help, setHelp] = useState(false);
  const [armed, setArmed] = useState("");
  const armTimer = useRef(0);
  useEffect(() => () => clearTimeout(armTimer.current), []);
  function isSure(what: string) {
    clearTimeout(armTimer.current);
    setArmed(armed === what ? "" : what);
    armTimer.current = window.setTimeout(() => setArmed(""), ARMED_MS);
    return armed === what;
  }
  const doomedIds = doomed.map((el) => el.id);
  const affected = doomedIds.length ? edits.impact(doomedIds) : [];
  const arrows = affected.filter((el) => el.type === "arrow" && !doomedIds.includes(el.id)).length;
  const ungrouped = affected.length - doomedIds.length - arrows;
  const question = JSON.stringify([doomedIds, affected.map((el) => [el.id, el.gen, el.geoRev, el.textRev, el.styleRev])]);
  const hasCard = isUnconfirmed && halted?.kind !== "busy";
  const pendingTexts = new Map<string, string>();
  if (hasCard) {
    for (const batch of unanswered) {
      for (const op of batch.ops) if (op.text !== undefined) pendingTexts.set(op.id, op.text);
    }
    if (edit && !edit.readOnly) pendingTexts.set(edit.id, edit.text);
  }
  const pendingText = [...pendingTexts.values()].filter(Boolean).join("\n\n");
  // It was asked about something else.
  useEffect(() => setArmed(""), [question, hasCard]);
  const isDeleting = armed === question;

  /** Moves the view, if it has to, until this is near enough to read and clear of the cards. */
  function show(selector: string) {
    const at = root.current?.querySelector(selector)?.getBoundingClientRect();
    if (!at || !flow.current) return;
    const canvas = root.current!.querySelector(".react-flow")!.getBoundingClientRect();
    const bottom = root.current!.querySelector(".board-card")?.getBoundingClientRect().top ?? canvas.bottom;
    const { getViewport, setViewport, screenToFlowPosition } = flow.current;
    const now = getViewport();
    const isFar = now.zoom < 0.75;
    if (!isFar && at.top >= canvas.top && at.bottom <= bottom && at.left >= canvas.left && at.right <= canvas.right) return;
    const zoom = isFar ? 1 : now.zoom;
    const height = (at.height * zoom) / now.zoom;
    const { x, y } = screenToFlowPosition({ x: at.x + at.width / 2, y: at.y });
    // Its top edge, if there is no room for all of it.
    const top = Math.max(16, (bottom - canvas.top - height) / 2);
    back.current ??= now;
    void setViewport({ x: canvas.width / 2 - x * zoom, y: top - y * zoom, zoom });
  }
  const [unsaved] = hasCard ? waiting : [];
  const about = clashes[0]?.id ?? unsaved;
  const shown = edit ? "[data-open]" : about ? `[data-id="${about}"]` : "";
  const shownId = `${about ?? ""} ${edit?.id ?? ""}`;
  useEffect(() => {
    // Once it has grown to its text.
    const timer = setTimeout(() => {
      if (shown) show(shown);
      else if (back.current) {
        void flow.current?.setViewport(back.current);
        back.current = null;
      }
    });
    return () => clearTimeout(timer);
  }, [shown, shownId]);

  /** The place nearest the middle of the view where nothing is. */
  function findRoom(w: number, h: number, section: boolean) {
    const box = root.current!.querySelector(".react-flow")!.getBoundingClientRect();
    const { screenToFlowPosition } = flow.current!;
    const from = screenToFlowPosition({ x: box.x + (isPhone ? 0 : 60), y: box.y });
    const to = screenToFlowPosition({ x: box.right, y: box.bottom - (isPhone ? 120 : 64) });
    const [midX, midY] = [Math.round((from.x + to.x - w) / 2), Math.round((from.y + to.y - h) / 2)];
    const step = Math.max(24, (to.x - from.x) / 40);
    const places = [{ x: midX, y: midY, far: 0 }];
    for (let x = from.x + 12; x + w + 12 <= to.x; x += step) {
      for (let y = from.y + 12; y + h + 12 <= to.y; y += step) places.push({ x: Math.round(x), y: Math.round(y), far: Math.hypot(x - midX, y - midY) });
    }
    places.sort((a, b) => a.far - b.far);
    const hits = (x: number, y: number) => elements.some((el) => (section || el.type !== "section") && el.type !== "arrow" && el.x < x + w + 8 && x < el.x + el.w + 8 && el.y < y + h + 8 && y < el.y + el.h + 8);
    const free = places.find(({ x, y }) => !hits(x, y));
    if (free) return free;
    // Full: at least not squarely on top of the last one.
    let [x, y] = [midX, midY];
    while (elements.some((el) => el.x === x && el.y === y)) [x, y] = [x + 24, y + 24];
    return { x, y };
  }
  function add({ tool, props }: Tool, at?: { x: number; y: number }) {
    // Put by hand on an empty board, it stays there.
    if (at && !elements.length) moved.current = true;
    const { w, h, ...rest } = TOOLS[tool];
    if (list) {
      const section = picked.length === 1 && one.type === "section" && tool !== "section" ? one : undefined;
      edits.create({ props, ...rest, ...listPosition(elements, section, w, h), w, h, parentId: section?.id });
      return;
    }
    const { x, y } = at ? { x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2) } : findRoom(w, h, tool === "section");
    const parentId = tool !== "section" && sectionAt(elements, x + w / 2, y + h / 2);
    const id = edits.create({ props, ...rest, x, y, w, h, ...(parentId && { parentId }) });
    // An editor takes the focus itself.
    if (tool === "sticker") setTimeout(() => focus(`[data-id="${id}"]`));
  }

  const [picking, setPicking] = useState<Tool | null>(null);
  const held = isActive ? picking : null;
  const placing = held?.tool === "shape" ? held.props?.kind === "rect" ? "rectangle" : held.props?.kind
    : held?.tool === "sticker" ? EMOTE_LABELS[held.props!.name as SeatEmote].toLowerCase() + " sticker" : held?.tool;
  /** By keyboard it goes on the board at once. By pointer it is put down with a second press, or picked again to put it back. */
  function pick(e: MouseEvent, next: Tool) {
    const isSame = held?.tool === next.tool && Object.values(held.props ?? {}).join() === Object.values(next.props ?? {}).join();
    setPicking(e.detail === 0 || isSame ? null : next);
    if (e.detail === 0) add(next);
  }
  useEffect(() => {
    if (!isActive) setPicking(null);
    if (!held) return;
    const onEscape = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setPicking(null); };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [held, isActive]);
  function onPaneClick(e: MouseEvent) {
    if (!held) return;
    setPicking(null);
    add(held, flow.current!.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  }
  const note: Tool = { tool: "note", props: { color: colorOf(me.id) } };
  const toolClass = (tool: Tool["tool"]) => `${railButton}${held?.tool === tool ? " board-picked" : ""}`;

  function open(el: BoardElement) {
    if (el.type === "sticker") return;
    edits.open(el.id, !isMine(el));
  }
  function onPaneDoubleClick(e: MouseEvent) {
    if (isActive && (e.target as Element).matches(".react-flow__pane")) add(note, flow.current!.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  }
  function remove(ids: string[]) {
    // What had the focus goes with them.
    focusBoard();
    edits.remove(ids);
  }
  function onKeys(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    const el = target.matches(".react-flow__node, .react-flow__edge") && selected.has(target.dataset.id!) && elements.find((x) => x.id === target.dataset.id);
    if (!el) return;
    if (e.key === "Enter" && !e.repeat) {
      e.preventDefault();
      open(el);
    } else if (e.altKey && ALT_ARROWS[e.key]) {
      // Before the library moves it.
      e.preventDefault();
      e.stopPropagation();
      if (isMine(el) && el.type !== "arrow") edits.resizeBy(el.id, ...ALT_ARROWS[e.key]);
    }
  }

  return (
    <section className="board" aria-label="Whiteboard" ref={root}
      onPointerDownCapture={() => { byPointer.current = true; }}
      onKeyDownCapture={(e) => { if (e.key === "Tab") byPointer.current = false; }}>
      <p className="board-frozen" role="status">
        {disabled && "Whiteboards are turned off. You can still read this board."}
        {!disabled && frozen && env.endedAt === null && (
          <><strong>This board is frozen.</strong> {lead ? "Only you can change it." : "Only the facilitator can change it."}</>
        )}
      </p>
      {lead && isActive && deletedItemsOpen && onCloseDeletedItems &&
        <DeletedItems edits={edits} roomId={env.id} onClose={onCloseDeletedItems} />}
      <div className="board-view" role="group" aria-label="Board view">
        {["Canvas", "List"].map((name) => {
          const next = name === "List";
          return <button type="button" key={name} aria-pressed={list === next} className={list === next ? buttonPrimary : buttonQuiet}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (list === next) return;
              if (next) {
                saveViewport(moved.current ? flow.current?.getViewport() : undefined);
                flow.current = null;
                back.current = null;
              }
              if (!next) {
                moved.current = !!viewport;
                setHadAny(elements.length > 0);
              }
              setPicking(null);
              setArmed("");
              setList(next);
            }}>{name}</button>;
        })}
        {mayChange && <BoardHistoryTools edits={edits} active={isActive} />}
      </div>
      <Felt className="board-felt">
        {seats && <div className="board-seats" role="group" aria-label="People in the room">{seats}</div>}
        <div className="board-canvas" data-picking={held ? "" : undefined}
          // The view keeps still under a press that closes an open text.
          onPointerDownCapture={(e) => { if (back.current && !(e.target as Element).closest("[data-open], .board-card")) back.current = null; }}
          onTouchStartCapture={passPinch} onTouchMoveCapture={passPinch} onTouchEndCapture={passPinch} onTouchCancelCapture={passPinch}>
          {list ? (
            <BoardList edits={edits} active={isActive} mayEdit={isMine} signature={(el) => { const person = signature(el); return person && person.name + (person.guest ? " (guest)" : ""); }} deleting={isDeleting}
              onDelete={() => { if (isSure(question)) remove(doomedIds); }}>
              <button type="button" className={buttonPrimary} onClick={() => add(note)}>Add a note</button>
              <ActionMenu menu label="Add item" triggerClassName={buttonQuiet} trigger="Add item">
                {(close) => {
                  const item = (label: string, tool: Tool) => <button key={label} type="button" className={menuItem} onClick={() => { close(); add(tool); }}>{label}</button>;
                  return <>
                    {item("Text", { tool: "text" })}
                    {item("Section", { tool: "section" })}
                    <div role="group" aria-label="Shapes" className="grid border-t border-(color:--tt-line)">
                      <small className="px-3 pt-2">Shapes</small>
                      {KINDS.map(([kind, name]) => item(name, { tool: "shape", props: { kind, color: "blue" } }))}
                    </div>
                    <div role="group" aria-label="Stickers" className="grid border-t border-(color:--tt-line)">
                      <small className="px-3 pt-2">Stickers</small>
                      {SEAT_EMOTES.map((name) => item(EMOTE_LABELS[name] + " sticker", { tool: "sticker", props: { name } }))}
                    </div>
                  </>;
                }}
              </ActionMenu>
              {picked.length === 1 && one.type === "section" && <span>Adding to {one.text || "untitled section"}</span>}
            </BoardList>
          ) : <>
          <button type="button" className={buttonQuiet + " board-shortcuts"} onClick={() => setHelp(true)}
            aria-label={isPhone ? "Canvas help" : "Keyboard shortcuts"}>{isPhone ? "Help" : "Shortcuts"}</button>
          {help && (
            <Modal title={isPhone ? "Canvas help" : "Keyboard shortcuts"} onClose={() => setHelp(false)}>
              <div className="board-keys">
                {isPhone && <p>Tap an item to select it. Pinch to zoom or choose List to read the full text and follow arrows.</p>}
                <p>Tab moves between items. Enter selects. Press Enter again to open an item with text.</p>
                {isActive && <>
                  <p>Ctrl or Command + Z undoes your last change. Add Shift to redo.</p>
                  <p>Arrow keys move the selection. Hold Shift for a larger step or Alt to resize.</p>
                  <p>Enter finishes typing. Shift+Enter starts a new line. Escape cancels unsent typing or puts a tool back.</p>
                  <p>Select an item and use Link to… to draw an arrow, or Move to section to group it.</p>
                  <p>Press Delete twice to remove items. Only authors and the facilitator can edit, resize or delete.</p>
                </>}
              </div>
            </Modal>
          )}
          {(mayChange || isWordy) && (
            <div className="board-rail" role="group" aria-label="Board tools">
              {mayChange && <>
                <button type="button" className={toolClass("note")} data-tip="Note" aria-label="Add a note" disabled={!isActive} onClick={(e) => pick(e, note)}><TtIcon name="note" /></button>
                <button type="button" className={toolClass("text")} data-tip="Text" aria-label="Add text" disabled={!isActive} onClick={(e) => pick(e, { tool: "text" })}><TtIcon name="text" /></button>
                {isActive && <>
                  <ActionMenu menu beside={!isPhone} label="Add a shape" triggerTip="Shape" triggerClassName={toolClass("shape")} trigger={<TtIcon name="shapes" />}>
                    {(close) => KINDS.map(([kind, name]) => (
                      <button key={kind} type="button" className={menuItem} aria-label={name} onClick={(e) => { close(); pick(e, { tool: "shape", props: { kind, color: "blue" } }); }}><Outline kind={kind} /></button>
                    ))}
                  </ActionMenu>
                  <button type="button" className={toolClass("section")} data-tip="Section" aria-label="Add a section" onClick={(e) => pick(e, { tool: "section" })}><TtIcon name="panel" /></button>
                  <ActionMenu menu beside={!isPhone} label="Add a sticker" triggerTip="Sticker" triggerClassName={toolClass("sticker")} trigger={<TtIcon name="sticker" />}>
                    {(close) => SEAT_EMOTES.map((name) => (
                      <button key={name} type="button" className={menuItem} aria-label={EMOTE_LABELS[name]} onClick={(e) => { close(); pick(e, { tool: "sticker", props: { name } }); }}><Art name={name} /></button>
                    ))}
                  </ActionMenu>
                </>}
              </>}
              {(isWordy || doomed.length > 0 || (isActive && picked.length === 1)) && (
                <div className="board-selection">
                  {isPhone && picked.length === 1 && <span>{ownerOf(one) ?? one.type}{one.text && ` · ${one.text}`}</span>}
                  {isWordy && (
                    <button type="button" className={isPhone ? buttonQuiet : railButton} data-tip={isPhone ? undefined : isMine(one) ? "Edit text" : "Read"} aria-label={isMine(one) ? "Edit text" : "Read the whole text"} onClick={() => open(one)}>
                      {isPhone ? isMine(one) ? "Edit" : "Read" : <TtIcon name={isMine(one) ? "pencil" : "eye"} />}
                    </button>
                  )}
                  {isActive && picked.length === 1 && <BoardRelationships key={one.id} el={one} elements={elements} edits={edits} mayEdit={isMine(one)} onDraw={focusArrow} />}
                  {isActive && picked.length === 1 && <BoardFormat key={"format" + one.id} el={one} elements={elements} edits={edits} mayEdit={isMine(one)} />}
                  {doomed.length > 0 && (
                    <button type="button" className={`${railButton} board-delete`} data-armed={isDeleting || undefined} data-tip={isDeleting || isPhone ? undefined : "Delete"} aria-label={`Delete${doomed.length > 1 ? ` ${doomed.length} elements` : ""}${isDeleting ? "?" : ""}`}
                      onClick={() => { if (isSure(question)) remove(doomedIds); }}>{isDeleting ? "Delete?" : <TtIcon name="trash" />}</button>
                  )}
                </div>
              )}
            </div>
          )}
          <ReactFlow
            aria-label="Board canvas"
            aria-describedby="board-help"
            tabIndex={-1}
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            nodesConnectable={false}
            deleteKeyCode={DELETE_KEYS}
            zoomOnDoubleClick={false}
            minZoom={0.05}
            maxZoom={2.5}
            defaultViewport={viewport}
            fitView={!viewport && hadAny}
            fitViewOptions={fit}
            nodeExtent={EXTENT}
            defaultMarkerColor={null}
            ariaLabelConfig={isActive ? LABELS : VIEW_LABELS}
            onInit={(instance) => { flow.current = instance; }}
            elevateNodesOnSelect={false}
            onNodesChange={edits.changed}
            onEdgesChange={edits.edgesChanged}
            onEdgeDoubleClick={(_, edge) => { if (edge.data) open(edge.data.el); }}
            onNodeDragStop={(_, _node, dragged) => edits.dropped(dragged)}
            onSelectionDragStop={(_, dragged) => edits.dropped(dragged)}
            onNodeDoubleClick={(_, node) => { if (edit?.id !== node.id) open(node.data.el); }}
            onPaneClick={onPaneClick}
            onDoubleClick={onPaneDoubleClick}
            onBeforeDelete={async () => {
              if (doomedIds.length && isSure(question)) remove(doomedIds);
              return false;
            }}
            onKeyDownCapture={(e) => { onKeys(e); if (!e.isPropagationStopped()) edits.keys(true); }}
            onKeyDown={() => edits.keys(false)}
            // The library's own moves carry no event.
            onMoveStart={(event) => { if (event) onMoved(); }}
          >
            <p id="board-help" className="sr-only">
              Press Tab to move between elements. Enter selects one. For items with text, Enter again opens it. The zoom buttons zoom in, zoom out and show the whole board.{" "}
              {isActive
                ? "Arrow keys move what is selected, farther with Shift. On what you made, or anything if you are the facilitator, Alt and an arrow key change its size, and Delete pressed twice deletes it. The board tools before the canvas add elements."
                : "You can look at this board, but not change it."}
            </p>
            <Grid />
            {cursors && isActive && !frozen && <BoardCursors feed={cursors} edits={edits} me={me.id} people={env.participants} />}
            {held && <Held key={JSON.stringify(held)} {...held} />}
            {nodes.length > 0 && <Refit moved={moved} back={back} fit={fit} />}
            <Controls showInteractive={false} fitViewOptions={fit} onZoomIn={onMoved} onZoomOut={onMoved} onFitView={() => { onMoved(); moved.current = false; }} />
          </ReactFlow>
          {elements.length === 0 && !held && (
            <div className="board-empty">
              <h2>Nothing on the board yet</h2>
              <p>{!mayChange ? "Nobody added anything to this board." : !isActive ? "You can add a note when the room reconnects." : isPhone ? "Tap Add a note to get started." : "Double-click the board to add a note, or use the board tools."}</p>
              {isActive && <button type="button" className={buttonPrimary} onClick={() => add(note)}>Add a note</button>}
            </div>
          )}
          </>}
          <p className="sr-only" role="status">
            {held ? `Choose where to put the ${placing}. Escape puts it back.` : halted?.kind === "busy" ? SLOW : armed === "discard" ? "Press again to discard your changes." : isDeleting && doomed.length > 0 ? `Press again to delete ${doomed.length > 1 ? `${doomed.length} elements` : "it"}.` : ""}
          </p>
          <div className="board-tray">
            {held && <div className="board-place">Place {placing}<button type="button" className={buttonQuiet} onClick={() => { setPicking(null); focusBoard(); }}>Cancel</button></div>}
            {isDeleting && (
              <p className="board-notice" role="status">
                Delete {doomed.length}{picked.length > doomed.length && ` of ${picked.length} selected`} {picked.length === 1 ? "item" : "items"}
                {arrows > 0 && ` and ${arrows} attached arrow${arrows === 1 ? "" : "s"}`}?
                {ungrouped > 0 && ` ${ungrouped} will be ungrouped.`}
              </p>
            )}
            {edit && <Editor phone={isPhone} key={edit.id} edit={edit} edits={edits} finish={() => focus(`[data-id="${edit.id}"]`)} />}
            {halted?.kind === "busy" ? <p className="board-notice" aria-hidden>{SLOW}</p> : hasCard && (
              <div className="board-card" role="alert">
                <h2>Not saved yet</h2>
                <p>{halted?.why ?? "The connection dropped before the board answered."} These changes haven’t been confirmed.</p>
                {pendingText && <button type="button" className={buttonQuiet} onClick={() => void copy(pendingText, "Pending text copied")}>Copy pending text</button>}
                {halted && (
                  <div className="board-row">
                    {halted.kind === "lost" && <button type="button" className={buttonPrimary} onClick={() => { edits.retry(); focusBoard(); }}>Try again</button>}
                    <button type="button" className={armed === "discard" ? buttonDanger : buttonQuiet} onClick={() => { if (isSure("discard")) { edits.discard(); focusBoard(); } }}>
                      {armed === "discard" ? "Discard all of them?" : "Discard changes"}
                    </button>
                  </div>
                )}
              </div>
            )}
            {clashes.length > 0 && (
              <DraftCard key={clashes[0].seq} clash={clashes[0]} count={clashes.length} now={elements.find((el) => el.id === clashes[0].id)} disabled={!isActive}
                settle={(text) => { edits.settle(clashes[0], text); focusBoard(); }} />
            )}
          </div>
        </div>
      </Felt>
    </section>
  );
}

/** Text the board did not take, beside what it has now. Nothing is lost until someone says so. */
function DraftCard({ clash, count, now, disabled, settle }: { clash: Clash; count: number; now?: BoardElement; disabled: boolean; settle: (text: string | null) => void }) {
  const [text, setText] = useState(clash.text);
  const copy = useCopy();
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    // Typing carries on here, if it was going on.
    if (clash.focus) {
      field.current?.focus({ preventScroll: true });
      field.current?.setSelectionRange(clash.text.length, clash.text.length);
    }
  }, [clash]);
  const kind = clash.el.type === "arrow" && !now ? "note" : clash.el.type;
  const theirs = now && now.textRev !== clash.rev ? now : undefined;
  const why = theirs || (!now && clash.rev) ? undefined : clash.why;
  return (
    <section className="board-card" aria-labelledby="board-draft">
      <div role="alert">
        <h2 id="board-draft">{why ? (clash.isFull ? `No room for this ${kind}` : "Your text was not saved") : now ? "Someone else changed this text" : `This ${kind} was deleted`}</h2>
        {count > 1 && <small>1 of {count}</small>}
        <p>{why ?? (now ? "Keep your draft or their version. You can edit yours first." : "Your draft is still here.")}</p>
      </div>
      <div className="board-versions">
        {/* The refusal can arrive before the change that caused it. */}
        {now && !why && <div><h3>Their version</h3><p dir="auto">{theirs ? theirs.text || "No text" : "Loading"}</p></div>}
        <label>Your draft<textarea ref={field} className="tt-input" dir="auto" rows={4} aria-invalid={text.length > MAX_TEXT} value={text} onChange={(e) => setText(e.target.value)} /></label>
      </div>
      <TextLimit text={text} />
      <div className="board-row">
        <button type="button" className={now && !why ? buttonQuiet : buttonPrimary} disabled={disabled || text.length > MAX_TEXT || (!!now && !why && !theirs)} onClick={() => settle(text)}>
          {why ? "Try again" : now ? "Replace with mine" : kind === "text" ? "Add as new text" : `Add as a new ${kind}`}
        </button>
        <button type="button" className={buttonQuiet} onClick={() => void copy(text, "Draft copied")}>Copy draft</button>
        <button type="button" className={buttonQuiet} onClick={() => settle(null)}>{now && !why ? "Keep theirs" : "Discard draft"}</button>
      </div>
    </section>
  );
}

function TextLimit({ text }: { text: string }) {
  const left = MAX_TEXT - text.length;
  return left <= 50 && (
    <small role="status">{left < 0 ? `${-left} over the ${MAX_TEXT} character limit. Shorten your draft to save.` : `${left} characters left`}</small>
  );
}

/** Outside the canvas transform so a tiny piece or a long label stays readable. */
function Editor({ phone, edit, edits, finish }: { phone: boolean; edit: Edit; edits: Edits; finish: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
  }, []);
  const composing = useRef(false);
  const over = edit.text.length > MAX_TEXT;
  return (
    <div className="board-card board-editor" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) edits.close();
    }}>
      <textarea ref={field} dir="auto" className="tt-input" rows={4} aria-label={edit.readOnly ? "Text" : "Edit text"}
        placeholder="Write something" readOnly={edit.readOnly} value={edit.text} aria-invalid={over}
        onCompositionStart={(e) => { composing.current = true; edits.type(e.currentTarget.value, true); }}
        onCompositionEnd={(e) => { composing.current = false; edits.type(e.currentTarget.value); }}
        onChange={(e) => edits.type(e.target.value, composing.current)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" && (e.key !== "Enter" || e.shiftKey) || composing.current || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (e.key === "Escape") edits.cancel();
          else if (over) return;
          finish();
        }} />
      {!edit.readOnly && <>
        <TextLimit text={edit.text} />
        {!phone && <small>Enter to finish · Shift+Enter for a new line · Escape to cancel unsent changes</small>}
      </>}
      {phone && <div className="board-row" onMouseDown={(event) => event.preventDefault()}>
        {!edit.readOnly && <button type="button" className={buttonQuiet} onClick={() => {
          const input = field.current;
          if (!input || composing.current) return;
          input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
          edits.type(input.value, false);
          input.focus();
        }}>New line</button>}
        <button type="button" className={buttonPrimary} disabled={over} onClick={() => { edits.close(); finish(); }}>Done</button>
      </div>}
    </div>
  );
}
