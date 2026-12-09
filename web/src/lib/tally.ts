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

/** The one-line summary: "All 4 on 5", or "2 on 3 · spread 3 to 8 · 1 coffee · no card from Ana". */
export function resultLine(r: Tally, name: (id: string) => string = (id) => id): string {
  if (r.voters === 0) return "Nobody can vote";
  if (r.kind === "Consensus") return `All ${r.n} on ${r.modes[0]}`;
  if (r.kind === "One vote") return `1 on ${r.modes[0]}`;
  const parts: string[] = [];
  if (r.modes.length) parts.push(r.modes.map((m) => `${r.top} on ${m}`).join(", "));
  if (r.lo !== r.hi) parts.push(`spread ${r.lo} to ${r.hi}`);
  const specials = [r.unsure && `${r.unsure} unsure`, r.coffee && `${r.coffee} coffee`].filter(Boolean).join(", ");
  if (specials) parts.push(specials);
  if (r.missing.length) parts.push(`no card from ${listNames(r.missing.map(name))}`);
  const line = parts.join(" · ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
