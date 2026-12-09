import { describe, expect, it } from "vitest";
import { resultLine, tally } from "./tally";

const FIB = ["1", "2", "3", "5", "8", "13", "?", "coffee"];
const ids = ["a", "b", "c", "d"];

describe("tally", () => {
  it("unanimous is Consensus", () => {
    const r = tally({ a: "5", b: "5", c: "5", d: "5" }, ids, FIB);
    expect(r.kind).toBe("Consensus");
    expect(resultLine(r)).toBe("All 4 on 5");
  });

  it("one card but a missing voter is Not everyone voted", () => {
    const r = tally({ a: "5", b: "5", c: "5" }, ids, FIB);
    expect(r.kind).toBe("Not everyone voted");
    expect(resultLine(r, (id) => id.toUpperCase())).toBe("3 on 5 · no card from D");
  });

  it("a room of one is One vote, never Consensus", () => {
    const r = tally({ a: "3" }, ["a"], FIB);
    expect(r.kind).toBe("One vote");
    expect(resultLine(r)).toBe("1 on 3");
  });

  it("zero voters say Nobody can vote", () => {
    const r = tally({}, [], FIB);
    expect(r.kind).toBe("No votes");
    expect(resultLine(r)).toBe("Nobody can vote");
  });

  it("everyone abstaining still has a line", () => {
    const r = tally({}, ["a", "b"], FIB);
    expect(r.kind).toBe("No votes");
    expect(resultLine(r)).toBe("No card from a and b");
  });

  it("T-shirt sizes are cards in deck order", () => {
    const tshirt = ["XS", "S", "M", "L", "XL", "?", "coffee"];
    const same = tally({ a: "M", b: "M", c: "M" }, ["a", "b", "c"], tshirt);
    expect(same.kind).toBe("Consensus");
    expect(resultLine(same)).toBe("All 3 on M");
    const split = tally({ a: "XL", b: "S", c: "S" }, ["a", "b", "c"], tshirt);
    expect(split.kind).toBe("No consensus");
    expect(resultLine(split)).toBe("2 on S · spread S to XL");
  });

  it("½ is its own card", () => {
    const deck = ["0", "½", "1", "2", "?", "coffee"];
    expect(resultLine(tally({ a: "½", b: "½", c: "½" }, ["a", "b", "c"], deck))).toBe("All 3 on ½");
    const mixed = tally({ a: "½", b: "1" }, ["a", "b"], deck);
    expect(mixed.kind).toBe("Tie");
    expect(resultLine(mixed)).toBe("1 on ½, 1 on 1 · spread ½ to 1");
  });

  it("a vote off the deck breaks Consensus", () => {
    const deck = ["1", "2", "3", "5", "8"];
    const r = tally({ a: "5", b: "99" }, ["a", "b"], deck);
    expect(r.kind).toBe("Tie");
    expect(resultLine(r)).toBe("1 on 5, 1 on 99 · spread 5 to 99");

  });

  it("an empty vote is missing, not a card", () => {
    const r = tally({ a: "5", b: "5", c: "" }, ["a", "b", "c"], FIB);
    expect(r.kind).toBe("Not everyone voted");
    expect(resultLine(r)).toBe("2 on 5 · no card from c");
  });

  it("one number plus coffee is No consensus", () => {
    const r = tally({ a: "5", b: "coffee" }, ["a", "b"], FIB);
    expect(r.kind).toBe("No consensus");
    expect(resultLine(r)).toBe("1 on 5 · 1 coffee");
  });

  it("two equal modes are a Tie with the spread, no average", () => {
    const r = tally({ a: "3", b: "3", c: "8", d: "8" }, ids, FIB);
    expect(r.kind).toBe("Tie");
    expect(resultLine(r)).toBe("2 on 3, 2 on 8 · spread 3 to 8");
  });

  it("names the split and keeps coffee apart from unsure", () => {
    const r = tally({ a: "3", b: "3", c: "13", d: "coffee" }, ids, FIB);
    expect(r.kind).toBe("No consensus");
    expect(r.coffee).toBe(1);
    expect(r.unsure).toBe(0);
    expect(resultLine(r)).toBe("2 on 3 · spread 3 to 13 · 1 coffee");
  });

  it("a ? beside one number is not Consensus", () => {
    const r = tally({ a: "5", b: "5", c: "?", d: "5" }, ids, FIB);
    expect(r.kind).toBe("No consensus");
    expect(resultLine(r)).toBe("3 on 5 · 1 unsure");
  });

  it("only specials has no numbers", () => {
    const r = tally({ a: "?", b: "coffee", c: "?" }, ids, FIB);
    expect(r.kind).toBe("No numbers");
    expect(resultLine(r, (id) => id.toUpperCase())).toBe("2 unsure, 1 coffee · no card from D");
  });

  it("lists several missing names", () => {
    expect(resultLine(tally({ a: "1", b: "2" }, ids, FIB))).toBe("1 on 1, 1 on 2 · spread 1 to 2 · no card from c and d");
  });
});
