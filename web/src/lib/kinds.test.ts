import { describe, expect, it } from "vitest";
import { KINDS, getKind, defaultConfig, fieldOptions } from "./kinds";

describe("built-in deck previews", () => {
  // internal/poker/deck.go deals fibonacci from 1 and modified-fibonacci from 0.
  const sample = (id: string) =>
    getKind("poker")!.fields!.find((f) => f.key === "deck")!.options!.find((o) => o.id === id)!.sample;

  it("opens fibonacci on 1, like the hand it previews", () => {
    expect(sample("fibonacci")).toEqual(["1", "2", "3", "5", "8"]);
  });

  it("opens modified-fibonacci on 0 and a half", () => {
    expect(sample("modified-fibonacci")).toEqual(["0", "½", "1", "2", "3"]);
  });
});

describe("kind registry", () => {
  it("registers the built-in kinds under their wire ids", () => {
    expect(KINDS.map((k) => k.id)).toEqual(["poker", "standup", "core.retro", "core.board"]);
  });

  it("looks a kind up by exact id, never loosely", () => {
    expect(getKind("poker")?.label).toBe("Poker");
    // A near-miss id is a different kind, not this one: a lookup that matched
    // by prefix or substring would hand a "pokerful" session the poker room.
    expect(getKind("pokerful")).toBeUndefined();
    // A namespaced plugin id is unknown here, and unknown means unknown —
    // not a silent fallback to the last registered kind.
    expect(getKind("acme.retro")).toBeUndefined();
    expect(getKind("")).toBeUndefined();
  });

  it("gives every kind a room component", () => {
    for (const k of KINDS) expect(k.Room).toBeTruthy();
  });

  it("describes poker's deck and standup's mode as field specs", () => {
    const poker = getKind("poker")!;
    expect(poker.fields?.[0]?.key).toBe("deck");
    expect(poker.fields?.[0]?.options.map((o) => o.id)).toContain("fibonacci");
    expect(poker.toggles?.[0]?.key).toBe("autoReveal");
    expect(poker.toggles?.[0]?.default).toBe(false);
    expect(poker.toggles?.[1]?.key).toBe("openVoting");
    expect(poker.toggles?.[1]?.default).toBe(false);
    const standup = getKind("standup")!;
    expect(standup.fields?.map((f) => f.key)).toEqual(["mode"]);
    expect(standup.fields?.[0]?.options.map((o) => o.value)).toEqual(["sync", "async"]);
  });

  it("builds a create-time config from the field defaults", () => {
    expect(defaultConfig(getKind("poker")!)).toEqual({ deck: "fibonacci", autoReveal: false, openVoting: false, antics: false });
    expect(defaultConfig(getKind("standup")!)).toEqual({ mode: "sync" });
  });
});

describe("space-scoped field options", () => {
  const deck = {
    id: "d1",
    name: "House deck",
    cards: ["1", "2", "3"],
    ordinal: false,
    createdAt: "2026-08-18T10:00:00.000Z",
  };

  it("appends a space's own decks after the built-ins", () => {
    const field = getKind("poker")!.fields![0];
    const opts = fieldOptions(field, [deck]);
    expect(opts.slice(0, field.options.length)).toEqual(field.options);
    expect(opts.at(-1)).toEqual({
      id: "d1",
      name: "House deck",
      sample: ["1", "2", "3"],
      // A session stores the cards it was created with, so the option carries
      // the whole deck rather than a row id to join back to.
      value: { name: "House deck", values: ["1", "2", "3"], ordinal: false },
    });
  });

  it("leaves a field with no space source alone", () => {
    const field = { key: "x", label: "X", options: [{ id: "a", name: "A", sample: [], value: "a" }] };
    expect(fieldOptions(field, [deck])).toEqual(field.options);
  });

  it("still defaults to the first built-in deck", () => {
    expect(defaultConfig(getKind("poker")!)).toEqual({ deck: "fibonacci", autoReveal: false, openVoting: false, antics: false });
  });
});
