import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardElement } from "../lib/socket";
import { ToastProvider } from "../lib/ui";
import { useSession } from "../lib/useSession";
import { expectNoViolations } from "../test/axe";
import { BoardRoom } from "./BoardRoom";
import type { Envelope } from "../lib/api";
import { above, colorOf, createEdits } from "./BoardRoomEdits";

// The room as it runs: real session hook, real socket module, real request
// layer. Only the wire is faked, and each test answers it by hand.

class FakeSocket {
  static last: FakeSocket;
  static OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent: { cursor: { x: number; y: number; drag?: unknown } }[] = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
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
  id: "b1", kind: "core.board", version, facilitatorId, endedAt, participants: [{ userId: "derek", name: "Derek", avatarHue: 1, spectator: false }], state: { frozen, elements, ...since },
});

type Op = { op: string; id: string; rev?: number; textRev?: number } & Partial<BoardElement>;
type Post = { batch_id: string; guard?: ReturnType<typeof receipt>; ops: Op[]; answer: (status: number, body?: object, headers?: Record<string, string>) => Promise<void>; drop: () => Promise<void> };
let posts: Post[];
let snapshot: Snapshot;
let user: ReturnType<typeof userEvent.setup>;

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

function Room() {
  const { data, status, cursors } = useSession("b1");
  return data ? <BoardRoom cursors={cursors} env={data} me={{ id: "me", name: "Carrie", avatarHue: 10 }} status={status} /> : null;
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
const drag = (name: string, dx: number, dy: number) => dragFrom(node(name), dx, dy);
async function dragFrom(target: Element, dx: number, dy: number) {
  const mouse = (on: Element | Window, type: string, x: number, y: number) =>
    fireEvent(on as Element, inView(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })));
  mouse(target, "mousedown", 200, 200);
  // The first step only starts the drag, and moves nothing.
  mouse(window, "mousemove", 205, 200);
  mouse(window, "mousemove", 205 + dx, 200 + dy);
  mouse(window, "mouseup", 205 + dx, 200 + dy);
  await tick(5);
}
async function pressDelete() {
  await user.keyboard("{Delete}");
  await tick();
  await user.keyboard("{Delete}");
  await tick();
}
async function discard() {
  fireEvent.click(button("Discard changes"));
  fireEvent.click(button("Discard all of them?"));
  await tick();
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
  const reply = (status: number, body: object | null = {}, headers: Record<string, string> = {}) =>
    ({ status, ok: status < 300, text: async () => JSON.stringify(body), headers: new Headers(headers) }) as Response;
  vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    if (init?.method !== "POST") return Promise.resolve(reply(200, envelope(snapshot)));
    expect(url).toBe("/api/sessions/b1/actions/apply");
    return new Promise((resolve, reject) => {
      const settled = async (run: () => void) => { run(); await tick(); };
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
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
    await drag("Yellow note: a, by Derek", 100, 60);
    await posts[0].answer(409, { error: "the whiteboard is frozen", code: "frozen" });
    expect(at("Yellow note: a, by Derek")).toEqual([0, 0]);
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
    expect(posts).toHaveLength(1);
    fireEvent.click(button("Try again"));
    expect(posts[1]).toMatchObject({ batch_id: posts[0].batch_id, retryAtVersion: 10 });
    await posts[1].answer(200, receipt(11, "a", { textRev: 2 }));
    expect(posts[2].ops).toEqual([{ op: "text", id: "a", text: "one two", rev: 2 }]);
  });

  it.each(["{Enter}"])("is saved by %s, which goes back to the element", async (key) => {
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
    fireEvent.click(button("Replace with mine"));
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
    expect(button("Replace with mine")).toBeTruthy();
    vi.useRealTimers();
    await expectNoViolations(container);
  });

  it("waits for the other version when the refusal comes first, and lets it win if I say so", async () => {
    await open();
    await edit("Yellow note: a", "my draft");
    fireEvent.blur(field());
    await tick();
    await posts[0].answer(409, { error: "that element has changed", code: "stale", op: 0 });
    expect(button("Replace with mine").disabled).toBe(true);
    await delta(10, 11, [el("a", { text: "their words", textRev: 2 })]);
    expect(button("Replace with mine").disabled).toBe(false);
    fireEvent.click(button("Keep theirs"));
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
    // It clears by itself: said, but not in the way.
    expect(alerts()).toBe("");
    expect(screen.getAllByText("Saving is slow. Retrying…")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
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
    expect(alerts()).toContain("Not saved yet");
    await tick(60_000);
    expect(posts).toHaveLength(1);
    fireEvent.click(button("Try again"));
    await tick();
    expect(posts[1].batch_id).toBe(posts[0].batch_id);
    await posts[1].drop();
    fireEvent.click(button("Discard changes"));
    await tick();
    expect(at("Yellow note: a")).toEqual([100, 60]);
    fireEvent.click(button("Discard all of them?"));
    await tick();
    expect(alerts()).toBe("");
    expect(at("Yellow note: a")).toEqual([0, 0]);
  });

  it("says so when the room disconnects before an answer, and offers no tools meanwhile", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    act(() => FakeSocket.last.onclose?.({ code: 1006 }));
    expect(alerts()).toContain("Not saved yet");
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
    within(screen.getByRole("group", { name: "Board tools" })).getByRole("button", { name: "Add a note" }).focus();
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
    for (const name of ["Gray note: Hi", "Text: Title", "Blue diamond: Ready?"]) expect(node(name)).toBeTruthy();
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

    await pressDelete();
    expect(posts[3].ops).toEqual([{ op: "delete", id: "a" }]);
    expect(posts[3].guard).toEqual(receipt(13, "a", { geoRev: 3, textRev: 2 }));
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
    expect(posts).toHaveLength(0);
    await user.click(button("Delete?"));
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
    fireEvent.click(node("Yellow note: a, by Derek"));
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

describe("a change that waits its turn", () => {
  it("is not taken for one the board has made, because the board looks like it", async () => {
    await open();
    await drag("Yellow note: a", 100, 0);
    await drag("Yellow note: a", -100, 0);
    await delta(10, 11, [el("a", { text: "theirs", textRev: 2 })]);
    await posts[0].answer(200, receipt(12, "a", { geoRev: 2, textRev: 2 }));
    expect(posts.map((p) => p.ops[0].x)).toEqual([100, 0]);
    // Nor is it once it is sent, while the one before it is still to be shown.
    await delta(11, 12, [el("a", { x: 100, geoRev: 2, text: "theirs", textRev: 2 })]);
    expect(at("Yellow note: theirs")).toEqual([0, 0]);
  });

  it("is sent when it puts a text back as it was", async () => {
    await open();
    await edit("Yellow note: a", "b");
    fireEvent.blur(field());
    await tick();
    await edit("Yellow note: b", "a");
    fireEvent.blur(field());
    await tick();
    await delta(10, 11, [el("a", { x: 7, geoRev: 2 })]);
    await posts[0].answer(200, receipt(12, "a", { geoRev: 2, textRev: 2 }));
    expect(posts[1].ops).toEqual([{ op: "text", id: "a", text: "a", rev: 2 }]);
  });

  it("waits for the receipt even after an identical move", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await posts[0].drop();
    await drag("Yellow note: a", 10, 0);
    expect(alerts()).not.toBe("");
    await delta(10, 11, [el("a", { x: 100, y: 60, geoRev: 2 })]);
    expect(posts).toHaveLength(1);
    fireEvent.click(button("Try again"));
    await posts[1].answer(200, receipt(11, "a", { geoRev: 2 }));
    expect(alerts()).toBe("");
    expect(posts[2].ops[0].x).toBe(110);
  });
});

describe("someone else's text", () => {
  it.each([false, true])("protects unseen text before the receipt, reopen=%s", async (reopen) => {
    await open();
    await edit("Yellow note: a", "X");
    await tick(3000);
    if (reopen) fireEvent.blur(field());
    // The board took mine, then theirs, and tells me both at once.
    await delta(10, 12, [el("a", { text: "Y", textRev: 3 })]);
    if (reopen) fireEvent.doubleClick(node("Yellow note: X"));
    fireEvent.change(field(), { target: { value: "X and more" } });
    await tick(3000);
    await posts[0].answer(200, receipt(11, "a", { textRev: 2 }));
    expect(posts[1].ops[0].rev).toBe(2);
    await posts[1].answer(409, { error: "that element has changed", code: "stale", op: 0 });
    expect(within(screen.getByRole("region", { name: "Someone else changed this text" })).getByText("Y")).toBeTruthy();
    expect(field("Your draft").value).toBe("X and more");
  });

  it("is not deleted with a text box I left blank", async () => {
    await open({ elements: [el("a", { type: "text", props: { size: "m" }, text: "old" })] });
    await edit("Text: old", "");
    await delta(10, 11, [el("a", { type: "text", props: { size: "m" }, text: "theirs", textRev: 2 })]);
    fireEvent.blur(field());
    await tick();
    expect(posts).toHaveLength(0);
    expect(node("Text: theirs")).toBeTruthy();
  });

  it("is not deleted when I only looked into a new, empty box of theirs", async () => {
    await open({ facilitatorId: "me", elements: [el("a", { type: "text", props: { size: "m" }, text: "", authorId: "derek" })] });
    fireEvent.doubleClick(node("Text: empty"));
    await tick();
    fireEvent.blur(field());
    await tick();
    expect(posts).toHaveLength(0);
    expect(node("Text: empty")).toBeTruthy();
  });

  it("leaves one draft when the delete and the refusal both arrive", async () => {
    await open();
    await edit("Yellow note: a", "worth keeping");
    await tick(3000);
    await delta(10, 11, [], ["a"]);
    await posts[0].answer(409, { error: "that element is not on the board", code: "gone", op: 0 });
    expect(screen.getAllByRole("region", { name: /was deleted/ })).toHaveLength(1);
    fireEvent.click(button("Discard draft"));
    await tick();
    expect(screen.queryByRole("region", { name: /was deleted/ })).toBeNull();
  });

  it("leaves no draft of a deleted note I had not typed in", async () => {
    await open();
    fireEvent.doubleClick(node("Yellow note: a"));
    await delta(10, 11, [], ["a"]);
    expect(screen.queryByRole("region", { name: /was deleted/ })).toBeNull();
  });
});

describe("a refusal", () => {
  const three = { elements: ["a", "b", "c"].map((id, i) => el(id, { x: i * 200 })) };
  async function selectAll() {
    fireEvent.click(node("Yellow note: a"));
    fireEvent.keyDown(document, { key: "Control", code: "Control" });
    for (const id of ["b", "c"]) fireEvent.click(node(`Yellow note: ${id}`), { ctrlKey: true });
    fireEvent.keyUp(document, { key: "Control", code: "Control" });
    await tick();
  }

  it("requires fresh confirmation if one selected element disappears", async () => {
    await open(three);
    await selectAll();
    await pressDelete();
    expect(posts[0].ops.map((op) => op.id)).toEqual(["a", "b", "c"]);
    await delta(10, 11, [], ["b"]);
    await posts[0].answer(409, { error: "that element is not on the board", code: "gone", op: 1 });
    expect(posts).toHaveLength(1);
    expect(node("Yellow note: a")).toBeTruthy();
    expect(node("Yellow note: c")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Yellow note: b" })).toBeNull();
  });

  it("of a whole batch brings everything back, and says why", async () => {
    await open(three);
    await selectAll();
    await pressDelete();
    await posts[0].answer(409, { error: "only the author or the facilitator can do that", code: "forbidden", op: 2 });
    expect(screen.getAllByRole("group", { name: /^Yellow note/ })).toHaveLength(3);
    expect(screen.getByText("Only its author or the facilitator can change that.")).toBeTruthy();
  });

  it("that says nothing readable still puts things back", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await posts[0].answer(404, JSON.parse("null") as object);
    expect(at("Yellow note: a")).toEqual([0, 0]);
  });

  it("of a note already deleted again on this screen still leaves its text", async () => {
    await open();
    await edit("Yellow note: a", "worth keeping");
    await delta(10, 11, [], ["a"]);
    fireEvent.click(button("Add as a new note"));
    await tick();
    fireEvent.click(node("Yellow note: worth keeping"));
    await pressDelete();
    await posts[0].answer(409, { error: "there is no room for another element", code: "full", op: 0 });
    expect(field("Your draft").value).toBe("worth keeping");
  });
});

describe("a send that does not get through", () => {
  it("is given up on when no answer comes at all", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await tick(14_000);
    expect(alerts()).toBe("");
    await tick(2000);
    expect(alerts()).toContain("Not saved yet");
    fireEvent.click(button("Try again"));
    await tick();
    expect(posts[1].batch_id).toBe(posts[0].batch_id);
  });

  it("can be sent again after a server error", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await posts[0].answer(503, { error: "try later" });
    expect(alerts()).toContain("Not saved yet");
    fireEvent.click(button("Try again"));
    await tick();
    await posts[1].answer(200, receipt(11, "a", { geoRev: 2 }));
    expect(alerts()).toBe("");
    expect(at("Yellow note: a")).toEqual([100, 60]);
  });

  it("cannot be sent again when the board has forgotten whether it took it", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await posts[0].drop();
    await tick(3_600_000);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(button("Discard changes")).toBeTruthy();
    expect(posts).toHaveLength(1);
  });

  it("waits longer each time the board is busy and does not say how long", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      await posts[i].answer(429, { error: "too many changes", limit: "room" });
      let waited = 0;
      while (posts.length === i + 1 && waited < 120) { await tick(1000); waited++; }
      waits.push(waited);
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30, 30]);
  });

  it("stops with the room, though its last answer is a rate limit", async () => {
    const { unmount } = await open();
    await drag("Yellow note: a", 100, 60);
    unmount();
    await posts[0].answer(429, { error: "too many changes", limit: "user" }, { "Retry-After": "1" });
    await tick(60_000);
    expect(posts).toHaveLength(1);
  });

  it("closes an open text when it is let go, and leaves the focus on the board", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await posts[0].drop();
    await edit("Yellow note: a", "not kept");
    await discard();
    expect(screen.queryByRole("textbox")).toBeNull();
    await tick(4000);
    expect(posts).toHaveLength(1);
    expect(node("Yellow note: a")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("application", { name: "Board canvas" }));
  });

  it("leaves the focus on the board when it is tried again", async () => {
    await open();
    await drag("Yellow note: a", 100, 60);
    await posts[0].drop();
    await user.click(button("Try again"));
    expect(document.activeElement).toBe(screen.getByRole("application", { name: "Board canvas" }));
  });
});

