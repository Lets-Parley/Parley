import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RetroRoom } from "./RetroRoom";
import type { Envelope } from "../lib/api";
import { expectNoViolations } from "../test/axe";

const me = { id: "me", name: "Chris", avatarHue: 10 };
const card = { id: "c1", text: "More reviews", columnId: "one", groupId: null, up: 2, down: 1 };
const state = {
  stage: 0, columns: [{ id: "one", title: "Improve" }, { id: "two", title: "Keep" }],
  cards: [card, { ...card, id: "c2", text: "Fewer meetings", up: 4 }],
  groups: [], stamps: [], actionItems: [], revealed: false,
  fromLastRetro: [{ id: "a1", text: "Try pairing", status: "open", owner: "Alex" }],
};
function room(changes = {}, env = {}, props = {}) {
  return <RetroRoom me={me} {...props} env={{
    id: "r", kind: "core.retro", facilitatorId: "me", participants: [],
    state: { ...state, ...changes }, ...env,
  } as unknown as Envelope} />;
}
beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const press = (name: string | RegExp, at = 0) => fireEvent.click(screen.getAllByRole("button", { name })[at]);
/** Open a menu and choose from it. */
function choose(menu: string, item: string, at = 0) {
  press(menu, at);
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}
function accept() {
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const sent = (fetch: ReturnType<typeof accept>) =>
  fetch.mock.calls.map(([url, init]) => [url.split("/").at(-1), JSON.parse(init.body)] as const);

it("keeps local sorting private and confirms reveal before publishing", async () => {
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const { container } = render(room());
  await expectNoViolations(container);
  choose("Sort Improve", "Sort by votes, only for you");
  expect(screen.getAllByRole("article")[0].textContent).toContain("Fewer meetings");
  fireEvent.click(screen.getByText("Reveal authors"));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reveal to everyone" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/sessions/r/actions/reveal", expect.objectContaining({ method: "POST" })));
});

it("keeps edits across votes and rescues text when a note disappears", () => {
  const { rerender } = render(room());
  choose("Note options", "Edit if it’s yours");
  const edit = screen.getByLabelText("Edit note");
  fireEvent.change(edit, { target: { value: "Make time for reviews" } });
  edit.focus();
  rerender(room({ cards: [{ ...card, up: 6 }] }));
  expect(document.activeElement).toBe(edit);
  rerender(room({ cards: [] }));
  expect(screen.getByDisplayValue("Make time for reviews")).toBeTruthy();
});

it("keeps history out of guest views and ends in read-only mode", () => {
  const { rerender } = render(room());
  expect(screen.getByText("Try pairing")).toBeTruthy();
  rerender(room({}, { endedAt: "now", facilitatorId: "other" }));
  expect(screen.queryByRole("button", { name: "Note options" })).toBeNull();
  expect(screen.getByText("More reviews")).toBeTruthy();
  rerender(<RetroRoom guest me={me} env={room().props.env} />);
  expect(screen.queryByText("Try pairing")).toBeNull();
  expect(screen.queryByText("Reveal authors")).toBeNull();
});

it("uses an explicit vote after reload and waits for acceptance to mark it", async () => {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  const fetch = vi.fn(() => promise);
  vi.stubGlobal("fetch", fetch);
  render(room());
  const up = screen.getAllByLabelText("Vote up")[0];
  fireEvent.click(up);
  expect(up.getAttribute("aria-pressed")).toBe("false");
  expect(fetch).toHaveBeenCalledWith("/api/sessions/r/actions/vote", expect.objectContaining({
    body: JSON.stringify({ cardId: "c1", value: "up" }),
  }));
  resolve(Response.json({}));
  await waitFor(() => expect(up.getAttribute("aria-pressed")).toBe("true"));
});

it("keeps a failed draft and serializes notes across lanes without submitting IME input", async () => {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  const fetch = vi.fn().mockReturnValueOnce(promise).mockImplementation(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  render(room());
  const field = screen.getByLabelText("New note in Improve");
  fireEvent.change(field, { target: { value: "First note" } });
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  const other = screen.getByLabelText("New note in Keep");
  fireEvent.change(other, { target: { value: "Second note" } });
  fireEvent.keyDown(other, { key: "Enter" });
  expect(fetch).toHaveBeenCalledTimes(1);
  resolve(Response.json({ error: "Can't save" }, { status: 409 }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(document.activeElement).toBe(other);
  fireEvent.click(screen.getByText("Send again"));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  expect(fetch.mock.calls[2][1].body).toEqual(fetch.mock.calls[0][1].body);
});

it("supports keyboard movement and preserves the focused handle after a shared move", async () => {
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(room());
  const handle = screen.getAllByRole("button", { name: "Move note" })[0];
  handle.focus();
  fireEvent.keyDown(handle, { altKey: true, key: "ArrowRight" });
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/sessions/r/actions/move-card", expect.objectContaining({
    body: JSON.stringify({ cardId: "c1", columnId: "two", groupId: null }),
  })));
  rerender(room({ cards: [{ ...card, columnId: "two" }] }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Move note" }));
});

it("returns focus to the same composer after reopening and keeps its draft", () => {
  const { rerender } = render(room());
  const field = screen.getByLabelText("New note in Keep");
  field.focus();
  fireEvent.change(field, { target: { value: "Still writing" } });
  rerender(room({}, { endedAt: "now" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Retrospective board"));
  rerender(room());
  expect(document.activeElement).toBe(screen.getByDisplayValue("Still writing"));
});

it("can move a sticker as facilitator using the keyboard", async () => {
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  render(room({ stamps: [{ id: "s1", cardId: "c1", kind: "idea", x: .5, y: .5, rot: 0 }] }));
  fireEvent.keyDown(screen.getByLabelText("Great idea"), { key: "ArrowRight" });
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/sessions/r/actions/moderate-stamp", expect.objectContaining({
    body: JSON.stringify({ stampId: "s1", x: .55, y: .5 }),
  })));
});

