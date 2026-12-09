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

  it("a lone voter is never Consensus", () => {
    expect(tally({ a: "3" }, ["a"], FIB).kind).toBe("Not everyone voted");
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
