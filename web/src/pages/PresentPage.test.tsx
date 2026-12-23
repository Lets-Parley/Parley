import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { renderApp, makePerson, pageStatus } from "../test/render";
import { expectNoViolations } from "../test/axe";
import type { Envelope } from "../lib/api";
import { PresentPage } from "./PresentPage";
import { useSession } from "../lib/useSession";
import type { ConnectionStatus } from "../lib/socket";
import type { ReceivedReaction } from "../lib/useSession";

let mockEnv: Envelope | undefined;
let mockIsLoading = false;
let mockStatus: ConnectionStatus = "live";
let mockReactions: ReceivedReaction[] = [];
let mockCatchUp: Envelope | null = null;
vi.mock("../lib/useSession", () => ({
  REACTION_TTL_MS: 3000,
  useSession: vi.fn(() => ({ data: mockEnv, isLoading: mockIsLoading, status: mockStatus, reactions: mockReactions, catchUp: mockCatchUp })),
}));

let mockMe: () => Promise<unknown> = () => Promise.reject(new Error("signed out"));
vi.mock("../lib/api", async (orig) => ({
  ...(await orig<typeof import("../lib/api")>()),
  api: vi.fn((_method: string, path: string) => (path === "/api/me" ? mockMe() : Promise.reject(new Error(`unexpected ${path}`)))),
}));

beforeEach(() => {
  mockStatus = "live";
  mockReactions = [];
  mockCatchUp = null;
  mockMe = () => Promise.reject(new Error("signed out"));
});

const base = {
  id: "sess-1",
  title: "Sprint 12",
  phase: "voting",
  version: 1,
  facilitatorId: "dana",
  facilitatorConnected: true,
  endedAt: null,
  presence: ["dana", "marcus"],
  orgSlug: "acme",
  spaceSlug: "platform-team",
  participants: [
    makePerson({ userId: "dana", name: "Dana Whitfield" }),
    makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
  ],
  serverTime: "2026-08-18T10:00:30.000Z",
};

function poker(revealed: boolean): Envelope {
  return {
    ...base,
    kind: "poker",
    revealed,
    state: {
      deck: { name: "fibonacci", values: ["1", "2", "3", "5", "8"], ordinal: false },
      autoReveal: false,
      openVoting: false,
      currentStoryId: "story-1",
      stories: [
        {
          id: "story-1",
          ref: "PLAT-412",
          title: "Rate-limit the join endpoint",
          notes: "",
          position: 1,
          estimate: null,
          status: "voting",
          votedUserIds: ["dana"],
          // Present even pre-reveal on purpose: the page must not print it.
          votes: [{ userId: "dana", value: "13" }],
          results: revealed
            ? { histogram: [{ value: "13", count: 1 }], median: 13, average: 13, consensus: false }
            : undefined,
        },
      ],
    },
  } as Envelope;
}

function show(env: Envelope | undefined, sessionId = "sess-1") {
  mockEnv = env;
  return renderApp(<PresentPage />, {
    route: `/session/${sessionId}/present`,
    path: "/session/:id/present",
  });
}

