import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardElement } from "../lib/socket";
import { ToastProvider } from "../lib/ui";
import { useSession } from "../lib/useSession";
import { expectNoViolations } from "../test/axe";
import { BoardRoom } from "./BoardRoom";
import { above } from "./BoardRoomEdits";

// The room as it runs: real session hook, real socket module, real request
// layer. Only the wire is faked, and each test answers it by hand.

class FakeSocket {
  static last: FakeSocket;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor() { FakeSocket.last = this; }
  close() {}
}

const el = (id: string, over: Partial<BoardElement> = {}): BoardElement => ({
  id, type: "note", authorId: "me", x: 0, y: 0, w: 180, h: 140, z: "a1", text: id, props: { color: "yellow" }, geoRev: 1, textRev: 1, styleRev: 1, gen: 1, ...over,
});
type Snapshot = { version: number; elements: BoardElement[]; frozen?: boolean; facilitatorId?: string; endedAt?: string | null };
const envelope = ({ version, elements, frozen = false, facilitatorId = "lead", endedAt = null }: Snapshot, since?: object) => ({
  id: "b1", kind: "core.board", version, facilitatorId, endedAt, participants: [], state: { frozen, elements, ...since },
});

type Op = { op: string; id: string; rev?: number } & Partial<BoardElement>;
type Post = { batch_id: string; ops: Op[]; answer: (status: number, body?: object, headers?: Record<string, string>) => Promise<void>; drop: () => Promise<void> };
let posts: Post[];
let snapshot: Snapshot;
let user: ReturnType<typeof userEvent.setup>;

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

function Room() {
  const { data, status } = useSession("b1");
  return data ? <BoardRoom env={data} me={{ id: "me", name: "Carrie", avatarHue: 10 }} status={status} /> : null;
}
async function open(first: Partial<Snapshot> = {}) {
  snapshot = { version: 10, elements: [el("a")], ...first };
  const view = render(<QueryClientProvider client={new QueryClient()}><ToastProvider><Room /></ToastProvider></QueryClientProvider>);
  await tick(20);
  act(() => FakeSocket.last.onopen?.());
  await tick(20);
  return view;
}
/** A delta, as the hub sends it: whole rows, and the ids that went. */
async function delta(from: number, version: number, rows: BoardElement[], removed: string[] = [], over: Partial<Snapshot> = {}) {
  act(() => FakeSocket.last.onmessage?.({ data: JSON.stringify(envelope({ ...snapshot, ...over, version, elements: rows }, { delta: { fromVersion: from, removed } })) }));
  await tick();
}
const receipt = (version: number, id: string, revs: Partial<BoardElement> = {}) => ({ version, elements: [{ id, geoRev: 1, textRev: 1, styleRev: 1, gen: 1, ...revs }] });

const node = (name: string | RegExp) => screen.getByRole("group", { name });
const at = (name: string | RegExp) => /translate\((.+?)px,(.+?)px\)/.exec(node(name).style.transform)!.slice(1).map(Number);
const field = (name = "Edit text") => screen.getByRole<HTMLTextAreaElement>("textbox", { name });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const alerts = () => screen.queryAllByRole("alert").map((n) => n.textContent).join(" ");

/** jsdom will not take the test's own window as a view, and the library drags by it. */
const inView = <E extends Event>(event: E) => Object.defineProperty(event, "view", { value: window });
async function drag(name: string, dx: number, dy: number) {
  const mouse = (target: Element | Window, type: string, x: number, y: number) =>
    fireEvent(target as Element, inView(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })));
  mouse(node(name), "mousedown", 200, 200);
  // The first step only starts the drag, and moves nothing.
  mouse(window, "mousemove", 205, 200);
  mouse(window, "mousemove", 205 + dx, 200 + dy);
  mouse(window, "mouseup", 205 + dx, 200 + dy);
  await tick(5);
}
async function edit(name: string, text: string) {
  fireEvent.doubleClick(node(name));
  await tick();
  fireEvent.change(field(), { target: { value: text } });
}

