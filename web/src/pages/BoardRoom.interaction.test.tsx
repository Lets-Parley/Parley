import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { Envelope } from "../lib/api";
import type { BoardElement, ConnectionStatus } from "../lib/socket";
import { BoardRoom } from "./BoardRoom";

const note: BoardElement = {
  id: "a", type: "note", authorId: "me", x: 0, y: 0, w: 180, h: 140, z: "a", text: "Title", props: { color: "blue" },
  geoRev: 1, textRev: 1, styleRev: 1, gen: 1,
};

function board(elements: BoardElement[], status: ConnectionStatus = "live", disabled = false) {
  const env = { id: "room", kind: "core.board", version: 1, endedAt: null, facilitatorId: "lead",
    participants: [], state: { elements, frozen: false, disabled } } as unknown as Envelope;
  return <BoardRoom env={env} me={{ id: "me", name: "Chris", avatarHue: 10 }} status={status} />;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});

it("keeps the entire pasted draft and warns about leaving before it can save", async () => {
  const user = userEvent.setup();
  render(board([note]));
  fireEvent.doubleClick(screen.getByRole("group", { name: /Blue note/ }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox");
  const draft = "x".repeat(501);
  field.select();
  await user.paste(draft);
  expect(field.value).toBe(draft);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(/1 over the 500/)).toBeTruthy();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  await user.keyboard("{Escape}");
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
});

it("describes reconnecting and disabled boards without inviting changes", () => {
  const { rerender } = render(board([], "reconnecting"));
  expect(screen.getByText(/reconnect/i)).toBeTruthy();
  expect(screen.queryByText(/double-click/i)).toBeNull();
  rerender(board([], "live", true));
  expect(screen.getByText(/turned off/i)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add a note" })).toBeNull();
});

it("names a pending shape and lets someone put it back without a keyboard", async () => {
  const user = userEvent.setup();
  render(board([]));
  await user.click(screen.getByRole("button", { name: "Add a shape" }));
  await user.click(screen.getByLabelText("Diamond"));
  expect(screen.getByText(/Place diamond/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("heading", { name: "Nothing on the board yet" })).toBeTruthy();
});

it("names what a deletion would remove and requires a new confirmation if it changes", () => {
  const other = { ...note, id: "b", authorId: "other", x: 220, text: "Destination" };
  const { rerender } = render(board([note, other]));
  fireEvent.click(screen.getByRole("group", { name: /Blue note: Title/ }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const arrow = { ...other, type: "arrow", id: "c", sourceId: "a", targetId: "b", text: "" };
  rerender(board([note, other, arrow]));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByText(/1 attached arrow/)).toBeTruthy();
  expect(screen.getByRole("group", { name: /Blue note: Title/ })).toBeTruthy();
});

it("makes keyboard help visible and does not promise to edit sticker text", async () => {
  const user = userEvent.setup();
  render(board([{ ...note, type: "sticker", text: "", props: { name: "heart" } }]));
  const sticker = screen.getByRole("group", { name: /Sticker/ });
  expect(document.getElementById(sticker.getAttribute("aria-describedby")!)!.textContent).not.toContain("opens its text");
  await user.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
  expect(screen.getByText(/Shift\+Enter/).closest(".sr-only")).toBeNull();
});

it("lets the author copy a draft after the board becomes read-only", async () => {
  const user = userEvent.setup();
  const { rerender } = render(board([note]));
  fireEvent.doubleClick(screen.getByRole("group", { name: /Blue note/ }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "unsent draft" } });
  rerender(board([note], "live", true));
  await user.click(screen.getByRole("button", { name: "Copy draft" }));
  expect(await navigator.clipboard.readText()).toBe("unsent draft");
});

it("does not save an unfinished IME composition even after the idle time", async () => {
  vi.useFakeTimers();
  const send = vi.spyOn(window, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  try {
    render(board([note]));
    fireEvent.doubleClick(screen.getByRole("group", { name: /Blue note/ }));
    const field = screen.getByRole("textbox");
    fireEvent.compositionStart(field);
    fireEvent.change(field, { target: { value: "tokyo" } });
    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(send).not.toHaveBeenCalled();
    fireEvent.compositionEnd(field, { target: { value: "東京" } });
    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(send.mock.calls).toHaveLength(1);
    expect(JSON.parse(String(send.mock.calls[0][1]!.body)).ops).toMatchObject([{ op: "text", text: "東京" }]);
  } finally {
    vi.useRealTimers();
  }
});

it("finishes a multiline phone edit with touch controls", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("760px"), addEventListener() {}, removeEventListener() {} }));
  const send = vi.fn(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", send);
  render(board([note]));
  await user.click(screen.getByRole("button", { name: /Title/ }));
  await user.click(screen.getByRole("button", { name: "Edit text" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox");
  field.setSelectionRange(2, 3);
  await user.click(screen.getByRole("button", { name: "New line" }));
  expect(field.value).toBe("Ti\nle");
  expect(field.selectionStart).toBe(3);
  expect(send).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).ops).toMatchObject([{ op: "text", text: "Ti\nle" }]);
});
