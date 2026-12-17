import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
function room(changes = {}, env = {}) {
  return <RetroRoom me={me} env={{
    id: "r", kind: "core.retro", facilitatorId: "me", participants: [],
    state: { ...state, ...changes }, ...env,
  } as unknown as Envelope} />;
}
afterEach(() => vi.unstubAllGlobals());

it("keeps local sorting private and confirms reveal before publishing", async () => {
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const { container } = render(room());
  await expectNoViolations(container);
  fireEvent.click(screen.getAllByRole("button", { name: "Sort by votes for me" })[0]);
  expect(screen.getAllByRole("article")[0].textContent).toContain("Fewer meetings");
  fireEvent.click(screen.getByText("Reveal authors"));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reveal to everyone" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/sessions/r/actions/reveal", expect.objectContaining({ method: "POST" })));
});

it("keeps edits across votes and rescues text when a note disappears", () => {
  const { rerender } = render(room());
  fireEvent.click(screen.getAllByText("Edit note")[0]);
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
  expect(screen.queryByText("Edit note")).toBeNull();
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
  const handle = screen.getAllByText("Move note")[0];
  handle.focus();
  fireEvent.keyDown(handle, { altKey: true, key: "ArrowRight" });
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/sessions/r/actions/move-card", expect.objectContaining({
    body: JSON.stringify({ cardId: "c1", columnId: "two", groupId: null }),
  })));
  rerender(room({ cards: [{ ...card, columnId: "two" }] }));
  expect(document.activeElement).toBe(screen.getByText("Move note"));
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
  fireEvent.keyDown(screen.getByLabelText("Great idea"), { altKey: true, key: "ArrowRight" });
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
  fireEvent.click(screen.getAllByText("Sort by votes for me")[0]);
  rerender(room({ cards: [{ ...card, up: 10 }, state.cards[1]] }));
  const first = () => screen.getAllByRole("article")[0];
  expect(first().textContent).toContain("Fewer meetings");
  fireEvent.keyDown(screen.getAllByText("Move note")[0], { key: "ArrowUp", altKey: true });
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Re-sort"));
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
  render(room({ stamps: [stamp, { ...stamp, id: "s2" }] }));
  fireEvent.change(screen.getByLabelText("Choose a sticker"), { target: { value: "s1" } });
  fireEvent.click(screen.getByText("Remove sticker"));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/sessions/r/actions/remove-stamp", expect.objectContaining({
    body: JSON.stringify({ stampId: "s1" }),
  })));
});

it("keeps a corner tap still and moves a sticker by the drag distance", () => {
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  render(room({ stamps: [stamp] }));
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

it("scrolls the room pane when dragging near its edge", () => {
  render(<main data-main="">{room()}</main>);
  const pane = screen.getByRole("main");
  pane.getBoundingClientRect = () => new DOMRect(0, 100, 600, 300);
  pane.scrollBy = vi.fn();
  const handle = screen.getAllByText("Move note")[0];
  handle.setPointerCapture = vi.fn();
  const hit = document.elementFromPoint;
  document.elementFromPoint = () => handle;
  try {
    fireEvent.pointerDown(handle, { button: 0, clientX: 50, clientY: 250 });
    fireEvent.pointerMove(handle, { clientX: 50, clientY: 390 });
    expect(pane.scrollBy).toHaveBeenCalledWith(0, 24);
  } finally {
    document.elementFromPoint = hit;
  }
});