it("retries a transient vote once with the same payload", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: "Busy" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  render(room());
  const down = screen.getAllByLabelText("Vote down")[0];
  fireEvent.click(down);
  fireEvent.click(down);
  await waitFor(() => expect(down.getAttribute("aria-pressed")).toBe("true"), { timeout: 2000 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0][1].body).toEqual(fetch.mock.calls[1][1].body);
});

it("holds local ranking until re-sort and blocks positional moves in that view", () => {
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(room());
  choose("Sort Improve", "Sort by votes, only for you");
  rerender(room({ cards: [{ ...card, up: 10 }, state.cards[1]] }));
  const first = () => screen.getAllByRole("article")[0];
  expect(first().textContent).toContain("Fewer meetings");
  fireEvent.keyDown(screen.getAllByRole("button", { name: "Move note" })[0], { key: "ArrowUp", altKey: true });
  expect(fetch).not.toHaveBeenCalled();
  choose("Sort Improve", "Re-sort");
  expect(first().textContent).toContain("More reviews");
});

it("does not rewind the shared timer when the same revision arrives late", () => {
  const timer = { mode: "running", remainingMs: 12000, durationMs: 60000, rev: 1 };
  const { rerender } = render(room({ timer }));
  rerender(room({ timer: { ...timer, remainingMs: 50000 } }));
  expect(screen.getByRole("timer").textContent).toBe("0:12");
});

it("warns before resending an unconfirmed note after a lost response", async () => {
  const fetch = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetch);
  render(room());
  const field = screen.getByLabelText("New note in Improve");
  fireEvent.change(field, { target: { value: "Check deployment" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText("Send again");
  expect(screen.queryByText("Not saved")).toBeNull();
  fireEvent.click(screen.getByText("Send again"));
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Send another copy" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
});

const stamp = { id: "s1", cardId: "c1", kind: "idea", x: .5, y: .5, rot: 0 };

it("can choose the lower of two overlapping stickers without dragging", async () => {
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  render(room({ stamps: [stamp, { ...stamp, id: "s2" }] }, { facilitatorId: "other" }));
  choose("Stickers", "Select sticker 1: Great idea");
  fireEvent.click(screen.getByText("Remove sticker"));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/sessions/r/actions/remove-stamp", expect.objectContaining({
    body: JSON.stringify({ stampId: "s1" }),
  })));
});

it("keeps a corner tap still and moves a sticker by the drag distance", () => {
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  render(room({ stamps: [stamp] }, { facilitatorId: "other" }));
  const button = screen.getByLabelText("Great idea");
  button.setPointerCapture = vi.fn();
  button.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
  const start = { clientX: 116, clientY: 65, pointerId: 1 };
  fireEvent.pointerDown(button, start);
  fireEvent.pointerUp(button, start);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.pointerDown(button, start);
  fireEvent.pointerUp(button, { ...start, clientX: 136 });
  expect(fetch).toHaveBeenCalledWith("/api/sessions/r/actions/move-stamp", expect.objectContaining({
    body: JSON.stringify({ stampId: "s1", x: .6, y: .5 }),
  }));
});

/** Run a drag with the pointer over `over`, whose box is 100px tall. */
function dragging(over: () => Element) {
  const hit = document.elementFromPoint;
  document.elementFromPoint = over;
  return () => { document.elementFromPoint = hit; };
}

it("scrolls the room pane when dragging near its edge", async () => {
  render(<main data-main="">{room()}</main>);
  const pane = screen.getByRole("main");
  pane.getBoundingClientRect = () => new DOMRect(0, 100, 600, 300);
  pane.scrollBy = vi.fn();
  const handle = screen.getAllByRole("button", { name: "Move note" })[0];
  const restore = dragging(() => handle);
  try {
    fireEvent.pointerDown(handle, { button: 0, clientX: 50, clientY: 250 });
    fireEvent.pointerMove(window, { clientX: 50, clientY: 390 });
    await waitFor(() => expect(pane.scrollBy).toHaveBeenCalled());
    // 54px into the 64px edge: 3 + 54 / 4.
    expect(pane.scrollBy).toHaveBeenCalledWith(0, 16.5);
    // A hand is never still: it keeps scrolling in the frames that also move.
    vi.mocked(pane.scrollBy).mockClear();
    for (let i = 0; i < 6; i++) {
      fireEvent.pointerMove(window, { clientX: 50 + i, clientY: 390 });
      await new Promise(requestAnimationFrame);
    }
    expect(vi.mocked(pane.scrollBy).mock.calls.length).toBeGreaterThan(3);
    // Past the top edge it goes up, no faster than 18.
    fireEvent.pointerMove(window, { clientX: 50, clientY: 60 });
    await waitFor(() => expect(pane.scrollBy).toHaveBeenCalledWith(0, -18));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector(".retro-carried")).toBeNull();
  } finally {
    restore();
  }
});

