import { memo } from "react";
import { BaseEdge, getStraightPath, Handle, Position, useInternalNode, type EdgeProps, type InternalNode, type NodeProps } from "@xyflow/react";
import { TableIcon } from "../components/TableIcon";
import { SEAT_EMOTES, type BoardElement, type SeatEmote } from "../lib/socket";
import type { BoardEdge, BoardNode } from "./BoardRoomFlow";

type Props = NodeProps<BoardNode>;

/** React Flow draws an arrow only between handles. These are never seen or hit. */
const Ends = () => (
  <>
    <Handle type="target" position={Position.Top} className="board-end" isConnectable={false} />
    <Handle type="source" position={Position.Top} className="board-end" isConnectable={false} />
  </>
);

/**
 * The largest size, up to `max`, at which the text should fit its box: a note
 * takes 500 characters at any size, and zooming in must be enough to read it.
 * An estimate from the average glyph, so the box still clips what overflows.
 */
function fit(el: BoardElement, max: number, share = 1): number {
  const width = Math.max(8, (el.w - 24) * share);
  const height = Math.max(8, (el.h - 24) * share);
  const rows = (size: number) => el.text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil((line.length * size * 0.58) / width)), 0);
  let size = max;
  while (size > 4 && rows(size) * size * 1.4 > height) size -= 0.5;
  return size;
}

export const Note = memo(({ data: { el } }: Props) => (
  <div className="board-note" data-color={el.props.color}>
    <p dir="auto" style={{ fontSize: fit(el, 15) }}>{el.text}</p>
    <Ends />
  </div>
));
Note.displayName = "Note";

const TEXT_SIZES: Record<string, number> = { s: 15, m: 22, l: 36 };
export const Text = memo(({ data: { el } }: Props) => (
  <div className="board-text">
    <p dir="auto" style={{ fontSize: TEXT_SIZES[el.props.size] ?? 15 }}>{el.text}</p>
    <Ends />
  </div>
));
Text.displayName = "Text";

export const Shape = memo(({ data: { el } }: Props) => {
  const { kind, color } = el.props;
  return (
    <div className="board-shape" data-color={color}>
      <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none">
        {kind === "ellipse" ? <ellipse cx="50" cy="50" rx="50" ry="50" />
          : kind === "diamond" ? <path d="M50 0 100 50 50 100 0 50z" />
          : <rect width="100" height="100" />}
      </svg>
      <p dir="auto" style={{ fontSize: fit(el, 15, kind === "diamond" ? 0.5 : kind === "ellipse" ? 0.7 : 1) }}>{el.text}</p>
      <Ends />
    </div>
  );
});
Shape.displayName = "Shape";

export const Sticker = memo(({ data: { el } }: Props) => {
  const name = el.props.name as SeatEmote;
  return (
    <div className="board-sticker">
      {SEAT_EMOTES.includes(name) && <TableIcon name={name} />}
      <Ends />
    </div>
  );
});
Sticker.displayName = "Sticker";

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
