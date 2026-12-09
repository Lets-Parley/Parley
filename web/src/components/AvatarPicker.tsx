import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar";
import { avatarIconIds, avatarIconLabels } from "./avatarIcons";
import { TtIcon } from "./TtIcon";
import { buttonQuiet } from "./Modal";
import { motionReduced, squash } from "../lib/motion";
import { springDurationMs, springEasing } from "../lib/fanMotion";
import { useMotionPreference } from "../lib/motionPreference";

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
  if (layout === "carousel") return <FaceCarousel name={name} hue={hue} value={value} onChange={onChange} random={random} />;
  return (
    <fieldset data-avatar-picker className="mt-4 border-0 p-0">
      <legend className="mb-3 text-sm font-bold text-ink">
        Choose your mark
      </legend>
      <div className="grid grid-cols-5 gap-2">
        {["", ...avatarIconIds].map((id) => (
          <label
            key={id}
            className={
              "relative flex min-h-11 flex-col items-center justify-center gap-1.5 rounded-chip border-2 p-2 text-center text-[11px] font-bold focus-within:outline focus-within:outline-2 focus-within:outline-accent " +
              // Never color alone: the selected card takes the ink
              // border and the corner pip below.
              (value === id ? "border-ink bg-felt-deep" : "border-line hover:bg-felt-deep") +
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
              <span data-pip aria-hidden className="absolute right-1 top-1 h-2 w-2 rounded-full bg-ink" />
            )}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const STRIP_SPRING = { stiffness: 320, damping: 32 };
/** Visible reach (3 each side) plus the slide clamp (4): 15 slots, fewer than the 31 faces, so keys never repeat. */
const STRIP_OFFSETS = Array.from({ length: 15 }, (_, i) => i - 7);
/** One face slot plus its gap: 44px + 6px. */
const STRIP_STEP_PX = 50;

/** The strip's translateX right now, mid-slide included. */
function currentX(el: HTMLElement): number {
  const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(el).transform);
  return m ? Number(m[1].split(",")[4]) || 0 : 0;
}

/**
 * The join screen's picker: a radiogroup of faces (the checked one is the only
 * tab stop; arrows, Home and End move and select), one large preview that
 * springs on each change, prev/next arrows and Shuffle. The strip shows the
 * seven faces around the choice and slides by one face per step.
 */
function FaceCarousel({
  name,
  hue,
  value,
  onChange,
  random,
}: {
  name: string;
  hue: number;
  value: string;
  onChange: (icon: string) => void;
  random: () => number;
}) {
  const labelId = useId();
  const preview = useRef<HTMLSpanElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const last = useRef(value);
  const focusAfter = useRef(false);
  const slide = useRef<Animation | null>(null);
  const { calm } = useMotionPreference();
  const at = Math.max(0, FACES.indexOf(value));
  const pick = (id: string, focus = false) => {
    focusAfter.current = focus;
    onChange(id);
  };
  const step = (d: number, focus = false) => pick(FACES[(at + d + FACES.length) % FACES.length], focus);
  const shuffle = () => pick(FACES[(at + 1 + Math.floor(random() * (FACES.length - 1))) % FACES.length]);

  useEffect(() => {
    const from = FACES.indexOf(last.current);
    last.current = value;
    const to = FACES.indexOf(value);
    if (from === to || from < 0) return;
    if (focusAfter.current) strip.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    focusAfter.current = false;
    const p = preview.current;
    const reduced = calm || motionReduced();
    if (p && reduced) p.animate?.([{ opacity: 0.4 }, { opacity: 1 }], { duration: 160 });
    else if (p) void squash(p, { amount: 0.18, reduced: false });
    // The shorter way round the ring, one face width per step, settling on a spring.
    let d = to - from;
    if (Math.abs(d) > FACES.length / 2) d -= Math.sign(d) * FACES.length;
    const el = strip.current;
    if (reduced || !el?.animate) return;
    // A change mid-slide continues from where the strip is now, not from a
    // fresh offset: read it, drop the old slide, start the new one from there.
    let now = 0;
    if (slide.current) {
      now = currentX(el);
      slide.current.cancel();
    }
    const fromX = Math.max(-4, Math.min(4, now / STRIP_STEP_PX + d)) * STRIP_STEP_PX;
    slide.current = el.animate([{ transform: `translateX(${fromX}px)` }, { transform: "none" }], {
      duration: springDurationMs(STRIP_SPRING),
      easing: springEasing(STRIP_SPRING),
    });
    slide.current.onfinish = () => {
      slide.current = null;
    };
  }, [value, calm]);
  useEffect(() => () => slide.current?.cancel(), []);

  const onKey = (e: KeyboardEvent) => {
    const moves: Record<string, () => void> = {
      ArrowRight: () => step(1, true),
      ArrowDown: () => step(1, true),
      ArrowLeft: () => step(-1, true),
      ArrowUp: () => step(-1, true),
      Home: () => pick(FACES[0], true),
      End: () => pick(FACES[FACES.length - 1], true),
    };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    move();
  };

  const arrow =
    "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface text-ink hover:bg-felt-deep";
  return (
    <div data-avatar-picker="carousel" className="flex flex-col items-center gap-3">
      <span id={labelId} className="text-sm font-bold text-ink">
        Choose your face
      </span>
      <div className="flex items-center gap-4">
        <button type="button" className={arrow} aria-label="Previous face" onClick={() => step(-1)}>
          <TtIcon name="chev-l" />
        </button>
        <span data-preview ref={preview} className="flex h-[106px] w-[106px] items-center justify-center rounded-full">
          <Avatar name={name} hue={hue} icon={value} size="xl" decorative />
        </span>
        <button type="button" className={arrow} aria-label="Next face" onClick={() => step(1)}>
          <TtIcon name="chev" />
        </button>
      </div>
      <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
        <div data-strip-clip className="max-w-full shrink-0 overflow-hidden py-1">
          <div ref={strip} data-strip role="radiogroup" aria-labelledby={labelId} onKeyDown={onKey} className="flex gap-1.5">
            {STRIP_OFFSETS.map((d) => {
              const id = FACES[(at + d + FACES.length) % FACES.length];
              // Past the clip: spares for the largest slide offset (4 steps)
              // beyond the widest view (3 each side), so a face always slides
              // through the edge instead of popping, however fast the clicks.
              if (Math.abs(d) > 3) {
                return (
                  <span key={id} aria-hidden data-offstage className="inline-flex h-11 w-11 shrink-0 items-center justify-center">
                    <Avatar name={name} hue={hue} icon={id} size="sm" decorative />
                  </span>
                );
              }
              const checked = id === value;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  tabIndex={checked ? 0 : -1}
                  onClick={() => pick(id)}
                  data-edge={Math.abs(d) === 3 ? "" : undefined}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
                >
                  <Avatar name={name} hue={hue} icon={id} size="sm" decorative />
                  <span className="sr-only">{faceLabel(id)}</span>
                </button>
              );
            })}
          </div>
        </div>
        <button type="button" onClick={shuffle} className={buttonQuiet + " inline-flex shrink-0 items-center gap-2"}>
          <TtIcon name="shuffle" size={16} />
          Shuffle
        </button>
      </div>
    </div>
  );
}
