import { memo } from "react";
import { BaseEdge, getStraightPath, Handle, Position, useInternalNode, type EdgeProps, type InternalNode, type NodeProps } from "@xyflow/react";
import { SEAT_EMOTES, type BoardElement, type SeatEmote } from "../lib/socket";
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

export const Note = memo(({ data: { el } }: Props) => (
  <div className="board-note" data-color={el.props.color}>
    <p dir="auto" style={fit(el, {})}>{el.text}</p>
    <Ends />
  </div>
));
Note.displayName = "Note";

const TEXT_SIZES: Record<string, number> = { s: 15, m: 22, l: 36 };
export const Text = memo(({ data: { el } }: Props) => {
  const size = TEXT_SIZES[el.props.size] ?? 15;
  return (
    <div className="board-text">
      <p dir="auto" style={fit(el, { max: size, min: size, pad: 0 })}>{el.text}</p>
      <Ends />
    </div>
  );
});
Text.displayName = "Text";

export const Shape = memo(({ data: { el } }: Props) => {
  const { kind, color } = el.props;
  return (
    <div className="board-shape" data-color={color}>
      <svg aria-hidden>
        {kind === "ellipse" ? <ellipse cx="50%" cy="50%" rx="50%" ry="50%" />
          : kind === "diamond" ? <svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M50 0 100 50 50 100 0 50z" /></svg>
          : <rect width="100%" height="100%" />}
      </svg>
      <p dir="auto" style={fit(el, { share: kind === "diamond" ? 0.5 : kind === "ellipse" ? 0.7 : 1 })}>{el.text}</p>
      <Ends />
    </div>
  );
});
Shape.displayName = "Shape";

export const Sticker = memo(({ data: { el: { props: { name } } } }: Props) => (
  <div className="board-sticker">
    {SEAT_EMOTES.includes(name as SeatEmote)
      ? <Vinyl kind={name === "heart" ? "thanks" : name} />
      // Blank, for a name this build cannot draw. The focus ring needs an svg.
      : <svg aria-hidden viewBox="0 0 40 40"><rect x="4" y="4" width="32" height="32" rx="6" fill="var(--tt-card-face)" /></svg>}
    <Ends />
  </div>
));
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