it("does not send pending work under another identity on unmount", async () => {
  const { unmount } = await open();
  node("Yellow note: a").focus();
  await user.keyboard("{Enter}{ArrowRight}{Enter}");
  fireEvent.change(field(), { target: { value: "last words" } });
  unmount();
  await tick();
  await tick(3500);
  expect(posts).toHaveLength(0);
});

it("keeps everything on the part of the board the server has", async () => {
  await open({ elements: [el("a", { x: 99_990 })] });
  await drag("Yellow note: a", 5000, 0);
  expect(posts[0].ops[0].x).toBeLessThanOrEqual(100_000);
});

describe("deleting", () => {
  it("cleans up an empty text box closed before its creation receipt", async () => {
    await open();
    button("Add text").focus();
    await user.keyboard("{Enter}");
    const id = posts[0].ops[0].id;
    fireEvent.blur(field());
    await tick();
    await posts[0].answer(200, receipt(12, id));
    expect(posts[1].ops).toEqual([{ op: "delete", id }]);
    expect(posts[1].guard).toEqual(receipt(12, id));
  });

  it("carries pending move and text changes into the delete guard", async () => {
    await open();
    node("Yellow note: a").focus();
    await user.keyboard("{Enter}{ArrowRight}");
    await tick(500);
    await user.keyboard("{Enter}{Backspace}b{Enter}");
    await pressDelete();
    await posts[0].answer(200, receipt(11, "a", { geoRev: 2 }));
    await posts[1].answer(200, receipt(12, "a", { geoRev: 2, textRev: 2 }));
    expect(posts[2].guard).toEqual(receipt(12, "a", { geoRev: 2, textRev: 2 }));
  });

  it("keeps the delete guard behind an unseen change during a move", async () => {
    await open();
    node("Yellow note: a").focus();
    await user.keyboard("{Enter}{ArrowRight}");
    await tick(500);
    await pressDelete();
    await posts[0].answer(200, receipt(12, "a", { geoRev: 3, textRev: 2 }));
    expect(posts[1].guard).toEqual(receipt(10, "a"));
  });

  it("asks first, says so, and forgets the question after a while", async () => {
    await open();
    fireEvent.click(node("Yellow note: a"));
    await user.keyboard("{Delete}");
    await tick();
    expect(button("Delete?").textContent).toBe("Delete?");
    expect(screen.getByText("Press again to delete it.")).toBeTruthy();
    await tick(3100);
    await user.keyboard("{Backspace}");
    await tick();
    expect(posts).toHaveLength(0);
    // The question is about what was selected then.
    await user.click(button("Delete?"));
    expect(posts[0].ops).toEqual([{ op: "delete", id: "a" }]);
  });
});

