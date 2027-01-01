import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { BoardElement, SeatEmote } from "../lib/socket";
import { EMOTE_LABELS } from "../lib/throws";

// The only file that knows both Parley's element and React Flow's node.

/** What this person may do to an element, and is doing. */
export type Doing = { selected?: boolean; mayMove?: boolean; mayEdit?: boolean; open?: boolean; mark?: string };
export type BoardNode = Node<{ el: BoardElement } & Omit<Doing, "selected">>;
export type BoardEdge = Edge<{ el: BoardElement }>;
type Flow = { nodes: BoardNode[]; edges: BoardEdge[] };

const TYPES = ["note", "text", "shape", "sticker", "section"];
const SHAPES: Record<string, string> = { rect: "rectangle", ellipse: "ellipse", diamond: "diamond" };

const capital = (word: string) => word[0].toUpperCase() + word.slice(1);

/** What an element is and says, for someone who cannot see it. */
export function describe(el: BoardElement): string {
  if (el.type === "sticker") return `Sticker: ${EMOTE_LABELS[el.props.name as SeatEmote] ?? "unknown"}`;
  const kind = el.type === "shape" ? (SHAPES[el.props.kind] ?? "shape") : el.type;
  return `${capital(el.props.color ? `${el.props.color} ${kind}` : kind)}: ${el.text.trim() || "empty"}`;
}

// The place, size and text too: a change of yours shows before it has a revision.
const SEEN = ["geoRev", "textRev", "styleRev", "gen", "x", "y", "w", "h", "text"] as const;
const isUnchanged = (a: BoardElement, b: BoardElement) => SEEN.every((key) => a[key] === b[key]);
const isSameList = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * Converts elements to React Flow's nodes and edges, handing back the very same
 * object for an element whose revisions have not moved: the library re-renders
 * and re-measures every node it is given anew.
 */
export function createFlow(): (elements: BoardElement[], doing?: (el: BoardElement) => Doing) => Flow {
  let flow: Flow = { nodes: [], edges: [] };
  return (received, doing = () => ({})) => {
    // A newer server may send a type this build cannot draw, or leave a field out.
    const elements = received
      .filter((el) => el.type === "arrow" || TYPES.includes(el.type))
      .map((el) => ({ ...el, text: el.text ?? "", props: el.props ?? {} }));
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
        const ariaLabel = `Arrow from ${describe(from)} to ${describe(to)}`;
        const old = oldEdges.get(el.id);
        edges.push(old && isUnchanged(old.data!.el, el) && old.ariaLabel === ariaLabel ? old : {
          id: el.id, type: "arrow", selectable: false, source: from.id, target: to.id, data: { el }, ariaLabel,
          markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
        });
        continue;
      }
      const old = oldNodes.get(el.id);
      const { selected = false, mayMove = false, mayEdit = false, open = false, mark } = doing(el);
      // A section carries what is in it, which this room cannot do yet.
      const isFixed = el.type === "section";
      nodes.push(old && isUnchanged(old.data.el, el) && old.selected === selected && old.data.mayMove === mayMove
        && old.data.mayEdit === mayEdit && old.data.open === open && old.data.mark === mark ? old : {
        id: el.id,
        type: el.type,
        // Absolute, for an element in a section too: nothing here moves with its parent.
        position: { x: el.x, y: el.y },
        width: el.w,
        height: el.h,
        measured: { width: el.w, height: el.h },
        // Elements arrive in stacking order and are drawn in it. Only a section
        // needs a level of its own, under the arrows.
        zIndex: el.type === "section" ? -1 : 0,
        ariaLabel: describe(el),
        domAttributes: { "aria-roledescription": "board element", ...(isFixed && { "aria-describedby": undefined }) },
        selected,
        selectable: !isFixed,
        draggable: mayMove && !isFixed,
        deletable: mayEdit && !isFixed,
        data: { el, mayMove, mayEdit, open, mark },
      });
    }
    flow = {
      nodes: isSameList(nodes, flow.nodes) ? flow.nodes : nodes,
      edges: isSameList(edges, flow.edges) ? flow.edges : edges,
    };
    return flow;
  };
}
