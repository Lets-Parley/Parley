import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { BoardElement, SeatEmote } from "../lib/socket";
import { EMOTE_LABELS } from "../lib/throws";

// The only file that knows both Parley's element and React Flow's node.

/** What this person may do to an element, and is doing. */
export type Doing = { selected?: boolean; mayMove?: boolean; mayEdit?: boolean; open?: boolean; mark?: string; signature?: { name: string; guest?: boolean } };
export type BoardNode = Node<{ el: BoardElement } & Omit<Doing, "selected">>;
export type BoardEdge = Edge<{ el: BoardElement }>;
type Flow = { nodes: BoardNode[]; edges: BoardEdge[] };

const TYPES = ["note", "text", "shape", "sticker", "section"];
const SHAPES: Record<string, string> = { rect: "rectangle", ellipse: "ellipse", diamond: "diamond" };

const capital = (word: string) => word[0].toUpperCase() + word.slice(1);

// A newer server may send a type this build cannot draw, or leave a field out.
export function displayElements(received: BoardElement[]) {
  return received.filter((el) => el.type === "arrow" || TYPES.includes(el.type))
    .map((el) => el.text != null && el.props ? el : { ...el, text: el.text ?? "", props: el.props ?? {} });
}

/** What an element is and says, for someone who cannot see it. */
export function describe(el: BoardElement): string {
  if (el.type === "sticker") return `Sticker: ${EMOTE_LABELS[el.props.name as SeatEmote] ?? "unknown"}`;
  const kind = el.type === "shape" ? (SHAPES[el.props.kind] ?? "shape") : el.type;
  return `${capital(el.props.color ? `${el.props.color} ${kind}` : kind)}: ${el.text.trim() || "empty"}`;
}

// The place, size and text too: a change of yours shows before it has a revision.
const SEEN = ["geoRev", "textRev", "styleRev", "gen", "x", "y", "w", "h", "text", "type", "z", "parentId", "sourceId", "targetId", "authorId"] as const;
const isUnchanged = (a: BoardElement, b: BoardElement) => SEEN.every((key) => a[key] === b[key])
  && (a.props === b.props || (Object.keys(a.props).length === Object.keys(b.props).length && Object.keys(a.props).every((key) => a.props[key] === b.props[key])));
const isSameList = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * Converts elements to React Flow's nodes and edges, handing back the very same
 * object for an element whose revisions have not moved: the library re-renders
 * and re-measures every node it is given anew.
 */
export function createFlow(): (elements: BoardElement[], doing?: (el: BoardElement) => Doing) => Flow {
  let flow: Flow = { nodes: [], edges: [] };
  return (received, doing = () => ({})) => {
    const elements = displayElements(received);
    const byId = new Map(elements.map((el) => [el.id, el]));
    const oldNodes = new Map(flow.nodes.map((n) => [n.id, n]));
    const oldEdges = new Map(flow.edges.map((e) => [e.id, e]));
    const nodes: BoardNode[] = [];
    const edges: BoardEdge[] = [];
    for (const el of elements) {
      if (el.type === "arrow") {
        const from = byId.get(el.sourceId ?? "");
        const to = byId.get(el.targetId ?? "");
        // React Flow cannot draw an edge without both of its ends.
        if (!from || !to || from.type === "arrow" || to.type === "arrow") continue;
        // The label names its ends, so it can change when the arrow has not.
        const ariaLabel = `Arrow from ${describe(from)} to ${describe(to)}${el.text ? ": " + el.text : ""}`;
        const { selected = false, mayEdit = false } = doing(el);
        const old = oldEdges.get(el.id);
        edges.push(old && isUnchanged(old.data!.el, el) && old.ariaLabel === ariaLabel && old.selected === selected && old.deletable === mayEdit ? old : {
          id: el.id, type: "arrow", selectable: true, selected, deletable: mayEdit, source: from.id, target: to.id, data: { el }, ariaLabel,
          markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
        });
        continue;
      }
      const old = oldNodes.get(el.id);
      const { selected = false, mayMove = false, mayEdit = false, open = false, mark, signature } = doing(el);
      nodes.push(old && isUnchanged(old.data.el, el) && old.selected === selected && old.data.mayMove === mayMove
        && old.data.mayEdit === mayEdit && old.data.open === open && old.data.mark === mark
        && old.data.signature?.name === signature?.name && old.data.signature?.guest === signature?.guest ? old : {
        id: el.id,
        type: el.type,
        // The store projects child movement in absolute board coordinates.
        position: { x: el.x, y: el.y },
        width: el.w,
        height: el.h,
        measured: { width: el.w, height: el.h },
        // Elements arrive in stacking order and are drawn in it. Only a section
        // needs a level of its own, under the arrows.
        zIndex: el.type === "section" ? -1 : 0,
        ariaLabel: describe(el) + (signature ? `, by ${signature.name}${signature.guest ? " (guest)" : ""}` : ""),
        domAttributes: { "aria-roledescription": "board element" },
        selected,
        selectable: true,
        draggable: mayMove,
        deletable: mayEdit,
        data: { el, mayMove, mayEdit, open, mark, signature },
      });
    }
    flow = {
      nodes: isSameList(nodes, flow.nodes) ? flow.nodes : nodes,
      edges: isSameList(edges, flow.edges) ? flow.edges : edges,
    };
    return flow;
  };
}
