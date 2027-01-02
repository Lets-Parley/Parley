import { useEffect } from "react";
import type { EdgeChangeset, NodeChangeset } from "@xyflow/react";
import { api, ApiError, errorCode, errorText, NetworkError, type Envelope } from "../lib/api";
import { hash32 } from "../lib/face";
import type { BoardElement, BoardState } from "../lib/socket";
import { boardHistory, CHANGED, type Guard, type HistoryAction, type Receipt, type Revs } from "./BoardRoomHistory";
import type { BoardEdge, BoardNode } from "./BoardRoomFlow";

// What this person has changed and the board has not said back yet. It is laid
// over the server's elements, and each change goes when the board has it.

type Fields = Partial<Pick<BoardElement, "type" | "x" | "y" | "w" | "h" | "z" | "text" | "props" | "parentId" | "sourceId" | "targetId">>;
export type Op = { op: "create" | "move" | "resize" | "text" | "delete" | "connect" | "style" | "reorder" | "restore"; id: string; rev?: number; textRev?: number } & Fields;
type Batch = {
  id: string;
  ops: Op[];
  /** The elements as the server had them when this was first sent, and when that was. */
  before?: BoardElement[];
  sentAt?: number;
  originalVersion?: number;
  draftSeq?: number;
  visible?: boolean;
  guard?: Guard;
  history?: HistoryAction;
  /** The element a text change belongs to, which may be deleted before it is answered. */
  el?: BoardElement;
  /** From the receipt: the room version that holds this, and the revisions it made. */
  version?: number;
  revs?: Map<string, Revs>;
};
/** The element being read or edited. `rev` guards `saved`, the text last sent. `fresh` marks the initial editor for a new element. */
export type Edit = { id: string; el: BoardElement; text: string; saved: string; rev: number; readOnly: boolean; fresh: boolean };
/** A draft the board did not take. `why` is unset when the element changed or went. `seq` tells one from the next. */
export type Clash = { seq: number; isFull?: boolean; id: string; el: BoardElement; text: string; rev: number; why?: string; focus: boolean };
type View = {
  canUndo: boolean;
  canRedo: boolean;
  historyBusy: boolean;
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
  /** Why sending stopped with a change unanswered: too many at once, no answer, or none in time to ask again. */
  halted: { kind: "busy" | "lost" | "old"; why: string } | null;
};

export const IDLE_MS = 3000;
/** Arrow keys arrive faster than the board takes changes: a run of them is one move. */
export const NUDGE_MS = 400;
const MAX_OPS = 100;
/** How far out the server lets an element be, either way. */
export const MAX_COORD = 100_000;
const NO_ANSWER_MS = 15_000;
// The server knows a change it took for an hour. After that, sending it again would do it again.
const RESEND_MS = 55 * 60_000;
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

// The note colors the server takes: `colors` in internal/board/ops.go.
export const COLORS = ["yellow", "orange", "red", "pink", "purple", "blue", "green", "gray"];
/** The color of someone's notes: always the same one, and shared once there are more people than colors. */
export const colorOf = (userId: string) => COLORS[hash32(userId) % COLORS.length];

const find = (elements: BoardElement[], id: string) => elements.find((e) => e.id === id);
const fieldsOf = ({ op: _op, id: _id, rev: _rev, textRev: _textRev, ...fields }: Op): Fields => fields;
const made = (op: Op, me: string) =>
  ({ id: op.id, authorId: me, text: "", geoRev: 1, textRev: 1, styleRev: 1, gen: 1, ...fieldsOf(op) }) as BoardElement;
const isUnanswered = (b: Batch) => b.version === undefined;
const isTextOf = (id: string) => ({ ops: [op] }: Batch) => op.op === "text" && op.id === id;

// A revision jump can include a remote position that the receipt omits.
function geometryRevision(el: BoardElement, rev?: Revs) {
  return rev && rev.gen === el.gen && rev.geoRev === el.geoRev + 1 ? rev.geoRev : el.geoRev;
}