describe("a new element", () => {
  it("lands where nothing is", async () => {
    const taken = [el("a", { x: 0, y: 0 }), el("b", { x: 200, y: 0 }), el("c", { x: 0, y: 160 })];
    await open({ elements: taken });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 1000));
    for (let i = 0; i < 4; i++) {
      fireEvent.click(button("Add a note"));
      await tick();
      fireEvent.blur(field());
      await posts[i].answer(200, receipt(11 + i, posts[i].ops[0].id));
    }
    const boxes = [...taken, ...posts.map((p) => p.ops[0] as BoardElement)];
    const overlaps = boxes.flatMap((p, i) => boxes.slice(i + 1).filter((q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h));
    expect(overlaps).toEqual([]);
  });

  it("is a note where the empty canvas is double-clicked", async () => {
    const { container } = await open({ elements: [] });
    fireEvent.doubleClick(container.querySelector(".react-flow__pane")!, { clientX: 300, clientY: 200 });
    await tick();
    expect(posts[0].ops).toMatchObject([{ op: "create", type: "note", x: 210, y: 130 }]);
    expect(document.activeElement).toBe(field());
  });
});

describe("the focus on the board, after what had it has gone", () => {
  const canvas = () => screen.getByRole("application", { name: "Board canvas" });
  it.each(["Delete key", "button"])("is not drawn around all of it for someone who picked with the pointer and used the %s", async (way) => {
    await open();
    fireEvent.pointerDown(node("Yellow note: a"));
    fireEvent.click(node("Yellow note: a"));
    if (way === "button") {
      await user.click(button("Delete"));
      await user.click(button("Delete?"));
    } else await pressDelete();
    expect(posts[0].ops).toEqual([{ op: "delete", id: "a" }]);
    expect(document.activeElement).toBe(canvas());
    expect(canvas().hasAttribute("data-quiet")).toBe(true);
  });

  it("is drawn for someone who came by keyboard", async () => {
    await open({ elements: [el("a"), el("b", { x: 300 })] });
    fireEvent.pointerDown(node("Yellow note: a"));
    fireEvent.click(node("Yellow note: a"));
    await pressDelete();
    await user.tab();
    node("Yellow note: b").focus();
    await user.keyboard("{Enter}");
    await pressDelete();
    expect(document.activeElement).toBe(canvas());
    expect(canvas().hasAttribute("data-quiet")).toBe(false);
  });
});