beforeEach(() => {
  vi.useFakeTimers();
  // Testing Library waits on a timer of its own, and looks for Jest to turn it.
  vi.stubGlobal("jest", { advanceTimersByTime: vi.advanceTimersByTime.bind(vi) });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("ResizeObserver", class {
    report: ResizeObserverCallback;
    constructor(report: ResizeObserverCallback) { this.report = report; }
    observe(target: Element) { queueMicrotask(() => this.report([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver)); }
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  // A canvas with room for the board at full size, where a pixel dragged is a pixel moved.
  function size(this: HTMLElement) { return this.matches(".react-flow__node") ? 150 : 1000; }
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(size);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(size);
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTimeAsync(ms).then(() => {}) });
  posts = [];
  const reply = (status: number, body: object = {}, headers: Record<string, string> = {}) =>
    ({ status, ok: status < 300, text: async () => JSON.stringify(body), headers: new Headers(headers) }) as Response;
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    if (init?.method !== "POST") return Promise.resolve(reply(200, envelope(snapshot)));
    expect(url).toBe("/api/sessions/b1/actions/apply");
    return new Promise((resolve, reject) => {
      const settled = async (run: () => void) => { run(); await tick(); };
      posts.push({
        ...JSON.parse(init.body as string) as Post,
        answer: (status, body, headers) => settled(() => resolve(reply(status, body, headers))),
        drop: () => settled(() => reject(new TypeError("Failed to fetch"))),
      });
    });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a move", () => {
  it("shows at once, and stays when the receipt comes before the delta", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    expect(at("Yellow note: a")).toEqual([100, 60]);
    expect(posts.map((p) => p.ops)).toEqual([[{ op: "move", id: "a", x: 100, y: 60 }]]);

    await posts[0].answer(200, receipt(11, "a", { geoRev: 2 }));
    expect(at("Yellow note: a")).toEqual([100, 60]);
    await delta(10, 11, [el("a", { x: 100, y: 60, geoRev: 2 })]);
    expect(at("Yellow note: a")).toEqual([100, 60]);
    // Nothing of mine is left over it: the board decides from here.
    await delta(11, 12, [el("a", { x: 7, y: 8, geoRev: 3 })]);
    expect(at("Yellow note: a")).toEqual([7, 8]);
  });

  it("gives way when the delta comes before the receipt, also to a later move by someone else", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await delta(10, 11, [el("a", { x: 100, y: 60, geoRev: 2 })]);
    await delta(11, 12, [el("a", { x: 7, y: 8, geoRev: 3 })]);
    expect(at("Yellow note: a")).toEqual([7, 8]);
    await posts[0].answer(200, receipt(11, "a", { geoRev: 2 }));
    expect(at("Yellow note: a")).toEqual([7, 8]);
  });

  it("gives way to a snapshot that covers it, though someone else has moved the note again since", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await posts[0].answer(200, receipt(11, "a", { geoRev: 2 }));
    act(() => FakeSocket.last.onmessage?.({ data: JSON.stringify(envelope({ version: 12, elements: [el("a", { x: 7, y: 8, geoRev: 3 })] })) }));
    await tick();
    expect(at("Yellow note: a")).toEqual([7, 8]);
  });

  it("stays while the delta that arrives is about something else", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await delta(10, 11, [el("b", { x: 500 })]);
    expect(at("Yellow note: a")).toEqual([100, 60]);
  });

  it("goes back when the board refuses it, and says why", async () => {
    await open({ elements: [el("a", { authorId: "derek" })] });
    await drag("Yellow note: a", 100, 60);
    await posts[0].answer(409, { error: "the whiteboard is frozen", code: "frozen" });
    expect(at("Yellow note: a")).toEqual([0, 0]);
    expect(screen.getByText("The board is frozen.")).toBeTruthy();
  });

  it("sends moves one at a time, in the order they were made", async () => {
    await open();
    await drag("Yellow note: a", 100, 0);
    await drag("Yellow note: a", 50, 0);
    expect(posts).toHaveLength(1);
    await posts[0].answer(200, receipt(11, "a", { geoRev: 2 }));
    expect(posts.map((p) => p.ops[0].x)).toEqual([100, 150]);
    // The first one landing does not pull the note back from the second.
    await delta(10, 11, [el("a", { x: 100, geoRev: 2 })]);
    expect(at("Yellow note: a")).toEqual([150, 0]);
  });
});

