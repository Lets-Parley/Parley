import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { makePerson, renderApp } from "../test/render";
import { noPluginPanels } from "../test/queryFixtures";
import type { Envelope } from "../lib/api";
import { PresentPage } from "./PresentPage";
import { StandupRoom } from "./StandupRoom";
import { StandupSummaryPage } from "./StandupSummaryPage";

// Present reads its envelope from the socket hook; the room takes it as a prop.
let mockEnv: Envelope | undefined;
vi.mock("../lib/useSession", () => ({
  REACTION_TTL_MS: 3000,
  useSession: vi.fn(() => ({ data: mockEnv, isLoading: false, status: "live", reactions: [], catchUp: null })),
}));

afterEach(() => {
  vi.restoreAllMocks();
  window.dispatchEvent(new Event("parley:session-cleared"));
});

const row = (userId: string, position: number, over: object = {}) => ({
  userId, yesterday: "", today: "", blockers: "", position, skipped: false, ready: false, postedAt: "2026-08-18T09:55:00Z", ...over,
});

function fixture(phase: string, entries: ReturnType<typeof row>[], over: Partial<Envelope> = {}): Envelope {
  return {
    id: "sess-1", kind: "standup", title: "Daily", phase, revealed: false, version: 1,
    facilitatorId: "dana", facilitatorConnected: true, endedAt: null,
    // Priya and Levi are away.
    presence: ["dana", "marcus"],
    orgSlug: "acme", spaceSlug: "platform-team", serverTime: "2026-08-18T10:00:00.000Z",
    participants: [
      ...["Dana Whitfield", "Marcus Okonjo", "Priya Raman", "Levi Brooks"].map((name) =>
        makePerson({ userId: name.split(" ")[0].toLowerCase(), name })),
      // Watching, not speaking: an entry Sam wrote is not counted anywhere.
      makePerson({ userId: "sam", name: "Sam Ortiz", spectator: true }),
    ],
    state: {
      entries, currentSpeakerId: null, speakerStartedAt: null, secondsPerPerson: 90,
      commitments: [],
      kudos: [{ id: "k1", fromUserId: "levi", toUserId: "dana", text: "Thanks for the review" }],
    } as unknown as Envelope["state"],
    ...over,
  };
}

/**
 * Dana spoke with an update and a blocker; Marcus was skipped (with words on
 * file); Priya spoke with only a Yesterday line; Levi spoke with nothing.
 * Sam, a spectator, also wrote one, which no view counts.
 * By hand: 3 of 4 spoke, 1 skipped, 1 blocker, 1 update on file (Dana's Today).
 */
const ended = () => fixture("done", [
  row("dana", 1, { today: "Rate limits", blockers: "Waiting on review" }),
  row("marcus", 2, { skipped: true, today: "Skipped but written" }),
  row("priya", 3, { yesterday: "Docs" }),
  row("levi", 4),
  row("sam", 5, { today: "Spectator notes", blockers: "Spectator blocker" }),
], { endedAt: "2026-08-18T10:05:00Z" });

/** Dana ready; Levi ready but away; Marcus writing; Priya away and not ready. By hand: 2 of 4 ready. */
const gathering = () => fixture("", [
  row("dana", 1, { ready: true }),
  row("marcus", 2),
  row("priya", 3),
  row("levi", 4, { ready: true }),
  row("sam", 5, { ready: true }),
]);

function serve(env: Envelope) {
  vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/plugins/panels")) return Promise.resolve(Response.json(noPluginPanels));
    if (path.endsWith("/standup-trend")) return Promise.resolve(Response.json({ weeks: [] }));
    if (path.endsWith("/standup-suggestion")) return Promise.resolve(Response.json({ yesterday: "" }));
    if (path.includes("/actions/") || path.endsWith("/entry")) return Promise.resolve(new Response(null, { status: 204 }));
    if (path.endsWith("/api/sessions/sess-1")) return Promise.resolve(Response.json(env));
    return Promise.resolve(new Response(null, { status: 401 }));
  });
}
const me = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 };
const seat = (id: string) => document.querySelector(`[data-spot="${id}"] [data-seat-state], [data-seat-user="${id}"] [data-seat-state]`)?.textContent;
const ids = ["dana", "marcus", "priya", "levi"];
const texts = (sel: string) => [...document.querySelectorAll(sel)].map((n) => n.textContent);