it("stacks a note dropped on another, and groups them once the stack is named", async () => {
  const fetch = accept();
  const other = { ...card, id: "c3", text: "Pairing", columnId: "two" };
  const { rerender } = render(room({ cards: [...state.cards, other] }));
  const [held, , target] = screen.getAllByRole("article");
  target.getBoundingClientRect = () => new DOMRect(300, 100, 200, 100);
  const restore = dragging(() => target);
  try {
    fireEvent.pointerDown(held, { button: 0, pointerType: "mouse", clientX: 50, clientY: 50 });
    fireEvent.pointerMove(window, { clientX: 400, clientY: 150 });
    await waitFor(() => expect(target.dataset.target).toBe("true"));
    fireEvent.pointerUp(window, { clientX: 400, clientY: 150 });
  } finally {
    restore();
  }
  expect(fetch).not.toHaveBeenCalled();
  const name = await screen.findByLabelText("Name this group");
  expect((name as HTMLInputElement).value).toBe("Pairing");
  fireEvent.change(name, { target: { value: "Working together" } });
  fireEvent.submit(name.closest("form")!);
  // The server groups notes from one lane only.
  await waitFor(() => expect(sent(fetch)).toEqual([
    ["move-card", { cardId: "c1", columnId: "two", groupId: null }],
    ["group-cards", { cardIds: ["c3", "c1"], title: "Working together" }],
  ]));
  rerender(room({
    groups: [{ id: "g1", title: "Working together", columnId: "two" }],
    cards: [state.cards[1], { ...other, groupId: "g1" }, { ...card, columnId: "two", groupId: "g1" }],
  }));
  expect(screen.queryByLabelText("Name this group")).toBeNull();
  expect(screen.getByRole("heading", { name: "Working together" })).toBeTruthy();
});

it("shows a move at once and takes it back when the server refuses", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(done => { resolve = done; })));
  render(room());
  const lane = () => screen.getByText("More reviews").closest("section")!.getAttribute("aria-label");
  choose("Move note", "Move to Keep");
  expect(lane()).toBe("Keep");
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
  resolve(Response.json({ error: "no such retrospective item" }, { status: 404 }));
  expect((await screen.findByText("That was already removed or moved by someone else."))).toBeTruthy();
  expect(lane()).toBe("Improve");
});

