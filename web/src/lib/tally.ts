/** Kinds of poker result. No mean of the deck: a split is named, not averaged. */
export type ResultKind = "Consensus" | "One vote" | "Not everyone voted" | "Tie" | "Spread" | "No consensus" | "No numbers" | "No votes";

export type Tally = {
  kind: ResultKind;
  /** Cards played. */
  n: number;
  unsure: number;
  coffee: number;
  /** Voter ids with no card. */
  missing: string[];
  counts: Record<string, number>;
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

/** A card's numeric value: "½" is 0.5, "8" is 8, "M", "∞" or "" is NaN. */
export const cardNumber = (card: string): number => (card === "½" ? 0.5 : card.trim() === "" ? NaN : Number(card));

/**
 * One result model for the room and its shared screen. Unanimous (2+ voters,
 * nobody missing, no ? or coffee) is Consensus; anything else names the split.
 * "?" is unsure and "coffee" is a break: counted apart. Every other deck card
 * (T-shirt sizes, "½") is a card, ordered by the deck; nothing is parsed or
 * averaged. A played value off the deck is its own card, after the deck's.
 * A room of one is "One vote", never Consensus. Nobody played a card: "No
 * votes"; only ? or coffee: "No numbers". An empty vote counts as missing.
 * Two or more cards with no card played twice is a "Spread", not a Tie.
 *
 * Callers pass only eligible voters: spectators are excluded, and link guests
 * who can vote are included.
 */
export function tally(votes: Record<string, string | null | undefined>, voterIds: string[], deck: string[]): Tally {
  const played = voterIds.flatMap((id) => (votes[id] ? [votes[id]] : []));
  const missing = voterIds.filter((id) => !votes[id]);
  const cards = [...new Set([...deck, ...played])].filter((v) => !SPECIALS.has(v));
  const counts: Record<string, number> = {};
  for (const v of played) if (!SPECIALS.has(v)) counts[v] = (counts[v] ?? 0) + 1;
  const unsure = played.filter((v) => v === "?").length;
  const coffee = played.filter((v) => v === "coffee").length;
  const base = { n: played.length, voters: voterIds.length, unsure, coffee, missing, counts };
  const onDeck = cards.filter((v) => counts[v]);
  if (!onDeck.length) return { ...base, kind: played.length ? "No numbers" : "No votes", modes: [], top: 0, lo: null, hi: null };
  const top = Math.max(...onDeck.map((v) => counts[v]));
  const modes = onDeck.filter((v) => counts[v] === top);
  const lo = onDeck[0];
  const hi = onDeck[onDeck.length - 1];
  const oneCard = lo === hi && !unsure && !coffee;
  const kind: ResultKind =
    voterIds.length === 1
      ? "One vote"
      : oneCard && !missing.length
        ? "Consensus"
        : oneCard
          ? "Not everyone voted"
          : modes.length > 1
            ? top === 1
              ? "Spread"
              : "Tie"
            : "No consensus";
  return { ...base, kind, modes, top, lo, hi };
}

const listNames = (a: string[]) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

/** Two decimals, no trailing zeros, a half as its card: 5, 5.2, 1.17, ½. */
const fmt = (x: number) => (x === 0.5 ? "½" : String(Math.round(x * 100) / 100));

export type ResultStats = {
  /** "Everyone voted 5", "No numeric votes", or null when the stats show. */
  headline: string | null;
  /** Most, Median, Mean, Min, Max, in that order; empty when a headline shows. */
  stats: { label: string; value: string }[];
  /** The most-voted card (the lower one on a tie), for the big face card. */
  card: string | null;
  /** What the math left out: "1 coffee · 1 unsure · no card from Rafael". */
  note: string;
  /** For a screen reader: "Most 5, 3 of 5 votes. Median 5, mean 5.2, min 3, max 8." */
  sentence: string;
};

/**
 * The result as labeled stats over numeric cards only. "?", coffee and
 * missing voters stay out of the math and are named in the note. An
 * `ordinal` deck reports Most and its range (Min, Max in deck order), never
 * a median or mean. Min and Max show only when they differ.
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
    if (r.top === r.n && !note) return { headline: `Everyone voted ${card}`, stats: [], card, note, sentence: `Everyone voted ${card}.` };
    if (!ordinal || r.lo === r.hi) return { headline: null, stats: [{ label: "Most", value: most }], card, note, sentence: mostSay };
    const range = [{ label: "Min", value: r.lo! }, { label: "Max", value: r.hi! }];
    return { headline: null, stats: [{ label: "Most", value: most }, ...range], card, note, sentence: `${mostSay} Min ${r.lo}, max ${r.hi}.` };
  }
  const allNumeric = nums.length === Object.values(r.counts).reduce((a, b) => a + b, 0);
  const mid = nums.length >> 1;
  const median = nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  if (nums[0] === nums[nums.length - 1] && allNumeric && !note) {
    const headline = `Everyone voted ${card}`;
    return { headline, stats: [], card, note, sentence: `${headline}.` };
  }
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  const stats = [
    { label: "Most", value: most },
    { label: "Median", value: fmt(median) },
    { label: "Mean", value: fmt(mean) },
    ...(nums[0] === nums[nums.length - 1]
      ? []
      : [
          { label: "Min", value: fmt(nums[0]) },
          { label: "Max", value: fmt(nums[nums.length - 1]) },
        ]),
  ];
  const rest = stats.slice(1).map((x, k) => `${k ? x.label.toLowerCase() : x.label} ${x.value}`).join(", ");
  return { headline: null, stats, card, note, sentence: `${mostSay} ${rest}.` };
}
