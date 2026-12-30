import { createContext } from "react";
import type { NodeChangeset } from "@xyflow/react";
import { api, ApiError, errorCode, errorText, type Envelope } from "../lib/api";
import type { BoardElement, BoardState } from "../lib/socket";
import type { BoardNode } from "./BoardRoomFlow";

// What this person has changed and the board has not said back yet. It is laid
// over the server's elements, and each change goes when the board has it.

type Fields = Partial<Pick<BoardElement, "type" | "x" | "y" | "w" | "h" | "z" | "text" | "props">>;
type Op = { op: "create" | "move" | "resize" | "text" | "delete"; id: string; rev?: number } & Fields;
type Revs = Pick<BoardElement, "id" | "geoRev" | "textRev" | "styleRev" | "gen">;
type Batch = {
  id: string;
  ops: Op[];
  /** The elements as the server had them when this was made. */
  before: BoardElement[];
  /** The element a text change belongs to, which may be deleted before it is answered. */
  el?: BoardElement;
  /** From the receipt: the room version that holds this, and the revisions it made. */
  version?: number;
  revs?: Map<string, Revs>;
};
type Receipt = { version: number; elements: Revs[] };
/** The element being read or edited. `rev` guards `saved`, the text last sent. */
export type Edit = { id: string; el: BoardElement; text: string; saved: string; rev: number; readOnly: boolean };
/** A draft the board did not take. `why` is unset when the element changed or went. */
export type Clash = { id: string; el: BoardElement; text: string; rev: number; why?: string; focus: boolean };
type View = {
  version: number;
  server: BoardElement[];
  /** The server's elements with everything pending laid over them. */
  elements: BoardElement[];
  batches: Batch[];
  /** Where a gesture under way has put things. */
  held: Map<string, Fields>;
  selected: Set<string>;
  edit: Edit | null;
  clashes: Clash[];
  /** Why sending stopped with a change unanswered. */
  halted: string;
};

export const IDLE_MS = 3000;
/** Arrow keys arrive faster than the board takes changes: a run of them is one move. */
export const NUDGE_MS = 400;
const MAX_OPS = 100;
export const MAX_TEXT = 500;
export const MIN_SIZE = 40;
export const MAX_SIZE = 4000;
const WHY: Record<string, string> = {
  full: "There is no room for another element. Delete one of yours first.",
  gone: "That is no longer on the board.",
  forbidden: "Only its author or the facilitator can change that.",
  frozen: "The board is frozen.",
};

const Z = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** A stacking key above `z`, no longer than it has to be. */
export function above(z: string): string {
  let i = z.length - 1;
  while (i >= 0 && z[i] === "z") i--;
  return i < 0 ? (z + "V").slice(0, 64) : z.slice(0, i) + Z[Z.indexOf(z[i]) + 1];
}

const find = (elements: BoardElement[], id: string) => elements.find((e) => e.id === id);
const fieldsOf = ({ op: _op, id: _id, rev: _rev, ...fields }: Op): Fields => fields;

function lay({ server, batches, held }: Pick<View, "server" | "batches" | "held">, me: string): BoardElement[] {
  if (!batches.length && !held.size) return server;
  const rows = new Map(server.map((e) => [e.id, e]));
  for (const { ops, revs } of batches) {
    for (const op of ops) {
      const row = rows.get(op.id);
      if (op.op === "delete") rows.delete(op.id);
      else if (row || op.op === "create") {
        const made = { id: op.id, authorId: me, text: "", geoRev: 1, textRev: 1, styleRev: 1, gen: 1 };
        rows.set(op.id, { ...made, ...row, ...fieldsOf(op), ...revs?.get(op.id) } as BoardElement);
      }
    }
  }
  for (const [id, at] of held) {
    const row = rows.get(id);
    if (row) rows.set(id, { ...row, ...at });
  }
  return [...rows.values()];
}

/** Whether these elements already show everything a batch did. */
function shows(rows: BoardElement[], { ops, before }: Batch): boolean {
  return ops.every((op) => {
    const row = find(rows, op.id);
    const was = find(before, op.id);
    // Not one that was still on its way when this was made.
    if (op.op === "delete") return !row && !!was;
    if (op.op === "create" || !row) return !!row;
    const hasMoved = !was || row.geoRev + row.textRev > was.geoRev + was.textRev;
    return hasMoved && Object.entries(fieldsOf(op)).every(([key, value]) => row[key as keyof BoardElement] === value);
  });
}

