import { useId } from "react";
import { Avatar } from "./Avatar";
import { avatarIconIds, avatarIconLabels } from "./avatarIcons";
import { TtIcon } from "./TtIcon";
import { buttonQuiet } from "./Modal";

const FACES = ["", ...avatarIconIds];
const faceLabel = (id: string) => (id ? avatarIconLabels[id] : "Initials");

/**
 * The portrait sheet as a radio group, shown on the profile and when a link
 * guest takes a seat. "" is a real choice: initials. Inside the Tabletop scope
 * the names are hidden visually (each radio keeps its name) and the choice is an
 * ink ring around the disc.
 *
 * `layout="carousel"` is the join screen's version: one large preview, arrows
 * either side, a strip of the faces around it and Shuffle. `random` is
 * injectable so a story or test can pin what Shuffle lands on.
 */
export function AvatarPicker({
  name,
  hue,
  value,
  onChange,
  layout = "grid",
  random = Math.random,
}: {
  name: string;
  hue: number;
  value: string;
  onChange: (icon: string) => void;
  layout?: "grid" | "carousel";
  random?: () => number;
}) {
  const group = useId();
  if (layout === "carousel") {
    const at = Math.max(0, FACES.indexOf(value));
    const step = (d: number) => onChange(FACES[(at + d + FACES.length) % FACES.length]);
    const shuffle = () => onChange(FACES[(at + 1 + Math.floor(random() * (FACES.length - 1))) % FACES.length]);
    const arrow =
      "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line-strong text-ink hover:bg-felt-deep";
    return (
      <div data-avatar-picker="carousel" role="group" aria-labelledby={group} className="flex flex-col items-center gap-3">
        <span id={group} className="font-mono text-[12px] uppercase tracking-[0.08em] text-ink-faint">
          Choose your face
        </span>
        <div className="flex items-center gap-4">
          <button type="button" className={arrow} aria-label="Previous face" onClick={() => step(-1)}>
            <TtIcon name="chev-l" />
          </button>
          <span data-preview key={value} aria-live="polite">
            <Avatar name={name} hue={hue} icon={value} size="xl" decorative />
            <span className="sr-only">{faceLabel(value)}</span>
          </span>
          <button type="button" className={arrow} aria-label="Next face" onClick={() => step(1)}>
            <TtIcon name="chev" />
          </button>
        </div>
        <div data-strip className="flex max-w-full gap-1 overflow-x-auto p-1">
          {[-3, -2, -1, 0, 1, 2, 3].map((d) => {
            const id = FACES[(at + d + FACES.length) % FACES.length];
            return (
              <button
                key={id}
                type="button"
                aria-pressed={id === value}
                onClick={() => onChange(id)}
                className={
                  "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full " +
                  (id === value ? "ring-2 ring-accent" : "")
                }
              >
                <Avatar name={name} hue={hue} icon={id} size="sm" decorative />
                <span className="sr-only">{faceLabel(id)}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={shuffle}
          className={buttonQuiet + " inline-flex items-center gap-2"}
        >
          <TtIcon name="shuffle" size={16} />
          Shuffle
        </button>
      </div>
    );
  }
  return (
    <fieldset data-avatar-picker className="mt-4 border-0 p-0">
      <legend className="mb-3 font-mono text-[11px] uppercase tracking-[0.08em] text-ink-faint">
        Choose your mark
      </legend>
      <div className="grid grid-cols-5 gap-2">
        {["", ...avatarIconIds].map((id) => (
          <label
            key={id}
            className={
              "relative flex min-h-11 flex-col items-center justify-center gap-1.5 rounded-chip border-2 p-2 text-center text-[11px] font-bold focus-within:outline focus-within:outline-2 focus-within:outline-accent " +
              // Never color alone: the selected card takes the accent
              // border and the corner pip below.
              (value === id ? "border-accent bg-felt-deep" : "border-line hover:bg-felt-deep") +
              // No portrait is a real choice, and a dashed card says so.
              (id === "" ? " border-dashed" : "")
            }
          >
            <input
              type="radio"
              name={group}
              value={id}
              checked={value === id}
              onChange={() => onChange(id)}
              aria-label={id ? avatarIconLabels[id] : "Initials"}
              className="sr-only"
            />
            <Avatar name={name} hue={hue} icon={id} size="md" decorative />
            <span data-picker-name>{id ? avatarIconLabels[id] : "Initials"}</span>
            {value === id && (
              <span data-pip aria-hidden className="absolute right-1 top-1 h-2 w-2 rounded-full bg-accent" />
            )}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
