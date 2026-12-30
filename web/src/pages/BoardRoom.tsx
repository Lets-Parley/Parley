import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject, type TouchEvent } from "react";
import { Controls, ReactFlow, useReactFlow, useViewportStore, type AriaLabelConfig, type FitViewOptions, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import "./BoardRoom.css";
import { ActionMenu, menuItem } from "../components/ActionMenu";
import { Felt } from "../components/Felt";
import { buttonPrimary, buttonQuiet } from "../components/Modal";
import { TtIcon } from "../components/TtIcon";
import type { RoomProps } from "../lib/kinds";
import { SEAT_EMOTES, type BoardElement, type BoardState } from "../lib/socket";
import { EMOTE_LABELS } from "../lib/throws";
import { useToast } from "../lib/ui";
import { createEdits, EditContext, MAX_TEXT, type Clash } from "./BoardRoomEdits";
import { createFlow, type BoardEdge, type BoardNode } from "./BoardRoomFlow";
import { Arrow, Note, Section, Shape, Sticker, Text } from "./BoardRoomNodes";

// Outside the component: React Flow rebuilds every node when these change identity.
const nodeTypes = { note: Note, text: Text, shape: Shape, sticker: Sticker, section: Section };
const edgeTypes = { arrow: Arrow };
// Clear of the zoom buttons at the foot of the canvas.
const FIT: FitViewOptions = { padding: { x: "4%", top: "16px", bottom: "72px" }, maxZoom: 1 };
const DELETE_KEYS = ["Backspace", "Delete"];
const VIEW_LABELS: Partial<AriaLabelConfig> = {
  "node.a11yDescription.default": "Enter selects it, and Enter again opens its text.",
  "edge.a11yDescription.default": "View only.",
  "controls.ariaLabel": "Zoom",
  "controls.zoomIn.ariaLabel": "Zoom in",
  "controls.zoomOut.ariaLabel": "Zoom out",
  "controls.fitView.ariaLabel": "Show the whole board",
};
const LABELS: Partial<AriaLabelConfig> = {
  ...VIEW_LABELS,
  "node.a11yDescription.default": "Enter selects it, and Enter again opens its text. Arrow keys move it once it is selected.",
  "node.a11yDescription.ariaLiveMessage": ({ direction }) => `Moved ${direction}`,
};

/** Keeps the whole board in view as the canvas changes size, until someone moves it themselves. */
function Refit({ moved }: { moved: RefObject<boolean> }) {
  const { fitView } = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  useEffect(() => {
    if (width && height && !moved.current) void fitView(FIT);
  }, [width, height, moved, fitView]);
  // Unmounted when the board is emptied: the next element starts a fresh view.
  useEffect(() => () => { moved.current = false; }, [moved]);
  return null;
}

const TOOLS = {
  note: { type: "note", w: 180, h: 140, props: { color: "yellow" } },
  text: { type: "text", w: 240, h: 60, props: { size: "m" } },
  shape: { type: "shape", w: 170, h: 140 },
  sticker: { type: "sticker", w: 72, h: 72 },
};
const KINDS = [["rect", "Rectangle"], ["ellipse", "Ellipse"], ["diamond", "Diamond"]];
const railButton = "tt-btn tt-btn-ghost tt-btn-icon";
const ALT_ARROWS: Record<string, [number, number]> = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] };

/** A touch on a note is a drag to the library, which keeps it from the canvas. Two fingers are a pinch wherever they land. */
function passPinch(e: TouchEvent<HTMLElement>) {
  const { target, touches, changedTouches, targetTouches, type } = e.nativeEvent;
  const canvas = e.currentTarget.querySelector(".react-flow__renderer");
  if (!canvas || !(target as Element).closest(".nopan") || (type === "touchstart" && touches.length < 2)) return;
  canvas.dispatchEvent(new window.TouchEvent(type, { cancelable: true, touches: [...touches], targetTouches: [...targetTouches], changedTouches: [...changedTouches] }));
}