describe("text", () => {
  it("is saved three seconds after the last key, and shown as unsaved until the board has it", async () => {
    await open();
    await edit("Yellow note: a", "first");
    expect(screen.getByText("Unsaved")).toBeTruthy();
    await tick(2900);
    fireEvent.change(field(), { target: { value: "first draft" } });
    await tick(2900);
    expect(posts).toHaveLength(0);
    await tick(200);
    expect(posts[0].ops).toEqual([{ op: "text", id: "a", text: "first draft", rev: 1 }]);
    expect(screen.getByText("Unsaved")).toBeTruthy();
    await posts[0].answer(200, receipt(11, "a", { textRev: 2 }));
    expect(screen.queryByText("Unsaved")).toBeNull();
    // Still open, and my own save is not somebody else's change.
    fireEvent.change(field(), { target: { value: "second" } });
    fireEvent.blur(field());
    await tick();
    expect(posts[1].ops).toEqual([{ op: "text", id: "a", text: "second", rev: 2 }]);
  });

  it("guards a second save with the first one's revision when the delta beats the receipt", async () => {
    await open();
    await edit("Yellow note: a", "one");
    await tick(3000);
    fireEvent.change(field(), { target: { value: "one two" } });
    await delta(10, 11, [el("a", { text: "one", textRev: 2 })]);
    expect(field().value).toBe("one two");
    fireEvent.blur(field());
    await posts[0].drop();
    await tick();
    expect(posts[1].ops).toEqual([{ op: "text", id: "a", text: "one two", rev: 2 }]);
  });

  it.each(["{Enter}", "{Escape}"])("is saved by %s, which goes back to the element", async (key) => {
    await open();
    await edit("Yellow note: a", "done");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(posts).toHaveLength(0);
    fireEvent.change(field(), { target: { value: "done" } });
    await user.keyboard(key);
    expect(posts[0].ops).toMatchObject([{ op: "text", text: "done" }]);
    expect(document.activeElement).toBe(node("Yellow note: done"));
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("follows someone else's change while the open text has none of mine", async () => {
    await open();
    fireEvent.doubleClick(node("Yellow note: a"));
    await delta(10, 11, [el("a", { text: "theirs", textRev: 2 })]);
    expect(field().value).toBe("theirs");
    fireEvent.blur(field());
    await tick();
    expect(posts).toHaveLength(0);
  });

  it("puts my draft beside the other version when someone else was first, and keeps mine if I say so", async () => {
    await open();
    await edit("Yellow note: a", "my draft");
    await delta(10, 11, [el("a", { text: "their words", textRev: 2 })]);
    expect(field().value).toBe("my draft");
    await tick(3000);
    expect(posts[0].ops[0].rev).toBe(1);
    await posts[0].answer(409, { error: "that element has changed", code: "stale", op: 0 });

    const card = screen.getByRole("region", { name: "Someone else changed this text" });
    expect(within(card).getByText("their words")).toBeTruthy();
    expect(field("Your draft").value).toBe("my draft");
    // I was typing, and still can.
    expect(document.activeElement).toBe(field("Your draft"));
    fireEvent.change(field("Your draft"), { target: { value: "both of ours" } });
    fireEvent.click(button("Keep mine"));
    await tick();
    expect(posts[1].ops).toEqual([{ op: "text", id: "a", text: "both of ours", rev: 2 }]);
    expect(node("Yellow note: both of ours")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /changed this text/ })).toBeNull();
  });

  it("has no accessibility violations with the choice open", async () => {
    const { container } = await open();
    await edit("Yellow note: a", "my draft");
    fireEvent.blur(field());
    await delta(10, 11, [el("a", { text: "their words", textRev: 2 })]);
    await posts[0].answer(409, { error: "that element has changed", code: "stale", op: 0 });
    expect(button("Keep mine")).toBeTruthy();
    vi.useRealTimers();
    await expectNoViolations(container);
  });

  it("waits for the other version when the refusal comes first, and lets it win if I say so", async () => {
    await open();
    await edit("Yellow note: a", "my draft");
    fireEvent.blur(field());
    await tick();
    await posts[0].answer(409, { error: "that element has changed", code: "stale", op: 0 });
    expect(button("Keep mine").disabled).toBe(true);
    await delta(10, 11, [el("a", { text: "their words", textRev: 2 })]);
    expect(button("Keep mine").disabled).toBe(false);
    fireEvent.click(button("Use theirs"));
    await tick();
    expect(node("Yellow note: their words")).toBeTruthy();
    expect(posts).toHaveLength(1);
  });

  it("keeps the draft of a note deleted under it, and offers it as a new note", async () => {
    await open({ elements: [el("a", { x: 40, y: 50 })] });
    await edit("Yellow note: a", "worth keeping");
    await delta(10, 11, [], ["a"]);
    expect(screen.getByRole("region", { name: "This note was deleted" })).toBeTruthy();
    expect(field("Your draft").value).toBe("worth keeping");
    await tick(5000);
    expect(posts).toHaveLength(0);
    fireEvent.click(button("Add as a new note"));
    await tick();
    const [op] = posts[0].ops;
    expect(op).toMatchObject({ op: "create", type: "note", text: "worth keeping", x: 40, y: 50, props: { color: "yellow" } });
    expect(op.id).not.toBe("a");
    expect(node("Yellow note: worth keeping")).toBeTruthy();
  });

  it("keeps the draft when the refusal is the first news of the delete", async () => {
    await open();
    await edit("Yellow note: a", "worth keeping");
    fireEvent.blur(field());
    await tick();
    await posts[0].answer(409, { error: "that element is not on the board", code: "gone", op: 0 });
    await delta(10, 11, [], ["a"]);
    expect(screen.getByRole("region", { name: "This note was deleted" })).toBeTruthy();
    expect(field("Your draft").value).toBe("worth keeping");
  });

  it("keeps the draft when the board is frozen first", async () => {
    await open();
    await edit("Yellow note: a", "too late");
    fireEvent.blur(field());
    await tick();
    await posts[0].answer(409, { error: "the whiteboard is frozen", code: "frozen" });
    expect(screen.getByRole("region", { name: "Your text was not saved" }).textContent).toContain("The board is frozen.");
    expect(field("Your draft").value).toBe("too late");
  });
});

