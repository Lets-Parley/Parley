import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Envelope, Story } from "../lib/api";
import { makePerson, renderApp } from "../test/render";
import { PokerSummary } from "./PokerSummary";

const row = (id: string, title: string, estimate: string | null, status: Story["status"], over: Partial<Story> = {}): Story =>
  ({ id, ref: "", title, notes: "", position: Number(id), estimate, status, votedUserIds: [], ...over });

function env(deck = ["1", "2", "3", "5", "8", "?", "coffee"]): Envelope {
  return {
    id: "sess-1", kind: "poker", title: "Sprint 34 planning", phase: "done", revealed: true, version: 1,
    facilitatorId: "carrie", facilitatorConnected: true, endedAt: "2026-12-08T16:47:00.000Z", presence: [],
    orgSlug: "acme", spaceSlug: "platform", serverTime: "2026-12-08T16:50:00.000Z",
    participants: [
      makePerson({ userId: "carrie", name: "Carrie Mitchell" }),
      makePerson({ userId: "kyle", name: "Kyle Brennan" }),
      makePerson({ userId: "levi", name: "Levi Turner", spectator: true }),
    ],
    state: { deck: { name: "fibonacci", values: deck, ordinal: false }, autoReveal: false, openVoting: false, currentStoryId: null, stories: [] },
  } as unknown as Envelope;
}

function show(stories: Story[], e = env()) {
  return renderApp(<PokerSummary env={e} stories={stories} guest={false} isFacilitator onReopen={vi.fn()} />);
}

const cardCaptions = () => within(screen.getByRole("list", { name: "Cards played" })).getAllByRole("listitem").map((li) => li.textContent);