describe("a tool picked with the pointer", () => {
  const pane = () => document.querySelector(".react-flow__pane")!;
  const preview = () => document.querySelector<HTMLElement>(".board-preview");
  const point = (x: number, y: number, on: Element = pane()) => fireEvent(on, new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y }));
  const drop = async (x: number, y: number) => { fireEvent.click(pane(), { clientX: x, clientY: y }); await tick(5); };
  const pick = async (menu: string, item: string) => {
    await user.click(button(menu));
    await user.click(screen.getByRole("menuitem", { name: item }));
  };

  it("shows what it adds at the pointer, puts it there once, and opens its text", async () => {
    await open({ elements: [] });
    await user.click(within(screen.getByRole("group", { name: "Board tools" })).getByRole("button", { name: "Add a note" }));
    expect(preview()!.hidden).toBe(true);
    point(300, 200);
    expect(preview()!.hidden).toBe(false);
    expect(preview()!.style.translate).toBe("300px 200px");
    point(320, 240);
    expect(preview()!.style.translate).toBe("320px 240px");
    fireEvent.pointerLeave(document.querySelector(".react-flow")!);
    expect(preview()!.hidden).toBe(true);
    // It is nothing on the board yet.
    expect(posts).toHaveLength(0);
    expect(document.querySelector(".react-flow__node")).toBeNull();

    await drop(400, 300);
    expect(posts.flatMap((p) => p.ops)).toMatchObject([{ op: "create", type: "note", x: 310, y: 230 }]);
    expect(document.activeElement).toBe(field());
    expect(preview()).toBeNull();
    await drop(600, 600);
    expect(posts).toHaveLength(1);
  });

  it("can be any kind of element", async () => {
    await open({ elements: [] });
    await user.click(button("Add text"));
    await drop(400, 300);
    await pick("Add a shape", "Ellipse");
    expect(preview()!.querySelector("ellipse")).toBeTruthy();
    await drop(400, 300);
    await pick("Add a sticker", "Party");
    await drop(400, 300);
    for (let i = 0; i < posts.length; i++) await posts[i].answer(200, receipt(11 + i, posts[i].ops[0].id));
    expect(posts.flatMap((p) => p.ops).filter((op) => op.op === "create")).toMatchObject([
      { type: "text", x: 280, y: 270 }, { type: "shape", props: { kind: "ellipse" }, x: 315, y: 230 }, { type: "sticker", props: { name: "party" }, x: 364, y: 264 },
    ]);
  });

  it("is put back by Escape, or by picking it again", async () => {
    await open();
    await user.click(button("Add a note"));
    expect(screen.getByText(/Escape puts it back/)).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(preview()).toBeNull();
    await user.click(button("Add a note"));
    await user.click(button("Add text"));
    expect(preview()!.querySelector(".board-text")).toBeTruthy();
    await user.click(button("Add text"));
    expect(preview()).toBeNull();
    await pick("Add a sticker", "Party");
    await pick("Add a sticker", "Party");
    expect(preview()).toBeNull();
    await drop(400, 300);
    expect(posts).toHaveLength(0);
  });

  it("is put back when the board is frozen", async () => {
    await open();
    await user.click(button("Add a note"));
    await delta(10, 11, [], [], { frozen: true });
    expect(preview()).toBeNull();
    await drop(400, 300);
    expect(posts).toHaveLength(0);
  });
});

it("gives each person one color for their notes, out of those the server takes", () => {
  const people = Array.from({ length: 200 }, (_, i) => `7d1f0c3e-52a4-4b0e-9c55-${String(i).padStart(12, "0")}`);
  expect(people.map(colorOf)).toEqual(people.map(colorOf));
  expect([...new Set(people.map(colorOf))].toSorted()).toEqual(["blue", "gray", "green", "orange", "pink", "purple", "red", "yellow"]);
});

