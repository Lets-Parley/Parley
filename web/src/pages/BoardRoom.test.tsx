import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Envelope } from "../lib/api";
import type { BoardElement } from "../lib/socket";
import { expectNoViolations } from "../test/axe";
import { BoardRoom } from "./BoardRoom";
import { createFlow } from "./BoardRoomFlow";

// React Flow draws an arrow once it has measured both ends, and jsdom has no
// layout: report every element's size as soon as it is watched.
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    report: ResizeObserverCallback;
    constructor(report: ResizeObserverCallback) { this.report = report; }
    observe(target: Element) { queueMicrotask(() => this.report([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver)); }
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
});

const el = (id: string, over: Partial<BoardElement> = {}): BoardElement => ({
  id, type: "note", x: 0, y: 0, w: 180, h: 140, z: "a", text: id, props: { color: "yellow" }, geoRev: 1, textRev: 1, styleRev: 1, gen: 1, ...over,
});
const me = { id: "me", name: "Chris", avatarHue: 10 };
const room = (elements: BoardElement[], state = {}, env = {}) => (
  <BoardRoom me={me} env={{ id: "b", kind: "core.board", facilitatorId: "lead", endedAt: null, participants: [], ...env, state: { frozen: false, elements, ...state } } as unknown as Envelope} />
);

describe("the whiteboard room", () => {
  it("puts every element in the tab order, named by its type and text", async () => {
    const { container } = render(room([
      el("s", { type: "section", text: "Payments" }),
      el("n", { text: "Retry the queue" }),
      el("t", { type: "text", text: "Heading", props: { size: "l" } }),
      el("d", { type: "shape", text: "Ready?", props: { kind: "diamond", color: "blue" } }),
      el("k", { type: "sticker", text: "", props: { name: "thumbs-up" } }),
      el("blank", { text: " " }),
      el("future", { type: "hologram", text: "Later" }),
      el("a", { type: "arrow", text: "", props: {}, sourceId: "n", targetId: "d" }),
      el("dangling", { type: "arrow", text: "", props: {}, sourceId: "n", targetId: "gone" }),
      el("unlinked", { type: "arrow", text: "", props: {} }),
    ]));
    for (const name of ["Section: Payments", "Note: Retry the queue", "Text: Heading", "Diamond: Ready?", "Sticker: Thumbs up", "Note: empty", "Hologram: Later"]) {
      expect(screen.getByRole("group", { name }).tabIndex, name).toBe(0);
    }
    const arrows = () => [...container.querySelectorAll(".react-flow__edge")].map((a) => [a.getAttribute("aria-label"), a.getAttribute("tabindex")]);
    await waitFor(() => expect(arrows()).toHaveLength(1));
    expect(arrows()).toEqual([["Arrow from Note: Retry the queue to Diamond: Ready?", "0"]]);
    await expectNoViolations(container);
  });

  it("offers nothing to drag, connect or select", () => {
    const { container } = render(room([el("n")]));
    const node = container.querySelector(".react-flow__node")!;
    expect(node).not.toBeNull();
    expect(node.matches(".draggable, .selectable")).toBe(false);
    expect(container.querySelector(".react-flow__handle.connectable")).toBeNull();
  });

  it("explains an empty board, and shows the first element that lands", async () => {
    const { rerender, container } = render(room([]));
    expect(screen.getByRole("heading", { name: "Nothing on the board yet" })).toBeTruthy();
    await expectNoViolations(container);
    rerender(room([el("n")]));
    expect(screen.queryByRole("heading", { name: "Nothing on the board yet" })).toBeNull();
    expect(screen.getByRole("group", { name: "Note: n" })).toBeTruthy();
  });

  it("says when the board is frozen, and who can still change it", () => {
    const { rerender } = render(room([el("n")]));
    const banner = screen.getByRole("status");
    expect(banner.textContent).toBe("");
    rerender(room([el("n")], { frozen: true }));
    expect(banner.textContent).toBe("This board is frozen. Only the facilitator can change it.");
    rerender(room([el("n")], { frozen: true }, { facilitatorId: "me" }));
    expect(banner.textContent).toBe("This board is frozen. Only you can change it.");
    rerender(room([el("n")], { frozen: true }, { endedAt: "2026-12-29T10:00:00Z" }));
    expect(banner.textContent).toBe("");
  });
});

describe("the element adapter", () => {
  // Every frame is parsed afresh, so no element object survives one.
  const parsed = (elements: BoardElement[]) => structuredClone(elements);

  it("hands back the same node for an element whose revisions have not moved", () => {
    const toFlow = createFlow();
    const board = [el("a"), el("b", { x: 300 }), el("link", { type: "arrow", sourceId: "a", targetId: "b" })];
    const first = toFlow(board);
    const again = toFlow(parsed(board));
    expect(again.nodes).toBe(first.nodes);
    expect(again.edges).toBe(first.edges);

    const moved = toFlow(parsed([board[0], { ...board[1], x: 400, geoRev: 2 }, board[2]]));
    expect(moved.nodes[0]).toBe(first.nodes[0]);
    expect(moved.nodes[1]).not.toBe(first.nodes[1]);
    expect(moved.nodes[1].position).toEqual({ x: 400, y: 0 });
    expect(moved.edges).toBe(first.edges);
  });

  it.each(["geoRev", "textRev", "styleRev", "gen"] as const)("rebuilds a node when its %s moves", (rev) => {
    const toFlow = createFlow();
    const [before] = toFlow([el("a")]).nodes;
    const [after] = toFlow([el("a", { [rev]: 2, text: "new" })]).nodes;
    expect(after).not.toBe(before);
    expect(after.ariaLabel).toBe("Note: new");
  });

  it("follows the stacking order and drops what was removed", () => {
    const toFlow = createFlow();
    const { nodes: [a, b] } = toFlow([el("a"), el("b")]);
    const flipped = toFlow([el("b"), el("a")]).nodes;
    expect(flipped[0]).toBe(b);
    expect(flipped[1]).toBe(a);
    expect(toFlow([el("b")]).nodes).toEqual([b]);
  });

  it("renames an arrow when the text at either end changes", () => {
    const toFlow = createFlow();
    const link = el("link", { type: "arrow", sourceId: "a", targetId: "b" });
    toFlow([el("a"), el("b"), link]);
    const { edges } = toFlow([el("a"), el("b", { text: "Billing", textRev: 2 }), link]);
    expect(edges[0].ariaLabel).toBe("Arrow from Note: a to Note: Billing");
  });
});