/** Parley stores child positions in board coordinates. A section carries only
 * children without their own explicit position in this gesture. */
function carry(rows: Map<string, BoardElement>, section: BoardElement, at: Fields, placed: Set<string>, revs?: Map<string, Revs>) {
  const dx = (at.x ?? section.x) - section.x;
  const dy = (at.y ?? section.y) - section.y;
  if (!dx && !dy) return;
  for (const el of rows.values()) {
    if (el.parentId === section.id && !placed.has(el.id)) {
      rows.set(el.id, { ...el, x: el.x + dx, y: el.y + dy, geoRev: geometryRevision(el, revs?.get(el.id)) });
    }
  }
}

export function sectionAt(elements: BoardElement[], x: number, y: number): string {
  return elements.findLast((e) => e.type === "section" && x >= e.x && x < e.x + e.w && y >= e.y && y < e.y + e.h)?.id ?? "";
}

function lay({ server, batches, held }: Pick<View, "server" | "batches" | "held">, me: string): BoardElement[] {
  if (!batches.length && !held.size) return server;
  const rows = new Map(server.map((e) => [e.id, e]));
  for (const { ops, revs, visible } of batches) {
    if (visible) continue;
    for (const op of ops) {
      const row = rows.get(op.id);
      if (op.op === "delete") {
        rows.delete(op.id);
        for (const other of rows.values()) {
          if (other.sourceId === op.id || other.targetId === op.id) rows.delete(other.id);
          if (other.parentId === op.id) rows.set(other.id, { ...other, parentId: undefined, geoRev: geometryRevision(other, revs?.get(other.id)) });
        }
      } else if (row || op.op === "create") {
        if (row?.type === "section" && op.op === "move") {
          carry(rows, row, op, new Set(ops.filter((o) => o.op === "move" || o.op === "resize").map((o) => o.id)), revs);
        }
        // Other fields in a receipt can describe values we have never seen.
        const rev = revs?.get(op.id);
        const written = op.op === "text" ? { textRev: rev?.textRev ?? op.rev! }
          : op.op === "style" ? { styleRev: rev?.styleRev ?? op.rev! }
          : !row || op.op === "create" ? rev : { geoRev: geometryRevision(row, rev) };
        rows.set(op.id, { ...made(op, me), ...row, ...fieldsOf(op), ...written });
      }
    }
  }
  for (const [id, at] of held) {
    const row = rows.get(id);
    if (row?.type === "section" && at.w === undefined) carry(rows, row, at, new Set(held.keys()));
    if (row) rows.set(id, { ...row, ...at });
  }
  const projected = [...rows.values()];
  if (batches.some((b) => b.ops.some((o) => o.op === "reorder"))) {
    projected.sort((a, b) => a.z !== b.z ? (a.z < b.z ? -1 : 1) : a.id < b.id ? -1 : 1);
  }
  return projected;
}

/** Whether these elements already show everything a batch did. One never sent did nothing, whatever they look like. */
function shows(rows: BoardElement[], { ops, before }: Batch): boolean {
  return !!before && ops.every((op) => {
    const row = find(rows, op.id);
    const was = find(before, op.id);
    // Not one that was still on its way when this was made.
    if (op.op === "delete") return !row && !!was;
    if (op.op === "create" || !row) return !!row;
    const rev = op.op === "text" ? "textRev" : op.op === "style" ? "styleRev" : "geoRev";
    const hasMoved = !was || row[rev] > was[rev];
    return hasMoved && Object.entries(fieldsOf(op)).every(([key, value]) => {
      if (key === "props") return Object.entries(op.props!).every(([k, v]) => row.props[k] === v);
      if (key === "parentId") return (row.parentId ?? "") === value;
      return row[key as keyof BoardElement] === value;
    });
  });
}