it("says whose element is selected, unless it is mine", async () => {
  await open({ elements: [el("a"), el("b", { authorId: "derek", x: 300 })] });
  fireEvent.click(node("Yellow note: a"));
  expect(screen.queryByText(/'s note$/)).toBeNull();
  fireEvent.click(node("Yellow note: b, by Derek"));
  expect(within(node("Yellow note: b, by Derek")).getByText("Derek's note")).toBeTruthy();
});

it("counts the drafts that wait for a choice", async () => {
  await open({ elements: [el("a"), el("b", { x: 300 })] });
  for (const [i, id] of ["a", "b"].entries()) {
    await edit(`Yellow note: ${id}`, `draft ${id}`);
    await delta(10 + i, 11 + i, [], [id]);
  }
  expect(screen.getByText("1 of 2")).toBeTruthy();
  fireEvent.click(button("Discard draft"));
  await tick();
  expect(field("Your draft").value).toBe("draft b");
  expect(screen.queryByText(/ of 2/)).toBeNull();
});

describe("changes that cross on the wire", () => {
  it("go in the order they were made, though the board looks like the last one already", async () => {
    await open();
    await drag("Yellow note: a", 100, 0);
    await posts[0].answer(200, receipt(12, "a", { geoRev: 3 }));
    await drag("Yellow note: a", -100, 0);
    expect(posts).toHaveLength(2);
    // Someone else's move from before both of mine, to where the last one goes.
    await delta(10, 11, [el("a", { geoRev: 2 })]);
    expect(at("Yellow note: a")).toEqual([0, 0]);
  });

  it("go on after a lost save, when its note is deleted under the open text", async () => {
    await open({ elements: [el("a"), el("b", { x: 300 })] });
    await edit("Yellow note: a", "worth keeping");
    await tick(3000);
    await posts[0].drop();
    await drag("Yellow note: b", 50, 0);
    expect(alerts()).toContain("Not saved yet");
    await delta(10, 11, [], ["a"]);
    expect(alerts()).not.toContain("Not saved yet");
    expect(field("Your draft").value).toBe("worth keeping");
    expect(posts[1].ops).toEqual([{ op: "move", id: "b", x: 350, y: 0 }]);
  });

  it("are not sent late, when the note whose save was too old to send again is deleted", async () => {
    await open({ elements: [el("a"), el("b", { x: 300 })] });
    await edit("Yellow note: a", "worth keeping");
    await tick(3000);
    await posts[0].drop();
    await drag("Yellow note: b", 50, 0);
    await tick(3_600_000);
    expect(alerts()).toContain("It is too late to send these again");
    await delta(10, 11, [], ["a"]);
    expect(posts).toHaveLength(1);
    expect(alerts()).toContain("It is too late to send these again");
    await discard();
    expect(at("Yellow note: b")).toEqual([300, 0]);
  });

  it("still wait as long as the board asked, when the note they waited behind is deleted", async () => {
    await open({ elements: [el("a"), el("b", { x: 300 })] });
    await edit("Yellow note: a", "worth keeping");
    await tick(3000);
    await posts[0].answer(429, { error: "too many changes", limit: "user" }, { "Retry-After": "10" });
    await drag("Yellow note: b", 50, 0);
    await delta(10, 11, [], ["a"]);
    await tick(9000);
    expect(posts).toHaveLength(1);
    await tick(1000);
    expect(posts[1].ops).toEqual([{ op: "move", id: "b", x: 350, y: 0 }]);
  });

  it("do not bring back an element the board says is gone", async () => {
    await open({ elements: ["a", "b"].map((id, i) => el(id, { x: i * 200 })) });
    fireEvent.click(node("Yellow note: a"));
    fireEvent.keyDown(document, { key: "Control", code: "Control" });
    fireEvent.click(node("Yellow note: b"), { ctrlKey: true });
    fireEvent.keyUp(document, { key: "Control", code: "Control" });
    await pressDelete();
    await posts[0].answer(409, { error: "that element is not on the board", code: "gone", op: 1 });
    expect(posts).toHaveLength(1);
    expect(node("Yellow note: a")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Yellow note: b" })).toBeNull();
  });

  it("keep a resize on the part of the board the server has", async () => {
    const { container } = await open({ elements: [el("a", { x: -99_990 })] });
    fireEvent.click(node("Yellow note: a"));
    await dragFrom(container.querySelector(".react-flow__resize-control.top.left.handle")!, -500, 0);
    expect(posts[0].ops).toMatchObject([{ op: "resize", id: "a", x: -100_000 }]);
  });
});

describe("a draft", () => {
  it("shows the newest text when it is refused again", async () => {
    await open();
    await edit("Yellow note: a", "first");
    fireEvent.blur(field());
    await tick();
    await posts[0].answer(409, { error: "forbidden", code: "forbidden", op: 0 });
    expect(field("Your draft").value).toBe("first");
    await edit("Yellow note: a", "second");
    fireEvent.blur(field());
    await tick();
    await posts[1].answer(409, { error: "forbidden", code: "forbidden", op: 0 });
    expect(field("Your draft").value).toBe("second");
  });

  it.each([["still open", false], ["already closed", true]])("of a new note there was no room for says so, with its text %s", async (_, isClosed) => {
    await open();
    fireEvent.click(button("Add a note"));
    await tick();
    fireEvent.change(field(), { target: { value: "no room" } });
    if (isClosed) fireEvent.blur(field());
    await tick();
    await posts[0].answer(409, { error: "there is no room for another element", code: "full", op: 0 });
    expect(screen.getByRole("region", { name: "No room for this note" }).textContent).toContain("Delete one of yours first.");
    expect(field("Your draft").value).toBe("no room");
    expect(posts).toHaveLength(1);
    fireEvent.click(button("Try again"));
    await tick();
    expect(posts[1].ops).toMatchObject([{ op: "create", type: "note", text: "no room" }]);
  });

  it.each([
    ["note", "Yellow note", { color: "yellow" }], ["text", "Text", { size: "m" }], ["shape", "Blue diamond", { kind: "diamond", color: "blue" }],
  ])("too old to send can be copied from its %s first", async (type, name, props) => {
    await open({ elements: [el("a", { type, props })] });
    await edit(`${name}: a`, "copy me");
    fireEvent.blur(field());
    await tick();
    await posts[0].drop();
    await tick(3_600_000);
    expect(alerts()).toContain(`To keep your text, open the ${type} and copy it first.`);
    fireEvent.doubleClick(node(`${name}: copy me`));
    await tick();
    expect(field().value).toBe("copy me");
  });
});

it("asks again when the selection has changed since the first press", async () => {
  await open({ elements: [el("a"), el("b", { x: 300 })] });
  fireEvent.click(node("Yellow note: a"));
  fireEvent.click(button("Delete"));
  fireEvent.click(node("Yellow note: b"));
  fireEvent.click(node("Yellow note: a"));
  await tick();
  fireEvent.click(button("Delete"));
  await tick();
  expect(posts).toHaveLength(0);
});

it("does not ask again because the board is still busy", async () => {
  await open({ elements: [el("a"), el("b", { x: 300 })] });
  await drag("Yellow note: b", 50, 0);
  await posts[0].answer(429, { error: "too many changes", limit: "user" }, { "Retry-After": "1" });
  fireEvent.click(node("Yellow note: a"));
  fireEvent.click(button("Delete"));
  await tick(1000);
  await posts[1].answer(429, { error: "too many changes", limit: "user" }, { "Retry-After": "1" });
  fireEvent.click(button("Delete?"));
  await tick();
  expect(screen.queryByRole("group", { name: "Yellow note: a" })).toBeNull();
});

it("asks again when another card has come since the first press", async () => {
  await open();
  await drag("Yellow note: a", 100, 60);
  await posts[0].drop();
  fireEvent.click(button("Discard changes"));
  fireEvent.click(button("Try again"));
  await tick();
  await posts[1].drop();
  expect(button("Discard changes")).toBeTruthy();
});

describe("the view", () => {
  const transform = () => document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
  const zoom = () => Number(/scale\((.+?)\)/.exec(transform())![1]);
  /** Where things are on the screen, from the places the library gives them. */
  function layOut() {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.matches(".board-card")) return new DOMRect(200, 700, 500, 200);
      const of = this.closest<HTMLElement>(".react-flow__node");
      if (!of) return new DOMRect(0, 0, 1000, 1000);
      const numbers = (style: string) => /translate\((.+?)px, ?(.+?)px\)/.exec(style)!.slice(1).map(Number);
      const [[x, y], [vx, vy], z] = [numbers(of.style.transform), numbers(transform()), zoom()];
      return new DOMRect(vx + x * z, vy + y * z, 180 * z, 140 * z);
    });
  }
  const isInView = (name: string) => {
    const { left, right, top, bottom } = node(name).getBoundingClientRect();
    return left >= 0 && right <= 1000 && top >= 0 && bottom <= 1000;
  };
  // Too far apart to read both at once.
  const wide = { elements: [el("a"), el("b", { x: 6000 })] };

  it("goes to an open text, not to the draft that waits for another", async () => {
    await open(wide);
    layOut();
    await edit("Yellow note: a", "mine");
    fireEvent.blur(field());
    await delta(10, 11, [el("a", { text: "theirs", textRev: 2 })]);
    await posts[0].answer(409, { error: "that element has changed", code: "stale", op: 0 });
    await tick(5);
    expect(isInView("Yellow note: theirs")).toBe(true);
    fireEvent.doubleClick(node("Yellow note: b"));
    await tick(5);
    expect(isInView("Yellow note: b")).toBe(true);
  });

  it("goes back when a text is closed by key, and stays put under a press on something else", async () => {
    await open(wide);
    layOut();
    const before = transform();
    fireEvent.doubleClick(node("Yellow note: a"));
    await tick(5);
    expect(zoom()).toBe(1);
    await user.keyboard("{Escape}");
    await tick(5);
    expect(transform()).toBe(before);

    fireEvent.doubleClick(node("Yellow note: a"));
    await tick(5);
    const near = transform();
    fireEvent.pointerDown(node("Yellow note: b"));
    fireEvent.blur(field());
    await tick(5);
    expect(transform()).toBe(near);
  });

  it("stays on an open text when the canvas changes size", async () => {
    const resized: (() => void)[] = [];
    const Observer = ResizeObserver;
    vi.stubGlobal("ResizeObserver", class extends Observer {
      constructor(report: ResizeObserverCallback) { super(report); resized.push(() => report([], this)); }
    });
    await open(wide);
    layOut();
    fireEvent.doubleClick(node("Yellow note: a"));
    await tick(5);
    const resize = async (height: number) => {
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(height);
      act(() => resized.forEach((report) => report()));
      await tick(5);
    };
    await resize(600);
    expect(zoom()).toBe(1);

    // Left by a press elsewhere, nobody has moved the view themselves yet.
    fireEvent.pointerDown(node("Yellow note: b"));
    fireEvent.blur(field());
    await tick(5);
    expect(zoom()).toBe(1);
    await resize(700);
    await tick(50);
    expect(zoom()).toBeLessThan(0.75);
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


it("cancels typing on Escape without saving on blur or idle", async () => {
  await open();
  await edit("Yellow note: a", "forget this");
  await user.keyboard("{Escape}");
  await tick(3100);
  expect(posts).toHaveLength(0);
  expect(node("Yellow note: a")).toBeTruthy();
});


it("warns before following a room link with unresolved work", async () => {
  await open();
  await edit("Yellow note: a", "keep this");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const link = document.createElement("a");
  link.href = "/profile";
  document.body.append(link);
  try {
    expect(fireEvent.click(link)).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    expect(field().value).toBe("keep this");
  } finally {
    link.remove();
  }
});

it("offers a fresh save on a batch-wide refusal without waiting for an unrelated text revision", async () => {
  await open();
  await edit("Yellow note: a", "keep it");
  fireEvent.blur(field());
  await tick();
  await posts[0].drop();
  await delta(10, 11, [el("b")]);
  fireEvent.click(button("Try again"));
  await posts[1].answer(409, { error: "board changed", code: "stale" });
  expect(field("Your draft").value).toBe("keep it");
  fireEvent.click(button("Try again"));
  expect(posts[2].batch_id).not.toBe(posts[0].batch_id);
  expect(posts[2].ops).toEqual([{ op: "text", id: "a", text: "keep it", rev: 1 }]);
});

it("explains why clearing an existing label does not delete it", async () => {
  await open({ elements: [el("a", { type: "text", props: { size: "m" }, text: "Heading" })] });
  await edit("Text: Heading", "");
  fireEvent.blur(field());
  await tick();
  expect(posts).toHaveLength(0);
  expect(screen.getByText(/Use Delete to remove/)).toBeTruthy();
  expect(node("Text: Heading")).toBeTruthy();
});

it("does not adopt unseen text revisions from a move receipt", async () => {
  await open();
  await drag("Yellow note: a", 100, 60);
  await posts[0].answer(200, receipt(12, "a", { geoRev: 2, textRev: 2 }));
  await edit("Yellow note: a", "my words");
  fireEvent.blur(field());
  await tick();
  expect(posts[1].ops[0].rev).toBe(1);
});

it("keeps the latest typing after freeze and a late refusal", async () => {
  await open();
  await edit("Yellow note: a", "first");
  await tick(3100);
  fireEvent.change(field(), { target: { value: "first and second" } });
  await delta(10, 11, [], [], { frozen: true });
  await posts[0].answer(409, { code: "frozen", error: "Frozen" });
  expect(field("Your draft").value).toBe("first and second");
});

it("shows a guest signature only while the author is visible", async () => {
  const row = el("a", { authorId: "derek" });
  const name = "Derek with a name much wider than the note";
  await open({ elements: [row] });
  const show = async (present: boolean) => {
    const frame = envelope({ version: 10, elements: [{ ...row, authorId: present ? "derek" : undefined }] });
    act(() => FakeSocket.last.onmessage?.({ data: JSON.stringify({ ...frame,
      participants: present ? [{ ...frame.participants[0], name, guest: true }] : [],
    }) }));
    await tick();
  };
  await show(true);
  const note = within(node(`Yellow note: a, by ${name} (guest)`));
  const author = note.getByText(name);
  expect(author.tagName).toBe("BDI");
  expect(author.nextElementSibling).toBe(note.getByText("(guest)"));
  await show(false);
  expect(node("Yellow note: a")).toBeTruthy();
  expect(screen.queryByText(/Derek/)).toBeNull();
});

describe("live cursors", () => {
  const receive = (...cursors: unknown[]) => act(() => FakeSocket.last.onmessage?.({ data: JSON.stringify({ cursors }) }));
  const remote = { userId: "derek", x: 40, y: 80 };
  const canvas = () => screen.getByRole("application", { name: "Board canvas" });

  it("expires previews independently of the cursor without moving a note", async () => {
    await open();
    receive({ ...remote, drag: { ids: ["a"], dx: 30, dy: 45 } }, { ...remote, userId: "me" }, { ...remote, userId: "unknown" });
    expect(document.querySelectorAll(".board-cursor")).toHaveLength(1);
    expect(screen.getByText("Derek")).toBeTruthy();
    expect(at("Yellow note: a")).toEqual([0, 0]);
    expect(document.querySelector(".board-drag-preview")).toBeTruthy();
    await tick(999);
    expect(document.querySelector(".board-drag-preview")).toBeTruthy();
    await tick(1);
    expect(document.querySelector(".board-drag-preview")).toBeNull();
    expect(screen.getByText("Derek")).toBeTruthy();
    receive({ userId: "derek", gone: true });
    expect(screen.queryByText("Derek")).toBeNull();
    expect(posts).toHaveLength(0);
  });

  it("coalesces movement and stops both directions on freeze, even for the facilitator", async () => {
    await open({ facilitatorId: "me" });
    const socket = FakeSocket.last;
    for (let i = 0; i < 50; i++) fireEvent.pointerMove(canvas(), { clientX: i, clientY: 20 });
    await tick(50);
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0].cursor.x).toBeTypeOf("number");
    receive(remote);
    expect(screen.getByText("Derek")).toBeTruthy();
    await delta(10, 11, [], [], { frozen: true, facilitatorId: "me" });
    fireEvent.pointerMove(canvas(), { clientX: 90, clientY: 20 });
    receive(remote);
    await tick(6000);
    expect(socket.sent).toHaveLength(1);
    expect(screen.queryByText("Derek")).toBeNull();
  });

  it("keeps a resting cursor alive only while the pointer stays over the board", async () => {
    await open();
    const socket = FakeSocket.last;
    fireEvent.pointerMove(canvas(), { clientX: 22, clientY: 37 });
    await tick(5100);
    expect(socket.sent).toHaveLength(2);
    fireEvent.pointerLeave(canvas());
    await tick(6000);
    expect(socket.sent).toHaveLength(2);
    receive(remote);
    act(() => socket.onclose?.({ code: 1006 }));
    expect(screen.queryByText("Derek")).toBeNull();
  });
});

it("previews a held drag in board units without committing until release", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 1000));
  await open();
  const mouse = (on: Element | Window, type: string, x: number, y: number) =>
    fireEvent(on as Element, inView(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })));
  mouse(node("Yellow note: a"), "mousedown", 200, 200);
  mouse(window, "mousemove", 205, 200);
  mouse(window, "mousemove", 235, 245);
  const canvas = screen.getByRole("application", { name: "Board canvas" });
  fireEvent.pointerMove(canvas, { clientX: 235, clientY: 245, buttons: 1 });
  await tick(51);
  expect(FakeSocket.last.sent[0].cursor.drag).toEqual({ dx: 30, dy: 45, ids: ["a"] });
  expect(posts).toHaveLength(0);
  fireEvent.pointerUp(canvas, { clientX: 235, clientY: 245 });
  mouse(window, "mouseup", 235, 245);
  await tick(51);
  expect(FakeSocket.last.sent[1].cursor.drag).toBeUndefined();
  expect(posts[0].ops).toEqual([{ op: "move", id: "a", x: 30, y: 45 }]);
});

