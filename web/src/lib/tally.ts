/** Kinds of poker result. No mean of the deck: a split is named, not averaged. */
export type ResultKind = "Consensus" | "One vote" | "Not everyone voted" | "Tie" | "No consensus" | "No numbers" | "No votes";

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

/**
 * One result model for the room and its shared screen. Unanimous (2+ voters,
 * nobody missing, no ? or coffee) is Consensus; anything else names the split.
 * "?" is unsure and "coffee" is a break: counted apart. Every other deck card
 * (T-shirt sizes, "½") is a card, ordered by the deck; nothing is parsed or
 * averaged. A played value off the deck is its own card, after the deck's.
 * A room of one is "One vote", never Consensus. Nobody played a card: "No
 * votes"; only ? or coffee: "No numbers". An empty vote counts as missing.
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
            ? "Tie"
            : "No consensus";
  return { ...base, kind, modes, top, lo, hi };
}

const listNames = (a: string[]) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

/** One decimal, no trailing ".0": 5, 5.2. */
const fmt = (x: number) => String(Math.round(x * 10) / 10);

export type ResultStats = {
  /** "Everyone voted 5", "No numeric votes", or null when the stats show. */
  headline: string | null;
  /** Median, Mean, Min, Max, in that order; empty when a headline shows. */
  stats: { label: string; value: string }[];
  /** The deck card nearest the median, for the big face card. */
  card: string | null;
  /** What the math left out: "1 coffee · 1 unsure · no card from Rafael". */
  note: string;
  /** One sentence for a screen reader: "Median 5, mean 5.2, min 3, max 8." */
  sentence: string;
};

/**
 * The result as labeled stats over numeric cards only. "?", coffee and
 * missing voters stay out of the math and are named in the note.
 */
export function resultStats(r: Tally, deck: string[], name: (id: string) => string = (id) => id): ResultStats {
  const nums = Object.entries(r.counts)
    .flatMap(([v, c]) => (v.trim() !== "" && Number.isFinite(Number(v)) ? Array<number>(c).fill(Number(v)) : []))
    .sort((a, b) => a - b);
  const note = [r.coffee && `${r.coffee} coffee`, r.unsure && `${r.unsure} unsure`, r.missing.length && `no card from ${listNames(r.missing.map(name))}`]
    .filter(Boolean)
    .join(" · ");
  if (!nums.length) return { headline: "No numeric votes", stats: [], card: null, note, sentence: "No numeric votes." };
  const mid = nums.length >> 1;
  const median = nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  const deckNums = deck.filter((v) => Number.isFinite(Number(v)) && v.trim() !== "");
  const card = deckNums.reduce<string | null>((best, v) => (best === null || Math.abs(Number(v) - median) < Math.abs(Number(best) - median) ? v : best), null) ?? fmt(median);
  if (nums[0] === nums[nums.length - 1] && !note) {
    const headline = `Everyone voted ${fmt(nums[0])}`;
    return { headline, stats: [], card, note, sentence: `${headline}.` };
  }
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  const stats = [
    { label: "Median", value: fmt(median) },
    { label: "Mean", value: fmt(mean) },
    { label: "Min", value: fmt(nums[0]) },
    { label: "Max", value: fmt(nums[nums.length - 1]) },
  ];
  return { headline: null, stats, card, note, sentence: stats.map((x, k) => `${k ? x.label.toLowerCase() : x.label} ${x.value}`).join(", ") + "." };
}