it("names the notes it sent as yours, and lets you try the rest: they may be yours from another tab", async () => {
  accept();
  const member = { facilitatorId: "other" };
  const { rerender } = render(room({ cards: [] }, member));
  const field = screen.getByLabelText("New note in Improve");
  fireEvent.change(field, { target: { value: "Mine" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText("Saving…");
  rerender(room({ cards: [{ ...card, id: "c8", text: "Mine" }, { ...card, id: "c9", text: "Theirs" }] }, member));
  expect(screen.getAllByText("Mine")).toHaveLength(1);
  const items = (at: number) => {
    press("Note options", at);
    const names = screen.getAllByRole("menuitem").map(i => i.textContent);
    press("Note options", at);
    return names;
  };
  expect(items(0)).toEqual(["Add action", "Select for grouping", "Copy text", "Edit note", "Delete note"]);
  expect(items(1)).toEqual(["Add action", "Select for grouping", "Copy text", "Edit if it’s yours", "Delete if it’s yours"]);
});

it("keeps your votes marked after a reload", async () => {
  accept();
  const { unmount } = render(room());
  fireEvent.click(screen.getAllByLabelText("Vote up")[0]);
  await waitFor(() => expect(screen.getAllByLabelText("Vote up")[0].getAttribute("aria-pressed")).toBe("true"));
  unmount();
  render(room());
  expect(screen.getAllByLabelText("Vote up").map(b => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
});

it("keeps your place through a dropped connection and sends what you wrote when it returns", async () => {
  const fetch = accept();
  const { rerender } = render(room());
  rerender(room({}, {}, { status: "reconnecting" }));
  const field = screen.getByLabelText("New note in Improve");
  fireEvent.change(field, { target: { value: "Written offline" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(screen.getByText("Waiting to reconnect…")).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  rerender(room());
  await waitFor(() => expect(sent(fetch)).toEqual([["add-card", { columnId: "one", text: "Written offline", authorsHidden: true }]]));
});

it("warns while last retro's items are unanswered", () => {
  const { rerender } = render(room());
  expect(screen.getByText("1 still open. Only items you carry forward reach the next retro.")).toBeTruthy();
  rerender(room({ fromLastRetro: [{ id: "a1", text: "Try pairing", status: "carry", owner: "" }] }));
  expect(screen.getByText("All settled: 0 done, 1 carried forward.")).toBeTruthy();
});

it("links a top note to a new action item in Decide", async () => {
  const fetch = accept();
  render(room({ stage: 3 }));
  press("Add action for Fewer meetings");
  const field = screen.getByLabelText("Action item");
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: "Cut the Monday sync" } });
  fireEvent.submit(field.closest("form")!);
  await waitFor(() => expect(sent(fetch)).toEqual([["add-action", { text: "Cut the Monday sync", owner: "", sourceIds: ["c2"] }]]));
});

it("names every control for a room full of groups, stickers and actions", async () => {
  const { container } = render(room({
    stage: 3, revealed: true, stamps: [stamp],
    cards: [{ ...card, groupId: "g1", authorName: "Alex" }, { ...state.cards[1], groupId: "g1" }],
    groups: [{ id: "g1", title: "Time", columnId: "one" }],
    actionItems: [{ id: "a2", text: "Book a review hour", owner: "Alex", sourceIds: ["g1"], done: false }],
    timer: { mode: "running", remainingMs: 12000, durationMs: 60000, rev: 1 },
  }));
  await expectNoViolations(container);
});

const write = (text: string) => {
  const field = screen.getByLabelText("New note in Improve");
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter" });
};

it("keeps an unconfirmed note when someone else posts the same words", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  const { rerender } = render(room());
  write("Communication");
  await screen.findByText("Send again");
  rerender(room({ cards: [...state.cards, { ...card, id: "c7", text: "Communication" }] }));
  expect(screen.getAllByText("Communication")).toHaveLength(2);
  expect(screen.getByText("Send again")).toBeTruthy();
});

it("knows a pasted note when the server has dropped its control characters", async () => {
  const fetch = accept();
  const { rerender } = render(room());
  write("Ship\u000Bfaster ");
  await waitFor(() => expect(sent(fetch)).toEqual([["add-card", { columnId: "one", text: "Shipfaster", authorsHidden: true }]]));
  rerender(room({ cards: [...state.cards, { ...card, id: "c7", text: "Shipfaster" }] }));
  expect(screen.getAllByText("Shipfaster")).toHaveLength(1);
  expect(screen.queryByText("Saving…")).toBeNull();
  expect(screen.getByText("Show note")).toBeTruthy();
});

it("says a waiting note was not saved once the retro ends", () => {
  const { rerender } = render(room({}, {}, { status: "reconnecting" }));
  write("Too late");
  rerender(room({}, { endedAt: "now" }));
  expect(screen.getByText("Not saved. The retro ended first.")).toBeTruthy();
  expect(screen.queryByText("Send again")).toBeNull();
  press("Discard");
  expect(screen.queryByText("Too late")).toBeNull();
});

it("lets a member remove a sticker they placed", async () => {
  const fetch = accept();
  const member = { facilitatorId: "other" };
  const { rerender } = render(room({}, member));
  choose("Stickers", "Add Great idea sticker");
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  rerender(room({ stamps: [{ id: "s9", ...sent(fetch)[0][1] }] }, member));
  fireEvent.click(screen.getByRole("button", { name: "Great idea" }));
  press("Remove sticker");
  await waitFor(() => expect(sent(fetch).at(-1)).toEqual(["remove-stamp", { stampId: "s9" }]));
});

it("says where a moved note went", async () => {
  accept();
  render(room());
  choose("Move note", "Move to Keep");
  await screen.findByText("Keep, 1 of 1.");
});

/** Drag the first note onto the one in the other lane. */
async function stackAcross(extra: object = {}) {
  const other = { ...card, id: "c3", text: "Pairing", columnId: "two" };
  const cards = [...state.cards, other];
  const view = render(room({ cards, ...extra }));
  const [held, , target] = screen.getAllByRole("article");
  target.getBoundingClientRect = () => new DOMRect(300, 100, 200, 100);
  const restore = dragging(() => target);
  try {
    fireEvent.pointerDown(held, { button: 0, pointerType: "mouse", clientX: 50, clientY: 50 });
    fireEvent.pointerMove(window, { clientX: 400, clientY: 150 });
    await waitFor(() => expect(target.dataset.target).toBe("true"));
    fireEvent.pointerUp(window, { clientX: 400, clientY: 150 });
  } finally {
    restore();
  }
  return { ...view, cards, name: await screen.findByLabelText<HTMLInputElement>("Name this group") };
}

it("offers no unnamed stack as a place to move to, and drops it when the room ends", async () => {
  accept();
  const { rerender, cards } = await stackAcross();
  press("Move note");
  expect(screen.queryByRole("menuitem", { name: /^Add to/ })).toBeNull();
  rerender(room({ cards }, { endedAt: "now" }));
  expect(screen.queryByLabelText("Name this group")).toBeNull();
});

it("keeps a stack's name when the server refuses the group", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url.endsWith("group-cards") ? Response.json({ error: "full" }, { status: 409 }) : Response.json({})));
  const { name } = await stackAcross();
  fireEvent.change(name, { target: { value: "Teamwork" } });
  fireEvent.submit(name.closest("form")!);
  await screen.findByText("The board is full: 40 groups.");
  expect(screen.getByLabelText<HTMLInputElement>("Name this group").value).toBe("Teamwork");
  await waitFor(() => expect(name.readOnly).toBe(false));
  // It had changed lanes by then: Undo sends it back above the note it came from.
  press("Undo");
  await waitFor(() => expect(JSON.parse(vi.mocked(globalThis.fetch).mock.calls.at(-1)![1]!.body as string))
    .toEqual({ cardId: "c1", columnId: "one", groupId: null, beforeId: "c2" }));
});

it("saves a stack under its suggested name when you leave it", async () => {
  const fetch = accept();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { name } = await stackAcross();
  name.focus();
  screen.getByLabelText("New note in Improve").focus();
  await waitFor(() => expect(sent(fetch).at(-1)).toEqual(["group-cards", { cardIds: ["c3", "c1"], title: "Pairing" }]));
  vi.restoreAllMocks();
});

it("gives a note back when its save fails after someone else posted the same words", async () => {
  let fail!: (reason: Error) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((_, reject) => { fail = reject; })));
  const { rerender } = render(room());
  write("+1");
  await screen.findByText("Saving…");
  rerender(room({ cards: [...state.cards, { ...card, id: "c7", text: "+1" }] }));
  expect(screen.getAllByText("+1")).toHaveLength(1);
  fail(new TypeError("offline"));
  await screen.findByText("Send again");
  expect(screen.getAllByText("+1")).toHaveLength(2);
  press("Note options", 2);
  expect(screen.getByRole("menuitem", { name: "Edit if it’s yours" })).toBeTruthy();
});

it("follows a focused vote to another lane, but not after a press elsewhere", () => {
  const { rerender } = render(room());
  const voteUp = () => screen.getByText("More reviews").closest("article")!.querySelector<HTMLElement>("[aria-label='Vote up']")!;
  voteUp().focus();
  rerender(room({ cards: [state.cards[1], { ...card, columnId: "two" }] }));
  expect(document.activeElement).toBe(voteUp());
  fireEvent.pointerDown(screen.getByRole("heading", { name: /^Keep/ }));
  voteUp().blur();
  rerender(room());
  expect(document.activeElement).toBe(document.body);
});