it("removes a preview on a kick and keeps guest identity visible until then", async () => {
  await open();
  const guest = { userId: "derek", name: "Derek", guest: true, spectator: false, avatarHue: 2 };
  const receive = (frame: object) => act(() => FakeSocket.last.onmessage?.({ data: JSON.stringify(frame) }));
  receive({ ...envelope(snapshot), participants: [guest] });
  await tick();
  receive({ cursors: [{ userId: "derek", x: 10, y: 35, drag: { dx: 3, dy: 2, box: { x: 0, y: 0, w: 400, h: 200 } } }] });
  expect(document.querySelector(".board-cursor")?.textContent).toBe("Derek (guest)");
  expect(document.querySelector(".board-drag-preview")).toBeTruthy();
  receive({ kick: { userId: "derek" } });
  expect(document.querySelector(".board-cursor")).toBeNull();
  expect(document.querySelector(".board-drag-preview")).toBeNull();
});

describe("sections and arrows", () => {
  const section = el("s", { type: "section", text: "Ready", w: 460, h: 300 });
  const member = el("a", { x: 20, y: 50, parentId: "s", authorId: "other" });
  const target = el("b", { x: 600 });
  const arrow = el("c", { type: "arrow", sourceId: "a", targetId: "b", text: "After" });

  it("carries a section's contents once, including another person's note", async () => {
    await open({ elements: [section, member] });
    await drag("Yellow section: Ready", 35, 60);
    expect(at("Yellow note: a")).toEqual([55, 110]);
    expect(posts[0].ops).toEqual([{ op: "move", id: "s", x: 35, y: 60 }]);
    await delta(10, 11, [{ ...section, x: 35, y: 60, geoRev: 2 }, { ...member, x: 55, y: 110, geoRev: 2 }]);
    expect(at("Yellow note: a")).toEqual([55, 110]);
  });

  it("selects a section with the keyboard and moves the note into it", async () => {
    await open({ elements: [section, target] });
    node("Yellow note: b").focus();
    await user.keyboard("{Enter}");
    button("Move to section").focus();
    await user.keyboard("{Enter}");
    await user.selectOptions(screen.getByRole("combobox", { name: "Section" }), "s");
    await user.click(button("Move"));
    expect(posts[0].ops).toMatchObject([{ op: "move", id: "b", parentId: "s" }]);
    expect(at("Yellow note: b")[0]).toBeLessThan(460);
  });

  it("takes a child out on drop and preserves the absolute position", async () => {
    await open({ elements: [section, member] });
    await drag("Yellow note: a", 600, 0);
    expect(posts[0].ops).toEqual([{ op: "move", id: "a", x: 620, y: 50, parentId: "" }]);
  });

  it("links someone else's note without sending geometry for the arrow", async () => {
    await open({ elements: [member, target] });
    fireEvent.click(node("Yellow note: a"));
    await user.click(button("Link to…"));
    await user.selectOptions(screen.getByRole("combobox", { name: "To" }), "b");
    await user.click(button("Draw arrow"));
    expect(posts[0].ops).toMatchObject([{ op: "create", type: "arrow", sourceId: "a", targetId: "b", props: { color: "yellow" } }]);
    expect(posts[0].ops[0]).not.toHaveProperty("x");
    await tick(20);
    expect(document.activeElement).toBe(node("Arrow from Yellow note: a to Yellow note: b"));
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(field());
  });

  it("reconnects an arrow and keeps it visible when the new endpoint disappears", async () => {
    await open({ elements: [section, member, target, arrow] });
    fireEvent.click(screen.getByLabelText(/Arrow from Yellow note: a to Yellow note: b/));
    await user.click(button("Change endpoints"));
    await user.selectOptions(screen.getByRole("combobox", { name: "To" }), "s");
    await user.click(button("Update arrow"));
    expect(posts[0].ops).toEqual([{ op: "connect", id: "c", sourceId: "a", targetId: "s", rev: 1 }]);
    expect(screen.getByLabelText(/to Yellow section: Ready/)).toBeTruthy();
    await posts[0].answer(409, { code: "gone", error: "Gone", op: 0 });
    expect(screen.getByLabelText(/Arrow from Yellow note: a to Yellow note: b/)).toBeTruthy();
  });

  it("lets non-authors read the label without changing endpoints", async () => {
    await open({ elements: [member, target, { ...arrow, authorId: "other" }] });
    fireEvent.click(screen.getByLabelText(/Arrow from Yellow note: a to Yellow note: b/));
    expect(screen.queryByRole("button", { name: "Change endpoints" })).toBeNull();
    await user.click(button("Read the whole text"));
    expect(field("Text").value).toBe("After");
    expect(field("Text").readOnly).toBe(true);
  });
});