describe("a change the board has not confirmed", () => {
  it("says so on a rate limit, and sends the same batch again when the wait is over", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await posts[0].answer(429, { error: "too many changes", limit: "user" }, { "Retry-After": "2" });
    expect(alerts()).toContain("Not confirmed.");
    expect(within(node("Yellow note: a")).getByText("Not confirmed")).toBeTruthy();
    expect(at("Yellow note: a")).toEqual([100, 60]);
    await tick(1900);
    expect(posts).toHaveLength(1);
    await tick(200);
    expect(posts[1]).toMatchObject({ batch_id: posts[0].batch_id, ops: posts[0].ops });
    await posts[1].answer(200, receipt(11, "a", { geoRev: 2 }));
    expect(alerts()).toBe("");
    expect(at("Yellow note: a")).toEqual([100, 60]);
  });

  it("says so when the request is lost, and lets me send it again or let it go", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await posts[0].drop();
    expect(alerts()).toContain("Not confirmed.");
    await tick(60_000);
    expect(posts).toHaveLength(1);
    fireEvent.click(button("Try again"));
    await tick();
    expect(posts[1].batch_id).toBe(posts[0].batch_id);
    await posts[1].drop();
    fireEvent.click(button("Discard changes"));
    await tick();
    expect(alerts()).toBe("");
    expect(at("Yellow note: a")).toEqual([0, 0]);
  });

  it("says so when the room disconnects before an answer, and offers no tools meanwhile", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    act(() => FakeSocket.last.onclose?.({ code: 1006 }));
    expect(alerts()).toContain("Not confirmed.");
    expect(button("Add a note").disabled).toBe(true);
    expect(node("Yellow note: a").matches(".draggable")).toBe(false);
    // It had landed after all: the room says so when it is back.
    snapshot = { version: 11, elements: [el("a", { x: 100, y: 60, geoRev: 2 })] };
    await tick(1000);
    act(() => FakeSocket.last.onopen?.());
    act(() => FakeSocket.last.onmessage?.({ data: JSON.stringify(envelope(snapshot)) }));
    await tick(100);
    expect(alerts()).toBe("");
    expect(button("Add a note").disabled).toBe(false);
  });
});

