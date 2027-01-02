import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Envelope } from "../lib/api";
import type { BoardElement } from "../lib/socket";
import { createEdits } from "./BoardRoomEdits";
import { BoardHistoryTools, DeletedItems } from "./BoardHistoryTools";
import { expectNoViolations } from "../test/axe";

const row = (id: string, change: Partial<BoardElement> = {}): BoardElement => ({
  id, type: "note", text: "First", x: 0, y: 0, w: 100, h: 100, z: "a", authorId: "me", props: { color: "blue" },
  gen: 1, geoRev: 1, textRev: 1, styleRev: 1, ...change,
});
const env = (version: number, ...elements: BoardElement[]) => ({
  id: "room", facilitatorId: "me", version, endedAt: null, state: { elements, frozen: false },
}) as unknown as Envelope;
const receipt = (version: number, ...rows: BoardElement[]) => ({
  version, elements: rows.map(({ id, gen, geoRev, textRev, styleRev }) => ({ id, gen, geoRev, textRev, styleRev })),
});

const posts: { path: string; body: unknown; answer: (body: object, status?: number) => Promise<void> }[] = [];
beforeEach(() => {
  posts.length = 0;
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => new Promise<Response>((resolve) => {
    posts.push({
      path, body: JSON.parse(String(init.body)),
      answer: (body, status = 200) => act(async () => {
        resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
      }),
    });
  }));
});
afterEach(() => vi.unstubAllGlobals());

it("guards undo of creation even when an identical element arrives before the receipt", async () => {
  const say = vi.fn();
  const edits = createEdits(env(1), "me", say);
  const id = edits.create({ type: "sticker", props: { name: "heart" } });
  const sticker = row(id, { type: "sticker", props: { name: "heart" } });
  edits.sync(env(2, sticker));
  edits.undo();
  expect(posts).toHaveLength(1);
  await posts[0].answer(receipt(2, sticker));
  edits.undo();
  expect(posts[1].body).toMatchObject({ guard: receipt(2, sticker), ops: [{ op: "delete", id, rev: 1 }] });
  await posts[1].answer({ code: "stale", error: "changed" }, 409);
  expect(say).toHaveBeenCalledWith(expect.stringContaining("Changed since"));
  expect(edits.get().canUndo).toBe(true);
  expect(edits.get().canRedo).toBe(false);
  expect(edits.get().elements).toEqual([sticker]);
});

it("undoes consecutive saves using the actual earlier value even when snapshots arrive late", async () => {
  const note = row("a");
  const edits = createEdits(env(1, note), "me", vi.fn());
  const write = (text: string) => { edits.open("a", false); edits.type(text); edits.close(); };
  write("Second");
  write("Third");
  await posts[0].answer(receipt(2, row("a", { textRev: 2 })));
  const third = row("a", { textRev: 3, text: "Third" });
  await posts[1].answer(receipt(3, third));
  edits.sync(env(3, third));
  edits.undo();
  expect(posts[2].body).toMatchObject({ ops: [{ op: "text", text: "Second", rev: 3 }] });
  const second = row("a", { textRev: 4, text: "Second" });
  edits.sync(env(4, second));
  await posts[2].answer(receipt(4, second));
  edits.undo();
  expect(posts[3].body).toMatchObject({ guard: receipt(4, second), ops: [{ op: "text", text: "First", rev: 4 }] });
  const first = row("a", { textRev: 5 });
  await posts[3].answer(receipt(5, first));
  edits.sync(env(5, first));
  edits.redo();
  expect(posts[4].body).toMatchObject({ guard: receipt(5, first), ops: [{ op: "text", text: "Second", rev: 5 }] });
});

it("refuses to invert a move when the receipt reveals an intervening move", async () => {
  const say = vi.fn();
  const edits = createEdits(env(1, row("a")), "me", say);
  edits.dropped([{ id: "a", position: { x: 50, y: 0 } } as Parameters<typeof edits.dropped>[0][number]]);
  const moved = row("a", { x: 50, geoRev: 3 });
  await posts[0].answer(receipt(3, moved));
  edits.sync(env(3, moved));
  edits.undo();
  expect(posts).toHaveLength(1);
  expect(say).toHaveBeenCalledWith(expect.stringContaining("Changed since"));
});

it("regroups unchanged children and leaves automatic arrow restoration to the server", async () => {
  const section = row("a", { type: "section" });
  const child = row("b", { parentId: "a", authorId: "other" });
  const arrow = row("c", { type: "arrow", sourceId: "a", targetId: "b", authorId: "other" });
  const say = vi.fn();
  const edits = createEdits(env(1, section, child, arrow), "me", say);
  edits.remove(["a"]);
  const free = row("b", { geoRev: 2, authorId: "other" });
  const removed = receipt(2, { ...section, gen: 2 }, free, { ...arrow, gen: 2 });
  await posts[0].answer(removed);
  edits.sync(env(2, free));
  edits.undo();
  expect(posts[1].body).toMatchObject({ guard: { ...removed, regroup: [{ sectionId: "a", ids: ["b"] }] },
    ops: [{ op: "restore", id: "a", rev: 2 }] });
  await posts[1].answer({ code: "gone", error: "gone", op: 0 }, 409);
  expect(say).toHaveBeenCalledWith(expect.stringContaining("No longer recoverable"));
  expect(edits.get().canUndo).toBe(true);
  expect(edits.get().elements).toEqual([free]);
});