it("keeps a typed stack name when the note under it changes lanes", async () => {
  accept();
  const { rerender, name, cards } = await stackAcross();
  fireEvent.change(name, { target: { value: "Typed carefully" } });
  rerender(room({ cards: cards.map(c => c.id === "c3" ? { ...c, columnId: "one" } : c) }));
  expect(screen.getByLabelText<HTMLInputElement>("Name this group").value).toBe("Typed carefully");
});

it("holds a note written in confidence when authors were revealed before it was sent", async () => {
  const fetch = accept();
  const { rerender } = render(room({}, {}, { status: "reconnecting" }));
  write("Said in confidence");
  rerender(room({ revealed: true }));
  await screen.findByText("Not sent. Authors are visible now, so it would show your name.");
  expect(fetch).not.toHaveBeenCalled();
  press("Send with my name");
  await waitFor(() => expect(sent(fetch)).toEqual([["add-card", { columnId: "one", text: "Said in confidence", authorsHidden: false }]]));
});

it("reorders from the keyboard and from the menu", async () => {
  const fetch = accept();
  render(room());
  fireEvent.keyDown(screen.getAllByRole("button", { name: "Move note" })[1], { altKey: true, key: "ArrowUp" });
  await waitFor(() => expect(sent(fetch)).toEqual([["move-card", { cardId: "c2", columnId: "one", groupId: null, beforeId: "c1" }]]));
  expect(screen.getAllByRole("article")[0].textContent).toContain("Fewer meetings");
  choose("Move note", "Move down");
  await waitFor(() => expect(sent(fetch)[1]).toEqual(["move-card", { cardId: "c2", columnId: "one", groupId: null }]));
});

/** Pick up the note at `from` and hold it over `over`. */
function hold(from: number, over: () => Element, clientY: number) {
  const restore = dragging(over);
  fireEvent.pointerDown(screen.getAllByRole("article")[from], { button: 0, pointerType: "mouse", clientX: 50, clientY: 50 });
  fireEvent.pointerMove(window, { clientX: 400, clientY });
  return restore;
}

it("drops a note above the one whose top edge it is over", async () => {
  const fetch = accept();
  render(room());
  const target = screen.getAllByRole("article")[0];
  target.getBoundingClientRect = () => new DOMRect(300, 100, 200, 100);
  const restore = hold(1, () => target, 110);
  try { fireEvent.pointerUp(window, { clientX: 400, clientY: 110 }); } finally { restore(); }
  await waitFor(() => expect(sent(fetch)).toEqual([["move-card", { cardId: "c2", columnId: "one", groupId: null, beforeId: "c1" }]]));
  expect(document.querySelector(".retro-carried")).toBeNull();
});

it("starts an action item from a note dropped on the list", () => {
  accept();
  render(room());
  const restore = hold(0, () => document.querySelector("[data-action-drop]")!, 110);
  try { fireEvent.pointerUp(window, { clientX: 400, clientY: 110 }); } finally { restore(); }
  expect(screen.getByRole("list", { name: "Linked notes" }).textContent).toBe("More reviews");
  expect(document.activeElement).toBe(screen.getByLabelText("Action item"));
});

it("says so when someone removes the note in your hand", async () => {
  const { rerender } = render(room());
  const restore = hold(0, () => document.body, 110);
  try {
    expect(document.querySelector(".retro-carried")).toBeTruthy();
    rerender(room({ cards: [state.cards[1]] }));
    await screen.findByText("Someone removed what you were holding.");
    expect(document.querySelector(".retro-carried")).toBeNull();
  } finally {
    restore();
  }
});

it("moves a whole group", async () => {
  const fetch = accept();
  render(room({ groups: [{ id: "g1", title: "Pace", columnId: "one" }], cards: state.cards.map(c => ({ ...c, groupId: "g1" })) }));
  choose("Group options", "Move to Keep");
  await waitFor(() => expect(sent(fetch)).toEqual([["move-group", { groupId: "g1", columnId: "two" }]]));
});

it("puts a stacked note back on Undo without telling anyone", async () => {
  const fetch = accept();
  await stackAcross();
  press("Undo");
  expect(screen.queryByLabelText("Name this group")).toBeNull();
  expect(screen.getByText("More reviews").closest("section")!.getAttribute("aria-label")).toBe("Improve");
  expect(fetch).not.toHaveBeenCalled();
});

it("moderates notes and stickers as facilitator", async () => {
  const fetch = accept();
  render(room({ stamps: [stamp] }));
  fireEvent.click(screen.getByRole("button", { name: "Great idea" }));
  press("Remove sticker");
  await waitFor(() => expect(sent(fetch)).toEqual([["moderate-stamp", { stampId: "s1", remove: true }]]));
  choose("Note options", "Delete note");
  press("Delete note");
  await waitFor(() => expect(sent(fetch)[1]).toEqual(["moderate-card", { cardId: "c1" }]));
});

it("slides notes that someone else reorders, and only places them under reduced motion", () => {
  // Rows 100px apart, in document order.
  const top = (el: Element) => [...document.querySelectorAll("[data-card]")].indexOf(el) * 100;
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return top(this); });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { return new DOMRect(0, top(this), 200, 80); });
  const animate = vi.fn<(frames: Keyframe[]) => object>(() => ({ finished: new Promise(() => {}), cancel() {} }));
  HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
  const swapped = { cards: state.cards.toReversed() };
  try {
    const { rerender, unmount } = render(room());
    rerender(room(swapped));
    const starts = JSON.stringify(animate.mock.calls.map(([frames]) => frames[0]));
    expect(animate).toHaveBeenCalledTimes(2);
    expect(starts).toContain("-100px");
    expect(starts).toContain("100px");
    unmount();
    animate.mockClear();
    vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: media.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    render(room()).rerender(room(swapped));
    expect(animate).not.toHaveBeenCalled();
  } finally {
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  }
});

