export type Column = { id: string; title: string };
export type Group = Column & { columnId: string };
export type Card = {
  id: string; columnId: string; groupId: string | null; text: string;
  up: number; down: number; edited?: boolean; authorId?: string; authorName?: string;
};
export type Stamp = { id: string; cardId: string; kind: string; x: number; y: number; rot: number };
export type Item = { id: string; text: string; owner: string; sourceIds: string[]; done: boolean };
export type FollowUp = Pick<Item, "id" | "text" | "owner"> & { status: "open" | "carry" | "done" };
export type Timer = { rev: number; mode: "running" | "paused"; remainingMs: number; durationMs: number };
export type RetroState = {
  columns: Column[]; cards: Card[]; groups: Group[]; stamps: Stamp[]; stage: number;
  revealed: boolean; timer: Timer | null; actionItems: Item[]; fromLastRetro?: FollowUp[];
};
export type Layout = Pick<RetroState, "cards" | "groups">;

/** Where a note or group goes. No `beforeId` means the end of the lane or group. */
export type Destination = { columnId: string; groupId?: string | null; beforeId?: string };
export type Piece = { kind: "card" | "group"; id: string };
export type Move = Piece & { to: Destination };

export const STAGES = ["Write", "Group", "Vote", "Decide"];
/** The group a stack belongs to until it has a name. The server never issues this id. */
export const UNNAMED = "unnamed";
export const MAX_SOURCES = 12;

const holds = (c: Card, id: string) => c.id === id || c.groupId === id;

/** The board after a move, by the server's own rules (`moveCard`, `moveGroup`). */
export function applyMove<T extends Layout>(board: T, { kind, id, to }: Move): T {
  const moving = board.cards.filter(c => (kind === "card" ? c.id : c.groupId) === id)
    .map(c => ({ ...c, columnId: to.columnId, groupId: kind === "card" ? to.groupId ?? null : c.groupId }));
  if (!moving.length) return board;
  const rest = board.cards.filter(c => (kind === "card" ? c.id : c.groupId) !== id);
  const at = to.beforeId === undefined ? -1 : rest.findIndex(c => holds(c, to.beforeId!));
  const cards = rest.toSpliced(at < 0 ? rest.length : at, 0, ...moving);
  const groups = kind === "group"
    ? board.groups.map(g => g.id === id ? { ...g, columnId: to.columnId } : g)
    : board.groups.filter(g => cards.some(c => c.groupId === g.id));
  return { ...board, cards, groups };
}

/** One lane as people see it, so moves elsewhere in the shared list do not count. */
const shape = (board: Layout) => {
  const lanes = new Map<string, string[]>();
  for (const c of board.cards) lanes.set(c.columnId, []);
  for (const [id, row] of lanes) for (const i of laneItems(board, id)) row.push(i.id, ...i.cards.map(c => c.id));
  return JSON.stringify([...lanes].sort(([a], [b]) => a < b ? -1 : 1));
};

/** Whether the board already shows the move, so an optimistic copy can go. */
export const landed = (board: Layout, move: Move) => shape(board) === shape(applyMove(board, move));

export type LaneItem = { id: string; cards: Card[]; up: number; down: number };

export function laneItems(board: Layout, columnId: string): LaneItem[] {
  const items = new Map<string, LaneItem>();
  for (const card of board.cards) {
    if (card.columnId !== columnId) continue;
    const id = card.groupId || card.id;
    const item = items.get(id) ?? { id, cards: [], up: 0, down: 0 };
    item.cards.push(card);
    item.up += card.up;
    item.down += card.down;
    items.set(id, item);
  }
  return [...items.values()];
}

type Score = { up: number; down: number };
export const rank = (a: Score, b: Score) => (b.up - b.down) - (a.up - a.down) || b.up - a.up;

/** The notes and groups with the most support that no action covers yet. */
export function topItems(board: RetroState, count = 3) {
  const covered = new Set(board.actionItems.flatMap(a => a.sourceIds));
  return board.columns.flatMap(c => laneItems(board, c.id))
    .filter(i => i.up > i.down && !covered.has(i.id) && !i.cards.some(c => covered.has(c.id)))
    .toSorted(rank).slice(0, count)
    .map(i => ({ id: i.id, score: i.up - i.down, text: board.groups.find(g => g.id === i.id)?.title ?? i.cards[0].text }));
}

/** The words as the server keeps them, so a note can be told by its text when it comes back. */
export const clean = (text: string) => [...text].filter(c => c === "\t" || c === "\n" || c >= " " && c !== "\x7f").join("").trim();

/** What a refusal means here. The server answers every limit with one sentence. */
export function refusal(action: string, status: number, said = ""): string | undefined {
  // A full board answers with the same status.
  if (status === 409 && /ended/.test(said)) return "The retro has ended.";
  if (status === 404) return "That was already removed or moved by someone else.";
  if (status === 403) {
    if (action === "edit-card" || action === "delete-card") return "Only the person who wrote a note can change it.";
    if (action.endsWith("-stamp")) return "Only the person who placed a sticker can change it.";
    return "Only the facilitator can do that.";
  }
  if (status === 400) return "The board could not take that. Try again.";
  if (status !== 409) return undefined;
  switch (action) {
    case "add-card": return "The board is full: 30 notes each, 120 in all.";
    case "stamp": return "No more stickers fit: 3 each and 12 in all on a note.";
    case "add-action": return "The list is full: 30 action items.";
    case "group-cards": return "The board is full: 40 groups.";
    default: return undefined;
  }
}
