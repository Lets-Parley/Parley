import { renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Envelope } from "../lib/api";
import { pageStatus, pageStatuses, renderApp } from "../test/render";
import { EndedBanner, endedAtText, useJustEnded } from "./EndedBanner";

function envelope(endedAt: string | null): Envelope {
  return {
    endedAt,
    orgSlug: "acme",
    spaceSlug: "team",
  } as Envelope;
}

describe("endedAtText", () => {
  it("formats recent and older end times", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-13T10:00:00Z"));
      expect(endedAtText("2026-12-13T09:59:00Z")).toContain("Dec");
      expect(endedAtText("2026-11-13T09:59:00Z")).toContain("Nov");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("EndedBanner", () => {
  it("renders the end time and back-to-space link", () => {
    renderApp(
      <EndedBanner
        env={envelope("2026-12-13T09:59:00Z")}
        guest={false}
        isFacilitator={false}
        onReopen={vi.fn()}
        announce={false}
      >
        Results
      </EndedBanner>,
    );

    expect(screen.getByRole("heading", { name: "This room has ended" })).toBeTruthy();
    expect(screen.getByText(/Ended .+ Its results are saved in the space/)).toBeTruthy();
    expect(screen.getByText("Results")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Back to the space" }).getAttribute("href"),
    ).toBe("/o/acme/s/team");
  });

  it("announces an ended session only when requested", () => {
    const { rerender } = renderApp(
      <EndedBanner
        env={envelope("2026-12-13T09:59:00Z")}
        guest={true}
        isFacilitator={false}
        onReopen={vi.fn()}
        announce={false}
      />,
    );
    expect(pageStatuses()).toHaveLength(0);

    rerender(
      <EndedBanner
        env={envelope("2026-12-13T09:59:00Z")}
        guest={true}
        isFacilitator={false}
        onReopen={vi.fn()}
        announce
      />,
    );
    expect(pageStatus().textContent).toBe("This room has ended.");
  });
});

describe("useJustEnded", () => {
  it("stays false when the room has already ended on first render", () => {
    const { result } = renderHook(() => useJustEnded("2026-12-13T09:59:00Z"));
    expect(result.current).toBe(false);
  });

  it("is true right after a live room ends and false after reopen", () => {
    const { result, rerender } = renderHook(
      ({ endedAt }) => useJustEnded(endedAt),
      { initialProps: { endedAt: null as string | null } },
    );

    rerender({ endedAt: "2026-12-13T09:59:00Z" });
    expect(result.current).toBe(true);

    rerender({ endedAt: null });
    expect(result.current).toBe(false);
  });
});