describe("PokerSummary", () => {
  it("says need, not needs, when two estimates need review", () => {
    show([
      row("1", "Audit log", "5", "estimated"),
      row("2", "Copy", "8", "estimated", { estimateNeedsReview: true }),
      row("3", "Export", "3", "estimated", { estimateNeedsReview: true }),
    ]);
    expect(screen.getByText("2 need review")).toBeTruthy();
  });

  it("adds up the points and labels every card by what happened to its story", () => {
    show([
      row("1", "Audit log", "5", "estimated"),
      row("2", "Webhooks", "3", "estimated"),
      row("3", "Credentials", null, "voting"),
      row("4", "Copy", "8", "estimated", { estimateNeedsReview: true }),
      row("5", "Export", null, "pending"),
    ]);
    expect(screen.getByRole("heading", { name: "8 points across 2 stories" })).toBeTruthy();
    expect(screen.getByText("1 needs review · 1 unestimated · 1 never dealt")).toBeTruthy();
    expect(cardCaptions()).toEqual(["5Audit logestimated", "3Webhooksestimated", "Credentialsunestimated", "Copyneeds review", "Exportnot dealt"]);
    const blanks = [...document.querySelectorAll("[data-pl-blank]")].map((el) => `${el.getAttribute("data-pl-blank")}:${el.querySelector("[data-pcard]")!.getAttribute("aria-label")}`);
    expect(blanks).toEqual(["skipped:face-down card", "skipped:face-down card", "slot:empty slot"]);
  });

  it("says how many stories were estimated, not 0 points, when no estimate is a number", () => {
    show([row("1", "A", "M", "estimated"), row("2", "B", "L", "estimated"), row("3", "C", "?", "estimated")], env(["S", "M", "L", "?"]));
    expect(screen.getByRole("heading", { name: "3 stories estimated" })).toBeTruthy();
    expect(screen.queryByText(/points/)).toBeNull();
  });

  it("says how many stories were estimated, not a points total, when only some estimates are numbers", () => {
    show([row("1", "A", "5", "estimated"), row("2", "B", "L", "estimated")], env(["1", "5", "S", "L"]));
    expect(screen.getByRole("heading", { name: "2 stories estimated" })).toBeTruthy();
    expect(screen.queryByText(/points/)).toBeNull();
  });

  it("rounds the total after summing and leaves removed estimates out", () => {
    show([
      row("1", "First", "0.14", "estimated"),
      row("2", "Second", "0.14", "estimated"),
      row("3", "Removed", "3", "estimated", { removedAt: "2026-12-08T16:45:00Z" }),
    ]);
    expect(screen.getByRole("heading", { name: "0.3 points across 2 stories" })).toBeTruthy();
  });

  it("shows the last round only on the story that kept its votes, as labeled stats", () => {
    show([
      row("1", "Audit log", "5", "estimated", { votes: [{ userId: "carrie", value: "3" }, { userId: "kyle", value: "5" }, { userId: "levi", value: "8" }] }),
      row("2", "Webhooks", "3", "estimated"),
    ]);
    const rows = within(screen.getByRole("table", { name: "Stories" })).getAllByRole("row");
    expect(rows[0].textContent).toBe("StoryEstimateLast round");
    expect(rows[1].textContent).toBe("Audit log5MostNo repeatsMedian5Mean5.3Min3Max8");
    expect(rows[2].textContent).toBe("Webhooks3");
  });

  it("gives a unanimous last round one line, and notes ? and coffee", () => {
    show([row("1", "A", "5", "estimated", { votes: [{ userId: "carrie", value: "5" }, { userId: "kyle", value: "5" }] })]);
    expect(Object.fromEntries([...document.querySelectorAll("[data-last-round] dl > div")].map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]))).toEqual({ Most: "5 (2 of 2)" });
  });

  it("gives an ordinal deck Most and its range, never a median or mean", () => {
    const e = env(["8", "0"]);
    e.state.deck.ordinal = true;
    show([row("1", "A", "8", "estimated", { votes: [{ userId: "carrie", value: "8" }, { userId: "kyle", value: "0" }] })], e);
    expect(Object.fromEntries([...document.querySelectorAll("[data-last-round] dl > div")].map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]))).toEqual({ Most: "No repeats", Min: "8", Max: "0" });
  });

  it("notes ? and coffee under the stats", () => {
    show([row("1", "A", "5", "estimated", { votes: [{ userId: "carrie", value: "5" }, { userId: "kyle", value: "?" }, { userId: "levi", value: "coffee" }] })]);
    expect(screen.getByText("1 coffee · 1 unsure")).toBeTruthy();
  });

  it("lists who was here from the room, marking the facilitator, voters and watchers", () => {
    show([row("1", "A", "5", "estimated", { votes: [{ userId: "kyle", value: "5" }] })]);
    const people = within(screen.getByRole("list", { name: "Who was here" })).getAllByRole("listitem").map((li) => li.textContent);
    expect(people).toEqual(["CMCarrie Mitchellfacilitated", "KBKyle Brennanvoted", "LTLevi Turnerwatched"]);
  });

  it("lists a voter who left the room, and gives everyone a meta line", () => {
    const e = env();
    e.participants.push(makePerson({ userId: "rafael", name: "Rafael Soto" }));
    show([row("1", "A", "5", "estimated", { votes: [{ userId: "kyle", value: "5" }, { userId: "gone", value: "5" }, { userId: "gone2", value: "3" }] })], e);
    const people = within(screen.getByRole("list", { name: "Who was here" })).getAllByRole("listitem").map((li) => li.textContent);
    expect(people).toEqual(["CMCarrie Mitchellfacilitated", "KBKyle Brennanvoted", "LTLevi Turnerwatched", "RSRafael Sotojoined"]);
    expect(screen.getByText("2 others voted, then left")).toBeTruthy();
  });

  it("rises in at full strength, so Download CSV's edge never fades (#1325)", () => {
    const frames: Keyframe[][] = [];
    Element.prototype.animate = function (f: Keyframe[]) { frames.push(f); return {} as Animation; } as typeof Element.prototype.animate;
    try {
      renderApp(<PokerSummary env={env()} stories={[]} guest={false} isFacilitator enter onReopen={vi.fn()} />);
    } finally {
      delete (Element.prototype as Partial<Element>).animate;
    }
    expect(frames[0].some((f) => "opacity" in f)).toBe(false);
    expect(frames[0][0].transform).not.toBe(frames[0].at(-1)!.transform);
  });

  it("says the room had no stories, with no table", () => {
    show([]);
    expect(screen.getByRole("heading", { name: "Nothing was estimated" })).toBeTruthy();
    expect(screen.getByText("No stories were in this room.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