/** The whiteboard: notes, text, shapes and stickers, placed and moved together. */
export function BoardRoom({ env, me, seats, status = "live" }: RoomProps) {
  const { frozen } = env.state as unknown as BoardState;
  const say = useToast();
  const [edits] = useState(() => createEdits(env, me.id, say));
  const view = useSyncExternalStore(edits.subscribe, edits.get);
  useLayoutEffect(() => edits.sync(env), [edits, env]);
  useEffect(() => edits.stop, [edits]);

  const lead = env.facilitatorId === me.id;
  const mayChange = env.endedAt === null && (!frozen || lead);
  const isActive = mayChange && status === "live";
  const isMine = (el: BoardElement) => isActive && (lead || el.authorId === me.id);
  const { elements, batches, selected, edit, clashes, halted } = view;
  const unanswered = batches.filter((b) => b.version === undefined);
  const isUnconfirmed = !!halted || (status !== "live" && unanswered.length > 0);
  const waiting = new Set(unanswered.flatMap((b) => b.ops.filter((op) => isUnconfirmed || op.op === "text").map((op) => op.id)));
  if (edit && edit.text !== edit.saved) waiting.add(edit.id);

  const [toFlow] = useState(createFlow);
  const { nodes, edges } = toFlow(elements, (el) => ({
    selected: selected.has(el.id),
    mayMove: isActive,
    mayEdit: isMine(el),
    open: edit?.id === el.id,
    mark: !waiting.has(el.id) ? undefined : isUnconfirmed ? "Not confirmed" : "Unsaved",
  }));

  const root = useRef<HTMLElement>(null);
  const flow = useRef<ReactFlowInstance<BoardNode, BoardEdge>>(null);
  const moved = useRef(false);
  const onMoved = () => { moved.current = true; };
  const focus = (selector: string) => root.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });

  const picked = elements.filter((el) => selected.has(el.id));
  const [one] = picked;
  const isWordy = picked.length === 1 && one.type !== "sticker";
  const doomed = picked.filter(isMine);

  function add(tool: keyof typeof TOOLS, props?: Record<string, string>) {
    const { w, h, ...rest } = TOOLS[tool];
    const box = root.current!.querySelector(".react-flow")!.getBoundingClientRect();
    // The middle of what the tools leave free.
    const at = flow.current!.screenToFlowPosition({ x: box.x + (box.width + 60) / 2, y: box.y + box.height / 2 });
    let [x, y] = [Math.round(at.x - w / 2), Math.round(at.y - h / 2)];
    // Not squarely on top of the last one.
    while (elements.some((el) => el.x === x && el.y === y)) [x, y] = [x + 24, y + 24];
    const id = edits.create({ props, ...rest, x, y, w, h });
    // An editor takes the focus itself.
    if (tool === "sticker") setTimeout(() => focus(`[data-id="${id}"]`));
  }
  function open(el: BoardElement) {
    if (el.type === "sticker" || el.type === "section") return;
    edits.open(el.id, !isMine(el));
    // Once it has grown to its text: close enough to read, and all of it in view.
    setTimeout(() => {
      const paper = root.current?.querySelector("[data-open]")?.getBoundingClientRect();
      if (!paper) return;
      const { getZoom, setCenter, screenToFlowPosition } = flow.current!;
      const canvas = root.current!.querySelector(".react-flow")!.getBoundingClientRect();
      const isFar = getZoom() < 0.75;
      if (!isFar && paper.top >= canvas.top && paper.bottom <= canvas.bottom && paper.left >= canvas.left && paper.right <= canvas.right) return;
      const { x, y } = screenToFlowPosition({ x: paper.x + paper.width / 2, y: paper.y + paper.height / 2 });
      void setCenter(x, y, { zoom: isFar ? 1 : getZoom() });
    });
  }
  function remove(ids: string[]) {
    // What had the focus goes with them.
    focus(".react-flow");
    edits.remove(ids);
  }
  function onKeys(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    const el = target.matches(".react-flow__node") && selected.has(target.dataset.id!) && elements.find((x) => x.id === target.dataset.id);
    if (!el) return;
    if (e.key === "Enter" && !e.repeat) {
      e.preventDefault();
      open(el);
    } else if (e.altKey && ALT_ARROWS[e.key]) {
      // Before the library moves it.
      e.preventDefault();
      e.stopPropagation();
      if (isMine(el)) edits.resizeBy(el.id, ...ALT_ARROWS[e.key]);
    }
  }

  return (
    <section className="board" aria-label="Whiteboard" ref={root}>
      <p className="board-frozen" role="status">
        {frozen && env.endedAt === null && (
          <><strong>This board is frozen.</strong> {lead ? "Only you can change it." : "Only the facilitator can change it."}</>
        )}
      </p>
      <Felt className="board-felt">
        {seats && <div className="board-seats" role="group" aria-label="People in the room">{seats}</div>}
        <div className="board-canvas" onTouchStartCapture={passPinch} onTouchMoveCapture={passPinch} onTouchEndCapture={passPinch} onTouchCancelCapture={passPinch}>
          {(mayChange || isWordy) && (
            <div className="board-rail" role="group" aria-label="Board tools">
              {mayChange && <>
                <button type="button" className={railButton} data-tip="Note" aria-label="Add a note" disabled={!isActive} onClick={() => add("note")}><TtIcon name="note" /></button>
                <button type="button" className={railButton} data-tip="Text" aria-label="Add text" disabled={!isActive} onClick={() => add("text")}><TtIcon name="text" /></button>
                {isActive && <>
                  <ActionMenu menu label="Add a shape" triggerTip="Shape" triggerClassName={railButton} trigger={<TtIcon name="shapes" />}>
                    {(close) => KINDS.map(([kind, name]) => (
                      <button key={kind} type="button" className={menuItem} onClick={() => { close(); add("shape", { kind, color: "blue" }); }}>{name}</button>
                    ))}
                  </ActionMenu>
                  <ActionMenu menu label="Add a sticker" triggerTip="Sticker" triggerClassName={railButton} trigger={<TtIcon name="sticker" />}>
                    {(close) => SEAT_EMOTES.map((name) => (
                      <button key={name} type="button" className={menuItem} onClick={() => { close(); add("sticker", { name }); }}>{EMOTE_LABELS[name]}</button>
                    ))}
                  </ActionMenu>
                </>}
              </>}
              {mayChange && (isWordy || doomed.length > 0) && <hr />}
              {isWordy && (
                <button type="button" className={railButton} data-tip={isMine(one) ? "Edit text" : "Read"} aria-label={isMine(one) ? "Edit text" : "Read the whole text"} onClick={() => open(one)}>
                  <TtIcon name={isMine(one) ? "pencil" : "eye"} />
                </button>
              )}
              {doomed.length > 0 && (
                <button type="button" className={railButton} data-tip="Delete" aria-label={doomed.length > 1 ? `Delete ${doomed.length} elements` : "Delete"} onClick={() => remove(doomed.map((el) => el.id))}><TtIcon name="trash" /></button>
              )}
            </div>
          )}
          <EditContext value={edit && { edit, edits }}>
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
              fitView
              fitViewOptions={FIT}
              defaultMarkerColor={null}
              ariaLabelConfig={mayChange ? LABELS : VIEW_LABELS}
              onInit={(instance) => { flow.current = instance; }}
              onNodesChange={edits.changed}
              onNodeDragStop={(_, _node, dragged) => edits.dropped(dragged)}
              onSelectionDragStop={(_, dragged) => edits.dropped(dragged)}
              onNodeDoubleClick={(_, node) => { if (edit?.id !== node.id) open(node.data.el); }}
              onNodesDelete={(gone) => remove(gone.map((node) => node.id))}
              onKeyDownCapture={(e) => { onKeys(e); if (!e.isPropagationStopped()) edits.keys(true); }}
              onKeyDown={() => edits.keys(false)}
              // The library's own moves carry no event.
              onMoveStart={(event) => { if (event) onMoved(); }}
            >
              <p id="board-help" className="sr-only">
                Press Tab to move between elements. Enter selects one, and Enter again opens its text. The zoom buttons zoom in, zoom out and show the whole board.{" "}
                {mayChange
                  ? "Arrow keys move what is selected, farther with Shift. On what you made, or anything if you are the facilitator, Alt and an arrow key change its size, and Delete deletes it. The board tools before the canvas add elements."
                  : "You can look at this board, but not change it."}
              </p>
              {nodes.length > 0 && <Refit moved={moved} />}
              <Controls showInteractive={false} fitViewOptions={FIT} onZoomIn={onMoved} onZoomOut={onMoved} onFitView={() => { moved.current = false; }} />
            </ReactFlow>
          </EditContext>
          {elements.length === 0 && (
            <div className="board-empty">
              <h2>Nothing on the board yet</h2>
              <p>{mayChange ? "Add a note, text, a shape or a sticker with the tools on the left." : "Nobody added anything to this board."}</p>
            </div>
          )}
          <div className="board-tray">
            {isUnconfirmed && (
              <div className="board-card" role="alert">
                <p><strong>Not confirmed.</strong> {halted || "The connection dropped before the board answered."} Your changes are only on this screen.</p>
                {halted && (
                  <div className="board-row">
                    <button type="button" className={buttonPrimary} onClick={edits.retry}>Try again</button>
                    <button type="button" className={buttonQuiet} onClick={edits.discard}>Discard changes</button>
                  </div>
                )}
              </div>
            )}
            {clashes.length > 0 && (
              <DraftCard key={`${clashes[0].id} ${clashes[0].rev}`} clash={clashes[0]} now={elements.find((el) => el.id === clashes[0].id)} disabled={!isActive}
                settle={(text) => { edits.settle(clashes[0], text); focus(".react-flow"); }} />
            )}
          </div>
        </div>
      </Felt>
    </section>
  );
}

