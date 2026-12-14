import { describe, expect, it } from "vitest";
import { compensatedMean, resultStats, tally } from "./tally";

const FIB = ["1", "2", "3", "5", "8", "13", "?", "coffee"];
const ids = ["a", "b", "c", "d"];

describe("tally", () => {
  it("unanimous is Consensus", () => {
    const r = tally({ a: "5", b: "5", c: "5", d: "5" }, ids, FIB);
    expect(r.kind).toBe("Consensus");
  });

  it("one card with a missing voter is still Consensus: the ballots decide, the note names who sat out", () => {
    const r = tally({ a: "5", b: "5", c: "5" }, ids, FIB);
    expect(r.kind).toBe("Consensus");
    expect(r.missing).toEqual(["d"]);
  });

  it("a room of one is One vote, never Consensus", () => {
    const r = tally({ a: "3" }, ["a"], FIB);
    expect(r.kind).toBe("One vote");
  });

  it("zero voters are No votes", () => {
    const r = tally({}, [], FIB);
    expect(r.kind).toBe("No votes");
  });

  it("everyone abstaining is No votes", () => {
    const r = tally({}, ["a", "b"], FIB);
    expect(r.kind).toBe("No votes");
  });

  it("T-shirt sizes are cards in deck order", () => {
    const tshirt = ["XS", "S", "M", "L", "XL", "?", "coffee"];
    const same = tally({ a: "M", b: "M", c: "M" }, ["a", "b", "c"], tshirt);
    expect(same.kind).toBe("Consensus");
    const split = tally({ a: "XL", b: "S", c: "S" }, ["a", "b", "c"], tshirt);
    expect(split.kind).toBe("No consensus");
  });

  it("½ is its own card", () => {
    const deck = ["0", "½", "1", "2", "?", "coffee"];
    const mixed = tally({ a: "½", b: "1" }, ["a", "b"], deck);
    expect(mixed.kind).toBe("Spread");
  });

  it("a vote off the deck breaks Consensus", () => {
    const deck = ["1", "2", "3", "5", "8"];
    const r = tally({ a: "5", b: "99" }, ["a", "b"], deck);
    expect(r.kind).toBe("Spread");
  });

  it("an empty vote is missing, not a card", () => {
    const r = tally({ a: "5", b: "5", c: "" }, ["a", "b", "c"], FIB);
    expect(r.kind).toBe("Consensus");
    expect(r.missing).toEqual(["c"]);
  });

  it("one number plus coffee is No consensus", () => {
    const r = tally({ a: "5", b: "coffee" }, ["a", "b"], FIB);
    expect(r.kind).toBe("No consensus");
  });

  it("two equal modes are a Tie with the spread, no average", () => {
    const r = tally({ a: "3", b: "3", c: "8", d: "8" }, ids, FIB);
    expect(r.kind).toBe("Tie");
  });

  it("names the split and keeps coffee apart from unsure", () => {
    const r = tally({ a: "3", b: "3", c: "13", d: "coffee" }, ids, FIB);
    expect(r.kind).toBe("No consensus");
    expect(r.coffee).toBe(1);
    expect(r.unsure).toBe(0);
  });

  it("a ? beside one number is not Consensus", () => {
    const r = tally({ a: "5", b: "5", c: "?", d: "5" }, ids, FIB);
    expect(r.kind).toBe("No consensus");
  });

  it("no repeated value is a Spread, a repeat is not", () => {
    const five = ["a", "b", "c", "d"];
    expect(tally({ a: "1", b: "2", c: "3", d: "5" }, five, FIB).kind).toBe("Spread");
    expect(tally({ a: "3", b: "3", c: "5" }, ["a", "b", "c"], FIB).kind).toBe("No consensus");
    expect(tally({ a: "3", b: "3", c: "5", d: "5" }, five, FIB).kind).toBe("Tie");
  });

  it("only specials has no numbers", () => {
    const r = tally({ a: "?", b: "coffee", c: "?" }, ids, FIB);
    expect(r.kind).toBe("No numbers");
  });

});

