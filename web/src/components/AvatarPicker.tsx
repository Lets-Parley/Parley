import { useId } from "react";
import { Avatar } from "./Avatar";
import { avatarIconIds, avatarIconLabels } from "./avatarIcons";

/**
 * The portrait sheet as a radio group, shown on the profile and when a link
 * guest takes a seat. "" is a real choice: initials. Inside the Tabletop scope
 * the names are hidden visually (each radio keeps its name) and the choice is an
 * ink ring around the disc.
 */
export function AvatarPicker({
  name,
  hue,
  value,
  onChange,
}: {
  name: string;
  hue: number;
  value: string;
  onChange: (icon: string) => void;
}) {
  const group = useId();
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
