import { describe, expect, it } from "vitest";
import { describeFace, discHue, discHues, discLightness, faceId, parseFace, presets } from "./face";

describe("face ids", () => {
  it("writes one base-36 digit per axis after a-", () => {
    expect(faceId({ top: 5, hc: 4, sk: 0, fh: 0, gl: 0, cl: 2, ex: 1 })).toBe("a-5400021");
    expect(faceId({ top: 12, hc: 0, sk: 3, fh: 0, gl: 0, cl: 4, ex: 2 })).toBe("a-c030042");
  });

  it("reads them back", () => {
    expect(parseFace("a-3310111")).toEqual({ top: 3, hc: 3, sk: 1, fh: 0, gl: 1, cl: 1, ex: 1 });
  });

  it("is nine characters and passes the server's avatar regex", () => {
    for (const id of ["a-5400021", "a-c764552"]) {
      expect(id).toHaveLength(9);
      expect(id).toMatch(/^[a-z0-9-]{1,32}$/);
    }
  });

  it("refuses out-of-range digits, so the chip falls back to initials", () => {
    expect(parseFace("a-d000000")).toBeNull(); // 13 hair options, 0..c
    expect(parseFace("a-0007000")).toBeNull(); // 7 skins, 0..6
    expect(parseFace("a-0000003")).toBeNull(); // 3 expressions, 0..2
    expect(parseFace("a-000000")).toBeNull();
    expect(parseFace("ada")).toBeNull();
    expect(parseFace(undefined)).toBeNull();
  });

  it("names the hand-authored presets", () => {
    expect(presets).toHaveLength(30);
    expect(presets.find((p) => p.name === "Ada")?.id).toBe("a-5400021");
    expect(presets.find((p) => p.name === "Bo")?.id).toBe("a-3310111");
    expect(presets.find((p) => p.name === "Ines")?.id).toBe("a-c030042");
  });

  it("describes a custom face for the live region", () => {
    expect(describeFace("a-6410321")).toBe("Your own face: auburn straight hair, light skin, round, friendly");
    expect(describeFace("a-5400021")).toBe("Ada portrait");
    expect(describeFace("")).toBe("Initials");
  });
});

describe("disc rule", () => {
  it("never lands a hue in 10 to 50 degrees, where skin and hair live", () => {
    for (const h of discHues) expect(h < 10 || h > 50).toBe(true);
    for (const id of ["a-5400021", "bo", "", "zz"]) expect(discHues).toContain(discHue(id, "Meghan Cole"));
  });

  it("darkens the disc only under light hair", () => {
    expect(discLightness(parseFace("a-1600000"))).toBe(56); // blond #d6b370
    expect(discLightness(parseFace("a-1700000"))).toBe(56); // silver #e8e1e1
    expect(discLightness(parseFace("a-1200000"))).toBe(72); // brown #724133
    expect(discLightness(parseFace("a-0600000"))).toBe(72); // no hair
    expect(discLightness(null)).toBe(72);
  });
});