describe("PresentPage", () => {
  // A direct load of this route is a new document. The saved choice lives in
  // localStorage; the page has to pin it onto <html> or the OS scheme wins.
  it.each(["light", "dark"] as const)("pins a stored %s theme on a direct load", (theme) => {
    localStorage.setItem("parley:theme", theme);
    show(poker(false));
    expect(document.documentElement.getAttribute("data-theme")).toBe(theme);
  });

  it("marks a disconnected presentation as showing the last received state", () => {
    mockStatus = "stale";
    show(poker(true));
    expect(pageStatus().textContent).toContain("Connection lost");
    expect(pageStatus().textContent).toContain("out of date");
    expect(screen.getByRole("heading", { name: "PLAT-412 Rate-limit the join endpoint" })).toBeTruthy();
  });

  it("marks a finished session on the shared display", () => {
    show({ ...poker(true), endedAt: "2026-10-23T12:00:00Z" });
    expect(screen.getByText("Room ended")).toBeTruthy();
  });

  it("shows values and the summary once the round is revealed", async () => {
    const { container } = show(poker(true));
    expect(screen.getByRole("heading", { name: "PLAT-412 Rate-limit the join endpoint" })).toBeTruthy();
    expect(screen.getAllByText("13").length).toBeGreaterThanOrEqual(2);
    // Labeled stats, never a prose result; one number played is Most alone; Marcus played no card.
    expect(screen.getByText("Most")).toBeTruthy();
    expect(screen.getByText("13 (1 of 1)")).toBeTruthy();
    expect(screen.getByText("no card from Marcus Okonjo")).toBeTruthy();
    expect(screen.getByText("no card")).toBeTruthy();
    await expectNoViolations(container);
  });

  it("tells a screen reader who played no card, as the room does", () => {
    show(poker(true));
    expect(document.querySelector(".tt-p-meta .sr-only")?.textContent).toBe("Most 13, 1 of 1 votes. no card from Marcus Okonjo.");
  });

  it("makes the answer the hero with the title second, rendered at once on a view opened after the reveal", () => {
    show(poker(true));
    const num = screen.getByText("13", { selector: "[data-present-answer]" });
    expect(num.closest("[data-shown]")).toBeTruthy();
    expect(screen.getByRole("img", { name: "card 13" })).toBeTruthy();
  });

  it("stamps the answer in when this view watched the reveal happen", () => {
    mockEnv = poker(false);
    const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
    mockEnv = poker(true);
    view.rerender(<PresentPage />);
    // The result holds its space, hidden, until the seat cards have turned over.
    const num = screen.getByText("13", { selector: "[data-present-answer]" });
    expect(num.closest("[data-shown]")).toBeNull();
    expect(screen.getByRole("img", { name: "face-down card" })).toBeTruthy();
  });

  it("shows a reveal missed during a disconnect at once, and still plays the next live one", () => {
    const shown = () => screen.getByText("13", { selector: "[data-present-answer]" }).closest("[data-shown]");
    const seatFaces = (f: string) => document.querySelectorAll(`.tt-p-seat [data-pcard="${f}"]`).length;
    mockEnv = poker(false);
    const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
    mockStatus = "reconnecting";
    view.rerender(<PresentPage />);
    // The catch-up snapshot after the reconnect carries the reveal.
    mockStatus = "live";
    mockEnv = { ...poker(true), version: 2 };
    mockCatchUp = mockEnv;
    view.rerender(<PresentPage />);
    expect(shown()).not.toBeNull();
    expect(seatFaces("face")).toBe(1);
    expect(seatFaces("back")).toBe(0);
    // The count is simply gone, not falling through the felt.
    expect(document.querySelector(".tt-p-leaving")).toBeNull();
    // The next round is revealed live: the wave plays again.
    mockEnv = { ...poker(false), version: 3, state: { ...poker(false).state, roundVersion: 2 } } as Envelope;
    view.rerender(<PresentPage />);
    mockEnv = { ...poker(true), version: 4, state: { ...poker(true).state, roundVersion: 2 } } as Envelope;
    view.rerender(<PresentPage />);
    expect(shown()).toBeNull();
    expect(seatFaces("back")).toBe(1);
  });

  it.each([
    ["Vote again", { roundVersion: 2 }],
    ["a split child dealt", { currentStoryId: "story-2" }],
  ])("plays the wave when a reconnect from a shown reveal catches %s voting, batched with its reveal", (_, next) => {
    const at = (revealed: boolean, version: number) => {
      const e = poker(revealed);
      const st = e.state as unknown as { stories: { id: string }[] };
      return { ...e, version, state: { ...e.state, ...next, stories: [...st.stories, { ...st.stories[0], id: "story-2" }] } } as Envelope;
    };
    mockEnv = { ...poker(true), state: { ...poker(true).state, stories: at(true, 1).state.stories } } as Envelope;
    const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
    mockStatus = "reconnecting";
    view.rerender(<PresentPage />);
    mockStatus = "live";
    mockCatchUp = at(false, 2);
    mockEnv = at(true, 3);
    view.rerender(<PresentPage />);
    expect(screen.getByText("13", { selector: "[data-present-answer]" }).closest("[data-shown]")).toBeNull();
    expect(document.querySelectorAll('.tt-p-seat [data-pcard="back"]').length).toBe(1);
  });

  it.each([
    ["Vote again", { roundVersion: 2 }],
    ["a split child dealt", { currentStoryId: "story-2" }],
  ])("turns every card from face down when %s is caught up after a played wave", (_, next) => {
    vi.useFakeTimers();
    try {
      const at = (revealed: boolean, version: number, change = true) => {
        const e = poker(revealed);
        const st = e.state as unknown as { stories: { id: string }[] };
        return { ...e, version, state: { ...e.state, ...(change ? next : {}), stories: [...st.stories, { ...st.stories[0], id: "story-2" }] } } as Envelope;
      };
      mockEnv = at(false, 1, false);
      const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
      mockEnv = at(true, 2, false);
      view.rerender(<PresentPage />);
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(document.querySelectorAll('.tt-p-seat [data-pcard="face"]').length).toBe(1);
      mockStatus = "reconnecting";
      view.rerender(<PresentPage />);
      mockStatus = "live";
      mockCatchUp = at(false, 3);
      mockEnv = at(true, 4);
      view.rerender(<PresentPage />);
      expect(document.querySelectorAll('.tt-p-seat [data-pcard="back"]').length).toBe(1);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not sink an earlier round's count when a caught-up round is revealed", () => {
    mockEnv = poker(false);
    const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
    mockStatus = "reconnecting";
    view.rerender(<PresentPage />);
    mockStatus = "live";
    mockCatchUp = { ...poker(false), version: 2, state: { ...poker(false).state, roundVersion: 2 } } as Envelope;
    mockEnv = { ...poker(true), version: 3, state: { ...poker(true).state, roundVersion: 2 } } as Envelope;
    view.rerender(<PresentPage />);
    expect(document.querySelector(".tt-p-leaving")).toBeNull();
  });

  it("plays the wave for a live reveal batched with a voting catch-up into one render", () => {
    mockEnv = poker(false);
    const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
    mockStatus = "reconnecting";
    view.rerender(<PresentPage />);
    mockStatus = "live";
    mockCatchUp = { ...poker(false), version: 2 };
    mockEnv = { ...poker(true), version: 3 };
    view.rerender(<PresentPage />);
    expect(screen.getByText("13", { selector: "[data-present-answer]" }).closest("[data-shown]")).toBeNull();
    expect(document.querySelectorAll('.tt-p-seat [data-pcard="back"]').length).toBe(1);
  });

  it("keeps a live reveal's wave and fallback when a reconnect repeats the same round mid-wave", () => {
    vi.useFakeTimers();
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = proto.animate;
    proto.animate = vi.fn(() => ({ cancel() {}, finish() {}, pause() {}, play() {}, finished: new Promise(() => {}), onfinish: null, playState: "running" }));
    try {
      const backs = () => document.querySelectorAll('.tt-p-seat [data-pcard="back"]').length;
      mockEnv = poker(false);
      const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
      mockEnv = poker(true);
      view.rerender(<PresentPage />);
      act(() => {
        vi.advanceTimersByTime(100);
      });
      mockStatus = "reconnecting";
      view.rerender(<PresentPage />);
      mockStatus = "live";
      mockEnv = { ...poker(true), version: 2 };
      mockCatchUp = mockEnv;
      view.rerender(<PresentPage />);
      // Dana's turn is still running: her card has not jumped face up.
      expect(backs()).toBe(1);
      const shown = () => screen.getByText("13", { selector: "[data-present-answer]" }).closest("[data-shown]");
      act(() => {
        vi.advanceTimersByTime(3199);
      });
      expect(backs()).toBe(1);
      // The fallback armed at the reveal still fires at 3300ms.
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(backs()).toBe(0);
      act(() => {
        vi.advanceTimersByTime(90);
      });
      expect(shown()).not.toBeNull();
      view.unmount();
    } finally {
      proto.animate = had;
      vi.useRealTimers();
    }
  });

  it("names a split with labeled stats and counts votes before the reveal", () => {
    const split = poker(true);
    split.state.stories[0].votedUserIds = ["dana", "marcus"];
    split.state.stories[0].votes = [{ userId: "dana", value: "3" }, { userId: "marcus", value: "8" }];
    const { unmount } = show(split);
    expect(screen.getByText("Spread")).toBeTruthy();
    const stats = Object.fromEntries([...document.querySelectorAll(".tt-p-stats > div")].map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
    expect(stats).toEqual({ Most: "No repeats", Median: "5.5", Mean: "5.5", Min: "3", Max: "8" });
    // Every top card shows, not the first of them.
    expect(screen.getByText("3 / 8", { selector: "[data-present-answer]" }).hasAttribute("data-tie")).toBe(true);
    expect(screen.getByRole("img", { name: "Votes on the deck: 1 on 3 (Dana Whitfield); 1 on 8 (Marcus Okonjo)" })).toBeTruthy();
    unmount();
    show(poker(false));
    expect(screen.getByText("1 of 2 voted")).toBeTruthy();
  });

  it("tallies every revealed ballot, not only the voters left on a guest's roster", () => {
    // Dana and Marcus played 5, Derek 8; Derek left, so a guest's roster no longer names him.
    const env = poker(true);
    env.state.stories[0].votedUserIds = ["dana", "marcus", "derek"];
    env.state.stories[0].votes = [{ userId: "dana", value: "5" }, { userId: "marcus", value: "5" }, { userId: "derek", value: "8" }];
    show(env);
    expect(document.querySelector(".tt-p-badge")?.textContent).toBe("No consensus");
    const stats = Object.fromEntries([...document.querySelectorAll(".tt-p-stats > div")].map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
    // Median of 5, 5, 8 is 5; mean 18 / 3 = 6.
    expect(stats).toEqual({ Most: "5 (2 of 3)", Median: "5", Mean: "6", Min: "5", Max: "8" });
    expect(screen.getByRole("img", { name: "Votes on the deck: 2 on 5 (Dana Whitfield and Marcus Okonjo); 1 on 8 (Someone)" })).toBeTruthy();
  });

  it("leaves an away seat out of the count and reads it as away", () => {
    const withAway = (revealed: boolean) => {
      const env = poker(revealed);
      env.participants = [...env.participants, makePerson({ userId: "rafael", name: "Rafael Diaz" })];
      return env;
    };
    const { unmount } = show(withAway(false));
    expect(screen.getByText("1 of 2 voted")).toBeTruthy();
    expect(screen.getByText((_, n) => n?.className === "tt-p-csub" && n.textContent === "waiting on Marcus Okonjo · away: Rafael Diaz")).toBeTruthy();
    expect(document.querySelector('[data-seat-user="rafael"] [data-seat-state]')?.textContent).toBe("away");
    unmount();
    show(withAway(true));
    expect(screen.getByText("no card from Marcus Okonjo")).toBeTruthy();
    expect(document.querySelector('[data-seat-user="rafael"] [data-seat-state]')?.textContent).toBe("away");
  });

  it("says no one is at the table when every seat is away and none has played", () => {
    const env = poker(false);
    env.presence = [];
    env.state.stories[0].votedUserIds = [];
    env.state.stories[0].votes = [];
    show(env);
    expect(screen.getByText("No one is at the table")).toBeTruthy();
    expect(screen.getByText("away: Dana Whitfield and Marcus Okonjo")).toBeTruthy();
    expect(screen.queryByText(/voted/)).toBeNull();
  });

  it("scales a tie of three or more cards down by how many tied", () => {
    const env = poker(true);
    env.participants = [...env.participants, makePerson({ userId: "rafael", name: "Rafael Diaz" })];
    env.presence = ["dana", "marcus", "rafael"];
    env.state.stories[0].votedUserIds = ["dana", "marcus", "rafael"];
    env.state.stories[0].votes = [{ userId: "dana", value: "3" }, { userId: "marcus", value: "5" }, { userId: "rafael", value: "8" }];
    show(env);
    expect(screen.getByText("3 / 5 / 8", { selector: "[data-present-answer]" }).getAttribute("data-tie")).toBe("3");
  });

  it("renders no vote values before the reveal", async () => {
    const { container } = show(poker(false));
    expect(container.textContent).not.toContain("13");
    expect(screen.getByText("played")).toBeTruthy();
    expect(screen.getByText("thinking")).toBeTruthy();
    expect(screen.getByText("Marcus Okonjo", { selector: "b" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    await expectNoViolations(container);
  });

  it("summarizes an ended poker room instead of an empty table", () => {
    const env = poker(false);
    env.endedAt = "2026-08-18T10:30:00.000Z";
    const story = (id: string, title: string, estimate: string | null, position: number) => ({
      id, ref: "", title, notes: "", position, estimate,
      status: (estimate ? "estimated" : "pending") as "estimated" | "pending", votedUserIds: [] as string[],
    });
    env.state.stories = [story("s1", "First", "5", 1), story("s2", "Second", "3", 2), story("s3", "Third", null, 3)];
    env.state.currentStoryId = null;
    show(env);
    expect(screen.getByRole("heading", { name: "2 of 3 estimated · 8 points" })).toBeTruthy();
    expect(screen.getByText("1 without a settled estimate")).toBeTruthy();
    const items = within(screen.getByRole("list", { name: "Estimated" })).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["First5", "Second3"]);
  });

  it.each([["M", "L"], ["5", "L"]])("counts %s and %s without a points total on the display", (first, second) => {
    const env = poker(false);
    env.endedAt = "2026-08-18T10:30:00.000Z";
    const [story] = env.state.stories;
    env.state.currentStoryId = null;
    env.state.stories = [
      { ...story, estimate: first, status: "estimated" },
      { ...story, id: "second", estimate: second, status: "estimated" },
    ];
    show(env);
    expect(screen.getByRole("heading", { name: "2 of 2 estimated" })).toBeTruthy();
  });

  it.each([
    [["0"], "1 of 1 estimated · 0 points"],
    [["0", "0.14", "0.14"], "3 of 3 estimated · 0.3 points"],
  ])("totals the numeric estimates %j on the display", (estimates, heading) => {
    const env = poker(false);
    env.endedAt = "2026-08-18T10:30:00.000Z";
    const [story] = env.state.stories;
    env.state.currentStoryId = null;
    env.state.stories = estimates.map((estimate, i) => ({ ...story, id: `n${i}`, estimate, status: "estimated" as const }));
    show(env);
    expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
  });

  it("shows the standup speaker and timer but no entry text", async () => {
    const { container } = show({
      ...base,
      kind: "standup",
      revealed: false,
      state: {
        entries: [{ userId: "dana", yesterday: "shipped the SECRET-Y", today: "pairing on SECRET-T", blockers: "SECRET-B", position: 1, skipped: false }],
        currentSpeakerId: "dana",
        speakerStartedAt: "2026-08-18T10:00:00.000Z",
        secondsPerPerson: 90,
      },
    } as unknown as Envelope);
    expect(screen.getByRole("heading", { name: "Dana Whitfield is speaking" })).toBeTruthy();
    expect(screen.getByText(/Each turn is 90 seconds/)).toBeTruthy();
    expect(container.textContent).not.toContain("SECRET");
    await expectNoViolations(container);
  });

  it("strips bidi overrides from a poker participant's name", () => {
    const env = poker(false);
    env.participants = [
      makePerson({ userId: "dana", name: "Dana‮Whitfield" }),
      makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
    ];
    const { container } = show(env);
    expect(container.textContent).not.toContain("‮");
    expect(screen.getByText("DanaWhitfield")).toBeTruthy();
  });

  function standupEnv(phase: string, state: object): Envelope {
    return {
      ...base,
      kind: "standup",
      phase,
      revealed: false,
      state: { currentSpeakerId: null, speakerStartedAt: null, secondsPerPerson: 90, ...state },
    } as unknown as Envelope;
  }
  const rows = [
    { userId: "dana", position: 1, ready: true, skipped: false, yesterday: "SECRET-Y1", today: "SECRET-T1", blockers: "SECRET-B1" },
    { userId: "marcus", position: 2, ready: false, skipped: false, yesterday: "SECRET-Y2", today: "SECRET-T2", blockers: "SECRET-B2" },
  ];

  it("shows the ready count and who is still writing while gathering", () => {
    const { container } = show(standupEnv("", { entries: rows }));
    expect(container.textContent).not.toContain("SECRET");
    expect(screen.getByText((_, n) => n?.className === "tt-p-sub" && n.textContent === "still writing: Marcus Okonjo")).toBeTruthy();
    expect(document.querySelector(".tt-p-center .tt-p-big")?.textContent).toBe("1 of 2");
  });

  it("shows who is next and where the round is while speaking", () => {
    const { container } = show(
      standupEnv("speaking", {
        entries: rows,
        currentSpeakerId: "dana",
        speakerStartedAt: "2026-08-18T10:00:00.000Z",
      }),
    );
    expect(container.textContent).not.toContain("SECRET");
    expect(screen.getByText((_, n) => n?.className === "tt-p-csub" && n.textContent === "Next: Marcus Okonjo · 1 of 2")).toBeTruthy();
    const progress = screen.getByRole("progressbar", { name: "Turn progress" });
    expect(progress.getAttribute("aria-valuenow")).toBe("1");
    expect(progress.getAttribute("aria-valuemax")).toBe("2");
  });

  it("turns the heading, seat labels and clock over together when the marker lands", () => {
    vi.useFakeTimers();
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = proto.animate;
    proto.animate = vi.fn(() => ({ cancel() {}, finished: new Promise(() => {}), onfinish: null }));
    try {
      const turn = (id: string, startedAt: string) => standupEnv("speaking", { entries: rows, currentSpeakerId: id, speakerStartedAt: startedAt });
      const view = show(turn("dana", "2026-08-18T10:00:00.000Z"));
      const cues = () => ({
        head: screen.getByRole("heading", { level: 1 }).textContent?.replace(/^[A-Z]{2}/, ""),
        clock: document.querySelector(".tt-p-timer")?.textContent,
        seat: document.querySelector('[data-seat-user="dana"] [data-seat-state]')?.textContent,
        next: document.querySelector(".tt-p-center .tt-p-csub")?.textContent,
      });
      mockEnv = turn("marcus", "2026-08-18T10:00:30.000Z");
      view.rerender(<PresentPage />);
      // Mid-flight: every cue still names Dana's turn.
      expect(cues()).toEqual({ head: "Dana Whitfield is speaking", clock: "1:00", seat: "Speaking", next: "Next: Marcus Okonjo · 1 of 2" });
      // Landed: Marcus's 90s turn, 2s of it gone.
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(cues()).toEqual({ head: "Marcus Okonjo is speaking", clock: "1:28", seat: "Spoke", next: "Last turn · 2 of 2" });
    } finally {
      proto.animate = had;
      vi.useRealTimers();
    }
  });

  it("says the round is complete when it is done, with what was given", () => {
    const { container } = show(standupEnv("done", { entries: rows }));
    expect(container.textContent).not.toContain("SECRET");
    expect(screen.getByRole("heading", { name: "Round complete" })).toBeTruthy();
    expect(screen.getByText("0 skipped · 2 blockers")).toBeTruthy();
    expect(document.querySelector(".tt-p-center .tt-p-big")?.textContent).toBe("2 of 2");
  });

  it("counts an away writer as away, not still writing", () => {
    const env = standupEnv("", { entries: [...rows, { userId: "rafael", position: 3, ready: false, skipped: false }] });
    env.participants = [...env.participants, makePerson({ userId: "rafael", name: "Rafael Diaz" })];
    show(env);
    expect(screen.getByText((_, n) => n?.className === "tt-p-sub" && n.textContent === "still writing: Marcus Okonjo")).toBeTruthy();
    expect(screen.getByText("ready to start · away: Rafael Diaz")).toBeTruthy();
    expect(document.querySelector('[data-seat-user="rafael"] [data-seat-state]')?.textContent).toBe("Not here yet");
  });

  it("shows only counts for an ended standup, never entry text", () => {
    const skippedRow = { userId: "marcus", position: 2, ready: false, skipped: true, yesterday: "SECRET-Y3", today: "", blockers: "" };
    const env = standupEnv("speaking", { entries: [rows[0], skippedRow], currentSpeakerId: "dana", speakerStartedAt: "2026-08-18T10:00:00.000Z" });
    env.endedAt = "2026-08-18T10:30:00.000Z";
    const { container } = show(env);
    expect(container.textContent).not.toContain("SECRET");
    expect(screen.getByRole("heading", { name: "Round ended early" })).toBeTruthy();
    expect(screen.getByText("1 skipped · 1 blocker")).toBeTruthy();
    expect(document.querySelector(".tt-p-center .tt-p-big")?.textContent).toBe("1 of 2");
    expect(container.textContent).not.toMatch(/Each turn is/);
  });

  it("says no one is at the table when every writer is away", () => {
    const env = standupEnv("", { entries: rows.map((e) => ({ ...e, ready: false })) });
    env.presence = [];
    show(env);
    expect(document.querySelector(".tt-p-center .tt-p-big")?.textContent).toBe("No one is at the table");
    expect(screen.getByText("away: Dana Whitfield and Marcus Okonjo")).toBeTruthy();
    expect(document.querySelector(".tt-p-sub")).toBeNull();
  });

  it("counts a round where everyone skipped as no updates", () => {
    show(standupEnv("done", { entries: rows.map((e) => ({ ...e, skipped: true })) }));
    expect(document.querySelector(".tt-p-center .tt-p-big")?.textContent).toBe("0 of 2");
    expect(screen.getByText("2 skipped · no blockers")).toBeTruthy();
  });

  it("shows updates on file when the standup ends before the first turn", () => {
    const env = standupEnv("gathering", { entries: rows });
    env.endedAt = "2026-08-18T10:30:00.000Z";
    const { container } = show(env);
    expect(screen.getByRole("heading", { name: "Updates on file" })).toBeTruthy();
    expect(container.textContent).not.toContain("SECRET");
  });

  it("strips bidi overrides from the standup speaker's name", () => {
    const { container } = show({
      ...base,
      kind: "standup",
      revealed: false,
      participants: [
        makePerson({ userId: "dana", name: "Dana‮Whitfield" }),
        makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
      ],
      state: {
        entries: [],
        currentSpeakerId: "dana",
        speakerStartedAt: null,
        secondsPerPerson: 90,
      },
    } as unknown as Envelope);
    expect(container.textContent).not.toContain("‮");
    expect(screen.getByRole("heading", { name: "DanaWhitfield is speaking" })).toBeTruthy();
  });

  it("marks a guest poker participant the same way every other roster does", () => {
    const env = poker(false);
    env.participants = [
      makePerson({ userId: "dana", name: "Dana Whitfield", guest: true }),
      makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
    ];
    show(env);
    expect(screen.getByText("Dana Whitfield · guest")).toBeTruthy();
    expect(screen.getByText("Marcus Okonjo", { selector: "[data-seat-name-text]" })).toBeTruthy();
  });

  it("marks a guest standup speaker the same way every other roster does", () => {
    show({
      ...base,
      kind: "standup",
      revealed: false,
      participants: [
        makePerson({ userId: "dana", name: "Dana Whitfield", guest: true }),
        makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
      ],
      state: {
        entries: [],
        currentSpeakerId: "dana",
        speakerStartedAt: null,
        secondsPerPerson: 90,
      },
    } as unknown as Envelope);
    expect(screen.getByRole("heading", { name: /Dana Whitfield.*guest.*is speaking/ })).toBeTruthy();
  });

  it("calls useSession with the session id parsed from the route", () => {
    show(poker(false), "sess-42");
    const calls = vi.mocked(useSession).mock.calls;
    expect(calls[calls.length - 1][0]).toBe("sess-42");
  });

  it("shows the can't-be-shown message and does not crash when there is no session data", () => {
    const { container } = show(undefined);
    expect(screen.getByText("This room can't be shown")).toBeTruthy();
    expect(container.textContent).not.toContain("undefined");
  });
});

it("names the active child and parent with accepted sibling estimates without exposing votes", () => {
  const env = poker(false);
  const child = env.state.stories[0];
  child.parentId = "parent";
  env.state.stories.push(
    { ...child, id: "parent", parentId: null, planningRole: "context", title: "Original ticket", estimate: "13", votes: [] },
    { ...child, id: "sibling", title: "API slice", estimate: "3", estimateProvenance: "facilitator-set", votes: [] },
    { ...child, id: "blank", title: "Remaining scope", estimate: null, votes: [] },
  );
  for (const story of env.state.stories) if (story.parentId) story.planningRole = "planning";
  env.state.dependencies = [{ id: "edge", parentId: "parent", blockerId: "sibling", dependentId: "blank", reviewState: "planning", retiredAt: null }];
  show(env);
  expect(screen.queryByText("Split into 3 stories")).toBeNull();
  expect(document.querySelector(".tt-p-sub")?.textContent).toBe("Story 1 of 3 · split from PLAT-412 Original ticket");
  expect(screen.getByText((_, node) => node?.tagName === "B" && node.textContent === "Story 1 of 3")).toBeTruthy();
  const rail = screen.getByRole("list", { name: "Stories in this split" });
  expect(rail.hasAttribute("data-fan-rail")).toBe(true);
  expect(document.querySelectorAll("[data-story-id]").length).toBe(0);
  const [onTable, sibling, blank] = within(rail).getAllByRole("listitem");
  expect(onTable.getAttribute("aria-current")).toBe("true");
  expect(onTable.textContent).toContain("on the table");
  expect(sibling.textContent).toContain("API slice");
  expect(sibling.textContent).toContain("3");
  expect(blank.textContent).toContain("Not estimated");
  expect(blank.textContent).toContain("waits on API slice");
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("shows a resting split to the room with nothing to press or type", () => {
  const env = poker(false);
  const child = env.state.stories[0];
  child.parentId = "parent";
  env.state.stories.push(
    { ...child, id: "parent", parentId: null, planningRole: "context", title: "Original ticket", estimate: null, votes: [] },
    { ...child, id: "sibling", title: "API slice", estimate: "3", votes: [] },
  );
  for (const story of env.state.stories) if (story.parentId) story.planningRole = "planning";
  env.state.stories.push({ ...child, id: "gone", title: "Dropped", planningRole: "planning", removedAt: "2026-10-01T00:00:00Z", votes: [] });
  env.state.currentStoryId = null;
  show(env);
  expect(screen.getByRole("list", { name: "Stories in this split" })).toBeTruthy();
  expect(document.querySelector(".tt-p-sub")?.textContent).toBe("Split from PLAT-412 Original ticket");
  expect(screen.getByText("API slice")).toBeTruthy();
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(screen.queryByRole("textbox")).toBeNull();
});

it.each(["", "Original ticket"])("preserves parent identity for presenter title %j", title => {
  const env = poker(false);
  const child = env.state.stories[0];
  child.parentId = "parent";
  env.state.stories.push({...child,id:"parent",parentId:null,title,ref:"PAR-142",planningRole:"context",votes:[]});
  show(env);
  expect(document.querySelector(".tt-p-sub")?.textContent).toBe(`Story 1 of 1 · split from ${title ? `PAR-142 ${title}` : "PAR-142"}`);
});

function splittingOnTheTable(withDrafts: boolean): Envelope {
  const env = poker(true);
  const parent = env.state.stories[0];
  if (withDrafts) {
    env.state.stories.push(
      { ...parent, id: "a", ref: "", title: "Throttle per key", parentId: parent.id, planningRole: "proposed", votes: [], results: undefined, votedUserIds: [] },
      { ...parent, id: "b", ref: "", title: "Shared counter", parentId: parent.id, planningRole: "proposed", votes: [], results: undefined, votedUserIds: [] },
    );
  }
  return env;
}

it("shows the title, the seats and the revealed result of a story that was dealt with drafts already under it", () => {
  const env = splittingOnTheTable(true);
  env.state.stories[0].draftsParked = true;
  show(env);
  expect(screen.getByRole("heading", { level: 1, name: "PLAT-412 Rate-limit the join endpoint" })).toBeTruthy();
  expect(screen.getByText(/Dana Whitfield/)).toBeTruthy();
  expect(screen.getByText("13", { selector: "[data-present-answer]" })).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull();
});

it("shows no split for a story whose drafts are set aside and is not on the table", () => {
  const env = splittingOnTheTable(true);
  env.state.stories[0].draftsParked = true;
  env.state.currentStoryId = null;
  env.revealed = false;
  show(env);
  expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull();
  expect(screen.queryByText("Splitting")).toBeNull();
  expect(screen.getByRole("heading", { level: 1, name: "No story on the table" })).toBeTruthy();
});

it("gives the stage to the split while the story on the table is being split in front of the room", () => {
  show(splittingOnTheTable(true));
  expect(screen.getByRole("list", { name: "Stories in this split" })).toBeTruthy();
  expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
});

it("shows the title, the seats and the result when a committed ticket itself is on the table", () => {
  const env = poker(true);
  const parent = env.state.stories[0];
  Object.assign(parent, { planningRole: "context", splitRevision: 3 });
  env.state.stories.push(
    { ...parent, id: "a", ref: "", title: "Cart", parentId: parent.id, planningRole: "planning", estimate: "5", votedUserIds: [], votes: undefined, results: undefined },
    { ...parent, id: "b", ref: "", title: "Payment", parentId: parent.id, planningRole: "planning", estimate: "8", votedUserIds: [], votes: undefined, results: undefined },
  );
  show(env);
  expect(document.querySelector(".tt-p-sub")).toBeNull();
  expect(screen.getByRole("heading", { level: 1, name: "PLAT-412 Rate-limit the join endpoint" })).toBeTruthy();
  expect(screen.getByText(/Dana Whitfield/)).toBeTruthy();
  expect(screen.getByText("13", { selector: "[data-present-answer]" })).toBeTruthy();
});

describe("PresentPage tab title", () => {
  it("carries the session title instead of the URL", () => {
    mockEnv = poker(false);
    renderApp(<PresentPage id="sess-1" />);
    expect(document.title).toBe("Sprint 12 - Parley");
  });
});

describe("PresentPage shared screen", () => {
  it("takes its kind from ?kind while the room loads", () => {
    mockEnv = undefined;
    mockIsLoading = true;
    try {
      renderApp(<PresentPage />, { route: "/session/sess-1/present?kind=standup", path: "/session/:id/present" });
      expect(document.querySelector("main")?.getAttribute("data-kind")).toBe("standup");
      expect(screen.getByText("Pulling up a chair…")).toBeTruthy();
    } finally {
      mockIsLoading = false;
    }
  });

  it("lets the room's own kind win over ?kind", () => {
    mockEnv = poker(false);
    renderApp(<PresentPage />, { route: "/session/sess-1/present?kind=standup", path: "/session/:id/present" });
    expect(document.querySelector("main")?.getAttribute("data-kind")).toBe("poker");
  });

  it("closes the tab on Exit", () => {
    // Fake timers keep the 250ms fallback from firing after this file's window is gone.
    vi.useFakeTimers();
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    try {
      show(poker(false));
      screen.getByRole("link", { name: "Exit" }).click();
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      close.mockRestore();
    }
  });

  it("offers no Exit when mounted as the Meet main stage", () => {
    mockEnv = poker(false);
    renderApp(<PresentPage id="sess-1" />);
    expect(screen.queryByText("Exit")).toBeNull();
    expect(document.querySelector(".tt-p-exit")).toBeNull();
  });

  it("falls back to the room when the browser refuses to close the tab", () => {
    vi.useFakeTimers();
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    try {
      mockEnv = poker(false);
      const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
      render(
        <MemoryRouter initialEntries={["/session/sess-1/present"]}>
          <Routes>
            <Route path="/session/:id/present" element={<PresentPage />} />
            <Route path="/session/:id" element={<Where />} />
          </Routes>
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByText("Exit"));
      act(() => {
        vi.advanceTimersByTime(249);
      });
      expect(screen.queryByTestId("where")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByTestId("where").textContent).toBe("/session/sess-1");
    } finally {
      close.mockRestore();
      vi.useRealTimers();
    }
  });

  it("closes the tab on Escape", () => {
    // Fake timers for the same reason as Exit above.
    vi.useFakeTimers();
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    try {
      show(poker(false));
      fireEvent.keyDown(document, { key: "Escape" });
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      close.mockRestore();
    }
  });

  it("shows where to join from the room's space", () => {
    show(poker(false));
    expect(screen.getByText(`${location.host}/o/acme/s/platform-team`)).toBeTruthy();
  });

  it("leaves no reveal timer running when unmounted mid-reveal", () => {
    vi.useFakeTimers();
    try {
      mockEnv = poker(false);
      const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
      mockEnv = poker(true);
      view.rerender(<PresentPage />);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds the result until the last flip has finished, not for a predicted time", async () => {
    vi.useFakeTimers();
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = proto.animate;
    // A seat card's turn ends only when the test says so, as in a background tab.
    const turns: (() => void)[] = [];
    proto.animate = vi.fn(function (this: Element) {
      let end = () => {};
      const finished = new Promise<void>((res) => (end = res));
      if (this.closest(".tt-p-seat")) turns.push(end);
      else end();
      return { cancel() {}, finish() {}, pause() {}, play() {}, finished, onfinish: null, playState: "running" };
    });
    try {
      mockEnv = poker(false);
      const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
      mockEnv = poker(true);
      view.rerender(<PresentPage />);
      const shown = () => screen.getByText("13", { selector: "[data-present-answer]" }).closest("[data-shown]");
      // Far past the nominal 390ms (a 300ms turn and a 90ms beat), short of
      // the 3300ms fallback: Dana's card is still turning.
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(turns.length).toBeGreaterThan(0);
      expect(shown()).toBeNull();
      // The turn in ends, the face swaps edge-on, and the turn out ends.
      while (turns.length) await act(async () => turns.shift()!());
      act(() => {
        vi.advanceTimersByTime(89);
      });
      expect(shown()).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(shown()).not.toBeNull();
      view.unmount();
    } finally {
      proto.animate = had;
      vi.useRealTimers();
    }
  });

  it("at the fallback sets every card face up before the result, from the wave planned at the reveal", () => {
    vi.useFakeTimers();
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = proto.animate;
    proto.animate = vi.fn(() => ({ cancel() {}, finish() {}, pause() {}, play() {}, finished: new Promise(() => {}), onfinish: null, playState: "running" }));
    try {
      mockEnv = poker(false);
      const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
      mockEnv = poker(true);
      view.rerender(<PresentPage />);
      // Mid-wave the chair passes to Marcus: Dana's planned 0ms start and 300ms turn stand.
      act(() => {
        vi.advanceTimersByTime(100);
      });
      mockEnv = { ...poker(true), facilitatorId: "marcus" };
      view.rerender(<PresentPage />);
      const shown = () => screen.getByText("13", { selector: "[data-present-answer]" }).closest("[data-shown]");
      // 300ms turn + 3000ms fallback forces the faces at 3300ms; the result follows the 90ms beat.
      act(() => {
        vi.advanceTimersByTime(3199);
      });
      expect(document.querySelectorAll('.tt-p-seat [data-pcard="back"]').length).toBe(1);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(document.querySelectorAll('.tt-p-seat [data-pcard="back"]').length).toBe(0);
      act(() => {
        vi.advanceTimersByTime(89);
      });
      expect(shown()).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(shown()).not.toBeNull();
      view.unmount();
    } finally {
      proto.animate = had;
      vi.useRealTimers();
    }
  });

  it("shows a replacement round's result at once when the same voter plays again", async () => {
    vi.useFakeTimers();
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = proto.animate;
    proto.animate = vi.fn(() => ({ cancel() {}, finish() {}, pause() {}, play() {}, finished: new Promise(() => {}), onfinish: null, playState: "running" }));
    try {
      mockEnv = poker(false);
      const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
      mockEnv = poker(true);
      view.rerender(<PresentPage />);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      // Round 2, already revealed: Dana again, now 8.
      const next = poker(true);
      next.version = 2;
      next.state.roundVersion = 2;
      next.state.stories[0].votes = [{ userId: "dana", value: "8" }];
      mockEnv = next;
      view.rerender(<PresentPage />);
      await act(async () => {
        vi.advanceTimersByTime(90);
      });
      expect(screen.getByText("8", { selector: "[data-present-answer]" }).closest("[data-shown]")).not.toBeNull();
      view.unmount();
    } finally {
      proto.animate = had;
      vi.useRealTimers();
    }
  });

  it("shows a replacement round's result when an earlier round's turn is still pending", async () => {
    vi.useFakeTimers();
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = proto.animate;
    // Dana's round-1 turn never ends.
    proto.animate = vi.fn(() => ({ cancel() {}, finish() {}, pause() {}, play() {}, finished: new Promise(() => {}), onfinish: null, playState: "running" }));
    try {
      mockEnv = poker(false);
      const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
      mockEnv = poker(true);
      view.rerender(<PresentPage />);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      // A newer round, already revealed, arrives with no reset between: only Marcus voted 8.
      const next = poker(true);
      next.version = 2;
      next.state.roundVersion = 2;
      next.state.stories[0].votedUserIds = ["marcus"];
      next.state.stories[0].votes = [{ userId: "marcus", value: "8" }];
      mockEnv = next;
      view.rerender(<PresentPage />);
      await act(async () => {
        vi.advanceTimersByTime(90);
      });
      expect(screen.getByText("8", { selector: "[data-present-answer]" }).closest("[data-shown]")).not.toBeNull();
      view.unmount();
    } finally {
      proto.animate = had;
      vi.useRealTimers();
    }
  });

  it("gives an ordinal deck Most and its range, never a median or mean", () => {
    const env = poker(true);
    env.state.deck = { name: "custom", values: ["8", "0"], ordinal: true };
    env.state.stories[0].votedUserIds = ["dana", "marcus"];
    env.state.stories[0].votes = [{ userId: "dana", value: "8" }, { userId: "marcus", value: "0" }];
    show(env);
    const stats = Object.fromEntries([...document.querySelectorAll(".tt-p-stats > div")].map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
    expect(stats).toEqual({ Most: "No repeats", Min: "8", Max: "0" });
  });

  it("shows at most three slots in a histogram column, so faces never cover each other", () => {
    const env = poker(true);
    env.participants = [...env.participants, makePerson({ userId: "rafael", name: "Rafael Diaz" }), makePerson({ userId: "levi", name: "Levi Carter" })];
    env.presence = ["dana", "marcus", "rafael", "levi"];
    env.state.stories[0].votedUserIds = ["dana", "marcus", "rafael", "levi"];
    env.state.stories[0].votes = ["dana", "marcus", "rafael", "levi"].map((userId) => ({ userId, value: "5" }));
    show(env);
    const col = document.querySelector(".tt-p-col[data-win]")!;
    expect(col.querySelectorAll("[data-pface]:not([data-more])").length).toBe(2);
    expect(col.querySelector("[data-more]")?.textContent).toBe("+2");
  });

  const crowded = () => {
    const env = poker(true);
    env.participants = [...env.participants, makePerson({ userId: "rafael", name: "Rafael Diaz" }), makePerson({ userId: "levi", name: "Levi Carter" })];
    env.presence = ["dana", "marcus", "rafael", "levi"];
    env.state.stories[0].votedUserIds = ["dana", "marcus", "rafael", "levi"];
    env.state.stories[0].votes = ["dana", "marcus", "rafael", "levi"].map((userId) => ({ userId, value: "5" }));
    return env;
  };
  const faces = () => [...document.querySelectorAll(".tt-p-col[data-win] [data-pface]:not([data-more])")].map((f) => f.textContent);

  it("keeps the viewer's own face in a crowded histogram column", async () => {
    mockMe = () => Promise.resolve({ id: "levi" });
    show(crowded());
    await vi.waitFor(() => expect(faces()).toContain("LC"));
    expect(faces()).toHaveLength(2);
  });

  it("still renders the histogram when /api/me fails", async () => {
    show(crowded());
    await act(async () => {});
    expect(faces()).toHaveLength(2);
    expect(faces()).not.toContain("LC");
  });

  it("keeps a turned card face-up when a seat joins mid-reveal", () => {
    vi.useFakeTimers();
    try {
      const both = (revealed: boolean, extra = false) => {
        const env = poker(revealed);
        env.state.stories[0].votedUserIds = ["dana", "marcus"];
        env.state.stories[0].votes = [{ userId: "dana", value: "3" }, { userId: "marcus", value: "8" }];
        if (extra) env.participants = [env.participants[0], makePerson({ userId: "rafael", name: "Rafael Diaz" }), env.participants[1]];
        return env;
      };
      mockEnv = both(false);
      const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
      mockEnv = both(true);
      view.rerender(<PresentPage />);
      // Marcus turns at 60ms with two seats; with Rafael seated before him he would turn at 123ms.
      act(() => {
        vi.advanceTimersByTime(100);
      });
      const marcus = () => document.querySelector('[data-seat-user="marcus"] [data-pcard]')?.getAttribute("data-pcard");
      expect(marcus()).toBe("face");
      mockEnv = both(true, true);
      view.rerender(<PresentPage />);
      expect(marcus()).toBe("face");
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not replay a landed card's spring when its pace changes", () => {
    vi.useFakeTimers();
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = proto.animate;
    const landings: Element[] = [];
    proto.animate = vi.fn(function (this: Element) {
      if (this.classList.contains("tt-p-card-at")) landings.push(this);
      return { cancel() {}, finished: new Promise(() => {}), onfinish: null };
    });
    try {
      const both = (revealed: boolean, extra = false) => {
        const env = poker(revealed);
        env.state.stories[0].votedUserIds = ["dana", "marcus"];
        env.state.stories[0].votes = [{ userId: "dana", value: "3" }, { userId: "marcus", value: "8" }];
        if (extra) env.participants = [env.participants[0], makePerson({ userId: "rafael", name: "Rafael Diaz" }), env.participants[1]];
        return env;
      };
      mockEnv = both(false);
      const view = renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
      mockEnv = both(true);
      view.rerender(<PresentPage />);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      const marcusAt = document.querySelector('[data-seat-user="marcus"] .tt-p-card-at');
      expect(landings.filter((el) => el === marcusAt)).toHaveLength(1);
      // Rafael sits down before Marcus, so Marcus's flipMs changes.
      mockEnv = both(true, true);
      view.rerender(<PresentPage />);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(landings.filter((el) => el === marcusAt)).toHaveLength(1);
      view.unmount();
    } finally {
      proto.animate = had;
      vi.useRealTimers();
    }
  });

  it("marks each standup seat's place in the turn order", () => {
    mockEnv = {
      ...base,
      kind: "standup",
      phase: "speaking",
      revealed: false,
      participants: [
        makePerson({ userId: "dana", name: "Dana Whitfield" }),
        makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
        makePerson({ userId: "levi", name: "Levi Brooks" }),
      ],
      presence: ["dana", "marcus", "levi"],
      state: {
        entries: [
          { userId: "dana", position: 1, ready: true },
          { userId: "marcus", position: 2, ready: true },
          { userId: "levi", position: 3, ready: true },
        ],
        currentSpeakerId: "marcus",
        speakerStartedAt: "2026-08-18T10:00:00.000Z",
        secondsPerPerson: 90,
      },
    } as unknown as Envelope;
    renderApp(<PresentPage id="sess-1" />);
    const state = (id: string) => document.querySelector(`[data-seat-user="${id}"] [data-seat-state]`)?.textContent;
    expect([state("dana"), state("marcus"), state("levi")]).toEqual(["Spoke", "Speaking", "Up next"]);
    expect(document.querySelector('[data-seat-user="marcus"]')?.hasAttribute("data-now")).toBe(true);
    expect(document.querySelector('[data-seat-user="dana"]')?.hasAttribute("data-now")).toBe(false);
  });
});

describe("throws on the shared screen", () => {
  // Stamped when delivered, as useSession does: never stale on a slow run.
  const heart = (over: Partial<ReceivedReaction> = {}): ReceivedReaction => ({ id: "r1", from: "marcus", to: "dana", emote: "heart", at: Date.now(), ...over });
  const showThrow = (throwsEnabled?: boolean) => {
    mockEnv = { ...poker(false), throwsEnabled };
    const view = renderApp(<PresentPage id="sess-1" />);
    // As the server stamps the frame: accepted while the room's switch was off.
    mockReactions = [heart({ throwsOn: throwsEnabled !== false })];
    view.rerender(<PresentPage id="sess-1" />);
    return view.container;
  };
  beforeEach(() => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const x = { dana: 300, marcus: 700 }[this.dataset.throwAnchor ?? ""];
      return (x ? { left: x - 40, top: 300, width: 80, height: 80, right: x + 40, bottom: 380, x: x - 40, y: 300 } : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 }) as DOMRect;
    });
    return () => vi.restoreAllMocks();
  });

  it("draws a throw from the sender's seat to the target's on the room's engine, with no seat menu", () => {
    const container = showThrow();
    const disc = container.querySelector<HTMLElement>('[data-reaction="r1"]');
    expect(disc).not.toBeNull();
    // Painted at the sender's head, about to fly: the room's engine, not a still.
    expect(disc!.dataset.still).toBeUndefined();
    expect(disc!.style.transform).toMatch(/translate\(/);
    expect(container.querySelector('[data-throw-anchor="dana"]')).not.toBeNull();
    // A display, not a seat: nothing on it opens a menu or announces.
    expect(container.querySelector("[aria-haspopup=menu]")).toBeNull();
    expect(screen.queryByTestId("throw-announcer")).toBeNull();
  });

  it("lets a disc in flight finish when throws go off, and never plays what arrived while off", () => {
    let frames: FrameRequestCallback[] = [];
    let now = 1000;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { frames.push(cb); return frames.length; });
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const tick = () => act(() => { now += 16; const run = frames.splice(0); for (const cb of run) cb(now); });
    mockEnv = { ...poker(false), throwsEnabled: true };
    const view = renderApp(<PresentPage id="sess-1" />);
    mockReactions = [heart()];
    view.rerender(<PresentPage id="sess-1" />);
    tick();
    // Off with the heart in the air: it keeps moving on its own physics.
    mockEnv = { ...poker(false), throwsEnabled: false };
    view.rerender(<PresentPage id="sess-1" />);
    const disc = view.container.querySelector<HTMLElement>('[data-reaction="r1"]')!;
    const before = disc.style.transform;
    tick();
    expect(disc.isConnected).toBe(true);
    expect(disc.style.opacity).toBe("1");
    expect(disc.style.transform).not.toBe(before);
    // A throw received while off, delivered in the same batch as the frame that turns throws back on: never drawn.
    act(() => {
      mockReactions = [heart(), heart({ id: "r2", throwsOn: false })];
      mockEnv = { ...poker(false), throwsEnabled: true };
      view.rerender(<PresentPage id="sess-1" />);
    });
    tick();
    view.rerender(<PresentPage id="sess-1" />);
    tick();
    expect(view.container.querySelector('[data-reaction="r2"]')).toBeNull();
    frames = [];
  });

  it("follows the frame, not the room's envelope, when the switch frame is late either way", () => {
    // The off frame has not arrived yet: the envelope still says on, the reaction says off.
    mockEnv = { ...poker(false), throwsEnabled: true };
    const view = renderApp(<PresentPage id="sess-1" />);
    mockReactions = [heart({ id: "late-off", throwsOn: false })];
    view.rerender(<PresentPage id="sess-1" />);
    expect(view.container.querySelector('[data-reaction="late-off"]')).toBeNull();
    // The on frame has not arrived yet: the envelope still says off, the reaction says on.
    mockEnv = { ...poker(false), throwsEnabled: false };
    mockReactions = [heart({ id: "late-off", throwsOn: false }), heart({ id: "late-on", throwsOn: true })];
    view.rerender(<PresentPage id="sess-1" />);
    expect(view.container.querySelector('[data-reaction="late-on"]')).not.toBeNull();
  });

  it("draws nothing when the facilitator has turned throws off", () => {
    const container = showThrow(false);
    expect(container.querySelector("[data-reaction]")).toBeNull();
  });
});
