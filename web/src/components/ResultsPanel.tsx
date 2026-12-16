import type { Results } from "../lib/api";
import { faceOf } from "./Table";
import { useEffect, useState } from "react";
import { flipEndsAt, motionReduced } from "../lib/motion";
import { VoteDistribution } from "./VoteDistribution";

function round(n: number): string {
  return (Math.round(n * 10) / 10).toString();
}

const specials = new Set(["?", "coffee"]);

/** Numeric value of a card face, matching the server's cardValue. */
function cardNumeric(v: string): number | undefined {
  if (v === "\u00bd") return 0.5;
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  return n;
}

/** Deck face whose numeric equals the median, if any. */
function faceForMedian(median: number, deck: string[]): string | undefined {
  for (const face of deck) {
    const n = cardNumeric(face);
    if (n !== undefined && n === median) return face;
  }
  return undefined;
}

/**
 * The one number the room agreed on, and the shape of how it got there.
 *
 * `value` is for reading and `save` is for keeping, and they are not always the
 * same string: the coffee card reads "☕" and a room that only played specials
 * has a hero to show but nothing worth writing onto the story. A median can
 * land between two cards (3 and 5 give 4), and the server only accepts a card
 * from `deck`, so that median is shown and not offered for saving.
 */
export function heroOf(
  results: Results,
  deck: string[],
): { value: string; save?: string; label: string; sub: string } {
  const total = results.histogram.reduce((n, r) => n + r.count, 0);
  const votes = `${total} ${total === 1 ? "vote" : "votes"}`;
  const saveable = (v?: string) => (v && !specials.has(v) ? v : undefined);

  if (results.consensus) {
    const only = results.histogram[0]?.value;
    return {
      value: only ? faceOf(only) : "—",
      save: saveable(only),
      label: "consensus",
      sub: `${total} of ${total} picked ${only ? faceOf(only) : "—"}`,
    };
  }
  // All-specials with no consensus (everyone played ? or coffee) is not an
  // ordinal deck — naming it one was the fallback before this branch existed.
  // Homogeneous all-? / all-coffee keeps the "N of N picked …" copy; a mix of
  // both must not pick histogram[0] and claim unanimity.
  if (results.histogram.length > 0 && results.histogram.every((r) => specials.has(r.value))) {
    if (results.histogram.length === 1) {
      const face = faceOf(results.histogram[0].value);
      return {
        value: face,
        save: undefined,
        label: "no estimate",
        sub: `${total} of ${total} picked ${face}`,
      };
    }
    const listed = results.histogram.map((r) => faceOf(r.value)).join(" and ");
    return {
      value: "—",
      save: undefined,
      label: "no estimate",
      sub: `${total} votes · ${listed}`,
    };
  }
  if (results.median !== undefined) {
    const parts = [
      results.average !== undefined ? `average ${round(results.average)}` : null,
      results.mode ? `mode ${faceOf(results.mode)}` : null,
      votes,
    ].filter(Boolean);
    const face = faceForMedian(results.median, deck);
    return {
      value: face ? faceOf(face) : String(results.median),
      save: face,
      label: "median",
      sub: parts.join(" · "),
    };
  }
  // Ordinal decks (t-shirt) have no meaningful average — say so rather than
  // inventing one.
  // "M–M" is one size, not a range. Say what the sizes are, not what the deck is.
  const [lo, hi] = results.range?.split("–") ?? [];
  const parts = [lo && hi && lo !== hi ? `${lo} to ${hi}` : null, votes, "sizes have no average"].filter(
    Boolean,
  );
  return {
    value: results.mode ? faceOf(results.mode) : "—",
    save: saveable(results.mode),
    label: "mode",
    sub: parts.join(" · "),
  };
}

/**
 * The result of a round: the shared people strip on the felt, drawn from the
 * room's own count. It stays hidden, holding its space, until the last seat's
 * face has landed.
 */
export function ResultsPanel({ results, deck, still = false, vote, seats }: { results: Results; deck: string[]; still?: boolean; vote: Omit<Parameters<typeof VoteDistribution>[0], "deck" | "still" | "delay">; /** Seats turning over, voters or not; defaults to the vote count. */ seats?: number }) {
  // The closing beat of the reveal, not a fifth effect racing the other four:
  // the strip lands once every card is face-up. The cards that turn over are
  // exactly the ones counted here, so the histogram total is the seat count
  // the beat sheet needs.
  const seatCount = seats ?? results.histogram.reduce((n, r) => n + r.count, 0);
  // The panel would spoil the reveal: it stays hidden (its space held, so
  // nothing shifts) until the last seat's face has landed, then rises in.
  const landAt = flipEndsAt(seatCount);
  // Under reduced motion the faces are up at once (Table swaps them in place),
  // so the resting strip shows at once too, at full opacity.
  const [shown, setShown] = useState(() => still || motionReduced());
  useEffect(() => {
    if (shown) return;
    const id = setTimeout(() => setShown(true), landAt);
    return () => clearTimeout(id);
  }, [shown, landAt]);

  return (
    // Its space is held from the reveal; nothing shows until the last face
    // lands (the resting strip under reduced motion), then the pieces drop in.
    <div data-results-shown={shown || undefined} style={{ visibility: shown ? undefined : "hidden" }}>
      <VoteDistribution {...vote} deck={deck} still={still} delay={still ? 0 : landAt} />
    </div>
  );
}