/** Text the board did not take, beside what it has now. Nothing is lost until someone says so. */
function DraftCard({ clash, now, disabled, settle }: { clash: Clash; now?: BoardElement; disabled: boolean; settle: (text: string | null) => void }) {
  const [text, setText] = useState(clash.text);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    // Typing carries on here, if it was going on.
    if (clash.focus) {
      field.current?.focus({ preventScroll: true });
      field.current?.setSelectionRange(clash.text.length, clash.text.length);
    }
  }, [clash]);
  const kind = clash.el.type;
  const theirs = now && now.textRev !== clash.rev ? now : undefined;
  const why = theirs || (!now && clash.rev) ? undefined : clash.why;
  return (
    <section className="board-card" aria-labelledby="board-draft">
      <div role="alert">
        <h2 id="board-draft">{why ? "Your text was not saved" : now ? "Someone else changed this text" : `This ${kind} was deleted`}</h2>
        <p>{why ?? (now ? "Keep your draft or their version. You can edit yours first." : "Your draft is still here.")}</p>
      </div>
      <div className="board-versions">
        {/* The refusal can arrive before the change that caused it. */}
        {now && !why && <div><h3>Their version</h3><p dir="auto">{theirs ? theirs.text || "No text" : "Loading"}</p></div>}
        <label>Your draft<textarea ref={field} className="tt-input" dir="auto" rows={4} maxLength={MAX_TEXT} value={text} onChange={(e) => setText(e.target.value)} /></label>
      </div>
      <div className="board-row">
        <button type="button" className={buttonPrimary} disabled={disabled || (!!now && !why && !theirs)} onClick={() => settle(text)}>
          {why ? "Try again" : now ? "Keep mine" : kind === "text" ? "Add as new text" : `Add as a new ${kind}`}
        </button>
        <button type="button" className={buttonQuiet} onClick={() => settle(null)}>{now && !why ? "Use theirs" : "Discard draft"}</button>
      </div>
    </section>
  );
}
