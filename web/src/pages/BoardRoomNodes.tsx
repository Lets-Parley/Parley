import { memo, useContext, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { BaseEdge, getStraightPath, Handle, NodeResizer, Position, useInternalNode, type EdgeProps, type InternalNode, type NodeProps } from "@xyflow/react";
import { SEAT_EMOTES, type BoardElement, type SeatEmote } from "../lib/socket";
import { EditContext, MAX_TEXT, MAX_SIZE, MIN_SIZE } from "./BoardRoomEdits";
import type { BoardEdge, BoardNode } from "./BoardRoomFlow";
import { Sticker as Vinyl } from "./RetroRoomStickers";

type Props = NodeProps<BoardNode>;

/** React Flow draws an arrow only between handles. These are never seen or hit. */
const Ends = () => (
  <>
    <Handle type="target" position={Position.Top} className="board-end" isConnectable={false} />
    <Handle type="source" position={Position.Top} className="board-end" isConnectable={false} />
  </>
);

/** The whole text, to change or, on someone else's element, to read. */
function Editor({ style }: { style: CSSProperties }) {
  const context = useContext(EditContext);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
  }, []);
  // Closed, and about to be taken down: the library draws its nodes a step later.
  if (!context) return null;
  const { edit, edits } = context;
  return (
    <textarea ref={field} dir="auto" rows={1} className="nodrag nopan nowheel" style={style} aria-label={edit.readOnly ? "Text" : "Edit text"}
      placeholder="Write something" maxLength={MAX_TEXT} readOnly={edit.readOnly} value={edit.text}
      onChange={(e) => edits.type(e.target.value)} onBlur={edits.close}
      onKeyDown={(e) => {
        if (e.key !== "Escape" && (e.key !== "Enter" || e.shiftKey) || e.nativeEvent.isComposing) return;
        e.preventDefault();
        // Back to the element, which closes this and saves.
        e.currentTarget.closest<HTMLElement>(".react-flow__node")?.focus();
      }} />
  );
}

/** An element's text, and what is drawn around every element. */
function Piece({ data: { el, open, mayEdit, mark }, selected, style, className, children }: Pick<Props, "data" | "selected"> & { style?: CSSProperties; className: string; children?: ReactNode }) {
  return (
    <>
      <div className={className} data-color={el.props.color} data-open={open || undefined}>
        {children}
        {open && mayEdit && <small className="board-hint" aria-hidden>Enter to finish</small>}
        {style && (open ? <Editor style={{ fontSize: style.fontSize, lineHeight: style.lineHeight, width: style.width }} /> : <p dir="auto" style={style}>{el.text}</p>)}
        <Ends />
      </div>
      {mark && <small className="board-mark">{mark}</small>}
      <NodeResizer isVisible={selected && mayEdit} minWidth={MIN_SIZE} minHeight={MIN_SIZE} maxWidth={MAX_SIZE} maxHeight={MAX_SIZE} keepAspectRatio={el.type === "sticker"} />
    </>
  );
}

const WIDE = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|[\u3000-\u303f\uff01-\uff60]|\p{Extended_Pictographic}/u;
const LINE = 1.4;

/**
 * The largest size from `max` down to `min` at which the text should fit its
 * box, and how many whole lines the box holds: what is left over ends in an
 * ellipsis. An estimate from the average glyph, never measured.
 */
function fit(el: BoardElement, { max = 15, min = 12, pad = 24, share = 1 }) {
  const width = Math.max(8, (el.w - pad) * share);
  const height = Math.max(8, (el.h - pad) * share);
  const ems = el.text.split("\n").map((line) => [...line].reduce((n, glyph) => n + (WIDE.test(glyph) ? 1 : 0.58), 0));
  const rows = (size: number) => ems.reduce((n, em) => n + Math.max(1, Math.ceil((em * size) / width)), 0);
  let fontSize = max;
  while (fontSize > min && rows(fontSize) * fontSize * LINE > height) fontSize -= 0.5;
  return { fontSize, lineHeight: LINE, WebkitLineClamp: Math.max(1, Math.floor(height / (fontSize * LINE))), width: `${share * 100}%` };
}

