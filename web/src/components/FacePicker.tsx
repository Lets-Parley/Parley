import { useId, type ReactNode, type Ref } from "react";
import { Avatar } from "./Avatar";
import { TtIcon } from "./TtIcon";
import { avatarIcon } from "./avatarIcons";
import { radioKeys } from "../lib/radioKeys";
import {
  axisNames,
  discLightness,
  faceId,
  faceSrc,
  hairColors,
  hairRows,
  faceLabel,
  parseFace,
  presetName,
  presets,
  shirtColors,
  skinColors,
  type Axis,
  type Face,
} from "../lib/face";

/**
 * The Portraits tab: Initials, the current face when it is legacy or custom,
 * then the thirty presets. A selection is an ink ring plus a check pip.
 */
export function FaceGrid({
  name,
  value,
  stored,
  onChange,
  labelledBy,
}: {
  name: string;
  value: string;
  /** What the server holds: a legacy portrait keeps its own cell. */
  stored: string;
  onChange: (id: string) => void;
  labelledBy: string;
}) {
  const items = [""];
  if (avatarIcon(stored)) items.push(stored);
  if (parseFace(value) && !presetName(value)) items.push(value);
  for (const p of presets) items.push(p.id);
  if (!items.includes(value)) items.splice(1, 0, value);
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} data-face-grid="" data-letters="" onKeyDown={radioKeys}>
      {items.map((id) => {
        const checked = id === value;
        const label = faceLabel(id);
        return (
          <button
            key={id || "none"}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={label}
            title={label}
            tabIndex={checked ? 0 : -1}
            data-none={id ? undefined : ""}
            onClick={() => onChange(id)}
          >
            <Avatar name={name} icon={id} size="lg" decorative />
            <span data-pip="" aria-hidden>
              <TtIcon name="check" size={16} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

const thumbBg = (t: Face) => `hsl(200 52% ${discLightness(t)}%)`;

/**
 * The Customize tab: seven groups, each a radiogroup. Thumbnails are cropped
 * to the part they change; colors are swatches. Starts from `face`.
 */
export function FaceCustomizer({ face, onChange }: { face: Face; onChange: (t: Face) => void }) {
  const base = useId();
  const set = (axis: Axis, i: number) => onChange({ ...face, [axis]: i });
  const option = (axis: Axis, i: number, inner: ReactNode, wide = false) => {
    const checked = face[axis] === i;
    const label = axisNames[axis][i];
    return (
      <button
        key={i}
        type="button"
        role="radio"
        aria-checked={checked}
        aria-label={label}
        title={label}
        tabIndex={checked ? 0 : -1}
        data-th=""
        data-wide={wide ? "" : undefined}
        onClick={() => set(axis, i)}
      >
        {inner}
      </button>
    );
  };
  const thumb = (t: Face, view: string, wide = false) => (
    <img data-tt="" data-wide={wide ? "" : undefined} src={faceSrc(t, view)} alt="" style={{ background: thumbBg(t) }} />
  );
  const none = (wide = false) => (
    <span data-none="" data-wide={wide ? "" : undefined}>
      None
    </span>
  );
  const swatch = (color: string) => <span data-sw="" style={{ background: color }} />;
  const group = (axis: Axis, legend: string, render: (i: number) => ReactNode) => (
    <fieldset key={axis}>
      <legend id={`${base}-${axis}`}>{legend}</legend>
      <div role="radiogroup" aria-labelledby={`${base}-${axis}`} data-opts="" data-axis={axis} onKeyDown={radioKeys}>
        {axisNames[axis].map((_, i) => option(axis, i, render(i)))}
      </div>
    </fieldset>
  );
  return (
    <>
      {/* The face being built stays in view while the options scroll under it. */}
      <div data-cust-head="">
        <Avatar name="You" icon={faceId(face)} px={56} decorative />
        <p data-hint="">Skin, hair, facial hair, glasses, shirt and expression. Your face stays as you set it.</p>
      </div>
      <div data-cust="">
        <fieldset data-hairset="">
          <legend id={`${base}-top`}>Hair</legend>
          <div role="radiogroup" aria-labelledby={`${base}-top`} data-rows="" onKeyDown={radioKeys}>
            {hairRows.map(([label, from, end]) => (
              <div key={label} role="group" aria-label={label} data-sub="">
                <span data-subl="" aria-hidden>
                  {label}
                </span>
                <div data-opts="">
                  {axisNames.top.slice(from, end).map((_, k) =>
                    option(
                      "top",
                      from + k,
                      from + k === 0 ? none(true) : thumb({ ...face, top: from + k, gl: 0, fh: 0 }, "48 8 184 116", true),
                      true,
                    ),
                  )}
                </div>
              </div>
            ))}
          </div>
        </fieldset>
        {group("sk", "Skin", (i) => swatch(skinColors[i]))}
        {group("hc", "Hair color", (i) => swatch(hairColors[i]))}
        {group("fh", "Facial hair", (i) => (i === 0 ? none() : thumb({ ...face, fh: i, gl: 0 }, "84 96 112 112")))}
        {group("gl", "Glasses", (i) => (i === 0 ? none() : thumb({ ...face, gl: i, fh: 0 }, "78 52 124 124")))}
        {group("cl", "Shirt color", (i) => swatch(shirtColors[i]))}
        {group("ex", "Expression", (i) => thumb({ ...face, ex: i, gl: 0, fh: 0 }, "78 62 124 124"))}
      </div>
    </>
  );
}

const JOIN_FACES = ["", ...presets.map((p) => p.id)];

/** A strip cell's spoken name: a place in the row and what the face looks like, never a person's name. */
function stripLabel(id: string): string {
  const t = parseFace(id);
  if (!t) return faceLabel(id);
  const hair = t.top === 0 ? "no hair" : axisNames.top[t.top].toLowerCase();
  const glasses = t.gl ? axisNames.gl[t.gl].toLowerCase() : "no glasses";
  return `Face ${JOIN_FACES.indexOf(id)} of ${presets.length}: ${hair}, ${glasses}`;
}

/**
 * The join screen's face choice: an 80px preview with arrows, a five-face
 * strip (three under 480px) and Shuffle. Presets only: a guest has no builder.
 */
export function FaceStrip({
  name,
  value,
  onChange,
  random = Math.random,
  stageRef,
}: {
  name: string;
  value: string;
  onChange: (id: string) => void;
  random?: () => number;
  stageRef?: Ref<HTMLDivElement>;
}) {
  const labelId = useId();
  const n = JOIN_FACES.length;
  const at = Math.max(0, JOIN_FACES.indexOf(value));
  const step = (d: number) => onChange(JOIN_FACES[(at + d + n) % n]);
  const shuffle = () => {
    const others = presets.filter((p) => p.id !== value);
    onChange(others[Math.floor(random() * others.length)].id);
  };
  return (
    <div role="group" aria-labelledby={labelId} data-face-strip="">
      <span id={labelId} className="sr-only">
        Choose your face
      </span>
      <div data-pk="">
        <button type="button" data-arrow="" aria-label="Previous face" onClick={() => step(-1)}>
          <TtIcon name="chev-l" />
        </button>
        <div data-stage="" ref={stageRef}>
          <Avatar name={name} icon={value} px={80} square decorative />
        </div>
        <button type="button" data-arrow="" aria-label="Next face" onClick={() => step(1)}>
          <TtIcon name="chev" />
        </button>
      </div>
      <div data-strip-row="">
        <div role="radiogroup" aria-labelledby={labelId} data-strip="" onKeyDown={radioKeys}>
          {[-2, -1, 0, 1, 2].map((d) => {
            const id = JOIN_FACES[(at + d + n) % n];
            const checked = d === 0;
            return (
              <button
                key={id || "none"}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={stripLabel(id)}
                tabIndex={checked ? 0 : -1}
                data-edge={Math.abs(d) === 2 ? "" : undefined}
                onClick={() => onChange(id)}
              >
                <Avatar name={name} icon={id} px={32} decorative />
              </button>
            );
          })}
        </div>
        <button type="button" className="tt-btn tt-btn-quiet" onClick={shuffle}>
          <TtIcon name="shuffle" size={16} />
          Shuffle
        </button>
      </div>
    </div>
  );
}
