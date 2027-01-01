import { useEffect, useRef, useState } from "react";
import { useReactFlow, useViewportStore } from "@xyflow/react";
import type { Person } from "../lib/api";
import { safeDisplayName } from "../lib/displayName";
import type { BoardCursor, BoardElement } from "../lib/socket";
import type { CursorFeed } from "../lib/useSession";
import { colorOf, type Edits } from "./BoardRoomEdits";
import "./BoardCursors.css";

type Cursor = BoardCursor & { at: number };
type Box = Pick<BoardElement, "x" | "y" | "w" | "h">;

function dragOf({ server, held }: ReturnType<Edits["get"]>): BoardCursor["drag"] {
  if (!held.size) return;
  const moving = server.filter((e) => held.has(e.id) && held.get(e.id)?.w === undefined);
  if (!moving.length) return;
  const first = moving[0];
  const to = held.get(first.id);
  if (to?.x === undefined || to.y === undefined) return;
  const dx = to.x - first.x;
  const dy = to.y - first.y;
  if (moving.length <= 50) return { dx, dy, ids: moving.map((e) => e.id) };
  const x = Math.min(...moving.map((e) => e.x));
  const y = Math.min(...moving.map((e) => e.y));
  const w = Math.max(...moving.map((e) => e.x + e.w)) - x;
  const h = Math.max(...moving.map((e) => e.y + e.h)) - y;
  return { dx, dy, box: { x, y, w, h } };
}

function boxes(cursor: Cursor, elements: BoardElement[]): Box[] {
  const drag = cursor.drag;
  if (!drag || !Number.isFinite(drag.dx) || !Number.isFinite(drag.dy)) return [];
  if ("box" in drag) return drag.box ? [drag.box] : [];
  if (!Array.isArray(drag.ids)) return [];
  const ids = new Set(drag.ids);
  return elements.filter((e) => ids.has(e.id) || ids.has(e.parentId ?? ""));
}

type Props = { feed: CursorFeed; edits: Edits; me: string; people: Person[] };

export function BoardCursors({ feed, edits, me, people }: Props) {
  const layer = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition } = useReactFlow();
  const [left, top, zoom] = useViewportStore((s) => s.transform);
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  const [cursors, setCursors] = useState(new Map<string, Cursor>());

  useEffect(() => {
    const canvas = layer.current!.closest<HTMLElement>(".react-flow")!;
    let timer = 0;
    let pointer: PointerEvent | undefined;
    let moved = false;
    function publish() {
      timer = 0;
      if (!pointer || document.hidden) return;
      const { x, y } = screenToFlowPosition({ x: pointer.clientX, y: pointer.clientY });
      feed.send({ x, y, drag: moved && pointer.buttons ? dragOf(edits.get()) : undefined });
      moved = false;
      // The hub expires a resting cursor after ten seconds.
      timer = window.setTimeout(publish, 5000);
    }
    function move(event: PointerEvent) {
      if (!event.isPrimary && event.pointerType === "touch") return;
      pointer = event;
      if (moved) return;
      moved = true;
      clearTimeout(timer);
      timer = window.setTimeout(publish, 50);
    }
    function leave() {
      clearTimeout(timer);
      pointer = undefined;
      moved = false;
    }
    canvas.addEventListener("pointermove", move, true);
    canvas.addEventListener("pointerup", move, true);
    canvas.addEventListener("pointerleave", leave);
    canvas.addEventListener("pointercancel", leave);
    document.addEventListener("visibilitychange", leave);
    return () => {
      leave();
      canvas.removeEventListener("pointermove", move, true);
      canvas.removeEventListener("pointerup", move, true);
      canvas.removeEventListener("pointerleave", leave);
      canvas.removeEventListener("pointercancel", leave);
      document.removeEventListener("visibilitychange", leave);
    };
  }, [edits, feed, screenToFlowPosition]);

  useEffect(() => {
    const active = new Map<string, Cursor>();
    let timer = 0;
    function refresh() {
      clearTimeout(timer);
      const now = Date.now();
      let next = Infinity;
      for (const [id, cursor] of active) {
        if (cursor.at + 10_000 <= now) {
          active.delete(id);
          continue;
        }
        if (cursor.drag && cursor.at + 1000 <= now) active.set(id, { ...cursor, drag: undefined });
        next = Math.min(next, cursor.at + (active.get(id)?.drag ? 1000 : 10_000));
      }
      setCursors(new Map(active));
      if (active.size) timer = window.setTimeout(refresh, next - now);
    }
    const unsubscribe = feed.subscribe((entries) => {
      for (const entry of entries) {
        if (!entry || entry.userId === me || typeof entry.userId !== "string") continue;
        if ("gone" in entry) active.delete(entry.userId);
        else if (Number.isFinite(entry.x) && Number.isFinite(entry.y)) active.set(entry.userId, { ...entry, at: Date.now() });
      }
      refresh();
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [feed, me]);

  return (
    <div className="board-cursors" aria-hidden ref={layer}>
      {Array.from(cursors, ([id, cursor]) => {
        const person = people.find((p) => p.userId === id);
        if (!person) return null;
        const { drag } = cursor;
        const cx = left + cursor.x * zoom;
        const cy = top + cursor.y * zoom;
        return (
          <div key={id} data-color={colorOf(id)}>
            {drag && boxes(cursor, edits.get().server).map(({ x, y, w, h }, i) => (
              <div key={i} className="board-drag-preview" style={{
                translate: `${left + (x + drag.dx) * zoom}px ${top + (y + drag.dy) * zoom}px`,
                width: w * zoom, height: h * zoom,
              }} />
            ))}
            <div className="board-cursor" style={{ translate: `${cx}px ${cy}px` }}>
              <svg width="18" height="22" viewBox="0 0 18 22"><path d="M1 1L16 14L9 14L4 20Z" /></svg>
              <span style={{ right: cx > width / 2 ? 20 : undefined, bottom: cy > height - 40 ? 24 : undefined }}>
                <bdi>{safeDisplayName(person.name)}</bdi>{person.guest && " (guest)"}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
