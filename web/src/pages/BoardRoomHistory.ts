import type { BoardElement } from "../lib/socket";
import type { Op } from "./BoardRoomEdits";

export type Revs = Pick<BoardElement, "id" | "geoRev" | "textRev" | "styleRev" | "gen">;
export type Receipt = { version: number; elements: Revs[]; skipped?: string[] };
export type Guard = { version: number; elements: Revs[]; regroup?: { sectionId: string; ids: string[] }[] };
export type HistoryAction = "undo" | "redo" | "restore";
type Change = { ops: Op[]; guard?: Guard; before?: BoardElement[]; history?: HistoryAction };
type Step = { ops: Op[]; guard: Guard; previous: Revs[]; endpoints: string[] };

export const CHANGED = "Changed since your edit. The board was left as it is.";
const LIMIT = 100;
const revisions = ({ id, gen, geoRev, textRev, styleRev }: Revs): Revs => ({ id, gen, geoRev, textRev, styleRev });
const same = (a: Revs, b: Revs) => a.gen === b.gen && a.geoRev === b.geoRev && a.textRev === b.textRev && a.styleRev === b.styleRev;

function reverse(op: Op, before: BoardElement | undefined, after: Revs): Op | null {
  const { id } = op;
  if (op.op === "create" || op.op === "restore") return { op: "delete", id, rev: after.gen };
  if (op.op === "delete") return { op: "restore", id, rev: after.gen };
  if (!before) return null;
  const { x, y, w, h, text, props, parentId, sourceId, targetId, z } = before;
  const rev = after.geoRev;
  switch (op.op) {
    case "move": return { op: "move", id, x, y, rev, ...(op.parentId !== undefined && { parentId: parentId ?? "" }) };
    case "resize": return { op: "resize", id, x, y, w, h, rev };
    case "text": return { op: "text", id, text, rev: after.textRev };
    case "style": return { op: "style", id, props, rev: after.styleRev };
    case "reorder": return { op: "reorder", id, z, rev };
    case "connect": return { op: "connect", id, sourceId, targetId, rev };
  }
}

// Ordinary moves are last-writer-wins. An unexpected revision jump means the
// position shown before the gesture was not the one our move replaced.
function inverse(change: Change, receipt: Receipt): Step | null {
  const { ops, before = [] } = change;
  const rows = new Map(before.map((e) => [e.id, e]));
  const touched = new Map(receipt.elements.map((r) => [r.id, r]));
  const guard: Guard = { version: receipt.version, elements: receipt.elements.map(revisions) };
  const previous = change.guard?.elements.map(revisions) ?? before.filter((e) => touched.has(e.id)).map(revisions);
  const backwards: Op[] = [];
  const endpoints: string[] = [];
  const deleting = new Set(ops.filter((o) => o.op === "delete").map((o) => o.id));
  for (const op of ops) {
    const now = touched.get(op.id);
    const row = rows.get(op.id);
    if (!now) return null;
    const undo = reverse(op, row, now);
    if (!undo) return null;
    if (op.op === "delete" && row?.type === "section") {
      const ids = before.filter((e) => e.parentId === row.id && !deleting.has(e.id)).map((e) => e.id);
      if (ids.length) (guard.regroup ??= []).push({ sectionId: row.id, ids });
    }
    // Restoring an endpoint also restores its arrows, including others' arrows.
    if (op.op === "delete" && row?.type === "arrow" && row.sourceId && row.targetId) {
      if (deleting.has(row.sourceId) || deleting.has(row.targetId)) continue;
      endpoints.push(row.sourceId, row.targetId);
    }
    backwards.push(undo);
  }
  if (!change.guard && ops[0].op !== "restore" && ops[0].op !== "create") {
    for (const r of receipt.elements) {
      const old = rows.get(r.id);
      const op = ops.find((o) => o.id === r.id);
      if (!old || old.gen !== r.gen) return null;
      if (!op && !ops.some((o) => o.op === "move" && o.id === old.parentId)) return null;
      const field = op?.op === "text" ? "textRev" : op?.op === "style" ? "styleRev" : "geoRev";
      if (old[field] + 1 !== r[field]) return null;
      // Unwritten fields may have changed remotely since the last snapshot.
      const prior = previous.find((e) => e.id === r.id);
      if (prior) Object.assign(prior, revisions(r), { [field]: old[field] });
    }
  }
  // Restore a section before its explicitly deleted children.
  if (deleting.size) backwards.sort((a, b) => Number(rows.get(b.id)?.type === "section") - Number(rows.get(a.id)?.type === "section"));
  if (ops[0].op === "restore") backwards.reverse();
  return { ops: backwards, guard, previous, endpoints };
}

// After undoing B above A, only advance A's guard if B started exactly where
// A finished. Otherwise undoing A could overwrite an intervening remote edit.
function advance(stack: (Step | null)[], prior: Revs[], receipt: Receipt) {
  const left = new Map(prior.map((r) => [r.id, r]));
  for (let i = stack.length - 1; i >= 0 && left.size; i--) {
    const step = stack[i];
    if (!step) break;
    for (const expected of step.guard.elements) {
      const was = left.get(expected.id);
      if (!was) continue;
      left.delete(expected.id);
      const now = receipt.elements.find((r) => r.id === expected.id);
      if (!now || !same(expected, was)) continue;
      Object.assign(expected, revisions(now));
      step.guard.version = receipt.version;
      for (const op of step.ops) {
        if (op.id !== expected.id) continue;
        op.rev = op.op === "delete" || op.op === "restore" ? now.gen
          : op.op === "text" ? now.textRev : op.op === "style" ? now.styleRev : now.geoRev;
      }
    }
  }
}

export function boardHistory() {
  const undo: (Step | null)[] = [];
  const redo: (Step | null)[] = [];
  return {
    undo,
    redo,
    confirm(change: Change, receipt: Receipt) {
      const step = inverse(change, receipt);
      const action = change.history;
      if (action === "undo" || action === "redo") {
        const stack = action === "undo" ? undo : redo;
        const applied = stack.pop();
        if (applied) advance(stack, applied.previous, receipt);
      } else redo.length = 0;
      const target = action === "undo" ? redo : undo;
      target.push(step);
      if (target.length > LIMIT) target.shift();
    },
  };
}