export const Note = memo(({ data, selected }: Props) => <Piece className="board-note" data={data} selected={selected} style={fit(data.el, {})} />);
Note.displayName = "Note";

const TEXT_SIZES: Record<string, number> = { s: 15, m: 22, l: 36 };
export const Text = memo(({ data, selected }: Props) => {
  const size = TEXT_SIZES[data.el.props.size] ?? 15;
  return <Piece className="board-text" data={data} selected={selected} style={fit(data.el, { max: size, min: size, pad: 0 })} />;
});
Text.displayName = "Text";

export const Outline = ({ kind }: { kind: string }) => (
  <svg aria-hidden>
    {kind === "ellipse" ? <ellipse cx="50%" cy="50%" rx="50%" ry="50%" />
      : kind === "diamond" ? <svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M50 0 100 50 50 100 0 50z" /></svg>
      : <rect width="100%" height="100%" />}
  </svg>
);
export const Shape = memo(({ data, selected }: Props) => {
  const { kind } = data.el.props;
  return (
    <Piece className="board-shape" data={data} selected={selected} style={fit(data.el, { share: kind === "diamond" ? 0.5 : kind === "ellipse" ? 0.7 : 1 })}>
      <Outline kind={kind} />
    </Piece>
  );
});
Shape.displayName = "Shape";

export const Art = ({ name }: { name: string }) => SEAT_EMOTES.includes(name as SeatEmote)
  ? <Vinyl kind={name === "heart" ? "thanks" : name} />
  // Blank, for a name this build cannot draw. The focus ring needs an svg.
  : <svg aria-hidden viewBox="0 0 40 40"><rect x="4" y="4" width="32" height="32" rx="6" fill="var(--tt-card-face)" /></svg>;
export const Sticker = memo(({ data, selected }: Props) => (
  <Piece className="board-sticker" data={data} selected={selected}><Art name={data.el.props.name} /></Piece>
));
Sticker.displayName = "Sticker";

/** An element before it is on the board. */
export const Preview = ({ type, props }: { type: string; props: Record<string, string> }) => (
  <div className={`board-${type}`} data-color={props.color}>
    {type === "sticker" && <Art name={props.name} />}
    {type === "shape" && <Outline kind={props.kind} />}
    {type === "text" && <p style={{ fontSize: TEXT_SIZES[props.size], lineHeight: LINE }}>Text</p>}
  </div>
);

export const Section = memo(({ data: { el } }: Props) => (
  <div className="board-section">
    <p dir="auto">{el.text}</p>
    <Ends />
  </div>
));
Section.displayName = "Section";

function box({ internals: { positionAbsolute: at }, measured }: InternalNode) {
  const w = (measured.width ?? 0) / 2;
  const h = (measured.height ?? 0) / 2;
  return { x: at.x + w, y: at.y + h, w, h };
}
/** Where the line from the center of `a` toward `b` leaves the box of `a`. */
function edgeOf(a: ReturnType<typeof box>, b: ReturnType<typeof box>) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const k = Math.min(1, 1 / Math.max(Math.abs(dx) / (a.w + 4), Math.abs(dy) / (a.h + 4), 1e-6));
  return { x: a.x + dx * k, y: a.y + dy * k };
}

export const Arrow = memo(({ id, source, target, markerEnd }: EdgeProps<BoardEdge>) => {
  const from = useInternalNode(source);
  const to = useInternalNode(target);
  if (!from || !to) return null;
  const a = edgeOf(box(from), box(to));
  const b = edgeOf(box(to), box(from));
  const [path] = getStraightPath({ sourceX: a.x, sourceY: a.y, targetX: b.x, targetY: b.y });
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} />;
});
Arrow.displayName = "Arrow";
