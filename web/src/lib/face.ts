import { canvas, parts } from "./faceParts";
import { avatarIcon } from "../components/avatarIcons";

/**
 * The face grammar: an Avataaars face is seven choices, written on the wire as
 * `a-` plus one base-36 digit per axis (9 characters, e.g. `a-5410321`). Every
 * axis has fewer than 36 options, so the id never grows, and the server's
 * `^[a-z0-9-]{1,32}$` already accepts it. An id that does not parse is not an
 * error: the caller falls back to a legacy portrait or to initials.
 */
export type Face = { top: number; hc: number; sk: number; fh: number; gl: number; cl: number; ex: number };
export const axes = ["top", "hc", "sk", "fh", "gl", "cl", "ex"] as const;
export type Axis = (typeof axes)[number];

export const skinColors = ["#FFE0C2", "#EFBF94", "#D6A06A", "#B97B4C", "#965A33", "#6D4229", "#45302A"];
export const hairColors = ["#2c1b18", "#4a312c", "#724133", "#b58143", "#a55728", "#c93305", "#d6b370", "#e8e1e1"];
export const shirtColors = ["#262e33", "#3c4f5c", "#25557c", "#5199e4", "#a7ffc4", "#ffafb9", "#ff5c5c", "#929598"];
const topVariants = [null, "shortFlat", "theCaesar", "shortCurly", "shavedSides", "bob", "straight01", "curly", "bun", "fro", "dreads01", "hat", "hijab"] as const;
const facialHairVariants = [null, "beardLight", "beardMedium", "beardMajestic", "moustacheFancy"] as const;
const glassesVariants = [null, "prescription01", "prescription02", "round", "sunglasses", "wayfarers"] as const;
const expressionVariants = [
  ["default", "flatNatural", "default"],
  ["default", "defaultNatural", "smile"],
  ["happy", "raisedExcitedNatural", "smile"],
] as const;

export const axisNames: Record<Axis, string[]> = {
  top: ["No hair", "Short", "Caesar", "Short curls", "Shaved sides", "Bob", "Straight", "Curls", "Bun", "Fro", "Dreads", "Hat", "Hijab"],
  hc: ["Black", "Dark brown", "Brown", "Light brown", "Auburn", "Red", "Blond", "Silver"],
  sk: ["Fair", "Light", "Beige", "Tan", "Brown", "Deep brown", "Darkest brown"],
  fh: ["None", "Stubble", "Beard", "Full beard", "Moustache"],
  gl: ["None", "Thin frames", "Square frames", "Round", "Shades", "Wayfarers"],
  cl: ["Charcoal", "Slate", "Navy", "Blue", "Mint", "Pink", "Red", "Gray"],
  ex: ["Relaxed", "Friendly", "Beaming"],
};
/** The hair picker's three labeled rows, as [label, first, end) into `top`. */
export const hairRows: [string, number, number][] = [["Short", 0, 5], ["Long", 5, 11], ["Covered", 11, 13]];

export function faceId(t: Face): string {
  return "a-" + axes.map((k) => t[k].toString(36)).join("");
}

export function parseFace(id: string | undefined): Face | null {
  const m = /^a-([0-9a-z]{7})$/.exec(id ?? "");
  if (!m) return null;
  const t = {} as Face;
  axes.forEach((k, i) => (t[k] = parseInt(m[1][i], 36)));
  return axes.every((k) => t[k] < axisNames[k].length) ? t : null;
}

