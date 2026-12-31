import { useState } from "react";
import { buttonPrimary, buttonQuiet, Modal } from "../components/Modal";
import { TtIcon } from "../components/TtIcon";
import type { BoardElement } from "../lib/socket";
import type { Edits } from "./BoardRoomEdits";
import { describe } from "./BoardRoomFlow";

type Props = { el: BoardElement; elements: BoardElement[]; edits: Edits; mayEdit: boolean; onDraw: (id: string) => void };
const icon = "tt-btn tt-btn-ghost tt-btn-icon";

export function BoardRelationships({ el, elements, edits, mayEdit, onDraw }: Props) {
  const [dialog, setDialog] = useState<"link" | "move" | null>(null);
  const arrow = el.type === "arrow";
  const label = arrow ? "Change endpoints" : "Link to…";
  const group = el.type !== "section" && !arrow && elements.some((e) => e.type === "section");
  const link = arrow ? mayEdit : elements.some((e) => e.type !== "arrow" && e.id !== el.id);
  return (
    <>
      {link && <button type="button" className={icon} data-tip={label} aria-label={label} onClick={() => setDialog("link")}><TtIcon name="link" /></button>}
      {group && <button type="button" className={icon} data-tip="Move to section" aria-label="Move to section" onClick={() => setDialog("move")}><TtIcon name="panel" /></button>}
      {dialog && (dialog === "link" ? link : group) && (
        <Destination key={el.id} el={el} edits={edits} elements={elements} move={dialog === "move"} onDraw={onDraw} onClose={() => setDialog(null)} />
      )}
    </>
  );
}

function Destination({ el, elements, edits, move, onDraw, onClose }: Omit<Props, "mayEdit"> & { move: boolean; onClose: () => void }) {
  const arrow = el.type === "arrow";
  const [source, setSource] = useState(arrow ? el.sourceId! : el.id);
  const [target, setTarget] = useState(move ? el.parentId ?? "" : el.targetId ?? "");
  const items = elements.filter((item) => move ? item.type === "section" : item.type !== "arrow");
  const to = items.find((e) => e.id === target);
  const { geoRev } = el;
  const [startRev] = useState(geoRev);
  const changed = startRev !== geoRev;
  const allowed = move ? target !== (el.parentId ?? "") && (!target || !!to)
    : to && source !== target && items.some((e) => e.id === source) && (source !== el.sourceId || target !== el.targetId);
  const action = move ? "Move" : arrow ? "Update arrow" : "Draw arrow";

  function submit() {
    if (!allowed || changed) return;
    onClose();
    if (move) {
      // Keep board coordinates on ungroup. Stagger new members below the heading.
      const count = elements.filter((e) => e.parentId === target).length;
      const shift = (count % 8) * 16;
      const x = to ? to.x + Math.min(16 + shift, Math.max(0, to.w - el.w)) : el.x;
      const y = to ? to.y + Math.min(48 + shift, Math.max(0, to.h - el.h)) : el.y;
      edits.move(el.id, x, y, target);
    } else if (arrow) edits.connect(el.id, source, target);
    else onDraw(edits.create({ type: "arrow", sourceId: source, targetId: target, props: { color: "yellow" } }));
  }

  const options = items.map((item, index) => (
    <option key={item.id} value={item.id}>{index + 1}. {describe(item)}</option>
  ));
  return (
    <Modal title={move ? "Move to section" : arrow ? "Change endpoints" : "Link to…"} onClose={onClose}>
      <div className="board-destination">
        {arrow ? (
          <label>From<select className="tt-input" value={source} onChange={(event) => setSource(event.target.value)}>{options}</select></label>
        ) : <p dir="auto">{describe(el)}</p>}
        <label>
          {move ? "Section" : "To"}
          <select className="tt-input" value={target} onChange={(event) => setTarget(event.target.value)}>
            <option value="" disabled={!move}>{move ? "No section" : "Choose an item"}</option>
            {options.filter((option) => option.key !== source)}
          </select>
        </label>
        {changed && <p role="alert">This item changed. Close and open it again.</p>}
        <div className="board-row">
          <button type="button" className={buttonPrimary} disabled={!allowed || changed} onClick={submit}>{action}</button>
          <button type="button" className={buttonQuiet} onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Modal>
  );
}