/** A server that answers when told to. */
function slow() {
  const answers: ((r: Response) => void)[] = [];
  const fetch = vi.fn((_url: string, _init: { body: string }) => new Promise<Response>(done => { answers.push(done); }));
  vi.stubGlobal("fetch", fetch);
  return { fetch, answer: (i: number, r = Response.json({})) => answers[i](r) };
}

it("does not pretend to undo a stack that is being saved", async () => {
  const { fetch } = slow();
  const { name } = await stackAcross();
  fireEvent.submit(name.closest("form")!);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  fireEvent.keyDown(name, { key: "Escape" });
  expect(screen.getByLabelText("Name this group")).toBeTruthy();
});

it("sends moves in the order they were made", async () => {
  const { fetch, answer } = slow();
  render(room({ cards: [...state.cards, { ...card, id: "c4", text: "Shorter standups" }] }));
  const grip = () => screen.getByText("More reviews").closest("article")!.querySelector("[aria-label='Move note']")!;
  fireEvent.keyDown(grip(), { altKey: true, key: "ArrowDown" });
  fireEvent.keyDown(grip(), { altKey: true, key: "ArrowDown" });
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  answer(0);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(sent(fetch as unknown as ReturnType<typeof accept>).map(([, body]) => body.beforeId)).toEqual(["c4", undefined]);
});

it("says the retro ended, not that the board is full", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "this session has ended" }, { status: 409 })));
  render(room());
  write("Just too late");
  await screen.findByText("The retro has ended.");
  expect(screen.getByText("Not saved")).toBeTruthy();
});