// Crossing a missing version could bless a reused ID. Only a new element
// guarded on its own has no earlier state to protect.
function advanceDelete(guard: NonNullable<Batch["guard"]>, ops: Op[], version: number, revs: Map<string, Revs>) {
  const created = guard.elements.length === 1 && ops.some((o) => o.op === "create" && o.id === guard.elements[0].id);
  if (version <= guard.version || (version !== guard.version + 1 && !created)) return;
  guard.version = version;
  for (const op of ops) {
    const row = guard.elements.find((e) => e.id === op.id);
    const rev = revs.get(op.id);
    if (!row || !rev || row.gen !== rev.gen) continue;
    if (op.op === "text" && row.textRev === op.rev && rev.textRev === row.textRev + 1) row.textRev = rev.textRev;
    if (op.op === "style" && row.styleRev === op.rev && rev.styleRev === row.styleRev + 1) row.styleRev = rev.styleRev;
    if ((op.op === "move" || op.op === "resize" || op.op === "connect" || op.op === "reorder") && rev.geoRev === row.geoRev + 1) row.geoRev = rev.geoRev;
  }
}

export function createEdits(env: Envelope, me: string, say: (message: string) => void) {
  const { elements } = env.state as unknown as BoardState;
  const history = boardHistory();
  let view: View = {
    canUndo: false, canRedo: false, historyBusy: false,
    version: env.version, server: elements, elements, batches: [], held: new Map(), selected: new Set(), edit: null, clashes: [], halted: null,
  };
  const subs = new Set<() => void>();
  let active = true;
  let facilitator = env.facilitatorId === me;
  let isSending = false;
  /** An arrow key is being handled: the move it makes ends no drag. */
  let isKey = false;
  let idle = 0;
  let nudge = 0;
  let retryTimer = 0;
  /** Refusals for being busy, in a row. */
  let tries = 0;
  let isStopped = false;
  let drafts = 0;

  function set(next: Partial<View>) {
    view = { ...view, ...next };
    view.elements = lay(view, me);
    followEdit();
    view.historyBusy = view.batches.some((b) => b.history);
    const ready = active && !view.edit && !view.held.size && !view.batches.length && !view.clashes.length;
    view.canUndo = ready && history.undo.length > 0;
    view.canRedo = ready && history.redo.length > 0;
    subs.forEach((on) => on());
  }

  /** Keeps an open editor on the element as it is now, or its draft if that has gone. */
  function followEdit() {
    const { edit, elements: rows } = view;
    if (!edit) return;
    const el = find(rows, edit.id);
    const isSaving = view.batches.some((b) => b.version === undefined && isTextOf(edit.id)(b));
    if (!el) {
      clearTimeout(idle);
      view.edit = null;
      // A save still on its way has nothing left to land on.
      const next = view.batches.find(isUnanswered);
      view.batches = view.batches.filter((b) => !isTextOf(edit.id)(b));
      // It was what the rest waited for. A busy board still wants its wait, and what is too old stays unsent.
      const isFree = view.halted?.kind === "lost" || (view.halted?.kind === "old" && !view.batches.some(isUnanswered));
      if (isFree && next && !view.batches.includes(next)) {
        clearTimeout(retryTimer);
        view.halted = null;
        void send();
      }
      if (!edit.readOnly && edit.text.trim() && (isSaving || edit.text !== edit.saved)) keep({ ...edit, focus: true });
    // While mine is on its way, a newer revision is someone else's text underneath it.
    } else if (!isSaving && edit.text === edit.saved && el.textRev !== edit.rev) {
      view.edit = { ...edit, el, text: el.text ?? "", saved: el.text ?? "", rev: el.textRev };
    }
  }

  /** One draft for each element, the last one written. */
  function keep(draft: Omit<Clash, "seq">) {
    view.clashes = [...view.clashes.filter((c) => c.id !== draft.id), { ...draft, seq: ++drafts }];
  }

  // Only a write to the same field can advance a queued revision.
  function advance(batch: Batch, revs: Map<string, Revs>) {
    for (const { op, id, rev: from } of batch.ops) {
      const row = revs.get(id);
      if (!row || from === undefined || (op !== "text" && op !== "style" && op !== "connect")) continue;
      const rev = op === "text" ? row.textRev : op === "style" ? row.styleRev : row.geoRev;
      if (op === "text" && view.edit?.id === id && view.edit.rev === from) view.edit = { ...view.edit, rev };
      view.batches = view.batches.map((b) => b.id === batch.id || b.version !== undefined ? b : { ...b, ops: b.ops.map((o) =>
        o.id !== id ? o : o.op === op && o.rev === from ? { ...o, rev } : op === "text" && o.textRev === from ? { ...o, textRev: rev } : o) });
    }
  }

  function push(all: Op[], el?: BoardElement) {
    const near = (n: number) => Math.min(MAX_COORD, Math.max(-MAX_COORD, n));
    const ops = all.map((op) => op.x === undefined || op.y === undefined ? op : { ...op, x: near(op.x), y: near(op.y) });
    if (!active || view.historyBusy || !ops.length) return;
    if (ops.length > MAX_OPS) {
      set({});
      say("Select at most 100 elements for one change.");
      return;
    }
    const batch: Batch = { id: crypto.randomUUID(), ops, el };
    if (ops[0].op === "delete") {
      const affected = impact(ops.map((o) => o.id));
      batch.guard = { version: view.version, elements: affected.map(({ id, gen, geoRev, textRev, styleRev }) => ({ id, gen, geoRev, textRev, styleRev })) };
      for (const previous of view.batches) {
        if (previous.version && previous.revs) advanceDelete(batch.guard, previous.ops, previous.version, previous.revs);
      }
    }
    set({ batches: [...view.batches, batch] });
    void send();
  }

  /** Sends what a gesture held, as one change. */
  function flush() {
    clearTimeout(nudge);
    const ops = [...view.held].flatMap(([id, at]): Op[] => {
      const el = find(view.elements, id);
      if (!el) return [];
      const { x, y, w, h } = el;
      if (at.w !== undefined) return [{ op: "resize", id, x, y, w, h }];
      if (el.parentId && view.held.has(el.parentId)) return [];
      const parentId = el.type === "section" ? "" : sectionAt(view.elements, x + w / 2, y + h / 2);
      return [{ op: "move", id, x, y, ...(parentId !== (el.parentId ?? "") && { parentId }) }];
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
    const batch = view.batches.find(isUnanswered);
    if (isStopped || !active || isSending || view.halted || !batch) return;
    const denied = batch.ops.findIndex((op) => {
      if (facilitator || op.op === "create" || op.op === "move" || op.op === "reorder") return false;
      const row = find(view.server, op.id);
      return row && row.authorId !== me;
    });
    if (denied >= 0) {
      refuse(batch, new ApiError(409, "Permission changed", undefined, undefined, { code: "forbidden", op: denied }));
      void send();
      return;
    }
    const retryAtVersion = batch.originalVersion;
    batch.originalVersion ??= view.version;
    batch.draftSeq ??= drafts;
    isSending = true;
    // Earlier receipts can precede their snapshots. Their values are the base
    // of this gesture, never the later unsent overlays.
    batch.before ??= lay({ server: view.server, batches: view.batches.filter((b) => b.version !== undefined), held: new Map() }, me);
    batch.sentAt ??= Date.now();
    const cut = new AbortController();
    const late = window.setTimeout(() => cut.abort(), NO_ANSWER_MS);
    try {
      const receipt = await api<Receipt>("POST", `/api/sessions/${encodeURIComponent(env.id)}/actions/apply`, { batch_id: batch.id, ops: batch.ops, guard: batch.guard, retryAtVersion }, undefined, cut.signal);
      if (isStopped || !view.batches.some((b) => b.id === batch.id)) return;
      tries = 0;
      history.confirm(batch, receipt);
      if (receipt.skipped?.length) {
        const n = receipt.skipped.length;
        say(`Restored without ${n} ${n === 1 ? "arrow" : "arrows"}. Check the endpoints and board limits.`);
      } else if (batch.history === "restore") say("Item restored.");
      const revs = new Map(receipt.elements.map((r) => [r.id, r]));
      advance(batch, revs);
      for (const pending of view.batches) {
        if (!pending.history && pending.guard && !pending.sentAt) advanceDelete(pending.guard, batch.ops, receipt.version, revs);
      }
      set({ batches: view.batches.flatMap((b) => b.id !== batch.id ? [b] : receipt.version <= view.version ? [] : [{ ...b, version: receipt.version, revs }]) });
    } catch (err) {
      if (!isStopped && view.batches.some((b) => b.id === batch.id)) refuse(batch, err);
    } finally {
      clearTimeout(late);
      isSending = false;
      void send();
    }
  }

  function refuse(batch: Batch, err: unknown) {
    if (!(err instanceof ApiError) || err.status === 429 || err.status >= 500) {
      const isBusy = err instanceof ApiError && err.status === 429;
      const why = err instanceof NetworkError ? "No answer from the server. Check your connection." : errorText(err).replaceAll(" — ", ", ");
      set({ halted: { kind: isBusy ? "busy" : "lost", why } });
      if (isStopped) return;
      // Only a rate limit clears by itself. After an outage the board may have moved on.
      if (isBusy) retryTimer = window.setTimeout(retry, (err.retryAfter ?? Math.min(30, 2 ** tries++)) * 1000);
      else retryTimer = window.setTimeout(retry, batch.sentAt! + RESEND_MS - Date.now(), true);
      return;
    }
    const code = errorCode(err) ?? "";
    const why = WHY[code] ?? errorText(err);
    const lost = batch.ops[(err.body as { op?: number } | null | undefined)?.op ?? -1];
    const [op] = batch.ops;
    if (batch.history) {
      set({ batches: view.batches.filter((b) => b.id !== batch.id) });
      const restore = (lost ?? op).op === "restore";
      say(code === "gone" && restore ? "No longer recoverable. Deleted items last up to 15 minutes."
        : code === "gone" || code === "stale" ? CHANGED : why);
      return;
    }
    // Ahead of the change that says so.
    // A missing endpoint or parent does not mean the edited row is gone.
    const missing = lost ?? op;
    const server = code === "gone" && !missing.parentId && !missing.sourceId
      ? view.server.filter((e) => e.id !== missing.id) : view.server;
    const isCreate = op.op === "create";
    // What was done to an element that was never made goes with it.
    const rest = view.batches.filter((b) => b.id !== batch.id && !(isCreate && !isTextOf(op.id)(b) && b.ops.every((o) => o.id === op.id)));
    // Later saves of the same text were written on this one. The newest is the draft.
    const isSame = isTextOf(op.id);
    const editing = view.edit?.id === op.id && !view.edit.readOnly ? view.edit : null;
    const text = editing?.text ?? rest.findLast(isSame)?.ops[0].text ?? op.text;
    if (op.text === undefined && !(isCreate && text?.trim())) {
      set({ server, batches: rest });
      if (op.op !== "delete" || code !== "gone" || batch.ops.length > 1) say(why);
      return;
    }
    const el = find(view.elements, op.id) ?? batch.el ?? made(op, me);
    if (editing) clearTimeout(idle);
    const detached = view.clashes.some((c) => c.id === op.id && c.seq > (batch.draftSeq ?? drafts));
    if (!detached || editing) keep({ id: op.id, el, text: text!, isFull: code === "full", rev: op.rev ?? 0, focus: !!editing, why: (code === "stale" && lost) || code === "gone" ? undefined : why });
    set({ server, batches: rest.filter((b) => !isSame(b)), edit: editing ? null : view.edit });
  }

  function retry(isWaiting = false) {
    clearTimeout(retryTimer);
    const next = view.batches.find(isUnanswered);
    if (next?.sentAt && Date.now() - next.sentAt >= RESEND_MS) {
      const written = view.batches.find((b) => isUnanswered(b) && b.ops.some((o) => o.text));
      const type = written?.el?.type ?? written?.ops[0].type;
      set({ halted: { kind: "old", why: `It is too late to send these again: the board may have moved on.${type ? ` To keep your text, open the ${type} and copy it first.` : ""}` } });
      return;
    }
    if (isWaiting) return;
    set({ halted: null });
    void send();
  }

  function commit() {
    clearTimeout(idle);
    const { edit } = view;
    if (!active || !edit || edit.readOnly || edit.text === edit.saved || edit.text.length > MAX_TEXT || (edit.el.type === "text" && !edit.text.trim())) return;
    view.edit = { ...edit, saved: edit.text };
    enqueue([{ op: "text", id: edit.id, text: edit.text, rev: edit.rev }], edit.el);
  }

  function open(id: string, readOnly: boolean, fresh = false) {
    const el = find(view.elements, id);
    if (el) set({ edit: { id, el, text: el.text ?? "", saved: el.text ?? "", rev: el.textRev, readOnly, fresh } });
  }

  function create(fields: Fields) {
    const id = crypto.randomUUID();
    const top = view.elements.reduce((z, e) => (e.z > z ? e.z : z), "a0");
    view.selected = new Set([id]);
    enqueue([{ op: "create", id, z: above(top), ...fields }]);
    if (fields.type !== "sticker" && fields.type !== "arrow" && !fields.text) open(id, false, true);
    return id;
  }

  function impact(ids: string[]) {
    const gone = new Set(ids);
    return view.elements.filter((e) => gone.has(e.id) || gone.has(e.parentId ?? "") || gone.has(e.sourceId ?? "") || gone.has(e.targetId ?? ""));
  }

  function remove(ids: string[]) {
    // A section detaches its live children. Preserve their parent on the tombstone.
    const sections = new Set(view.elements.filter((el) => el.type === "section").map((el) => el.id));
    const ordered = [...ids].sort((a, b) => Number(sections.has(a)) - Number(sections.has(b)));
    if (ordered.length) enqueue(ordered.map((id) => ({ op: "delete", id })));
  }

  function travel(action: "undo" | "redo") {
    if (isStopped || !(action === "undo" ? view.canUndo : view.canRedo)) return;
    const step = history[action].at(-1);
    if (!step) return say(CHANGED);
    if (step.endpoints.some((id) => !find(view.server, id))) {
      say("Restore both ends of this arrow first.");
      return;
    }
    set({ batches: [{ id: crypto.randomUUID(), ops: step.ops, guard: step.guard, history: action, visible: true }] });
    void send();
  }

  return {
    undo: () => travel("undo"),
    redo: () => travel("redo"),
    restore(el: BoardElement, version: number) {
      if (!active || isStopped || !facilitator || view.batches.length || view.edit || view.held.size || view.clashes.length) return false;
      if (version !== view.version) {
        say(CHANGED);
        return false;
      }
      const ops: Op[] = [{ op: "restore", id: el.id, rev: el.gen }];
      set({ batches: [{ id: crypto.randomUUID(), ops, history: "restore", originalVersion: version, visible: true }] });
      void send();
      return true;
    },
    get: () => view,
    subscribe: (on: () => void) => {
      subs.add(on);
      return () => void subs.delete(on);
    },
    /** Takes what the room says, and lets go of every change it shows. */
    sync(next: Envelope, status = "live") {
      const { elements: server, frozen, disabled } = next.state as unknown as BoardState;
      facilitator = next.facilitatorId === me;
      active = status === "live" && !disabled && !next.endedAt && (!frozen || facilitator);
      const edit = view.edit;
      if (edit && !edit.readOnly && (!active || (!facilitator && edit.el.authorId !== me))) {
        clearTimeout(idle);
        if (edit.text !== edit.saved) keep({ ...edit, why: "Editing is unavailable. Copy your draft or try again later.", focus: true });
        view.edit = null;
      }
      if (!active) view.held = new Map();
      // A matching snapshot can hide a preview. Only the receipt proves whose write landed.
      const batches = view.batches.filter((b) => b.version === undefined || b.version > next.version);
      const first = batches[0];
      if (first && isUnanswered(first) && shows(server, first)) first.visible = true;
      set({ version: next.version, server, batches });
      void send();
    },
    select(id?: string) {
      set({ selected: new Set(id ? [id] : []) });
    },
    edgesChanged(changes: EdgeChangeset<BoardEdge>) {
      const selected = new Set(view.selected);
      for (const c of changes) {
        if (c.type === "select") selected[c.selected ? "add" : "delete"](c.id);
      }
      set({ selected });
    },
    move(id: string, x: number, y: number, parentId?: string) {
      enqueue([{ op: "move", id, x, y, ...(parentId !== undefined && { parentId }) }]);
    },
    connect(id: string, sourceId: string, targetId: string) {
      const edge = find(view.elements, id);
      if (edge && sourceId !== targetId) enqueue([{ op: "connect", id, sourceId, targetId, rev: edge.geoRev }]);
    },
    style(id: string, props: Record<string, string>) {
      const el = find(view.elements, id);
      if (el) enqueue([{ op: "style", id, props, rev: el.styleRev }]);
    },
    reorder(id: string, z: string) {
      enqueue([{ op: "reorder", id, z }]);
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
    type(text: string, composing = false) {
      if (!view.edit) return;
      set({ edit: { ...view.edit, text } });
      clearTimeout(idle);
      if (!composing) idle = window.setTimeout(commit, IDLE_MS);
    },
    impact,
    cancel() {
      clearTimeout(idle);
      set({ edit: null });
    },
    close() {
      const { edit } = view;
      if (!edit) return;
      clearTimeout(idle);
      if (!edit.readOnly && edit.text.length > MAX_TEXT) {
        keep({ ...edit, focus: true, why: "Shorten your draft to 500 characters before saving." });
      } else if (!edit.readOnly && edit.el.type === "text" && !edit.text.trim()) {
        if (edit.saved.trim()) say("Use Delete to remove a text box.");
        else if (edit.el.textRev === 1 && edit.fresh && edit.el.authorId === me && impact([edit.id]).length === 1) remove([edit.id]);
      } else commit();
      set({ edit: null });
    },
    create,
    remove,
    retry: () => retry(),
    discard() {
      [retryTimer, idle, nudge].forEach((timer) => clearTimeout(timer));
      set({ halted: null, edit: null, held: new Map(), batches: view.batches.filter((b) => b.version !== undefined) });
    },
    /** Keeps the draft, over the version on screen or as a new element, or lets it go. */
    settle(clash: Clash, text: string | null) {
      if (text !== null && (!active || text.length > MAX_TEXT)) return;
      set({ clashes: view.clashes.filter((c) => c !== clash) });
      if (text === null) return;
      const el = find(view.elements, clash.id);
      const { type, props, x, y, w, h } = clash.el;
      if (el) enqueue([{ op: "text", id: el.id, text, rev: el.textRev }], el);
      else if (type === "arrow") create({ type: "note", props: { color: "yellow" }, x: 0, y: 0, w: 180, h: 140, text });
      else create({ type, props, x, y, w, h, text });
    },
    /** Returns how to stop: what is held goes out, and nothing is tried again. */
    start() {
      isStopped = false;
      return () => {
        isStopped = true;
        clearTimeout(retryTimer);
        clearTimeout(nudge);

      };
    },
  };

  function wait() {
    clearTimeout(nudge);
    nudge = window.setTimeout(flush, NUDGE_MS);
  }
}

export type Edits = ReturnType<typeof createEdits>;

export function useBoardNavigationGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const leave = () => window.confirm("Leave the whiteboard? Unsaved changes may be lost.");
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a[href]");
      if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      if (link.origin !== location.origin || (link.pathname === location.pathname && link.search === location.search)) return;
      if (!leave()) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const traverse = (event: Event) => {
      if (event.cancelable && "navigationType" in event && event.navigationType === "traverse" && !leave()) event.preventDefault();
    };
    const nav = "navigation" in window && window.navigation instanceof EventTarget ? window.navigation : null;
    nav?.addEventListener("navigate", traverse);
    document.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("click", click, true);
      nav?.removeEventListener("navigate", traverse);
    };
  }, [dirty]);
}