/** Thirty hand-authored presets: four per skin tone, five on Light and Beige. Guests pick only from these. */
export const presets = (
  [
    ["Ada", 5, 4, 0, 0, 0, 2, 1], ["Gil", 2, 6, 0, 1, 0, 5, 0], ["Pia", 8, 2, 0, 0, 3, 4, 2], ["Zeke", 1, 5, 0, 2, 0, 7, 1],
    ["Bo", 3, 3, 1, 0, 1, 1, 1], ["Cleo", 6, 0, 1, 0, 0, 6, 2], ["Eli", 4, 1, 1, 3, 0, 3, 0], ["Sana", 9, 4, 1, 0, 0, 2, 1], ["Cai", 0, 0, 1, 0, 0, 2, 2],
    ["Hana", 7, 2, 2, 0, 5, 4, 2], ["Jai", 2, 0, 2, 4, 0, 7, 1], ["Kit", 11, 1, 2, 0, 0, 0, 1], ["Noor", 5, 2, 2, 0, 0, 5, 2], ["Dot", 6, 7, 2, 0, 0, 5, 1],
    ["Fern", 8, 1, 3, 0, 2, 3, 1], ["Lior", 1, 3, 3, 1, 0, 1, 0], ["Ines", 12, 0, 3, 0, 0, 4, 2], ["Otto", 4, 6, 3, 2, 4, 2, 1],
    ["Mira", 9, 0, 4, 0, 0, 5, 2], ["Nils", 2, 1, 4, 2, 0, 7, 1], ["Quinn", 6, 1, 4, 0, 4, 3, 1], ["Rafa", 3, 0, 4, 4, 0, 0, 2],
    ["Tam", 10, 0, 5, 0, 0, 4, 1], ["Uma", 5, 1, 5, 0, 1, 6, 2], ["Vik", 4, 0, 5, 3, 0, 2, 1], ["Wren", 0, 0, 5, 2, 0, 3, 0],
    ["Xiu", 7, 0, 6, 0, 3, 5, 2], ["Yara", 8, 0, 6, 0, 0, 1, 1], ["Ari", 11, 0, 6, 1, 0, 3, 1], ["Bex", 1, 0, 6, 0, 5, 4, 2],
  ] as const
).map(([name, top, hc, sk, fh, gl, cl, ex]) => ({ name, id: faceId({ top, hc, sk, fh, gl, cl, ex }) }));

export const presetName = (id: string) => presets.find((p) => p.id === id)?.name;

/** What a grid cell is called: one name per face source. */
export function faceLabel(id: string): string {
  if (!id) return "Initials";
  if (avatarIcon(id)) return "Current face";
  return presetName(id) ?? (parseFace(id) ? "Your own face" : "Current face");
}

/** A spoken description of a face, for the live region and cell names. */
export function describeFace(id: string): string {
  if (!id) return "Initials";
  const named = presetName(id);
  if (named) return `${named} portrait`;
  const t = parseFace(id);
  if (!t) return "Current face";
  const hair =
    t.top === 0 ? "no hair" : t.top >= 11 ? axisNames.top[t.top].toLowerCase() : `${axisNames.hc[t.hc].toLowerCase()} ${axisNames.top[t.top].toLowerCase()} hair`;
  const glasses = t.gl ? axisNames.gl[t.gl].toLowerCase() : "no glasses";
  return `Your own face: ${hair}, ${axisNames.sk[t.sk].toLowerCase()} skin, ${glasses}, ${axisNames.ex[t.ex].toLowerCase()}`;
}

/** Head and shoulders for the stage and seats; hair, face and shirt band at 48px and below. */
export const crops = { full: "6 6 268 268", tight: "24 8 232 232" };

const svgCache = new Map<string, string>();
/** The face as an SVG data URI, cropped to `view`. An `<img>` keeps each face's gradient ids to itself. */
export function faceSrc(t: Face, view: string): string {
  const key = faceId(t) + view;
  const hit = svgCache.get(key);
  if (hit) return hit;
  const [eyes, eyebrows, mouth] = expressionVariants[t.ex];
  const slot: Record<string, string> = {
    clothes: parts.clothes.shirtCrewNeck,
    mouth: parts.mouth[mouth],
    nose: parts.nose.default,
    eyes: parts.eyes[eyes],
    eyebrows: parts.eyebrows[eyebrows],
    top: t.top ? parts.top[topVariants[t.top]!] : "",
    facialHair: t.fh ? parts.facialHair[facialHairVariants[t.fh]!] : "",
    accessories: t.gl ? parts.accessories[glassesVariants[t.gl]!] : "",
  };
  const color: Record<string, string> = {
    skin: skinColors[t.sk],
    hair: hairColors[t.hc],
    facialHair: hairColors[t.hc],
    clothes: shirtColors[t.cl],
    hat: shirtColors[t.cl],
    accessories: "#5199e4",
  };
  const body = canvas.replace(/\{(\w+)\}/g, (_, k: string) => slot[k] ?? color[k]).replace(/\{(\w+)\}/g, (_, k: string) => color[k]);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}" fill="none">${body}</svg>`;
  const src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  svgCache.set(key, src);
  return src;
}

/**
 * The disc rule, one for every face surface. The hue comes from the face id
 * (the name for initials) through eight hues that skip 10 to 50 degrees, where
 * skin and hair live. Light hair darkens the disc so the head does not melt in.
 */
export const discHues = [150, 175, 200, 225, 250, 275, 305, 335];
export function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
export const discHue = (id: string | undefined, name: string) => discHues[hash32(id || name || "?") % discHues.length];
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}
export const discLightness = (t: Face | null) => (t && t.top && luminance(hairColors[t.hc]) > 0.62 ? 56 : 72);