it("gives up waiting for a save that never answers, and lets the next note go", async () => {
  vi.useFakeTimers();
  try {
    const { fetch } = slow();
    render(room());
    write("First");
    write("Second");
    await act(() => vi.advanceTimersByTimeAsync(19_000));
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText("Send again")).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("lets go of a claimed note once its save succeeds", async () => {
  const { fetch, answer } = slow();
  const { rerender } = render(room());
  write("Seen early");
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const cards = [...state.cards, { ...card, id: "c7", text: "Seen early" }];
  rerender(room({ cards }));
  await act(async () => answer(0));
  rerender(room({ cards: state.cards }));
  expect(screen.queryByText("Seen early")).toBeNull();
});

it("ends a drag with the retro, and ignores another finger", async () => {
  const fetch = accept();
  const { rerender } = render(room());
  const target = screen.getAllByRole("article")[0];
  target.getBoundingClientRect = () => new DOMRect(300, 100, 200, 100);
  const restore = hold(1, () => target, 110);
  try {
    fireEvent(window, Object.assign(new MouseEvent("pointerup"), { pointerId: 99 }));
    expect(document.querySelector(".retro-carried")).toBeTruthy();
    rerender(room({}, { endedAt: "now" }));
    expect(document.querySelector(".retro-carried")).toBeNull();
    fireEvent.pointerUp(window, { clientX: 400, clientY: 110 });
  } finally {
    restore();
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("moves a note dropped on another lane's tab", async () => {
  const fetch = accept();
  render(room());
  const tab = document.querySelector(".retro-tab-lane[data-pane='two']")!;
  const restore = hold(0, () => tab, 20);
  try { fireEvent.pointerUp(window, { clientX: 400, clientY: 20 }); } finally { restore(); }
  await waitFor(() => expect(sent(fetch)).toEqual([["move-card", { cardId: "c1", columnId: "two", groupId: null }]]));
});

it("does not open the menu when a drag is dropped with Escape over the grip", async () => {
  render(room());
  const grip = screen.getAllByRole("button", { name: "Move note" })[0];
  const restore = hold(0, () => grip, 60);
  try {
    fireEvent.keyDown(window, { key: "Escape" });
    // The button is still held for a while.
    await act(() => new Promise(done => setTimeout(done, 20)));
    fireEvent.pointerUp(window);
    fireEvent.click(grip);
  } finally {
    restore();
  }
  expect(screen.queryByRole("menuitem", { name: "Move down" })).toBeNull();
});

it("keeps a rescued draft and the linked notes readable after the end", () => {
  const actionItems = [{ id: "a9", text: "Pair more", owner: "", done: false, sourceIds: ["c1", "c2"] }];
  const { rerender } = render(room());
  choose("Note options", "Edit if it’s yours");
  fireEvent.change(screen.getByLabelText("Edit note"), { target: { value: "Precious words" } });
  rerender(room({ cards: [] }));
  rerender(room({ cards: [] }, { endedAt: "now" }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Recovered note").value).toBe("Precious words");
  expect(screen.queryByText("Post as new note")).toBeNull();
  rerender(room({ actionItems }, { endedAt: "now" }));
  expect(screen.getByText("From 2 notes").closest("details")!.textContent).toContain("Fewer meetings");
});

const moveDown = (text: string) =>
  fireEvent.keyDown(screen.getByText(text).closest("article")!.querySelector("[aria-label='Move note']")!, { altKey: true, key: "ArrowDown" });

it("keeps saying why a move was refused while the next one is sent", async () => {
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => Response.json({}));
  fetch.mockResolvedValueOnce(Response.json({ error: "gone" }, { status: 404 }));
  vi.stubGlobal("fetch", fetch);
  render(room({ cards: [...state.cards, { ...card, id: "c4", text: "Shorter standups" }] }));
  moveDown("More reviews");
  moveDown("Fewer meetings");
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  await act(async () => {});
  expect(screen.getByText("That was already removed or moved by someone else.")).toBeTruthy();
});

it("gives up on a move that never answers, and groups only after it", async () => {
  vi.useFakeTimers();
  try {
    const { fetch } = slow();
    render(room());
    moveDown("More reviews");
    choose("Note options", "Select for grouping", 0);
    choose("Note options", "Select for grouping", 1);
    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Time" } });
    fireEvent.submit(screen.getByLabelText("Group name").closest("form")!);
    await act(() => vi.advanceTimersByTimeAsync(19_000));
    expect(sent(fetch as unknown as ReturnType<typeof accept>).map(([name]) => name)).toEqual(["move-card"]);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(sent(fetch as unknown as ReturnType<typeof accept>).map(([name]) => name)).toEqual(["move-card", "group-cards"]);
  } finally {
    vi.useRealTimers();
  }
});

it("posts a held note once authors are hidden again", async () => {
  const fetch = accept();
  const { rerender } = render(room({}, {}, { status: "reconnecting" }));
  write("Said in confidence");
  rerender(room({ revealed: true }));
  await screen.findByText("Send with my name");
  rerender(room());
  await waitFor(() => expect(sent(fetch)).toEqual([["add-card", { columnId: "one", text: "Said in confidence", authorsHidden: true }]]));
});

it("holds a note the server refused because authors were revealed while it was on its way", async () => {
  const fetch = accept();
  fetch.mockImplementation(async (_url, init) => JSON.parse(init.body).authorsHidden
    ? Response.json({ error: "authors are visible now", code: "authors_revealed" }, { status: 409 }) : Response.json({}));
  const { rerender } = render(room());
  write("Said in confidence");
  await screen.findByText("Not sent. Authors are visible now, so it would show your name.");
  // The answer beat the broadcast. The note waits for news instead of asking again.
  await act(() => new Promise(done => setTimeout(done, 50)));
  expect(sent(fetch)).toEqual([["add-card", { columnId: "one", text: "Said in confidence", authorsHidden: true }]]);
  expect(screen.queryByText(/The board is full/)).toBeNull();
  rerender(room({ revealed: true }));
  expect(screen.getByText("Said in confidence")).toBeTruthy();
  press("Send with my name");
  await waitFor(() => expect(sent(fetch)).toEqual([
    ["add-card", { columnId: "one", text: "Said in confidence", authorsHidden: true }],
    ["add-card", { columnId: "one", text: "Said in confidence", authorsHidden: false }],
  ]));
});

it("sends a refused note again once the room changes and authors are still hidden", async () => {
  const fetch = accept();
  fetch.mockImplementationOnce(async () => Response.json({ error: "authors are visible now", code: "authors_revealed" }, { status: 409 }));
  const { rerender } = render(room());
  write("Said in confidence");
  await screen.findByText("Send with my name");
  rerender(room());
  const note = ["add-card", { columnId: "one", text: "Said in confidence", authorsHidden: true }];
  await waitFor(() => expect(sent(fetch)).toEqual([note, note]));
});

it("asks before saving an edit that authors were revealed during", async () => {
  const fetch = accept();
  fetch.mockImplementation(async (_url, init) => JSON.parse(init.body).authorsHidden
    ? Response.json({ error: "authors are visible now", code: "authors_revealed" }, { status: 409 }) : Response.json({}));
  const { container, rerender } = render(room());
  choose("Note options", "Edit if it’s yours");
  fireEvent.change(screen.getByLabelText("Edit note"), { target: { value: "Said in confidence" } });
  press("Save");
  const warning = "Not saved. Authors are visible now, so it would show your name.";
  await screen.findByText(warning);
  rerender(room({ revealed: true }));
  expect(screen.getByText(warning)).toBeTruthy();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Edit note").value).toBe("Said in confidence");
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  await expectNoViolations(container);
  press("Save with my name");
  await waitFor(() => expect(screen.queryByLabelText("Edit note")).toBeNull());
  expect(sent(fetch)).toEqual([
    ["edit-card", { cardId: "c1", text: "Said in confidence", authorsHidden: true }],
    ["edit-card", { cardId: "c1", text: "Said in confidence", authorsHidden: false }],
  ]);
});

it("stops asking about an edit once authors are hidden again", async () => {
  const fetch = accept();
  fetch.mockImplementationOnce(async () => Response.json({ error: "authors are visible now", code: "authors_revealed" }, { status: 409 }));
  const { rerender } = render(room());
  choose("Note options", "Edit if it’s yours");
  fireEvent.change(screen.getByLabelText("Edit note"), { target: { value: "Said in confidence" } });
  press("Save");
  await screen.findByText("Save with my name");
  rerender(room({ revealed: true }));
  rerender(room());
  expect(screen.queryByText(/Authors are visible now/)).toBeNull();
  press("Save");
  await waitFor(() => expect(sent(fetch).at(-1)).toEqual(["edit-card", { cardId: "c1", text: "Said in confidence", authorsHidden: true }]));
  expect(sent(fetch)).toHaveLength(2);
});

it("saves an edit made while authors are visible without asking", async () => {
  const fetch = accept();
  render(room({ revealed: true, cards: [{ ...card, authorId: "me", authorName: "Chris" }] }));
  choose("Note options", "Edit note");
  fireEvent.change(screen.getByLabelText("Edit note"), { target: { value: "Out in the open" } });
  press("Save");
  await waitFor(() => expect(sent(fetch)).toEqual([["edit-card", { cardId: "c1", text: "Out in the open", authorsHidden: false }]]));
});

it("still says the board is full for any other conflict", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "the board cannot accept that change" }, { status: 409 })));
  render(room());
  write("One too many");
  await screen.findByText("Not saved");
  expect(screen.getByText("The board is full: 30 notes each, 120 in all.")).toBeTruthy();
});

it("undoes a stack for a note that was alone in its group", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url.endsWith("group-cards") ? Response.json({ error: "full" }, { status: 409 }) : Response.json({})));
  const { name } = await stackAcross({
    cards: [{ ...card, groupId: "g1" }, state.cards[1], { ...card, id: "c3", text: "Pairing", columnId: "two" }],
    groups: [{ id: "g1", title: "Alone", columnId: "one" }],
  });
  fireEvent.submit(name.closest("form")!);
  await screen.findByText("The board is full: 40 groups.");
  await waitFor(() => expect(name.readOnly).toBe(false));
  press("Undo");
  // The server removed the group with its last note, so there is none to return to.
  await waitFor(() => expect(JSON.parse(vi.mocked(globalThis.fetch).mock.calls.at(-1)![1]!.body as string))
    .toEqual({ cardId: "c1", columnId: "one", groupId: null }));
});

