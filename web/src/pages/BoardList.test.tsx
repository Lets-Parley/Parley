import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Envelope } from "../lib/api";
import type { BoardElement } from "../lib/socket";
import { expectNoViolations } from "../test/axe";
import { BoardRoom } from "./BoardRoom";

const note: BoardElement = {
  id: "a", type: "note", authorId: "me", x: 50, y: 60, w: 180, h: 140, z: "a", text: "Start here", props: { color: "blue" },
  geoRev: 1, textRev: 1, styleRev: 1, gen: 1,
};
function board(elements: BoardElement[], frozen = false) {
  const env = { id: "b", kind: "core.board", facilitatorId: "lead", version: 7, endedAt: null,
    participants: [{ userId: "me", name: "Amanda", guest: true }], state: { elements, frozen } } as unknown as Envelope;
  return <BoardRoom env={env} me={{ id: "me", name: "Amanda", avatarHue: 10 }} />;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const post = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(() => {}));
const firstOp = () => JSON.parse(String(post.mock.calls[0][1].body)).ops[0];

beforeEach(() => {
  post.mockClear();
  vi.stubGlobal("fetch", post);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("760px"), addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => vi.unstubAllGlobals());

it("opens a phone in List and reads every section, author and relationship without a canvas", async () => {
  const { container } = render(board([
    { ...note, type: "section", id: "s", text: "People" },
    { ...note, parentId: "s" },
    { ...note, id: "b", authorId: undefined, text: "Checkout" },
    { ...note, type: "arrow", id: "c", text: "leads to", sourceId: "a", targetId: "b" },
  ]));
  expect(screen.queryByRole("application")).toBeNull();
  const list = screen.getByRole("region", { name: "Board list" });
  const heading = within(list).getByRole("heading", { name: "People" });
  expect(within(heading).getByRole("button", { name: /People.*Amanda/ })).toBeTruthy();
  expect(button(/^Blue note.*Start here/).textContent).toContain("Amanda (guest)");
  expect(button(/^Blue note.*Checkout/).textContent).not.toContain("Amanda");
  expect(button(/From .*Start here to .*Checkout/)).toBeTruthy();
  const source = button(/^Blue note.*Start here/);
  expect(source.parentElement?.textContent).toContain("leads to → Blue note: Checkout");
  await expectNoViolations(container);
});

it("adds a note inside a selected section before Canvas has ever mounted", async () => {
  const user = userEvent.setup();
  render(board([{ ...note, type: "section", id: "s", text: "People", w: 500, h: 360 }]));
  await user.click(button(/People/));
  await user.click(button("Add a note"));
  expect(firstOp()).toMatchObject({ op: "create", type: "note", parentId: "s", x: 66, y: 108 });
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Edit text" }));
});

it("moves another person's note without offering edit or delete", async () => {
  const user = userEvent.setup();
  render(board([{ ...note, authorId: "someone" }]));
  await user.click(button(/Start here/));
  expect(screen.queryByRole("button", { name: /Edit text|Delete/ })).toBeNull();
  await user.click(button("Move right"));
  expect(firstOp()).toMatchObject({ op: "move", id: "a", x: 70, y: 60 });
});

it("keeps the open draft and selection on a round trip between List and Canvas", async () => {
  render(board([note]));
  fireEvent.click(button(/Start here/));
  fireEvent.click(button("Edit text"));
  const field = screen.getByRole("textbox", { name: "Edit text" });
  fireEvent.change(field, { target: { value: "Draft" } });
  fireEvent.click(button("Canvas"));
  expect(screen.getByRole("application", { name: "Board canvas" })).toBeTruthy();
  fireEvent.click(button("List"));
  expect(screen.getByRole("textbox", { name: "Edit text" })).toBe(field);
  expect(field).toHaveProperty("value", "Draft");
  expect(button(/Start here/).getAttribute("aria-expanded")).toBe("true");
  expect(post).not.toHaveBeenCalled();
});

it("keeps the whole text readable on a frozen board without edit tools", async () => {
  const text = "Notes ".repeat(80).trim();
  const { container } = render(board([{ ...note, text }], true));
  expect(screen.getByText(text)).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Board list" })).queryByRole("button")).toBeNull();
  await expectNoViolations(container);
});

it.each([
  ["Heart sticker", "sticker", { name: "heart" }],
  ["Text", "text", { size: "m" }],
  ["Section", "section", { color: "blue" }],
  ["Ellipse", "shape", { color: "blue", kind: "ellipse" }],
] as const)("adds %s from the List menu with no canvas", async (label, type, props) => {
  const user = userEvent.setup();
  render(board([]));
  await user.click(button("Add item"));
  await user.click(screen.getByRole("menuitem", { name: label }));
  expect(firstOp()).toMatchObject({ op: "create", type, x: 16, y: 48, props });
  if (type === "sticker") {
    expect(button(/Sticker: Heart/)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    return;
  }
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Edit text" }));
});

it("allows adding outside a section by collapsing it first", async () => {
  const user = userEvent.setup();
  render(board([{ ...note, type: "section", text: "People", x: 0, y: 0, w: 500, h: 360 }]));
  await user.click(button(/People/));
  await user.click(button(/People/));
  await user.click(button("Add a note"));
  expect(firstOp()).not.toHaveProperty("parentId");
  expect(firstOp()).toMatchObject({ x: 592, y: 48 });
});

it("distinguishes unlabeled arrows by both endpoints", () => {
  render(board([
    note,
    { ...note, id: "b", text: "Checkout" },
    { ...note, id: "c", text: "Receipt" },
    { ...note, id: "ab", type: "arrow", text: "", sourceId: "a", targetId: "b" },
    { ...note, id: "ac", type: "arrow", text: "", sourceId: "a", targetId: "c" },
  ]));
  expect(button(/From .*Start here to .*Checkout/)).toBeTruthy();
  expect(button(/From .*Start here to .*Receipt/)).toBeTruthy();
});
