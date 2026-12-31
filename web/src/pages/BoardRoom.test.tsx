import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
      el("s", { type: "section", text: "Payments", props: {} }),
      el("n", { text: "Retry the queue" }),
      el("t", { type: "text", text: "Heading", props: { size: "l" } }),
      el("d", { type: "shape", text: "Ready?", props: { kind: "diamond", color: "blue" } }),
      el("k", { type: "sticker", text: "", props: { name: "thumbs-up" } }),
      el("blank", { text: " " }),
      el("link-to-future", { type: "arrow", text: "", props: {}, sourceId: "n", targetId: "future" }),
      el("future", { type: "hologram", text: "Later" }),
      el("a", { type: "arrow", text: "", props: {}, sourceId: "n", targetId: "d" }),
      el("dangling", { type: "arrow", text: "", props: {}, sourceId: "n", targetId: "gone" }),
      el("unlinked", { type: "arrow", text: "", props: {} }),
    ]));
    for (const name of ["Section: Payments", "Yellow note: Retry the queue", "Text: Heading", "Blue diamond: Ready?", "Sticker: Thumbs up", "Yellow note: empty"]) {
      expect(screen.getByRole("group", { name }).tabIndex, name).toBe(0);
    }
    const arrows = () => [...container.querySelectorAll(".react-flow__edge")].map((a) => [a.getAttribute("aria-label"), a.getAttribute("tabindex")]);
    await waitFor(() => expect(arrows()).toHaveLength(1));
    expect(arrows()).toEqual([["Arrow from Yellow note: Retry the queue to Blue diamond: Ready?", "0"]]);
    expect(screen.queryByText("Later")).toBeNull();
    const canvas = screen.getByRole("application", { name: "Board canvas" });
    expect(document.getElementById(canvas.getAttribute("aria-describedby")!)!.textContent).toMatch(/Tab .* Enter .* Arrow keys .* Alt .* Delete /);
    await expectNoViolations(container);
  });

  it("draws elements that lack their text, properties or type", () => {
    const bare = ({ type, ...rest }: Partial<BoardElement>) => ({ ...el("x", rest), id: type ?? "none", type, text: undefined, props: null }) as unknown as BoardElement;
    render(room([...["note", "text", "shape", "sticker", "section"].map((type) => bare({ type })), bare({})]));
    expect(screen.getAllByRole("group").filter((n) => n.matches(".react-flow__node")).map((n) => n.getAttribute("aria-label")))
      .toEqual(["Note: empty", "Text: empty", "Shape: empty", "Sticker: unknown", "Section: empty"]);
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByRole("region", { name: "Board list" }).querySelectorAll(".board-list-summary")).toHaveLength(5);
    expect(screen.getByText(/Sticker: unknown/)).toBeTruthy();
  });

  it("stops at a readable size, and cuts long text at a whole line", () => {
    const style = (over: Partial<BoardElement>) => {
      const { container, unmount } = render(room([el("n", over)]));
      const { fontSize, webkitLineClamp } = container.querySelector<HTMLElement>(".react-flow__node p")!.style;
      unmount();
      return { size: parseFloat(fontSize), lines: Number(webkitLineClamp) };
    };
    expect(style({ text: "Short" }).size).toBe(15);
    // 116px of the note is text: six lines at 12px.
    expect(style({ text: "long ".repeat(100) })).toEqual({ size: 12, lines: 6 });
    // Seventy Latin letters fit at full size, seventy wide glyphs do not.
    const [latin, cjk, emoji] = ["a", "漢", "🎉"].map((c) => style({ text: c.repeat(70) }).size);
    expect(latin).toBe(15);
    expect(cjk).toBeLessThan(15);
    expect(emoji).toBeLessThan(15);
    // A text element keeps the size it was given.
    expect(style({ type: "text", h: 60, text: "long ".repeat(100), props: { size: "m" } })).toEqual({ size: 22, lines: 1 });
  });

  it.each(["thumbs-up", "party", "laugh", "thinking", "heart"])("draws the %s sticker", (name) => {
    const { container } = render(room([el("k", { type: "sticker", props: { name } })]));
    expect(container.querySelector(".board-sticker > svg > path")).not.toBeNull();
  });

  it.each(["p-thumbs-up", "p-laugh", "idea"])("draws a blank for a sticker it does not know: %s", (name) => {
    const { container } = render(room([el("k", { type: "sticker", props: { name } })]));
    // The focus ring is drawn around the svg.
    expect(container.querySelector(".board-sticker > svg > rect")).not.toBeNull();
    expect(container.querySelector(".board-sticker path")).toBeNull();
    expect(screen.getByRole("group", { name: "Sticker: unknown" })).toBeTruthy();
  });

  it("fits the board again when the canvas changes size, until someone zooms or pans", async () => {
    const reports: (() => void)[] = [];
    const Observer = ResizeObserver;
    vi.stubGlobal("ResizeObserver", class extends Observer {
      observe(target: Element) { super.observe(target); reports.push(() => super.observe(target)); }
    });
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
    const { container, rerender } = render(room([el("n", { h: 2000 })]));
    const view = () => container.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
    const resize = async (h: number) => {
      height.mockReturnValue(h);
      await act(async () => reports.forEach((report) => report()));
      await act(() => new Promise((done) => setTimeout(done, 50)));
    };
    await resize(600);
    const before = view();
    await resize(400);
    const after = view();
    expect(after).not.toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await act(() => new Promise((done) => setTimeout(done, 50)));
    const zoomed = view();
    await resize(700);
    expect(view()).toBe(zoomed);
    fireEvent.click(screen.getByRole("button", { name: "Show the whole board" }));
    await resize(400);
    expect(view()).toBe(after);

    fireEvent.wheel(container.querySelector(".react-flow__pane")!, { deltaY: -100 });
    await act(() => new Promise((done) => setTimeout(done, 200)));
    const wheeled = view();
    expect(wheeled).not.toBe(after);
    await resize(700);
    expect(view()).toBe(wheeled);

    // A board that was emptied starts over.
    rerender(room([]));
    rerender(room([el("n", { h: 2000 })]));
    await resize(600);
    await resize(400);
    expect(view()).toBe(after);
  });

  it("lets the author select and move a section", () => {
    const { container } = render(room([el("n", { type: "section", authorId: "me" })]));
    const node = container.querySelector(".react-flow__node")!;
    expect(node).not.toBeNull();
    expect(node.matches(".draggable.selectable")).toBe(true);
    expect(container.querySelector(".react-flow__handle.connectable")).toBeNull();
  });

  it("explains an empty board, and shows the first element that lands", async () => {
    const { rerender, container } = render(room([]));
    expect(screen.getByRole("heading", { name: "Nothing on the board yet" })).toBeTruthy();
    await expectNoViolations(container);
    rerender(room([el("n")]));
    expect(screen.queryByRole("heading", { name: "Nothing on the board yet" })).toBeNull();
    expect(screen.getByRole("group", { name: "Yellow note: n" })).toBeTruthy();
  });

  it("says when the board is frozen, and who can still change it", () => {
    const { rerender } = render(room([el("n")]));
    const [banner] = screen.getAllByRole("status");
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
    const [after] = toFlow([el("a", { [rev]: 2, props: { color: "pink" } })]).nodes;
    expect(after).not.toBe(before);
    expect(after.ariaLabel).toBe("Pink note: a");
  });

  it("rebuilds only the element that has a change of mine on it, or is what I selected", () => {
    const toFlow = createFlow();
    const board = [el("a"), el("b", { x: 300 })];
    const first = toFlow(board).nodes;
    // Not said back by the board yet, so no revision has moved.
    const moved = toFlow([board[0], { ...board[1], x: 400 }]).nodes;
    expect([moved[0] === first[0], moved[1].position.x]).toEqual([true, 400]);
    const picked = toFlow([board[0], { ...board[1], x: 400 }], ({ id }) => ({ selected: id === "a" })).nodes;
    expect([picked[0].selected, picked[1] === moved[1]]).toEqual([true, true]);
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
    expect(edges[0].ariaLabel).toBe("Arrow from Yellow note: a to Yellow note: Billing: link");
  });
});

it("reconnects an arrow even when both possible destinations have the same name", () => {
  const toFlow = createFlow();
  const targets = [el("a"), el("b", { text: "same" }), el("c", { text: "same" })];
  const edge = el("arrow", { type: "arrow", sourceId: "a", targetId: "b" });
  toFlow([...targets, edge]);
  expect(toFlow([...targets, { ...edge, targetId: "c" }]).edges[0].target).toBe("c");
});