it("changes nothing when a note is let go on its own tab, or after leaving another", async () => {
  const fetch = accept();
  render(room());
  const tab = (id: string) => document.querySelector(`.retro-tab-lane[data-pane='${id}']`)!;
  let over = tab("one");
  let restore = hold(0, () => over, 20);
  await act(() => new Promise(done => setTimeout(done, 50)));
  fireEvent.pointerUp(window, { clientX: 400, clientY: 20 });
  restore();
  over = tab("two");
  restore = hold(0, () => over, 20);
  await waitFor(() => expect(screen.getByText("More reviews", { selector: "article:not(.retro-carried) *" }).closest("[data-lane]")!.getAttribute("data-lane")).toBe("two"));
  over = document.body;
  fireEvent.pointerMove(window, { clientX: 400, clientY: 60 });
  await act(() => new Promise(done => setTimeout(done, 50)));
  fireEvent.pointerUp(window, { clientX: 400, clientY: 60 });
  restore();
  await act(async () => {});
  expect(fetch).not.toHaveBeenCalled();
});

it("does not swallow the next click when Escape ended a drag whose release was lost", () => {
  render(room());
  const grip = screen.getAllByRole("button", { name: "Move note" })[0];
  const restore = hold(0, () => grip, 60);
  fireEvent.keyDown(window, { key: "Escape" });
  restore();
  fireEvent.pointerDown(grip, { button: 0 });
  fireEvent.pointerUp(grip);
  fireEvent.click(grip);
  expect(screen.getByRole("menuitem", { name: "Move down" })).toBeTruthy();
});

it("offers no link to someone else's note after a refused save", async () => {
  const { fetch, answer } = slow();
  const { rerender } = render(room());
  write("Same words");
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  rerender(room({ cards: [...state.cards, { ...card, id: "c7", text: "Same words" }] }));
  expect(screen.getByText("Show note")).toBeTruthy();
  await act(async () => answer(0, Response.json({ error: "full" }, { status: 409 })));
  expect(screen.queryByText("Show note")).toBeNull();
});

it("runs the room: stages, authors, timer, order, action items and follow-ups", async () => {
  const fetch = accept();
  const last = async (name: string, body: object) => {
    await waitFor(() => expect(sent(fetch).at(-1)).toEqual([name, body]));
  };
  const actionItems = [{ id: "a9", text: "Pair more", owner: "", done: false, sourceIds: ["c1"] }];
  const { rerender } = render(room({ revealed: true, actionItems }));
  press(/Group$/);
  await last("set-stage", { stage: 1 });
  press("Hide authors");
  await last("conceal", {});
  press("Start timer");
  press("5 minutes");
  await last("timer", { op: "start", durationMs: 300000 });
  choose("Sort Improve", "Rank for everyone");
  press("Rank for everyone");
  await last("order-by-votes", { columnId: "one" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Pair more" }));
  await last("set-action-done", { actionId: "a9", done: true });
  const owner = screen.getByLabelText("Owner of Pair more");
  fireEvent.change(owner, { target: { value: "Alex" } });
  fireEvent.blur(owner);
  await last("set-owner", { actionId: "a9", owner: "Alex" });
  press("Carry forward");
  await last("set-follow-up", { actionId: "a1", status: "carry" });
  choose("Options for Pair more", "Delete action");
  press("Delete item");
  await last("delete-action", { actionId: "a9" });
  rerender(room({ timer: { rev: 1, mode: "running", remainingMs: 60000 } }));
  press("Pause timer");
  await last("timer", { op: "pause" });
  choose("Timer options", "Clear timer");
  await last("timer", { op: "clear" });
});

it("does not send a queued move after the connection drops", async () => {
  const { fetch, answer } = slow();
  const cards = [...state.cards, { ...card, id: "c4", text: "Shorter standups" }];
  const { rerender } = render(room({ cards }));
  moveDown("More reviews");
  moveDown("Fewer meetings");
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  rerender(room({ cards }, {}, { status: "reconnecting" }));
  await act(async () => answer(0));
  expect(await screen.findByText("You are offline. Try again once the room reconnects.")).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps waiting for a slow action item, so it is not added twice", async () => {
  vi.useFakeTimers();
  try {
    slow();
    render(room());
    const field = screen.getByLabelText<HTMLInputElement>("Action item");
    fireEvent.change(field, { target: { value: "Pair more" } });
    fireEvent.submit(field.closest("form")!);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(field.readOnly).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
