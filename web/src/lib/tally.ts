/** Kinds of poker result. No mean of the deck: a split is named, not averaged. */
export type ResultKind = "Consensus" | "One vote" | "Tie" | "Spread" | "No consensus" | "No numbers" | "No votes";

export type Tally = {
  kind: ResultKind;
  /** Cards played. */
  n: number;
  unsure: number;
  coffee: number;
  /** Voter ids with no card. */
  missing: string[];
  /** Per face; no prototype, so a face named "toString" is only a face. */
  counts: Record<string, number>;
  /** Every non-special face in one order for every view: the deck's, then off-deck faces by label. */
  faces: string[];
  /** Eligible voters. */
  voters: number;
  /** Most-picked cards, in deck order. */
  modes: string[];
  /** Count on each mode. */
  top: number;
  lo: string | null;
  hi: string | null;
};

const SPECIALS = new Set(["?", "coffee"]);

/** The voters a viewer sees, then anyone else who cast a revealed ballot. */
export const ballotIds = (votes: Record<string, string | null | undefined>, voterIds: string[]) => [
  ...new Set([...voterIds, ...Object.keys(votes).filter((id) => votes[id])]),
];

/** A card's numeric value: "½" is 0.5, "8" is 8, "M", "∞" or "" is NaN. */
export const cardNumber = (card: string): number => (card === "½" ? 0.5 : card.trim() === "" ? NaN : Number(card));

/**
 * One result model for the room and its shared screen. Unanimous ballots (2+
 * cards, no ? or coffee) are Consensus, whoever is missing; anything else
 * names the split.
 * "?" is unsure and "coffee" is a break: counted apart. Every other deck card
 * (T-shirt sizes, "½") is a card, ordered by the deck; nothing is parsed or
 * averaged. A played value off the deck is its own card, after the deck's, by label.
 * One card played is "One vote", never Consensus. Nobody played a card: "No
 * votes"; only ? or coffee: "No numbers". An empty vote counts as missing.
 * Two or more cards with no card played twice is a "Spread", not a Tie.
 *
 * Callers pass the eligible voters they see (spectators excluded, link guests
 * who can vote included); every revealed ballot counts too, so a viewer whose
 * roster has lost a voter tallies the same round as everyone else.
 */
export function tally(votes: Record<string, string | null | undefined>, voterIds: string[], deck: string[]): Tally {
  const ids = ballotIds(votes, voterIds);
  const played = ids.flatMap((id) => (votes[id] ? [votes[id]] : []));
  const missing = ids.filter((id) => !votes[id]);
  // Deck order, then cards off the deck by label: never by who voted first.
  const cards = [...new Set([...deck, ...[...played].sort()])].filter((v) => !SPECIALS.has(v));
  const counts: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const v of cards) {
    const c = played.filter((p) => p === v).length;
    if (c) counts[v] = c;
  }
  const unsure = played.filter((v) => v === "?").length;
  const coffee = played.filter((v) => v === "coffee").length;
  const base = { n: played.length, voters: ids.length, unsure, coffee, missing, counts, faces: cards };
  const onDeck = cards.filter((v) => counts[v]);
  if (!onDeck.length) return { ...base, kind: played.length ? "No numbers" : "No votes", modes: [], top: 0, lo: null, hi: null };
  const top = Math.max(...onDeck.map((v) => counts[v]));
  const modes = onDeck.filter((v) => counts[v] === top);
  const lo = onDeck[0];
  const hi = onDeck[onDeck.length - 1];
  const oneCard = lo === hi && !unsure && !coffee;
  // From the ballots alone, as the server decides it: who else is on a
  // viewer's roster never changes the badge; a missing voter is the note's.
  const kind: ResultKind =
    played.length === 1
      ? "One vote"
      : oneCard
        ? "Consensus"
        : modes.length > 1
            ? top === 1
              ? "Spread"
              : "Tie"
            : "No consensus";
  return { ...base, kind, modes, top, lo, hi };
}

const listNames = (a: string[]) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

/**
 * Two decimals, no trailing zeros, a half as its card: 5, 5.2, 1.17, ½. More
 * decimals when two would round outside lo..hi, so a stat stays in its lane.
 */
const fmt = (x: number, lo = -Infinity, hi = Infinity) => {
  if (x === 0.5) return "½";
  let d = 2;
  let v = Math.round(x * 100) / 100;
  while ((v < lo || v > hi) && d < 8) v = Math.round(x * 10 ** ++d) / 10 ** d;
  // Too small or too large to round in place: twelve significant digits, or x itself when those leave the lane.
  if (!(v < lo || v > hi || !Number.isFinite(v))) return String(v);
  const t = Number(x.toPrecision(12));
  return t < lo || t > hi ? String(x) : String(t);
};

export type ResultStats = {
  /** "No numeric votes", or null when the stats show. */
  headline: string | null;
  /** Most, Median, Mean, Min, Max, in that order; empty when a headline shows. Min and Max are face labels. */
  stats: { label: string; value: string }[];
  /** The most-voted card (the lower one on a tie), for the big face card. */
  card: string | null;
  /** What the math left out: "1 coffee · 1 unsure · no card from Rafael". */
  note: string;
  /** For a screen reader: "Most 5, 3 of 5 votes. Median 5, mean 5.2, min 3, max 8." */
  sentence: string;
};

