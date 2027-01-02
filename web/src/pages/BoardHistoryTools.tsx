import { useEffect, useState, useSyncExternalStore } from "react";
import { buttonQuiet, Modal } from "../components/Modal";
import { api, errorText } from "../lib/api";
import type { BoardElement } from "../lib/socket";
import type { Edits } from "./BoardRoomEdits";
import { describe, displayElements } from "./BoardRoomFlow";

export function BoardHistoryTools({ edits, active }: { edits: Edits; active: boolean }) {
  const { canUndo, canRedo, historyBusy } = useSyncExternalStore(edits.subscribe, edits.get);
  useEffect(() => {
    if (!active) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      if (event.target instanceof Element && event.target.closest("textarea, input, select, [contenteditable], dialog")) return;
      const k = event.key.toLowerCase();
      if (k !== "z" && k !== "y") return;
      event.preventDefault();
      if (event.repeat) return;
      if (k === "y" || event.shiftKey) edits.redo();
      else edits.undo();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [edits, active]);
  return (
    <div role="group" aria-label="Board history" className="inline-flex items-center gap-1">
      <button type="button" className={buttonQuiet} disabled={!active || !canUndo} aria-keyshortcuts="Control+z Meta+z" onClick={edits.undo}>Undo</button>
      <button type="button" className={buttonQuiet} disabled={!active || !canRedo} aria-keyshortcuts="Control+Shift+z Meta+Shift+z Control+y" onClick={edits.redo}>Redo</button>
      <span className="sr-only" role="status">{historyBusy && "Updating board…"}</span>
    </div>
  );
}

type DeletedProps = { edits: Edits; roomId: string; onClose: () => void };

export function DeletedItems({ edits, roomId, onClose }: DeletedProps) {
  const { version, elements, batches, clashes, edit } = useSyncExternalStore(edits.subscribe, edits.get);
  const [loaded, setLoaded] = useState<{ version: number; items: BoardElement[] }>();
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailure("");
    api<{ elements: BoardElement[] }>("POST", `/api/sessions/${encodeURIComponent(roomId)}/actions/list-deleted`, {}, undefined, controller.signal)
      .then(({ elements: items }) => {
        if (!controller.signal.aborted) setLoaded({ version, items: displayElements(items) });
      }, (err) => {
        if (!controller.signal.aborted) setFailure(errorText(err));
      });
    return () => controller.abort();
  }, [roomId, version, attempt]);
  const ready = loaded?.version === version;
  const live = new Set(elements.map((e) => e.id));
  const labels = new Map([...loaded?.items ?? [], ...displayElements(elements)].map((el) => [el.id, describe(el)]));
  const pending = batches.length > 0 || clashes.length > 0 || !!edit;
  return (
    <Modal title="Deleted items" onClose={onClose} width="32rem" focusClose>
      <p>Items can be restored for up to 15 minutes. Restoring a section leaves its former contents in place.</p>
      {pending && <p role="status">Finish pending changes before restoring.</p>}
      {failure ? (
        <div role="alert">
          <p>{failure}</p>
          <button className={buttonQuiet} type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      ) : !ready ? <p role="status">Loading deleted items…</p>
        : !loaded.items.length ? <p role="status">No items to restore.</p> : (
          <ul className="mt-3 max-h-[50dvh] overflow-y-auto">
            {loaded.items.map((item) => {
              const label = item.type === "arrow"
                ? `Arrow from ${labels.get(item.sourceId!) ?? "missing item"} to ${labels.get(item.targetId!) ?? "missing item"}${item.text ? ": " + item.text : ""}`
                : describe(item);
              const missing = item.type === "arrow" && (!live.has(item.sourceId!) || !live.has(item.targetId!));
              return (
                <li key={item.id} className="flex items-center justify-between gap-3 border-b border-(color:--tt-line) py-2">
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <p dir="auto">{label}</p>
                    {missing && <p>Restore both ends of this arrow first.</p>}
                  </div>
                  <button type="button" className={buttonQuiet} disabled={missing || pending}
                    aria-label={`Restore ${label}`} onClick={() => { if (edits.restore(item, loaded.version)) onClose(); }}>
                    Restore
                  </button>
                </li>
              );
            })}
          </ul>
        )}
    </Modal>
  );
}
