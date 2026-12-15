import { afterEach, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { renderApp, makePerson } from "../test/render";
import type { Envelope } from "../lib/api";
import type { ConnectionStatus } from "../lib/socket";
import { PresentPage } from "./PresentPage";

// PresentPage through the real useSession: only the socket and the network are
// faked, so the hook's catch-up marker is what the page actually reads.
const hub: { onState: (s: unknown) => void; onStatus: (s: ConnectionStatus) => void } = { onState: () => {}, onStatus: () => {} };
vi.mock("../lib/socket", () => ({
  connectSession: (h: { onState: (s: unknown) => void; onStatus: (s: ConnectionStatus) => void }) => {
    hub.onState = h.onState;
    hub.onStatus = h.onStatus;
    return { stop: () => {}, retry: () => {} };
  },
}));

function poker(revealed: boolean, version: number): Envelope {
  return {
    id: "sess-1",
    title: "Sprint 12",
    phase: "voting",
    version,
    facilitatorId: "dana",
    facilitatorConnected: true,
    endedAt: null,
    presence: ["dana"],
    orgSlug: "acme",
    spaceSlug: "platform-team",
    participants: [makePerson({ userId: "dana", name: "Dana Whitfield" })],
    serverTime: "2026-08-18T10:00:30.000Z",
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
          votes: revealed ? [{ userId: "dana", value: "5" }] : [],
          results: revealed ? { histogram: [{ value: "5", count: 1 }], median: 5, average: 5, consensus: false } : undefined,
        },
      ],
    },
  } as Envelope;
}

afterEach(() => vi.restoreAllMocks());

it("loads over GET, then shows a reveal caught up after a reconnect at once", async () => {
  let served = poker(false, 1);
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const call = `${init?.method ?? "GET"} ${String(input)}`;
    asked.push(call);
    if (call === "GET /api/me") return new Response(JSON.stringify({ error: "signed out" }), { status: 401 });
    if (call === "GET /api/sessions/sess-1") return new Response(JSON.stringify(served), { status: 200 });
    return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  });
  renderApp(<PresentPage />, { route: "/session/sess-1/present", path: "/session/:id/present" });
  expect(await screen.findByRole("heading", { name: "PLAT-412 Rate-limit the join endpoint" })).toBeTruthy();
  expect(document.querySelectorAll('.tt-p-seat [data-pcard="back"]').length).toBe(1);

  // The reveal happens while this screen is away; the refetch on reconnect carries it.
  served = poker(true, 2);
  act(() => hub.onStatus("reconnecting"));
  act(() => hub.onStatus("live"));
  const answer = () => document.querySelector("[data-present-answer]");
  await waitFor(() => expect(answer()?.textContent).toBe("5"));
  // Missed, so shown at once: no wave to wait out.
  expect(answer()!.closest("[data-shown]")).not.toBeNull();
  expect(document.querySelectorAll('.tt-p-seat [data-pcard="face"]').length).toBe(1);
  expect(asked.filter((c) => c !== "GET /api/me")).toEqual(["GET /api/sessions/sess-1", "GET /api/sessions/sess-1"]);
});
