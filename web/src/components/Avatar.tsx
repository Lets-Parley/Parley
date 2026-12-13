import { avatarSizes } from "../lib/avatar";
import { safeDisplayName } from "../lib/displayName";
import { avatarIcon } from "./avatarIcons";
import { crops, discHue, discLightness, faceSrc, parseFace } from "../lib/face";

const sizes = avatarSizes;

let segmenter: Intl.Segmenter | null | undefined;
/** Whole graphemes, so an emoji sequence or a combining accent is never cut; code points where the engine has no Segmenter. */
function graphemes(s: string): string[] {
  if (segmenter === undefined) segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
  return segmenter && typeof Intl.Segmenter === "function" ? [...segmenter.segment(s)].map((g) => g.segment) : Array.from(s);
}
/** Uppercasing can grow a grapheme ("ß" is "SS"), and the disc holds two. */
const two = (picked: string[]) => graphemes(picked.join("").toUpperCase()).slice(0, 2).join("");

export function initialsOf(name: string): string {
  const parts = safeDisplayName(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return two(graphemes(parts[0]).slice(0, 2));
  return two([graphemes(parts[0])[0], graphemes(parts[parts.length - 1])[0]]);
}

/**
 * The mark inside the disc: an Avataaars face, a legacy voxel portrait, or the
 * initials. Every face surface goes through here, so the disc rule and the
 * crop are decided once. An id this build cannot read (a newer client's, or
 * out-of-range digits) degrades to initials rather than to a blank chip.
 */
function faceArt(name: string, icon: string | undefined, px: number) {
  const t = parseFace(icon);
  const portrait = t ? faceSrc(t, px <= 48 ? crops.tight : crops.full) : avatarIcon(icon);
  const hue = discHue(portrait ? icon : undefined, name);
  return { portrait, hue, lightness: discLightness(t) };
}

type Props = {
  name: string;
  /** Ignored: the disc hue now comes from the face (or the name), see lib/face. */
  hue?: number;
  /** The chosen portrait id, opaque to the server. Unknown ids fall back to initials. */
  icon?: string;
  size?: keyof typeof sizes;
  /** A pixel size outside the named steps: the profile stage and the join preview. */
  px?: number;
  /** The rounded-square plate of the stage, not a disc. */
  square?: boolean;
  facilitator?: boolean;
  spectator?: boolean;
  /** Offline — the seat is still theirs, the chip just goes quiet. */
  dim?: boolean;
  /** Beside a label that already names this person. The chip is then
      decoration, and announcing the name again makes a reader stutter. */
  decorative?: boolean;
};

export function Avatar({
  name,
  icon,
  size = "md",
  px: pxOverride,
  square,
  facilitator,
  spectator,
  dim,
  decorative,
}: Props) {
  const px = pxOverride ?? sizes[size];
  // Bidi overrides in a display name can flip surrounding UI chrome; the
  // chip's label and initials both go through the same neutralization.
  const shown = safeDisplayName(name);
  const art = faceArt(shown, icon, px);
  return (
    <span
      className="relative inline-flex shrink-0 select-none items-center justify-center rounded-full font-bold"
      style={{
        ["--h" as string]: art.hue,
        ["--l" as string]: `${art.lightness}%`,
        width: px,
        height: px,
        fontSize: Math.max(12, Math.round(px * 0.34)),
        borderRadius: square ? Math.round(px * 0.16) : undefined,
        background: `hsl(${art.hue} 52% ${art.lightness}%)`,
        color: "#14171F",
        boxShadow:
          "0 0 0 2px var(--tt-surface, var(--color-surface)), 0 0 0 3px var(--tt-line, var(--color-line))",
        // The initials are not held to 4.5:1 — every avatar carries the name
        // as text, in aria-label and usually beside it, so the glyphs are a
        // redundant mark. 0.7 is a legibility floor, not a compliance one:
        // it measures 2.90:1 light / 3.73:1 dark at the worst hue in the arc,
        // against 2.23 / 3.05 at the old 0.55. See the contrast doc.
        opacity: spectator || dim ? 0.7 : 1,
      }}
      data-avatar-disc
      data-dim={spectator || dim || undefined}
      title={decorative ? undefined : shown}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : shown}
    >
      {art.portrait ? (
        // Filling the disc rather than sitting inside it; clipped to the disc
        // because the art is square.
        <img src={art.portrait} alt="" aria-hidden width={px} height={px} draggable={false} style={{ borderRadius: "inherit" }} />
      ) : (
        initialsOf(shown)
      )}
      {facilitator && (
        <span
          data-facilitator-dot
          className="absolute -right-px -bottom-px rounded-full bg-[var(--tt-felt,var(--color-brass))]"
          style={{
            width: Math.max(8, px * 0.26),
            height: Math.max(8, px * 0.26),
            boxShadow: "0 0 0 2px var(--tt-surface, var(--color-surface))",
          }}
          title="Facilitator"
          role="img"
          aria-label="facilitator"
        />
      )}
    </span>
  );
}