describe("the keyboard", () => {
  it("adds each kind of element", async () => {
    await open({ elements: [] });
    expect(screen.getByRole("heading", { name: "Nothing on the board yet" }).parentElement!.textContent).not.toMatch(/view only/i);
    button("Add a note").focus();
    await user.keyboard("{Enter}");
    // Straight into its text.
    expect(document.activeElement).toBe(field());
    await user.keyboard("Hi{Enter}");
    button("Add text").focus();
    await user.keyboard("{Enter}");
    await user.keyboard("Title{Enter}");
    button("Add a shape").focus();
    await user.keyboard("{Enter}{ArrowDown}{ArrowDown}{Enter}");
    await user.keyboard("Ready?{Enter}");
    button("Add a sticker").focus();
    await user.keyboard("{Enter}{ArrowDown}{Enter}");
    await tick(10);
    for (const name of ["Yellow note: Hi", "Text: Title", "Blue diamond: Ready?"]) expect(node(name)).toBeTruthy();
    expect(document.activeElement).toBe(node(/^Sticker: /));

    for (let i = 0; i < 7; i++) await posts[i].answer(200, receipt(11 + i, posts[i].ops[0].id));
    const sent = posts.flatMap((p) => p.ops);
    expect(sent.map((op) => [op.op, op.type ?? op.text])).toEqual([
      ["create", "note"], ["text", "Hi"], ["create", "text"], ["text", "Title"], ["create", "shape"], ["text", "Ready?"], ["create", "sticker"],
    ]);
    expect(sent.at(-1)!.props).toEqual({ name: "party" });
    // Each lands on top of the last.
    const keys = sent.flatMap((op) => (op.z ? [op.z] : []));
    expect(keys).toEqual(keys.toSorted());
    expect(new Set(keys).size).toBe(4);
  });

  it("selects, moves, resizes, opens and deletes", async () => {
    await open();
    node("Yellow note: a").focus();
    await user.keyboard("{Enter}");
    expect(node("Yellow note: a").matches(".selected")).toBe(true);
    expect(screen.queryByRole("textbox")).toBeNull();

    await user.keyboard("{ArrowRight}{ArrowRight}{Shift>}{ArrowDown}{/Shift}");
    expect(at("Yellow note: a")).toEqual([10, 20]);
    expect(posts).toHaveLength(0);
    await tick(500);
    // A run of key presses is one move.
    expect(posts.map((p) => p.ops)).toEqual([[{ op: "move", id: "a", x: 10, y: 20 }]]);
    await posts[0].answer(200, receipt(11, "a", { geoRev: 2 }));

    await user.keyboard("{Alt>}{ArrowRight}{ArrowUp}{/Alt}");
    await tick(500);
    expect(posts[1].ops).toEqual([{ op: "resize", id: "a", x: 10, y: 20, w: 200, h: 120 }]);
    await posts[1].answer(200, receipt(12, "a", { geoRev: 3 }));

    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(field());
    await user.keyboard("{Backspace}b{Enter}");
    expect(posts[2].ops).toEqual([{ op: "text", id: "a", text: "b", rev: 1 }]);
    await posts[2].answer(200, receipt(13, "a", { geoRev: 3, textRev: 2 }));

    await user.keyboard("{Delete}");
    await tick();
    expect(posts[3].ops).toEqual([{ op: "delete", id: "a" }]);
    expect(screen.queryByRole("group", { name: "Yellow note: b" })).toBeNull();
    // The focus is not lost with it.
    expect(document.activeElement).toBe(screen.getByRole("application", { name: "Board canvas" }));
  });

  it("reaches the same edit and delete from the board tools", async () => {
    await open();
    fireEvent.click(node("Yellow note: a"));
    await user.click(button("Edit text"));
    expect(document.activeElement).toBe(field());
    await user.keyboard("{Escape}");
    await user.click(button("Delete"));
    expect(posts[0].ops).toEqual([{ op: "delete", id: "a" }]);
  });
});