describe("resultStats", () => {
  const five = ["a", "b", "c", "d", "e"];
  it("labels median, mean, min and max over numeric votes", () => {
    const r = tally({ a: "3", b: "5", c: "5", d: "5", e: "8" }, five, FIB);
    expect(resultStats(r)).toEqual({
      headline: null,
      stats: [
        { label: "Most", value: "5 (3 of 5)" },
        { label: "Median", value: "5" },
        { label: "Mean", value: "5.2" },
        { label: "Min", value: "3" },
        { label: "Max", value: "8" },
      ],
      card: "5",
      note: "",
      sentence: "Most 5, 3 of 5 votes. Median 5, mean 5.2, min 3, max 8.",
    });
  });

  it("labels a unanimous round Most n of n, never a sentence", () => {
    const s = resultStats(tally({ a: "5", b: "5" }, ["a", "b"], FIB));
    expect(s.headline).toBe(null);
    expect(s.stats).toEqual([{ label: "Most", value: "5 (2 of 2)" }]);
    expect(s.sentence).toBe("Most 5, 2 of 2 votes.");
  });

  it("takes the midpoint of an even count", () => {
    const s = resultStats(tally({ a: "3", b: "8" }, ["a", "b"], FIB));
    expect(s.stats.map((x) => x.value)).toEqual(["No repeats", "5.5", "5.5", "3", "8"]);
    expect(s.card).toBe("3");
  });

  it("puts the most-voted card first and on the big card", () => {
    const s = resultStats(tally({ a: "3", b: "3", c: "3", d: "8", e: "13" }, five, FIB));
    expect(s.stats.map((x) => x.value)).toEqual(["3 (3 of 5)", "3", "6", "3", "13"]);
    expect(s.card).toBe("3");
  });

  it("shows every tied card in Most and the lower one on the big card", () => {
    const s = resultStats(tally({ a: "3", b: "3", c: "8", d: "8" }, ["a", "b", "c", "d"], FIB));
    expect(s.stats[0]).toEqual({ label: "Most", value: "3 / 8 (2 each)" });
    expect(s.card).toBe("3");
    expect(s.sentence).toBe("Most 3 / 8, 2 votes each. Median 5.5, mean 5.5, min 3, max 8.");
  });

  it("keeps coffee, unsure and missing voters out of the math, named in the note", () => {
    const r = tally({ a: "3", b: "8", c: "coffee", d: "?" }, five, FIB);
    const s = resultStats(r, (id) => id.toUpperCase());
    expect(s.stats.map((x) => x.value)).toEqual(["No repeats", "5.5", "5.5", "3", "8"]);
    expect(s.note).toBe("1 coffee · 1 unsure · no card from E");
  });

  it("says No repeats on a spread, Most on a repeat", () => {
    const spread = resultStats(tally({ a: "1", b: "2", c: "3", d: "5" }, ["a", "b", "c", "d"], FIB));
    expect(spread.stats).toEqual([
      { label: "Most", value: "No repeats" },
      { label: "Median", value: "2.5" },
      { label: "Mean", value: "2.8" },
      { label: "Min", value: "1" },
      { label: "Max", value: "5" },
    ]);
    expect(spread.sentence).toBe("No repeats. Median 2.5, mean 2.8, min 1, max 5.");
    const most = resultStats(tally({ a: "3", b: "3", c: "5" }, ["a", "b", "c"], FIB));
    expect(most.stats[0]).toEqual({ label: "Most", value: "3 (2 of 3)" });
    const tie = resultStats(tally({ a: "3", b: "3", c: "5", d: "5" }, ["a", "b", "c", "d"], FIB));
    expect(tie.stats[0]).toEqual({ label: "Most", value: "3 / 5 (2 each)" });
  });

  it("has no numeric votes when only specials were played", () => {
    const s = resultStats(tally({ a: "?", b: "coffee" }, ["a", "b"], FIB));
    expect(s.headline).toBe("No numeric votes");
    expect(s.card).toBe(null);
    expect(s.note).toBe("1 coffee · 1 unsure");
  });
  describe("the ½ card", () => {
    const MOD = ["0", "½", "1", "2", "3", "5", "8", "13", "?", "coffee"];
    it("is a number: three halves are Most ½, 3 of 3", () => {
      const r = tally({ a: "½", b: "½", c: "½" }, ["a", "b", "c"], MOD);
      expect(r.kind).toBe("Consensus");
      expect(resultStats(r)).toMatchObject({ headline: null, card: "½", sentence: "Most ½, 3 of 3 votes." });
    });
    it("is the Most of ½, ½, 2", () => {
      const s = resultStats(tally({ a: "½", b: "½", c: "2" }, ["a", "b", "c"], MOD));
      // Median ½; mean (0.5 + 0.5 + 2) / 3 = 1; min ½, max 2.
      expect(s.stats.map((x) => x.value)).toEqual(["½ (2 of 3)", "½", "1", "½", "2"]);
    });
    it("is the Min of ½, 1, 2", () => {
      const s = resultStats(tally({ a: "½", b: "1", c: "2" }, ["a", "b", "c"], MOD));
      // Mean (0.5 + 1 + 2) / 3 = 1.1666… -> 1.2.
      expect(s.sentence).toBe("No repeats. Median 1, mean 1.2, min ½, max 2.");
    });
  });

  it("never says Everyone voted when a card off the number line was also played", () => {
    const s = resultStats(tally({ a: "3", b: "∞" }, ["a", "b"], ["1", "3", "∞"]));
    expect(s.headline).toBe(null);
    expect(s.sentence).toBe("No repeats. Median 3, mean 3.");
  });

  it("labels a unanimous T-shirt round Most M, 2 of 2", () => {
    const s = resultStats(tally({ a: "M", b: "M" }, ["a", "b"], ["S", "M", "L", "?"]));
    expect(s).toEqual({ headline: null, stats: [{ label: "Most", value: "M (2 of 2)" }], card: "M", note: "", sentence: "Most M, 2 of 2 votes." });
  });

  it("never says Everyone voted on a T-shirt round someone sat out", () => {
    const s = resultStats(tally({ a: "M", b: "M" }, ["a", "b", "c"], ["S", "M", "L"]));
    expect(s.headline).toBe(null);
    expect(s.sentence).not.toContain("Everyone");
  });

  it("names the Most of a T-shirt round for a screen reader", () => {
    const s = resultStats(tally({ a: "M", b: "L", c: "M" }, ["a", "b", "c"], ["S", "M", "L", "?"]));
    expect(s).toEqual({ headline: null, stats: [{ label: "Most", value: "M (2 of 3)" }], card: "M", note: "", sentence: "Most M, 2 of 3 votes." });
  });
});

