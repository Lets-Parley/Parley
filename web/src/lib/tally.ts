/** Kinds of poker result. No mean of the deck: a split is named, not averaged. */
export type ResultKind = "Consensus" | "Not everyone voted" | "Tie" | "No consensus" | "No numbers";

export type Tally = {
  kind: ResultKind;
  /** Cards played. */
  n: number;
  unsure: number;
  coffee: number;
  /** Voter ids with no card. */
  missing: string[];
  counts: Record<string, number>;
  /** Most-picked numeric cards, in deck order. */
  modes: string[];
  /** Count on each mode. */
  top: number;
  lo: string | null;
  hi: string | null;
};

/**
 * One result model for the room and its shared screen. Unanimous (2+ voters,
 * nobody missing, no ? or coffee) is Consensus; anything else names the split.
 * "?" is unsure and "coffee" is a break: counted apart, never as numbers.
 */
export function tally(votes: Record<string, string | null | undefined>, voterIds: string[], deck: string[]): Tally {
  const nums = deck.filter((v) => v.trim() !== "" && !Number.isNaN(Number(v)));
  const played = voterIds.flatMap((id) => (votes[id] == null ? [] : [votes[id]]));
  const missing = voterIds.filter((id) => votes[id] == null);
  const counts: Record<string, number> = {};
  for (const v of played) if (nums.includes(v)) counts[v] = (counts[v] ?? 0) + 1;
  const unsure = played.filter((v) => v === "?").length;
  const coffee = played.filter((v) => v === "coffee").length;
  const base = { n: played.length, unsure, coffee, missing, counts };
  const onDeck = nums.filter((v) => counts[v]);
  if (!onDeck.length) return { ...base, kind: "No numbers", modes: [], top: 0, lo: null, hi: null };
  const top = Math.max(...onDeck.map((v) => counts[v]));
  const modes = onDeck.filter((v) => counts[v] === top);
  const lo = onDeck[0];
  const hi = onDeck[onDeck.length - 1];
  const oneCard = lo === hi && !unsure && !coffee;
  const kind: ResultKind =
    oneCard && !missing.length && played.length >= 2 ? "Consensus" : oneCard ? "Not everyone voted" : modes.length > 1 ? "Tie" : "No consensus";
  return { ...base, kind, modes, top, lo, hi };
}

const listNames = (a: string[]) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

/** The one-line summary: "All 4 on 5", or "2 on 3 · spread 3 to 8 · 1 coffee · no card from Ana". */
export function resultLine(r: Tally, name: (id: string) => string = (id) => id): string {
  if (r.kind === "Consensus") return `All ${r.n} on ${r.modes[0]}`;
  const parts: string[] = [];
  if (r.modes.length) parts.push(r.modes.map((m) => `${r.top} on ${m}`).join(", "));
  if (r.lo !== r.hi) parts.push(`spread ${r.lo} to ${r.hi}`);
  const specials = [r.unsure && `${r.unsure} unsure`, r.coffee && `${r.coffee} coffee`].filter(Boolean).join(", ");
  if (specials) parts.push(specials);
  if (r.missing.length) parts.push(`no card from ${listNames(r.missing.map(name))}`);
  return parts.join(" · ");
}