export function createEdits(env: Envelope, me: string, say: (message: string) => void) {
  const { elements } = env.state as unknown as BoardState;
  let view: View = {
    version: env.version, server: elements, elements, batches: [], held: new Map(), selected: new Set(), edit: null, clashes: [], halted: "",
  };
  const subs = new Set<() => void>();
  let isSending = false;
  /** An arrow key is being handled: the move it makes ends no drag. */
  let isKey = false;
  let idle = 0;
  let nudge = 0;
  let retryTimer = 0;

  function set(next: Partial<View>) {
    view = { ...view, ...next };
    view.elements = lay(view, me);
    followEdit();
    subs.forEach((on) => on());
  }

  /** Keeps an open editor on the element as it is now, or its draft if that has gone. */
  function followEdit() {
    const { edit, elements: rows } = view;
    if (!edit) return;
    const el = find(rows, edit.id);
    if (!el) {
      clearTimeout(idle);
      view.edit = null;
      if (!edit.readOnly && edit.text.trim()) view.clashes = [...view.clashes, { ...edit, focus: true }];
    } else if (edit.text === edit.saved && el.textRev !== edit.rev) {
      view.edit = { ...edit, el, text: el.text, saved: el.text, rev: el.textRev };
    }
  }

  /** My own save moved a text on: whatever was written on top of it is not stale. */
  function advance(batch: Batch, revOf: (id: string) => number | undefined) {
    for (const { op, id, rev: from } of batch.ops) {
      const rev = op === "text" ? revOf(id) : undefined;
      if (rev === undefined) continue;
      if (view.edit?.id === id && view.edit.rev === from) view.edit = { ...view.edit, rev };
      view.batches = view.batches.map((b) => b.id === batch.id || !b.ops.some((o) => o.op === "text" && o.id === id && o.rev === from)
        ? b : { ...b, ops: b.ops.map((o) => ({ ...o, rev })) });
    }
  }

  function push(ops: Op[], el?: BoardElement) {
    const batches: Batch[] = [];
    for (let i = 0; i < ops.length; i += MAX_OPS) {
      batches.push({ id: crypto.randomUUID(), ops: ops.slice(i, i + MAX_OPS), before: view.server, el });
    }
    set({ batches: [...view.batches, ...batches] });
    void send();
  }

  /** Sends what a gesture held, as one change. */
  function flush() {
    clearTimeout(nudge);
    const ops = [...view.held].flatMap(([id, at]): Op[] => {
      const el = find(view.elements, id);
      if (!el) return [];
      const { x, y, w, h } = el;
      return [at.w === undefined ? { op: "move", id, x, y } : { op: "resize", id, x, y, w, h }];
    });
    view.held = new Map();
    if (ops.length) push(ops);
  }

  function enqueue(ops: Op[], el?: BoardElement) {
    flush();
    push(ops, el);
  }

  // One at a time, in the order they were made: the last move is the one that counts.
  async function send() {
    const batch = view.batches.find((b) => b.version === undefined);
    if (isSending || view.halted || !batch) return;
    isSending = true;
    try {
      const receipt = await api<Receipt>("POST", `/api/sessions/${encodeURIComponent(env.id)}/actions/apply`, { batch_id: batch.id, ops: batch.ops });
      const revs = new Map(receipt.elements.map((r) => [r.id, r]));
      advance(batch, (id) => revs.get(id)?.textRev);
      set({ batches: view.batches.flatMap((b) => b.id !== batch.id ? [b] : receipt.version <= view.version ? [] : [{ ...b, version: receipt.version, revs }]) });
    } catch (err) {
      // A change the board already shows was taken, whatever became of the answer.
      if (view.batches.some((b) => b.id === batch.id)) refuse(batch, err);
    } finally {
      isSending = false;
    }
    void send();
  }

  function refuse(batch: Batch, err: unknown) {
    if (!(err instanceof ApiError) || err.status === 429 || err.status >= 500) {
      const isBusy = err instanceof ApiError && err.status === 429;
      set({ halted: isBusy ? "Too many changes at once. Trying again shortly." : errorText(err) });
      // Only a rate limit clears by itself. After an outage the board may have moved on.
      if (isBusy) retryTimer = window.setTimeout(retry, (err.retryAfter ?? 1) * 1000);
      return;
    }
    const code = errorCode(err) ?? "";
    const why = WHY[code] ?? errorText(err);
    const [op] = batch.ops;
    const rest = view.batches.filter((b) => b.id !== batch.id);
    if (op.text === undefined) {
      set({ batches: rest });
      if (op.op !== "delete" || code !== "gone") say(why);
      return;
    }
    // Later saves of the same text were written on this one. The newest is the draft.
    const isSame = (b: Batch) => b.ops[0].op === "text" && b.ops[0].id === op.id;
    const editing = view.edit?.id === op.id && !view.edit.readOnly ? view.edit : null;
    const text = editing?.text ?? rest.findLast(isSame)?.ops[0].text ?? op.text;
    const el = find(view.elements, op.id) ?? batch.el!;
    if (editing) clearTimeout(idle);
    set({
      batches: rest.filter((b) => !isSame(b)),
      edit: editing ? null : view.edit,
      clashes: [...view.clashes, { id: op.id, el, text, rev: op.rev ?? 0, focus: !!editing, why: code === "stale" || code === "gone" ? undefined : why }],
    });
  }

  function retry() {
    clearTimeout(retryTimer);
    set({ halted: "" });
    void send();
  }

  function commit() {
    clearTimeout(idle);
    const { edit } = view;
    if (!edit || edit.readOnly || edit.text === edit.saved) return;
    view.edit = { ...edit, saved: edit.text };
    enqueue([{ op: "text", id: edit.id, text: edit.text, rev: edit.rev }], edit.el);
  }

  function open(id: string, readOnly: boolean) {
    const el = find(view.elements, id);
    if (el) set({ edit: { id, el, text: el.text, saved: el.text, rev: el.textRev, readOnly } });
  }

  function create(fields: Fields) {
    const id = crypto.randomUUID();
    const top = view.elements.reduce((z, e) => (e.z > z ? e.z : z), "a0");
    view.selected = new Set([id]);
    enqueue([{ op: "create", id, z: above(top), ...fields }]);
    if (fields.type !== "sticker" && !fields.text) open(id, false);
    return id;
  }

  function remove(ids: string[]) {
    if (ids.length) enqueue(ids.map((id) => ({ op: "delete", id })));
  }

  return {
    get: () => view,
    subscribe: (on: () => void) => {
      subs.add(on);
      return () => void subs.delete(on);
    },
    /** Takes what the room says, and lets go of every change it shows. */
    sync(next: Envelope) {
      const server = (next.state as unknown as BoardState).elements;
      if (server === view.server && next.version === view.version) return;
      const isDone = (b: Batch) => (b.version !== undefined && b.version <= next.version) || shows(server, b);
      const done = view.batches.filter(isDone);
      for (const batch of done) advance(batch, (id) => find(server, id)?.textRev);
      set({ version: next.version, server, batches: view.batches.filter((b) => !isDone(b)) });
    },
    changed(changes: NodeChangeset<BoardNode>) {
      const held = new Map(view.held);
      const selected = new Set(view.selected);
      let isSettled = false;
      for (const c of changes) {
        if (c.type === "select") selected[c.selected ? "add" : "delete"](c.id);
        else if (c.type === "position" && c.position && (isKey || c.dragging !== false)) held.set(c.id, { ...held.get(c.id), ...c.position });
        // A drag that ends well is dropped next. One that turned into a pinch is not.
        else if (c.type === "position") held.delete(c.id);
        else if (c.type === "dimensions" && c.resizing && c.dimensions) held.set(c.id, { ...held.get(c.id), w: c.dimensions.width, h: c.dimensions.height });
        else if (c.type === "dimensions" && c.resizing === false) isSettled = true;
      }
      set({ held, selected });
      if (isSettled) flush();
      else if (isKey) wait();
    },
    /** A drag was let go here. */
    dropped(nodes: BoardNode[]) {
      const held = new Map(view.held);
      for (const { id, position } of nodes) held.set(id, position);
      set({ held });
      flush();
    },
    keys(isDown: boolean) { isKey = isDown; },
    resizeBy(id: string, dw: number, dh: number) {
      const el = find(view.elements, id);
      if (!el) return;
      const { x, y } = el;
      const size = (n: number) => Math.min(MAX_SIZE, Math.max(MIN_SIZE, n));
      set({ held: new Map(view.held).set(id, { x, y, w: size(el.w + dw), h: size(el.h + dh) }) });
      wait();
    },
    open,
    type(text: string) {
      if (!view.edit) return;
      set({ edit: { ...view.edit, text } });
      clearTimeout(idle);
      idle = window.setTimeout(commit, IDLE_MS);
    },
    close() {
      const { edit } = view;
      if (!edit) return;
      // Text with no words in it would be left behind unseen.
      const isBlank = !edit.readOnly && edit.el.type === "text" && !edit.text.trim();
      if (!isBlank) commit();
      set({ edit: null });
      if (isBlank) remove([edit.id]);
    },
    create,
    remove,
    retry,
    discard() {
      clearTimeout(retryTimer);
      set({ halted: "", batches: view.batches.filter((b) => b.version !== undefined) });
    },
    /** Keeps the draft, over the version on screen or as a new element, or lets it go. */
    settle(clash: Clash, text: string | null) {
      set({ clashes: view.clashes.filter((c) => c !== clash) });
      if (text === null) return;
      const el = find(view.elements, clash.id);
      const { type, props, x, y, w, h } = clash.el;
      if (el) enqueue([{ op: "text", id: el.id, text, rev: el.textRev }], el);
      else create({ type, props, x, y, w, h, text });
    },
    stop() {
      clearTimeout(retryTimer);
      clearTimeout(nudge);
      flush();
      commit();
    },
  };

  function wait() {
    clearTimeout(nudge);
    nudge = window.setTimeout(flush, NUDGE_MS);
  }
}

export type Edits = ReturnType<typeof createEdits>;
/** The one open element. Only its editor reads this, so typing draws no other element again. */
export const EditContext = createContext<{ edit: Edit; edits: Edits } | null>(null);