it("restores a reviewed deletion from the facilitator dialog and reports skipped arrows", async () => {
  const say = vi.fn();
  const edits = createEdits(env(7), "me", say);
  const close = vi.fn();
  const { container } = render(<DeletedItems roomId="room" edits={edits} onClose={close} />);
  expect(posts[0].path).toBe("/api/sessions/room/actions/list-deleted");
  await posts[0].answer({ elements: [row("a", { gen: 2 })] });
  await expectNoViolations(container);
  fireEvent.click(screen.getByRole("button", { name: /Restore .*First/ }));
  expect(posts[1].body).toMatchObject({ retryAtVersion: 7, ops: [{ op: "restore", id: "a", rev: 2 }] });
  expect(close).toHaveBeenCalledOnce();
  await posts[1].answer({ ...receipt(8, row("a", { gen: 3 })), skipped: ["c"] });
  expect(say).toHaveBeenCalledWith(expect.stringContaining("1 arrow"));
});

it("keeps native keyboard undo inside fields and disables board undo while frozen", async () => {
  const edits = createEdits(env(1), "me", vi.fn());
  const id = edits.create({ type: "sticker" });
  await posts[0].answer(receipt(2, row(id)));
  edits.sync(env(2, row(id)));
  const { rerender } = render(<><textarea /><BoardHistoryTools edits={edits} active /></>);
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "z", ctrlKey: true });
  expect(posts).toHaveLength(1);
  rerender(<BoardHistoryTools edits={edits} active={false} />);
  fireEvent.keyDown(document, { key: "z", ctrlKey: true });
  expect(posts).toHaveLength(1);
  rerender(<BoardHistoryTools edits={edits} active />);
  fireEvent.keyDown(document, { key: "z", metaKey: true });
  expect(posts[1].body).toMatchObject({ ops: [{ op: "delete", id }] });
});

it("keeps a deleted arrow recoverable while one of its endpoints is absent", async () => {
  const arrow = row("arrow", { type: "arrow", sourceId: "a", targetId: "b" });
  const say = vi.fn();
  const edits = createEdits(env(1, row("a"), row("b"), arrow), "me", say);
  edits.remove(["arrow"]);
  await posts[0].answer(receipt(2, { ...arrow, gen: 2 }));
  edits.sync(env(3, row("a")));
  edits.undo();
  expect(posts).toHaveLength(1);
  expect(say).toHaveBeenCalledWith(expect.stringContaining("both ends"));
  edits.sync(env(4, row("a"), row("b", { gen: 3 })));
  edits.undo();
  expect(posts[1].body).toMatchObject({ ops: [{ op: "restore", id: "arrow", rev: 2 }] });
});

it("preserves section membership across repeated undo of a combined deletion", async () => {
  const section = row("a", { type: "section" });
  const child = row("b", { parentId: "a" });
  const edits = createEdits(env(1, section, child), "me", vi.fn());
  edits.remove(["a", "b"]);
  for (const version of [2, 4]) {
    expect(posts[version - 2].body).toMatchObject({ ops: [{ op: "delete", id: "b" }, { op: "delete", id: "a" }] });
    await posts[version - 2].answer(receipt(version, { ...section, gen: version }, { ...child, gen: version }));
    edits.sync(env(version));
    edits.undo();
    expect(posts[version - 1].body).toMatchObject({ ops: [{ op: "restore", id: "a" }, { op: "restore", id: "b" }] });
    const restored = [section, child].map((el) => ({ ...el, gen: version + 1 }));
    await posts[version - 1].answer(receipt(version + 1, ...restored));
    edits.sync(env(version + 1, ...restored));
    if (version === 2) edits.redo();
  }
});

it("does not let undo of a move authorize deleting someone else's unseen text", async () => {
  const edits = createEdits(env(1), "me", vi.fn());
  const id = edits.create({ type: "note", text: "First", props: { color: "blue" } });
  await posts[0].answer(receipt(2, row(id)));
  edits.sync(env(2, row(id)));
  edits.move(id, 30, 0);
  const moved = row(id, { text: "Their edit", textRev: 2, x: 30, geoRev: 2 });
  await posts[1].answer(receipt(4, moved));
  edits.sync(env(4, moved));
  edits.undo();
  const back = { ...moved, x: 0, geoRev: 3 };
  await posts[2].answer(receipt(5, back));
  edits.sync(env(5, back));
  edits.undo();
  expect(posts[3].body).toMatchObject({ guard: receipt(2, row(id)) });
  await posts[3].answer({ code: "stale", op: 0 }, 409);
  expect(edits.get().elements[0].text).toBe("Their edit");
});

it("never pairs a stale position with the revision of a later reorder", async () => {
  const say = vi.fn();
  const edits = createEdits(env(1, row("a")), "me", say);
  edits.reorder("a", "b");
  edits.move("a", 100, 0);
  await posts[0].answer(receipt(3, row("a", { x: 50, z: "b", geoRev: 3 })));
  const moved = row("a", { x: 100, z: "b", geoRev: 4 });
  await posts[1].answer(receipt(4, moved));
  edits.sync(env(4, moved));
  edits.undo();
  expect(posts).toHaveLength(2);
  expect(say).toHaveBeenCalledWith(expect.stringContaining("Changed since"));
});

it("identifies deleted arrows by the notes they connect", async () => {
  const edits = createEdits(env(7, row("a"), row("b", { text: "Second" })), "me", vi.fn());
  render(<DeletedItems roomId="room" edits={edits} onClose={vi.fn()} />);
  const arrow = row("out", { type: "arrow", text: "", sourceId: "a", targetId: "b", gen: 2 });
  await posts[0].answer({ elements: [arrow, { ...arrow, id: "back", sourceId: "b", targetId: "a" }] });
  fireEvent.click(screen.getByRole("button", { name: /Restore .*Second to .*First/ }));
  expect(posts[1].body).toMatchObject({ ops: [{ op: "restore", id: "back" }] });
});
