import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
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
    // Priya is away.
    presence: ["dana", "marcus", "levi"],
    orgSlug: "acme", spaceSlug: "platform-team", serverTime: "2026-08-18T10:00:00.000Z",
    participants: ["Dana Whitfield", "Marcus Okonjo", "Priya Raman", "Levi Brooks"].map((name) =>
      makePerson({ userId: name.split(" ")[0].toLowerCase(), name })),
    state: {
      entries, currentSpeakerId: null, speakerStartedAt: null, secondsPerPerson: 90,
      commitments: [],
      changes: [{ id: "c1", userId: "dana", text: "Ship the rate limit", outcome: "landed" }],
      kudos: [{ id: "k1", fromUserId: "levi", toUserId: "dana", text: "Thanks for the review" }],
    } as unknown as Envelope["state"],
    ...over,
  };
}

/**
 * Dana spoke with an update and a blocker; Marcus was skipped (with words on
 * file); Priya spoke with only a Yesterday line; Levi spoke with nothing.
 * By hand: 3 of 4 spoke, 1 skipped, 1 blocker, 1 update on file (Dana's Today).
 */
const ended = () => fixture("done", [
  row("dana", 1, { today: "Rate limits", blockers: "Waiting on review" }),
  row("marcus", 2, { skipped: true, today: "Skipped but written" }),
  row("priya", 3, { yesterday: "Docs" }),
  row("levi", 4),
], { endedAt: "2026-08-18T10:05:00Z" });

/** Dana and Levi ready, Marcus writing, Priya away and not ready. By hand: 2 of 4 ready. */
const gathering = () => fixture("", [
  row("dana", 1, { ready: true }),
  row("marcus", 2),
  row("priya", 3),
  row("levi", 4, { ready: true }),
]);

function serve(env: Envelope) {
  vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/plugins/panels")) return Promise.resolve(Response.json(noPluginPanels));
    if (path.endsWith("/standup-trend")) return Promise.resolve(Response.json({ weeks: [] }));
    if (path.endsWith("/standup-suggestion")) return Promise.resolve(Response.json({ yesterday: "" }));
    if (path.endsWith("/api/sessions/sess-1")) return Promise.resolve(Response.json(env));
    return Promise.resolve(new Response(null, { status: 401 }));
  });
}
const me = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 };
const seat = (id: string) => document.querySelector(`[data-spot="${id}"] [data-seat-state], [data-seat-user="${id}"] [data-seat-state]`)?.textContent;
const ids = ["dana", "marcus", "priya", "levi"];

describe("room, Present and summary read one standup the same way", () => {
  it("count who spoke and label the seats alike once the round has ended", async () => {
    const env = ended();
    serve(env);
    renderApp(<StandupRoom env={env} me={me} />);
    expect(document.querySelector(".tt-su-recap .tt-su-tally")?.textContent).toBe("3 of 4 spoke");
    expect(document.querySelector(".tt-su-sub")?.textContent).toBe("3 of 4 spoke · 1 blocker");
    expect(screen.getByText("1 on file")).toBeTruthy();
    expect([...document.querySelectorAll(".tt-su-recap-seats [data-seat-state]")].map((n) => n.textContent)).toEqual(["Spoke", "Skipped", "Spoke", "Spoke"]);
    cleanup();

    mockEnv = env;
    renderApp(<PresentPage id="sess-1" />);
    expect(document.querySelector(".tt-p-center .tt-p-big")?.textContent).toBe("3 of 4");
    expect(document.querySelector(".tt-p-center .tt-p-csub")?.textContent).toBe("spoke");
    expect(document.querySelector(".tt-p-sub")?.textContent).toBe("1 skipped · 1 reported a blocker");
    expect(ids.map(seat)).toEqual(["Spoke", "Skipped", "Spoke", "Spoke"]);
    // A finished room invites nobody.
    expect(screen.queryByText("Join at")).toBeNull();
    cleanup();

    renderApp(<StandupSummaryPage id="sess-1" />);
    await screen.findByRole("heading", { level: 1, name: "Daily" });
    expect(document.querySelector(".tt-su-tally")?.textContent).toBe("3 of 4 spoke");
    expect(screen.getByText("1 on file")).toBeTruthy();
    // The sections the ended room shows: commitments and kudos too.
    expect(screen.getByRole("heading", { name: "Commitments" })).toBeTruthy();
    expect(screen.getByText("Ship the rate limit")).toBeTruthy();
    expect(screen.getByText("Thanks for the review")).toBeTruthy();
  });

  it("count the same ready seats out of the same table while gathering", () => {
    const env = gathering();
    serve(env);
    renderApp(<StandupRoom env={env} me={me} />);
    expect(document.querySelector(".tt-su-gather .tt-su-tally")?.textContent).toBe("2 of 4 ready");
    expect(ids.map(seat)).toEqual(["Ready", "Writing", "Not here yet", "Ready"]);
    cleanup();

    mockEnv = env;
    renderApp(<PresentPage id="sess-1" />);
    expect(document.querySelector(".tt-p-center .tt-p-big")?.textContent).toBe("2 of 4");
    expect(document.querySelector(".tt-p-center .tt-p-csub")?.textContent).toBe("ready to start · away: Priya Raman");
    expect(ids.map(seat)).toEqual(["Ready", "Writing", "Not here yet", "Ready"]);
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