describe("resultStats rounds the Mean to one decimal inside the lane", () => {
  it("seven 0.125s and a 0.25 average 0.140625: 0.1 would sit below every card, so it shows 0.14", () => {
    const r = tally({ a: "0.125", b: "0.125", c: "0.125", d: "0.125", e: "0.125", f: "0.125", g: "0.125", h: "0.25" }, [..."abcdefgh"], ["0.125", "0.25"]);
    const s = resultStats(r);
    expect(s.stats.find((x) => x.label === "Mean")!.value).toBe("0.14");
    expect(s.sentence).toContain("mean 0.14");
  });
  it("8, 1 and 5 average 4.666…, shown 4.7 in the stats and the sentence alike", () => {
    const s = resultStats(tally({ a: "8", b: "1", c: "5" }, ["a", "b", "c"], ["1", "5", "8"]));
    expect(s.stats.find((x) => x.label === "Mean")!.value).toBe("4.7");
    expect(s.sentence).toContain("mean 4.7");
  });
});

describe("resultStats near the float limit", () => {
  it("the overflow fallback keeps a tiny vote: -1e308, -1e308, 0.025, 1e308, 1e308 average 0.005, shown 0", () => {
    const deck = ["-1e308", "0.025", "1e308"];
    const r = tally({ a: "-1e308", b: "-1e308", c: "0.025", d: "1e308", e: "1e308" }, ["a", "b", "c", "d", "e"], deck);
    expect(resultStats(r).stats.find((s) => s.label === "Mean")!.value).toBe("0");
  });
  it("a finite sum stays the direct sum: -1e16, 1, 1e16 is (-1e16 + 1) + 1e16 = 0 over 3", () => {
    const deck = ["-1e16", "1", "1e16"];
    const r = tally({ a: "-1e16", b: "1", c: "1e16" }, ["a", "b", "c"], deck);
    expect(resultStats(r).stats.find((s) => s.label === "Mean")!.value).toBe("0");
  });

  it("the overflow fallback keeps a small vote: -1e308, -1e308, 1, 1e308, 1e308 average 0.2", () => {
    const deck = ["-1e308", "1", "1e308"];
    const r = tally({ a: "-1e308", b: "-1e308", c: "1", d: "1e308", e: "1e308" }, ["a", "b", "c", "d", "e"], deck);
    expect(resultStats(r).stats.find((s) => s.label === "Mean")!.value).toBe("0.2");
  });

  it("an ordinary mean keeps its rounding: six 0s, a 2 and a 13 is 1.875, shown 1.9", () => {
    const deck = ["0", "0.5", "1", "2", "3", "5", "8", "13", "20", "40", "100"];
    const ids8 = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const r = tally({ a: "0", b: "0", c: "0", d: "0", e: "0", f: "0", g: "2", h: "13" }, ids8, deck);
    expect(resultStats(r).stats.find((s) => s.label === "Mean")!.value).toBe("1.9");
  });

  it("a mean of cards near ±1e308 stays finite and in the lane, never clamped to Max", () => {
    const deck = ["-1e308", "1e308"];
    const r = tally({ a: "-1e308", b: "1e308", c: "1e308", d: "1e308" }, ["a", "b", "c", "d"], deck);
    const mean = resultStats(r).stats.find((s) => s.label === "Mean")!.value;
    // (-1e308 + 3 × 1e308) / 4 = 5e307; the plain sum and the running mean both overflow.
    expect(Number(mean) / 1e307).toBeCloseTo(5, 6);
  });
  it("a mean at the double maximum stays finite: one 1.7976931348623155e308 and eight 1.7976931348623157e308 average the maximum", () => {
    const lo = "1.7976931348623155e308";
    const hi = "1.7976931348623157e308";
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    const r = tally({ a: lo, b: hi, c: hi, d: hi, e: hi, f: hi, g: hi, h: hi, i: hi }, ids, [lo, hi]);
    // (lo + 8 × max) / 9 is within a rounding step of max, so the mean reads as max.
    expect(resultStats(r).stats.find((s) => s.label === "Mean")!.value).toBe("1.7976931348623157e+308");
  });
  it("the fallback mean of one 1.7976931348623155e308 and fourteen 1.7976931348623157e308 is the maximum, never Infinity", () => {
    const nums = [1.7976931348623155e308, ...Array<number>(14).fill(Number.MAX_VALUE)];
    expect(compensatedMean(nums)).toBe(Number.MAX_VALUE);
  });
  it("the fallback mean of all votes at the double maximum is the maximum", () => {
    expect(compensatedMean(Array<number>(3).fill(Number.MAX_VALUE))).toBe(Number.MAX_VALUE);
  });
  it("the fallback mean survives cancellation: -B, -B, 1, B/4, B/4, 3B/2 with B = 2^1023 is exactly 1/6, shown 0.2", () => {
    const B = 2 ** 1023;
    const nums = [-B, -B, 1, B / 4, B / 4, 1.5 * B];
    expect(compensatedMean(nums)).toBe(1 / 6);
    const f = nums.map(String);
    const r = tally(Object.fromEntries(f.map((v, i) => ["abcdef"[i], v])), [..."abcdef"], [...new Set(f)]);
    expect(resultStats(r).stats.find((s) => s.label === "Mean")!.value).toBe("0.2");
  });
  it("the fallback mean of one 1.7976931348623155e308 and eight 1.7976931348623157e308 is the maximum", () => {
    expect(compensatedMean([1.7976931348623155e308, ...Array<number>(8).fill(Number.MAX_VALUE)])).toBe(Number.MAX_VALUE);
  });
  it("the fallback mean takes min and max of 200000 votes without a spread", () => {
    expect(compensatedMean(Array<number>(200000).fill(Number.MAX_VALUE))).toBe(Number.MAX_VALUE);
  });
  it("the fallback mean of a 0 and eight 2^1021 cards is 2^1024 / 9, no NaN from the aggregate overflow", () => {
    expect(compensatedMean([0, ...Array<number>(8).fill(2 ** 1021)])).toBe((8 / 9) * 2 ** 1021);
  });
  it("the fallback mean rounds once: (1 - 2^-54 - 2^-108) / 8 is (1 - 2^-53) / 8, shown 0.1", () => {
    const B = 2 ** 1023;
    const nums = [-B, -B, B, B, 1 - 2 ** -53, 2 ** -54, -(2 ** -108), 0];
    expect(compensatedMean(nums)).toBe((1 - 2 ** -53) / 8);
    const f = nums.map(String);
    const r = tally(Object.fromEntries(f.map((v, i) => ["abcdefgh"[i], v])), [..."abcdefgh"], [...new Set(f)]);
    expect(resultStats(r).stats.find((s) => s.label === "Mean")!.value).toBe("0.1");
  });
  it("a midpoint between two doubles rounds to even: 1 and 1 + 2^-52 give 1; 1 + 2^-52 and 1 + 2^-51 give 1 + 2^-51", () => {
    expect(compensatedMean([1, 1 + 2 ** -52])).toBe(1);
    expect(compensatedMean([1 + 2 ** -52, 1 + 2 ** -51])).toBe(1 + 2 ** -51);
  });
  it("a subnormal mean rounds on the unit grid: 1 and 2 units give 2 units, 1, 1 and 2 units give 1 unit", () => {
    expect(compensatedMean([5e-324, 1e-323])).toBe(1e-323);
    expect(compensatedMean([5e-324, 5e-324, 1e-323])).toBe(5e-324);
  });
  it("the fallback mean of small integers equals the sum over the count", () => {
    let seed = 12345;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    for (let t = 0; t < 200; t++) {
      const nums = Array.from({ length: 1 + (next() % 20) }, () => (next() % 2000001) - 1000000);
      expect(compensatedMean(nums)).toBe(nums.reduce((a, x) => a + x, 0) / nums.length);
    }
  });
  it("a remainder above the midpoint rounds up: (8 + 2^-50 + MIN_VALUE) / 8 is 1 + 2^-52", () => {
    const B = 2 ** 1023;
    expect(compensatedMean([-B, -B, B, B, 8, 2 ** -50, Number.MIN_VALUE, 0])).toBe(1 + 2 ** -52);
  });
  it("an overflowing direct sum with an interior mean: MAX, MAX, -MAX, -MAX, 3, 5, MAX, -MAX average exactly 1", () => {
    const M = Number.MAX_VALUE;
    const nums = [M, M, -M, -M, 3, 5, M, -M];
    expect(Number.isFinite(nums.reduce((a, x) => a + x, 0))).toBe(false);
    expect(compensatedMean(nums)).toBe(1);
  });
  it("a subnormal vote among ±1e308 votes still shows a mean of 0", () => {
    const deck = ["-1e308", "4.4e-323", "1e308"];
    const r = tally({ a: "-1e308", b: "-1e308", c: "4.4e-323", d: "1e308", e: "1e308" }, ["a", "b", "c", "d", "e"], deck);
    expect(resultStats(r).stats.find((s) => s.label === "Mean")!.value).toBe("0");
  });
});
