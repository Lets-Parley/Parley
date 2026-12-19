/**
 * Scenarios and heads shared by throw.test.ts and the contact sweep
 * (throwSweep.ts), so both measure the same rooms. DOM-free: heads are the
 * numbers the stage's measure() produces in the browser.
 */
import type { Flick, Head } from "./throw";

export function mulberry(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ev = (id: string, from: string, to: string) => ({ id, from, to, emote: "heart" });

// The 390 standup, measured in the browser: felt 16..374 x 16..324, rail 6,
// heads of radius 23, a two-disc cap. Clips: x 22..368, top 22.
export const SEATS: Record<string, [number, number]> = { carrie: [66.8, 123], kyle: [152.3, 123], yolanda: [237.8, 123], derek: [323.3, 123], meghan: [66.8, 223] };
// Under 760px the stage gives no head a `sky`: flights stay under the felt's clip.
export const seat = (id: string): Head => ({ cx: SEATS[id][0], cy: SEATS[id][1], r: 23, w: 390, fall: 318, top: 22, cap: 2, xmin: 22, xmax: 368 });

// The poker table at 1440x900, six seats round the ellipse: the felt's clip at y 236 (rail
// included), x 26..1414; heads of radius 23. Chrome sits over the felt (the room's top bar, the
// story strip): its lowest edge, `sky`, is 30px above the felt, at 196. You sit at the bottom
// center; Meghan's resting spot (y 240) is over the felt's clip, so a disc rests on her at the
// clip's ceiling, 236 + 19 = 255. Yolanda rests at 345 - 44 = 301. No center may go above 196 + 19 = 215.
export const TABLE: Record<string, [number, number]> = { you: [683, 527], meghan: [683, 284], yolanda: [135, 345] };
export const at1440 = (id: string): Head => ({ cx: TABLE[id][0], cy: TABLE[id][1], r: 23, w: 1440, fall: 605, top: 236, xmin: 26, xmax: 1414, sky: 196 });

/** Four discs at `to` from the 1440 seats, as the 390 sweeps throw them. */
export const SEATS1440: Record<string, [number, number]> = { you: [683, 527], topC: [683, 284], TL: [400, 292], TR: [966, 292], L: [135, 345], R: [1305, 345], BL: [300, 500], BR: [1066, 500] };
export const seat1440 = (id: string): Head => ({ cx: SEATS1440[id][0], cy: SEATS1440[id][1], r: 23, w: 1440, fall: 605, top: 236, xmin: 26, xmax: 1414, sky: 196 });

/** Seeded arrivals at `to`: four within 3 ticks of each other (tight), or 3 to 7 up to 90 ticks apart (staggered); one in four placed. */
export function arrivals(seed: number, to: string, staggered: boolean) {
  const ids = Object.keys(SEATS), pick = mulberry(seed * 7919 + (staggered ? 1 : 0));
  const n = staggered ? 3 + Math.floor(pick() * 5) : 4;
  const from = Array.from({ length: n }, () => ids[Math.floor(pick() * ids.length)]);
  let t = 0;
  const ticks = from.map(() => (t += Math.floor(pick() * (staggered ? 91 : 4))));
  const how = from.map(() => (pick() < 0.25 ? "place" : "fly") as "fly" | "place");
  return [seed, to, from, ticks, how] as const;
}

/**
 * One run: discs thrown at `to` on given ticks, each from a head in `heads`
 * ("?" is another seat drawn from the seed's stream up front, as the 390 sweep
 * does), stepped for `frames` ticks. The seed also feeds every launch.
 */
export type Scenario = {
  id: string;
  group: string;
  seed: number;
  to: string;
  heads: (id: string) => Head;
  /** Every id the scenario may draw "?" from. */
  seats: string[];
  throws: { tick: number; from: string; how: "fly" | "place"; flick?: Flick }[];
  frames: number;
  /** An upward throw whose apex and rebound the sweep measures (#1409). */
  up?: boolean;
};

const burst = (group: string, seed: number, to: string, from: string[], ticks: number[], how: ("fly" | "place")[] = from.map(() => "fly" as const)): Scenario => ({
  id: `${group}:${seed}@${to}`, group, seed, to, heads: seat, seats: Object.keys(SEATS), frames: 900,
  throws: from.map((f, i) => ({ tick: ticks[i], from: f, how: how[i] })),
});

const fromArrivals = (group: string, seed: number, to: string, staggered: boolean) => {
  const [, , from, ticks, how] = arrivals(seed, to, staggered);
  return burst(`${group}${staggered ? "-staggered" : ""}`, seed, to, [...from], [...ticks], [...how]);
};

/** The 390 bursts throw.test.ts sweeps: a self emote then three from other seats, and edge to edge. */
export function bursts390(): Scenario[] {
  const out: Scenario[] = [];
  for (const seed of [1, 7, 1162, 1434, 1795]) {
    for (const to of Object.keys(SEATS)) out.push(burst("390-sweep", seed, to, [to, "?", "?", "?"], [0, 1, 2, 3]));
    out.push({ ...burst("390-sweep", seed, "carrie", ["derek"], [0]), id: `390-sweep:${seed}@derek>carrie`, frames: 600 });
  }
  return out;
}

/**
 * The right-rail seat's bursts from #1409. 5719 was pinned in the old engine's tests;
 * 337, 482 and 596 are not, so they are the tight-arrivals draw at Derek, the
 * seat beside the right rail (an assumption: the issue gives seeds, not rooms).
 */
export function named390(): Scenario[] {
  return [
    burst("390-named", 5719, "derek", ["yolanda", "meghan", "kyle", "carrie"], [1, 3, 4, 5], ["fly", "fly", "place", "fly"]),
    ...[337, 482, 596].map((s) => fromArrivals("390-named", s, "derek", false)),
  ];
}

/**
 * Seeds an older engine pinned as regressions (rail bounces, pushes, a drop onto the seat in one frame).
 * Their trajectories are the old engine's, so they are kept as scenarios held to the sweep's invariants.
 */
export function pinned(): Scenario[] {
  return [
    burst("pinned", 3846, "carrie", ["meghan", "meghan", "derek", "kyle"], [1, 4, 6, 8], ["fly", "place", "fly", "fly"]),
    burst("pinned", 7043, "derek", ["yolanda", "yolanda", "meghan", "meghan"], [0, 3, 3, 3], ["fly", "fly", "place", "fly"]),
    burst("pinned", 11255, "carrie", ["kyle", "yolanda", "yolanda", "yolanda"], [34, 62, 65, 86]),
    ...[128, 6643, 9556].map((s) => fromArrivals("pinned", s, "derek", false)),
    // A flight tagged free under R's seat line that then landed in the cup, and was never flicked off (#1507).
    { ...bursts1440(21).find((s) => s.id === "1440-burst:21@R")!, id: "pinned:1440-21@R", group: "pinned" },
    { id: "pinned:16@topC", group: "pinned", seed: 16, to: "topC", heads: seat1440, seats: Object.keys(SEATS1440), frames: 1200, throws: [{ tick: 2, from: "L", how: "place" }, { tick: 3, from: "you", how: "fly" }, { tick: 3, from: "you", how: "fly" }, { tick: 6, from: "you", how: "place" }] },
  ];
}

/** Seeded arrivals at every 390 seat, tight and staggered. */
export function arrivals390(seeds: number): Scenario[] {
  const out: Scenario[] = [];
  for (const staggered of [false, true]) for (let s = 1; s <= seeds; s++) for (const to of Object.keys(SEATS)) out.push(fromArrivals("390-arrivals", s, to, staggered));
  return out;
}

/** throw.test.ts's 1440 jump sweep: four discs at every seat, one in four placed. */
export function bursts1440(seeds: number): Scenario[] {
  const ids = Object.keys(SEATS1440), out: Scenario[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    for (const to of ids) {
      const pick = mulberry(seed * 7919);
      const from = Array.from({ length: 4 }, () => ids[Math.floor(pick() * ids.length)]);
      let t = 0;
      const ticks = from.map(() => (t += Math.floor(pick() * 4)));
      const how = from.map(() => (pick() < 0.25 ? "place" : "fly") as "fly" | "place");
      out.push({ id: `1440-burst:${seed}@${to}`, group: "1440-burst", seed, to, heads: seat1440, seats: ids, frames: 1200, throws: from.map((f, i) => ({ tick: ticks[i], from: f, how: how[i] })) });
    }
  }
  return out;
}

/** A throw up from the bottom center at 1440 (the room's clip and sky), seeds 1 to 5. */
export function up1440(): Scenario[] {
  const out: Scenario[] = [];
  for (const to of ["yolanda", "meghan"]) for (const seed of [1, 2, 3, 4, 5]) {
    out.push({ id: `1440-up:${seed}@${to}`, group: "1440-up", seed, to, heads: at1440, seats: Object.keys(TABLE), frames: 1200, throws: [{ tick: 0, from: "you", how: "fly" }] });
  }
  return out;
}

/** #1409: at 390x844 the thrower sits in the bottom row (Meghan) and the target is above. */
export function up390(): Scenario[] {
  const out: Scenario[] = [];
  for (const to of ["carrie", "kyle"]) for (const seed of [1, 2, 3, 4, 5]) {
    out.push({ ...burst("390-up", seed, to, ["meghan"], [0]), id: `390-up:${seed}@${to}`, frames: 600, up: true });
  }
  return out;
}

/** The same upward throw across the table: from Meghan (bottom left) to Yolanda and Derek, so it flies 171 and 257px sideways under the same 32px of headroom. Not `up`: the #1409 scenarios stay ten. */
export function up390Far(): Scenario[] {
  const out: Scenario[] = [];
  for (const to of ["yolanda", "derek"]) for (const seed of [1, 2, 3, 4, 5]) {
    out.push({ ...burst("390-up-far", seed, to, ["meghan"], [0]), id: `390-up-far:${seed}@${to}`, frames: 600 });
  }
  return out;
}

/** Twelve discs, one a tick, from a seeded mix of seats: the frame-time burst. */
export function cost(): Scenario[] {
  const pickFrom = (ids: string[], seed: number, n: number) => { const p = mulberry(seed); return Array.from({ length: n }, () => ids[Math.floor(p() * ids.length)]); };
  const ids390 = Object.keys(SEATS), ids1440 = Object.keys(SEATS1440);
  return [
    { id: "cost-390", group: "cost", seed: 12, to: "derek", heads: seat, seats: ids390, frames: 900, throws: pickFrom(ids390, 12, 12).map((from, i) => ({ tick: i, from, how: "fly" as const })) },
    { id: "cost-1440", group: "cost", seed: 12, to: "topC", heads: seat1440, seats: ids1440, frames: 1200, throws: pickFrom(ids1440, 12, 12).map((from, i) => ({ tick: i, from, how: "fly" as const })) },
  ];
}

/**
 * #1521: one flown disc per flick, `ang` {-15, -8, 0, 8, 15} x `spd` {75, 100, 130} x seat pair x seeds 1 to 3. At 390 the
 * #1409 upward pairs (Meghan to Carrie, Kyle) and the far one (to Derek), plus two level throws; at 1440 the upward throws
 * from the bottom center, one across the table, and one diagonal down.
 */
export function flicks(): Scenario[] {
  const sets = [
    { group: "flick-390", heads: seat, seats: Object.keys(SEATS), frames: 600, pairs: [["meghan", "carrie"], ["meghan", "kyle"], ["meghan", "derek"], ["derek", "carrie"], ["kyle", "yolanda"]] },
    { group: "flick-1440", heads: seat1440, seats: Object.keys(SEATS1440), frames: 1200, pairs: [["you", "topC"], ["you", "L"], ["L", "R"], ["TR", "BL"]] },
  ];
  const out: Scenario[] = [];
  for (const { group, heads, seats, frames, pairs } of sets) for (const [from, to] of pairs) for (const ang of [-15, -8, 0, 8, 15]) for (const spd of [75, 100, 130]) for (const seed of [1, 2, 3]) {
    out.push({ id: `${group}:${seed}@${from}>${to}:${ang}/${spd}`, group, seed, to, heads, seats, frames, throws: [{ tick: 0, from, how: "fly", flick: { ang, spd } }] });
  }
  // Obstacles: a 125% flick at +-15 degrees onto a head already holding a resting disc, and toward a side rail.
  const hard = [
    { room: "390", heads: seat, seats: Object.keys(SEATS), frames: 600, held: [["derek", "carrie"], ["meghan", "kyle"]], rail: [["kyle", "carrie"], ["yolanda", "derek"]] },
    { room: "1440", heads: seat1440, seats: Object.keys(SEATS1440), frames: 1200, held: [["L", "R"], ["you", "L"]], rail: [["topC", "L"], ["topC", "R"]] },
  ];
  for (const { room, heads, seats, frames, held, rail } of hard) for (const ang of [-15, 15]) for (const seed of [1, 2, 3]) {
    const flick = { ang, spd: 125 };
    for (const [from, to] of held) out.push({ id: `flick-held-${room}:${seed}@${from}>${to}:${ang}`, group: `flick-held-${room}`, seed, to, heads, seats, frames,
      throws: [{ tick: 0, from: to, how: "place" }, { tick: 60, from, how: "fly", flick }] });
    for (const [from, to] of rail) out.push({ id: `flick-rail-${room}:${seed}@${from}>${to}:${ang}`, group: `flick-rail-${room}`, seed, to, heads, seats, frames, throws: [{ tick: 0, from, how: "fly", flick }] });
  }
  return out;
}

/** Everything the sweep and its test run, `seeds` sizing the seeded sweeps. */
export function scenarios(seeds = 12): Scenario[] {
  return [...bursts390(), ...named390(), ...pinned(), ...arrivals390(seeds), ...bursts1440(seeds), ...up1440(), ...up390(), ...up390Far(), ...flicks()];
}

/** One flown disc at each 390 seat from each seat (itself included), seeds 1 to 6: the lone arrivals #1505's pass bar is read on. Not in `scenarios()`. */
export function lone390(): Scenario[] {
  const ids = Object.keys(SEATS), out: Scenario[] = [];
  for (const to of ids) for (const from of ids) for (let seed = 1; seed <= 6; seed++)
    out.push({ id: `lone:${seed}@${from}>${to}`, group: "lone", seed, to, heads: seat, seats: ids, frames: 400, throws: [{ tick: 0, from, how: "fly" }] });
  return out;
}