describe("room, Present and summary read one standup the same way", () => {
  it("count who spoke and label the seats alike once the round has ended", async () => {
    const env = ended();
    serve(env);
    renderApp(<StandupRoom env={env} me={me} />);
    expect(document.querySelector(".tt-su-recap .tt-su-tally")?.textContent).toBe("3 of 4 spoke");
    expect(document.querySelector(".tt-su-sub")?.textContent).toBe("3 of 4 spoke · 1 blocker");
    expect(screen.getByText("1 on file")).toBeTruthy();
    expect(texts(".tt-su-recap-seats [data-seat-state]")).toEqual(["Spoke", "Skipped", "Spoke", "Spoke"]);
    cleanup();

    mockEnv = env;
    renderApp(<PresentPage id="sess-1" />);
    expect(document.querySelector(".tt-p-center .tt-p-big")?.textContent).toBe("3 of 4");
    expect(document.querySelector(".tt-p-center .tt-p-csub")?.textContent).toBe("spoke");
    expect(document.querySelector(".tt-p-sub")?.textContent).toBe("1 skipped · 1 blocker");
    expect(ids.map(seat)).toEqual(["Spoke", "Skipped", "Spoke", "Spoke"]);
    // A finished room invites nobody.
    expect(screen.queryByText("Join at")).toBeNull();
    cleanup();

    renderApp(<StandupSummaryPage id="sess-1" />);
    await screen.findByRole("heading", { level: 1, name: "Daily" });
    expect(document.querySelector(".tt-su-tally")?.textContent).toBe("3 of 4 spoke");
    expect(screen.getByText("1 on file")).toBeTruthy();
    expect(texts(".tt-su-recap-seats [data-seat-state]")).toEqual(["Spoke", "Skipped", "Spoke", "Spoke"]);
    expect(screen.queryByText("Spectator notes")).toBeNull();
    // The kudos the ended room shows are on the record too.
    expect(screen.getByText("Thanks for the review")).toBeTruthy();
  });

  it("count the same ready seats out of the same table while gathering", () => {
    const env = gathering();
    serve(env);
    renderApp(<StandupRoom env={env} me={me} />);
    expect(document.querySelector(".tt-su-gather .tt-su-tally")?.textContent).toBe("2 of 4 ready");
    expect(ids.map(seat)).toEqual(["Ready", "Writing", "Not here yet", "Ready, not here"]);
    cleanup();

    mockEnv = env;
    renderApp(<PresentPage id="sess-1" />);
    expect(document.querySelector(".tt-p-center .tt-p-big")?.textContent).toBe("2 of 4");
    expect(document.querySelector(".tt-p-center .tt-p-csub")?.textContent).toBe("ready to start · away: Priya Raman");
    expect(ids.map(seat)).toEqual(["Ready", "Writing", "Not here yet", "Ready, not here"]);
  });

  it("shows overtime on Present signed, as the room does", () => {
    // Dana's 90-second turn began 102 seconds ago: 12 seconds over.
    const env = fixture("speaking", [row("dana", 1), row("marcus", 2)], { serverTime: "2026-08-18T10:01:42.000Z" });
    Object.assign(env.state, { currentSpeakerId: "dana", speakerStartedAt: "2026-08-18T10:00:00.000Z" });
    vi.useFakeTimers({ now: new Date("2026-08-18T10:01:42.000Z"), toFake: ["Date"] });
    try {
      serve(env);
      renderApp(<StandupRoom env={env} me={me} />);
      expect(document.querySelector(".tt-su-digits")?.textContent).toBe("+0:12");
      cleanup();
      mockEnv = env;
      renderApp(<PresentPage id="sess-1" />);
      expect(document.querySelector(".tt-p-timer")?.textContent).toBe("+0:12");
      expect(screen.getByText("over time")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Marcus is speaking; Dana runs the room. */
function round(over: Partial<Envelope> = {}) {
  const env = fixture("speaking", [row("dana", 1), row("marcus", 2), row("priya", 3)], over);
  Object.assign(env.state, { currentSpeakerId: "marcus", speakerStartedAt: "2026-08-18T10:00:00.000Z", turnEndsRound: false, nextSpeakerId: "priya" });
  return env;
}
const dana = { id: "dana", name: "Dana Whitfield", avatarHue: 10 };
const actions = () => vi.mocked(globalThis.fetch).mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/actions/"));
const press = (key: string, init: object = {}, target: Element = document.body) => act(() => void fireEvent.keyDown(target, { key, ...init }));

describe("the facilitator's N key", () => {
  it("moves the round on, and is named on the button and under the options menu", async () => {
    serve(round());
    renderApp(<StandupRoom env={round()} me={dana} />);
    expect(screen.getByRole("button", { name: /^(Next|End turn)$/ }).getAttribute("aria-keyshortcuts")).toBe("N");
    await act(async () => screen.getByRole("button", { name: "Room options" }).click());
    expect(screen.getByTestId("key-hint").textContent).toBe("Press N to move the round on");
    await act(async () => void fireEvent.keyDown(document.body, { key: "Escape" }));
    press("n");
    expect(actions()).toEqual(["/api/sessions/sess-1/actions/next"]);
  });

  it.each([
    ["with Shift held", { shiftKey: true }],
    ["with Control held", { ctrlKey: true }],
    ["on key repeat", { repeat: true }],
  ])("does nothing %s", (_, init) => {
    serve(round());
    renderApp(<StandupRoom env={round()} me={dana} />);
    press("n", init);
    expect(actions()).toEqual([]);
  });

  it("does nothing for S, from a field, inside an open dialog, for a non-facilitator, or while reconnecting", () => {
    serve(round());
    const { rerender } = renderApp(<StandupRoom env={round()} me={dana} />);
    press("s");
    press("n", {}, document.querySelector("textarea")!);
    const dialog = document.body.appendChild(document.createElement("dialog"));
    dialog.setAttribute("open", "");
    press("n", {}, dialog);
    dialog.remove();
    rerender(<StandupRoom env={round()} me={dana} status="reconnecting" />);
    press("n");
    cleanup();
    renderApp(<StandupRoom env={round()} me={{ id: "priya", name: "Priya Raman", avatarHue: 20 }} />);
    press("n");
    expect(actions()).toEqual([]);
  });
});

describe("your own turn", () => {
  it("folds an idle composer away, but keeps one you are typing in", () => {
    const before = round();
    Object.assign(before.state, { currentSpeakerId: "dana" });
    serve(before);
    const marcus = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 };
    const view = renderApp(<StandupRoom env={before} me={marcus} />);
    view.rerender(<StandupRoom env={round()} me={marcus} />);
    expect(screen.queryByLabelText("yesterday")).toBeNull();
    cleanup();

    const typing = renderApp(<StandupRoom env={before} me={marcus} />);
    const field = screen.getByLabelText("yesterday");
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "half a sent" } });
    typing.rerender(<StandupRoom env={round()} me={marcus} />);
    expect(screen.getByLabelText("yesterday")).toBe(field);
    expect(document.activeElement).toBe(field);
    press("n", {}, field);
    expect(actions()).toEqual([]);
  });

  it("keeps an empty composer you have focused", () => {
    const before = round();
    Object.assign(before.state, { currentSpeakerId: "dana" });
    serve(before);
    const marcus = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 };
    const view = renderApp(<StandupRoom env={before} me={marcus} />);
    const field = screen.getByLabelText("yesterday");
    act(() => field.focus());
    view.rerender(<StandupRoom env={round()} me={marcus} />);
    expect(screen.getByLabelText("yesterday")).toBe(field);
    expect(document.activeElement).toBe(field);
  });

  it("keeps a composer holding words not yet saved, even without focus", () => {
    const before = round();
    Object.assign(before.state, { currentSpeakerId: "dana" });
    serve(before);
    const marcus = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 };
    const view = renderApp(<StandupRoom env={before} me={marcus} />);
    const field = screen.getByLabelText("yesterday");
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "not saved yet" } });
    act(() => field.blur());
    view.rerender(<StandupRoom env={round()} me={marcus} />);
    expect(screen.getByLabelText("yesterday")).toBe(field);
  });

  it("keeps Away days while you are in them, and N from there sends nothing", () => {
    const before = round();
    Object.assign(before.state, { currentSpeakerId: "marcus" });
    const mine = round();
    Object.assign(mine.state, { currentSpeakerId: "dana", nextSpeakerId: "marcus" });
    serve(before);
    const view = renderApp(<StandupRoom env={before} me={dana} />);
    const first = screen.getByLabelText("First day away");
    act(() => first.focus());
    view.rerender(<StandupRoom env={mine} me={dana} />);
    expect(screen.getByLabelText("First day away")).toBe(first);
    expect(document.activeElement).toBe(first);
    press("n", {}, first);
    expect(actions()).toEqual([]);
  });
});