describe("what each person may do", () => {
  it("lets anyone move someone else's note and read all of it, and offers nothing else on it", async () => {
    const { container } = await open({ elements: [el("a", { authorId: "derek", text: "long ".repeat(90).trim() })] });
    const name = /^Yellow note: long/;
    node(name).focus();
    await user.keyboard("{Enter}");
    expect(node(name).matches(".draggable")).toBe(true);
    expect(container.querySelector(".react-flow__resize-control")).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}{Delete}");
    await tick(1000);
    expect(posts).toHaveLength(0);
    expect(node(name)).toBeTruthy();

    await user.click(button("Read the whole text"));
    expect(field("Text").readOnly).toBe(true);
    expect(field("Text").value).toHaveLength(449);
    await user.keyboard("x{Escape}");
    expect(posts).toHaveLength(0);
  });

  it("lets the facilitator edit, resize and delete what others made, also on a frozen board", async () => {
    const { container } = await open({ elements: [el("a", { authorId: "derek" })], facilitatorId: "me", frozen: true });
    fireEvent.click(node("Yellow note: a"));
    expect(container.querySelectorAll(".react-flow__resize-control.handle")).toHaveLength(4);
    expect(button("Edit text")).toBeTruthy();
    expect(button("Delete")).toBeTruthy();
    expect(button("Add a note").disabled).toBe(false);
  });

  it.each([["frozen", { frozen: true }], ["ended", { endedAt: "2026-12-29T10:00:00Z" }]])("offers no change on a board that is %s", async (_, over) => {
    const { container } = await open(over);
    fireEvent.click(node("Yellow note: a"));
    expect(node("Yellow note: a").matches(".draggable")).toBe(false);
    expect(container.querySelector(".react-flow__resize-control")).toBeNull();
    expect(container.querySelector(".react-flow__handle.connectable")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add|Delete|Edit/ })).toBeNull();
    expect(button("Read the whole text")).toBeTruthy();
    node("Yellow note: a").focus();
    await user.keyboard("{ArrowRight}{Delete}");
    await tick(1000);
    expect(posts).toHaveLength(0);
    expect(document.getElementById("board-help")!.textContent).toContain("not change it");
  });
});

describe("two fingers on a note", () => {
  it("zoom the canvas, and leave the note where it was", async () => {
    Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });
    const { container } = await open();
    const view = container.querySelector<HTMLElement>(".react-flow__viewport")!;
    const zoom = () => Number(/scale\((.+?)\)/.exec(view.style.transform)![1]);
    const target = node("Yellow note: a");
    const finger = (identifier: number, x: number) => ({ identifier, target, clientX: x, clientY: 100, pageX: x, pageY: 100 }) as unknown as Touch;
    const touch = (type: string, touches: Touch[], changedTouches = touches) => act(() => {
      target.dispatchEvent(inView(new window.TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches, targetTouches: touches })));
    });
    const before = zoom();
    touch("touchstart", [finger(1, 100)]);
    touch("touchmove", [finger(1, 110)]);
    touch("touchstart", [finger(1, 110), finger(2, 210)], [finger(2, 210)]);
    touch("touchmove", [finger(1, 60), finger(2, 260)]);
    touch("touchend", [], [finger(1, 60), finger(2, 260)]);
    await tick(1000);
    expect(zoom()).toBeCloseTo(before * 2, 1);
    expect(at("Yellow note: a")).toEqual([0, 0]);
    expect(posts).toHaveLength(0);
    delete (navigator as unknown as Record<string, unknown>).maxTouchPoints;
  });
});

it("stacks a new element above the top one without the key growing each time", () => {
  let z = "a0";
  for (let i = 0; i < 1500; i++) {
    const next = above(z);
    expect(next > z).toBe(true);
    z = next;
  }
  expect(z.length).toBeLessThanOrEqual(64);
  expect(z).toMatch(/^[0-9A-Za-z]+$/);
});
