import { expect, it } from "vitest";
import { applyMove, landed, refusal, topItems, type RetroState } from "./RetroRoomModel";

const card = (id: string, columnId: string, groupId: string | null = null, up = 0) =>
  ({ id, columnId, groupId, text: id, up, down: 0 });
const board: RetroState = {
  columns: [{ id: "a", title: "A" }, { id: "b", title: "B" }],
  cards: [card("1", "a"), card("2", "b"), card("3", "a", "g"), card("4", "a", "g"), card("5", "a")],
  groups: [{ id: "g", title: "G", columnId: "a" }],
  stamps: [], stage: 0, revealed: false, timer: null, actionItems: [],
};
const ids = (b: Pick<RetroState, "cards">) => b.cards.map(c => c.id).join("");

it("places a note before another, before a group, or at the end", () => {
  const to = (beforeId?: string) => ids(applyMove(board, { kind: "card", id: "5", to: { columnId: "a", beforeId } }));
  expect(to("1")).toBe("51234");
  expect(to("g")).toBe("12534");
  expect(to()).toBe("12345");
  expect(to("gone")).toBe("12345");
});

it("takes a note out of its group and drops a group nobody is in", () => {
  const one = applyMove(board, { kind: "card", id: "3", to: { columnId: "b" } });
  expect(one.cards.at(-1)).toMatchObject({ id: "3", columnId: "b", groupId: null });
  expect(one.groups).toHaveLength(1);
  expect(applyMove(one, { kind: "card", id: "4", to: { columnId: "a" } }).groups).toEqual([]);
});

it("moves a whole group between lanes in order", () => {
  const next = applyMove(board, { kind: "group", id: "g", to: { columnId: "b", beforeId: "2" } });
  expect(ids(next)).toBe("13425");
  expect(next.groups[0].columnId).toBe("b");
  expect(next.cards.filter(c => c.groupId === "g").every(c => c.columnId === "b")).toBe(true);
});

it("knows a move has landed whatever happened in other lanes", () => {
  const move = { kind: "card" as const, id: "5", to: { columnId: "a", beforeId: "1" } };
  expect(landed(board, move)).toBe(false);
  const after = applyMove(board, move);
  expect(landed({ ...after, cards: [card("9", "b"), ...after.cards] }, move)).toBe(true);
  // At the end of its lane, with another lane's note after it in the full list.
  const toEnd = { kind: "card" as const, id: "1", to: { columnId: "a" } };
  const ended = applyMove(board, toEnd);
  expect(landed({ ...ended, cards: [...ended.cards, card("9", "b")] }, toEnd)).toBe(true);
});

it("lists the best supported notes that have no action", () => {
  const voted = { ...board, cards: [card("1", "a", null, 3), card("2", "b", null, 5), card("3", "a", "g", 2), card("4", "a", "g", 2), card("5", "a")] };
  expect(topItems(voted).map(i => [i.id, i.score, i.text])).toEqual([["2", 5, "2"], ["g", 4, "G"], ["1", 3, "1"]]);
  const covered = { ...voted, actionItems: [{ id: "x", text: "", owner: "", done: false, sourceIds: ["4", "2"] }] };
  expect(topItems(covered).map(i => i.id)).toEqual(["1"]);
});

it("explains a refusal in the room's words", () => {
  expect(refusal("add-card", 409)).toBe("The board is full: 30 notes each, 120 in all.");
  expect(refusal("edit-card", 403)).toBe("Only the person who wrote a note can change it.");
  expect(refusal("vote", 500)).toBeUndefined();
});