it("creates and labels a section without requiring a pointer", async () => {
  await open();
  button("Add a section").focus();
  await user.keyboard("{Enter}");
  expect(posts[0].ops[0]).toMatchObject({ type: "section", props: { color: "blue" } });
  const { id } = posts[0].ops[0];
  await posts[0].answer(200, receipt(11, id));
  await user.keyboard("Billing{Enter}");
  expect(posts[1].ops).toEqual([{ op: "text", id, text: "Billing", rev: 1 }]);
  expect(node("Blue section: Billing")).toBeTruthy();
});

it("keeps arrow labels independently editable and includes them in the accessible name", async () => {
  await open({ elements: [el("a"), el("b", { x: 300 }), el("c", { type: "arrow", sourceId: "a", targetId: "b", text: "" })] });
  const edge = node("Arrow from Yellow note: a to Yellow note: b");
  edge.focus();
  await user.keyboard("{Enter}{Enter}Yes{Enter}");
  expect(posts[0].ops).toEqual([{ op: "text", id: "c", text: "Yes", rev: 1 }]);
  expect(node("Arrow from Yellow note: a to Yellow note: b: Yes")).toBeTruthy();
});

it("chains rapid style and endpoint changes only to their own acknowledged revision", async () => {
  const arrow = el("link", { type: "arrow", sourceId: "a", targetId: "b" });
  const env = envelope({ version: 1, elements: [el("a"), el("b"), arrow] });
  const edits = createEdits(env as unknown as Envelope, "me", vi.fn());
  edits.style("a", { color: "blue" });
  edits.style("a", { color: "yellow" });
  await posts[0].answer(200, receipt(2, "a", { styleRev: 2, geoRev: 7 }));
  expect(posts[1].ops).toMatchObject([{ op: "style", rev: 2 }]);
  await posts[1].answer(200, receipt(3, "a", { styleRev: 3 }));
  edits.connect("link", "b", "a");
  edits.connect("link", "a", "b");
  await posts[2].answer(200, receipt(4, "link", { geoRev: 2, textRev: 5 }));
  expect(posts[3].ops).toMatchObject([{ op: "connect", rev: 2 }]);
  await posts[3].answer(200, receipt(5, "link", { geoRev: 3 }));
});
