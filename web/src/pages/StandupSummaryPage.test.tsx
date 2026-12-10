import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { StandupSummaryPage } from "./StandupSummaryPage";
import { makePerson, renderApp } from "../test/render";

afterEach(() => vi.restoreAllMocks());

describe("StandupSummaryPage", () => {
  it("hands focus to the title once the record loads", async () => {
    const env = {
      id: "sess-1", kind: "standup", title: "Daily", phase: "done", revealed: false, version: 1,
      facilitatorId: "dana", facilitatorConnected: false, endedAt: "2026-08-18T10:05:00Z", presence: [],
      orgSlug: "acme", spaceSlug: "platform-team", serverTime: "2026-08-18T10:06:00Z",
      participants: [makePerson({ userId: "dana", name: "Dana Whitfield" })],
      state: { entries: [{ userId: "dana", yesterday: "y", today: "t", blockers: "", position: 1, skipped: false, ready: true }] },
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(env), { status: 200, headers: { "Content-Type": "application/json" } }));
    renderApp(<StandupSummaryPage id="sess-1" />);
    const h1 = await screen.findByRole("heading", { level: 1, name: "Daily" });
    expect(document.activeElement).toBe(h1);
  });
});
