import { useLayoutEffect, useRef, type ReactNode } from "react";
import { buttonDanger, buttonQuiet } from "../components/Modal";
import type { BoardElement } from "../lib/socket";
import { BoardFormat } from "./BoardFormat";
import { BoardRelationships } from "./BoardRelationships";
import type { Edits } from "./BoardRoomEdits";
import { describe, displayElements } from "./BoardRoomFlow";
import "./BoardList.css";

type Props = {
  edits: Edits;
  active: boolean;
  mayEdit: (el: BoardElement) => boolean;
  signature: (el: BoardElement) => string | undefined;
  deleting: boolean;
  onDelete: () => void;
  children: ReactNode;
};

const steps = [["left", -20, 0, "←"], ["up", 0, -20, "↑"], ["down", 0, 20, "↓"], ["right", 20, 0, "→"]] as const;

export function BoardList({ edits, active, mayEdit, signature, deleting, onDelete, children }: Props) {
  const { elements: received, selected } = edits.get();
  const elements = displayElements(received);
  const sections = elements.filter((e) => e.type === "section");
  const byId = new Map(elements.map((e) => [e.id, e]));
  const endpoint = (id?: string) => id && byId.has(id) ? describe(byId.get(id)!) : "missing item";
  const arrows = elements.filter((e) => e.type === "arrow");
  const outgoing = new Map<string, BoardElement[]>();
  for (const edge of arrows) {
    if (!edge.sourceId) continue;
    const links = outgoing.get(edge.sourceId) ?? [];
    links.push(edge);
    outgoing.set(edge.sourceId, links);
  }
  const selectedId = selected.size === 1 ? [...selected][0] : undefined;
  const current = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { current.current?.scrollIntoView?.({ block: "nearest" }); }, [selectedId]);

  function row(el: BoardElement) {
    const expanded = selectedId === el.id;
    const editable = mayEdit(el);
    const arrow = el.type === "arrow";
    const label = describe(el);
    const props = { el, elements, edits, mayEdit: editable };
    const section = el.type === "section";
    const title = el.text || (section ? "Untitled section" : "Untitled");
    const actionable = active && (!arrow || editable);
    const content = <>
      {section && <span dir="auto">{title}</span>}
      <small>{el.type === "sticker" ? label : label.split(":")[0]} · {signature(el) ?? "Unknown author"}</small>
      {!section && el.type !== "sticker" && (!arrow || el.text) && <span dir="auto">{title}</span>}
      {arrow && <span>From {endpoint(el.sourceId)} to {endpoint(el.targetId)}</span>}
    </>;
    const summary = actionable ? (
      <button type="button" className="board-list-summary" data-id={el.id} aria-expanded={expanded} onClick={() => edits.select(expanded ? undefined : el.id)}>
        {content}
      </button>
    ) : <div className="board-list-summary">{content}</div>;
    return (
      <div key={el.id} className="board-list-row" ref={expanded ? current : undefined}>
        {section ? <h2 aria-label={title}>{summary}</h2> : summary}
        {outgoing.get(el.id)?.map((edge) => <p key={edge.id}>{edge.text || "Links to"} → {endpoint(edge.targetId)}</p>)}
        {expanded && actionable && <div className="board-list-actions">
          {editable && el.type !== "sticker" && <button type="button" className={buttonQuiet} onClick={() => edits.open(el.id, false)}>Edit text</button>}
          <BoardRelationships {...props} onDraw={(id) => requestAnimationFrame(() => { if (edits.get().selected.has(id)) current.current?.querySelector("button")?.focus(); })} />
          <BoardFormat {...props} />
          {editable && <button type="button" className={deleting ? buttonDanger : buttonQuiet} onClick={onDelete}>{deleting ? "Delete?" : "Delete"}</button>}
          {!arrow && <>
            <span role="status">Position {el.x}, {el.y}</span>
            {steps.map(([name, dx, dy, icon]) => <button key={name} type="button" className={buttonQuiet} aria-label={`Move ${name}`} onClick={() => edits.move(el.id, el.x + dx, el.y + dy)}>{icon}</button>)}
            {editable && el.type !== "sticker" && <>
              <span role="status">Size {el.w} × {el.h}</span>
              {steps.map(([name, dx, dy, icon]) => <button key={name} type="button" className={buttonQuiet} aria-label={`Resize ${name}`} onClick={() => edits.resizeBy(el.id, dx, dy)}>{icon}</button>)}
            </>}
          </>}
        </div>}
      </div>
    );
  }

  const items = elements.filter((e) => e.type !== "section" && e.type !== "arrow");
  const loose = items.filter((e) => !e.parentId || !byId.has(e.parentId));

  return (
    <section aria-label="Board list" tabIndex={-1} className="board-list">
      {active && <div className="board-list-actions">{children}</div>}
      {!elements.length && <h2>Nothing on the board yet</h2>}
      {sections.map((section) => <div key={section.id}>
        {row(section)}
        {items.filter((e) => e.parentId === section.id).map(row)}
      </div>)}
      {!!loose.length && <h2>{sections.length ? "Outside sections" : "Board items"}</h2>}
      {loose.map(row)}
      {!!arrows.length && <h2>Arrows</h2>}
      {arrows.map(row)}
    </section>
  );
}
