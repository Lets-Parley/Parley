import { useState } from "react";
import { Modal, buttonQuiet } from "../components/Modal";
import { TtIcon } from "../components/TtIcon";
import type { BoardElement } from "../lib/socket";
import { above, COLORS } from "./BoardRoomEdits";

type Props = {
  el: BoardElement;
  elements: BoardElement[];
  mayEdit: boolean;
  edits: {
    style: (id: string, props: Record<string, string>) => void;
    reorder: (id: string, z: string) => void;
  };
};

function below(z: string): string {
  const digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const i = z.search(/[^0]/);
  if (i < 0) return z.slice(0, -1);
  // Keep room below the new key even when its last digit reaches zero.
  const previous = digits[digits.indexOf(z[i]) - 1];
  return z.slice(0, i) + (previous === "0" && i < 63 ? "0z" : previous);
}

export function BoardFormat({ el, elements, edits, mayEdit }: Props) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const layers = elements.filter((e) => e.type !== "section" && e.type !== "arrow");
  layers.sort((a, b) => a.z !== b.z ? (a.z < b.z ? -1 : 1) : a.id < b.id ? -1 : 1);
  const last = layers.at(-1) ?? el;
  const front = above(last.z);
  const first = layers[0] ?? el;
  const back = below(first.z);
  const arrange = !["section", "arrow"].includes(el.type) && layers.length > 1;
  const property = el.type === "text" ? "size" : "color";
  const format = mayEdit && property in el.props;
  if (!arrange && !format) return null;
  function update(value: string) {
    edits.style(el.id, { ...el.props, [property]: value });
    close();
  }
  return <>
    <button type="button" aria-label="Format and arrange" data-tip="Format and arrange" className="tt-btn tt-btn-ghost tt-btn-icon" onClick={() => setOpen(true)}>
      <TtIcon name="more" />
    </button>
    {open && <Modal title="Format and arrange" onClose={close}>
      {format && <fieldset>
        <legend>{property === "size" ? "Text size" : "Color"}</legend>
        <div className="flex flex-wrap gap-2 py-2">
          {(property === "size" ? ["s", "m", "l"] : COLORS).map((value) => (
            <button key={value} type="button" className={buttonQuiet} aria-pressed={el.props[property] === value} onClick={() => update(value)}>
              {property === "size" ? ({ s: "Small", m: "Medium", l: "Large" } as Record<string, string>)[value] : value[0].toUpperCase() + value.slice(1)}
            </button>
          ))}
        </div>
      </fieldset>}
      {arrange && <div className="flex flex-wrap gap-2 py-2">
        <button className={buttonQuiet} type="button" disabled={el.id === last.id || front <= last.z} onClick={() => { edits.reorder(el.id, front); close(); }}>Bring to front</button>
        <button className={buttonQuiet} type="button" disabled={el.id === first.id || !back} onClick={() => { edits.reorder(el.id, back); close(); }}>Send to back</button>
      </div>}
    </Modal>}
  </>;
}