/** Shewchuk's exact summation (Python's math.fsum): the correctly rounded sum of xs, whatever the cancellation. */
function exactSum(xs: number[]) {
  const p: number[] = [];
  for (let x of xs) {
    let i = 0;
    for (let j = 0; j < p.length; j++) {
      let y = p[j];
      if (Math.abs(x) < Math.abs(y)) [x, y] = [y, x];
      const h = x + y;
      const l = y - (h - x);
      if (l) p[i++] = l;
      x = h;
    }
    p.length = i;
    p.push(x);
  }
  let n = p.length;
  let h = n ? p[--n] : 0;
  let l = 0;
  while (n > 0) {
    const x = h;
    const y = p[--n];
    h = x + y;
    l = y - (h - x);
    if (l) break;
  }
  // Round half to even when the dropped partials sit exactly between two doubles.
  if (n > 0 && ((l < 0 && p[n - 1] < 0) || (l > 0 && p[n - 1] > 0))) {
    const y = l * 2;
    const x = h + y;
    if (y === x - h) h = x;
  }
  return h;
}

/**
 * The mean when the direct sum overflows: every card is scaled by one power
 * of two so the exact sum cannot overflow, summed exactly, divided by the
 * count, and scaled back. Scaling loses only subnormal digits.
 */
export function compensatedMean(nums: number[]) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of nums) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  const k = Math.max(hi, -lo) >= 2 ** 1022 ? Math.ceil(Math.log2(nums.length)) + 30 : 0;
  const n = nums.length;
  const xs = nums.map((x) => x * 2 ** -k);
  const m = exactSum(xs) / n;
  // k leaves room for the split below. Rounding the sum and then the quotient can miss by an ulp: add back the exact remainder, n * m split to stay exact (n < 2^26).
  const c = 134217729 * m;
  const mh = c - (c - m);
  const mean = (m + exactSum([...xs, -mh * n, -(m - mh) * n]) / n) * 2 ** k;
  // The mean of the cards is never outside them.
  return Math.min(hi, Math.max(lo, mean));
}

/**
 * The result as labeled stats over numeric cards only. "?", coffee and
 * missing voters stay out of the math and are named in the note. An
 * `ordinal` deck reports Most and its range (Min, Max in deck order), never
 * a median or mean. One number played (a unanimous round included) is Most
 * alone; Median, Mean, Min and Max show only when the numbers differ.
 */
export function resultStats(r: Tally, name: (id: string) => string = (id) => id, ordinal = false): ResultStats {
  const nums = Object.entries(r.counts)
    .flatMap(([v, c]) => (Number.isFinite(cardNumber(v)) ? Array<number>(c).fill(cardNumber(v)) : []))
    .sort((a, b) => a - b);
  const note = [r.coffee && `${r.coffee} coffee`, r.unsure && `${r.unsure} unsure`, r.missing.length && `no card from ${listNames(r.missing.map(name))}`]
    .filter(Boolean)
    .join(" · ");
  // Most is over every card played, numeric or not, in deck order: the same cards the hero shows.
  const card = r.modes[0] ?? null;
  const spread = r.modes.length > 1 && r.top === 1;
  const most = spread ? "No repeats" : r.modes.length > 1 ? `${r.modes.join(" / ")} (${r.top} each)` : `${card} (${r.top} of ${r.n})`;
  const mostSay = spread ? "No repeats." : r.modes.length > 1 ? `Most ${r.modes.join(" / ")}, ${r.top} votes each.` : `Most ${card}, ${r.top} of ${r.n} votes.`;
  if (!nums.length || ordinal) {
    if (!card) return { headline: "No numeric votes", stats: [], card: null, note, sentence: "No numeric votes." };
    if (!ordinal || r.lo === r.hi) return { headline: null, stats: [{ label: "Most", value: most }], card, note, sentence: mostSay };
    const range = [{ label: "Min", value: r.lo! }, { label: "Max", value: r.hi! }];
    return { headline: null, stats: [{ label: "Most", value: most }, ...range], card, note, sentence: `${mostSay} Min ${r.lo}, max ${r.hi}.` };
  }
  const allNumeric = nums.length === Object.values(r.counts).reduce((a, b) => a + b, 0);
  const mid = nums.length >> 1;
  // The sum when it is finite, else halves or a running mean, so huge cards never overflow.
  const pair = nums[mid - 1] + nums[mid];
  const median = nums.length % 2 ? nums[mid] : Number.isFinite(pair) ? pair / 2 : nums[mid - 1] / 2 + nums[mid] / 2;
  const lo = nums[0];
  const hi = nums[nums.length - 1];
  if (lo === hi && allNumeric) return { headline: null, stats: [{ label: "Most", value: most }], card, note, sentence: mostSay };
  const sum = nums.reduce((a, x) => a + x, 0);
  const mean = Number.isFinite(sum) ? sum / nums.length : compensatedMean(nums);
  // An endpoint is the card played, as its face reads (0.125, never 0.13), first in face order.
  const face = (x: number) => r.faces.find((v) => r.counts[v] && cardNumber(v) === x)!;
  // A value no rounding keeps in the lane is clamped to the nearer end's face.
  const inLane = (x: number) => {
    const v = fmt(x, lo, hi);
    const n = cardNumber(v);
    return n >= lo && n <= hi ? v : n > hi ? face(hi) : face(lo);
  };
  const stats = [
    { label: "Most", value: most },
    { label: "Median", value: inLane(median) },
    { label: "Mean", value: inLane(mean) },
    ...(lo === hi
      ? []
      : [
          { label: "Min", value: face(lo) },
          { label: "Max", value: face(hi) },
        ]),
  ];
  const rest = stats.slice(1).map((x, k) => `${k ? x.label.toLowerCase() : x.label} ${x.value}`).join(", ");
  return { headline: null, stats, card, note, sentence: `${mostSay} ${rest}.` };
}
