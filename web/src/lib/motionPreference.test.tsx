import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCalm, useMotionPreference } from "./motionPreference";

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? matches : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => {
  act(() => setCalm(false));
  vi.unstubAllGlobals();
});

describe("useMotionPreference", () => {
  it.each([
    [false, false, false],
    [true, false, true],
    [false, true, true],
    [true, true, true],
  ])("os reduce=%s, calm=%s -> reduced=%s", (os, calm, reduced) => {
    stubReducedMotion(os);
    if (calm) setCalm(true);
    const { result } = renderHook(() => useMotionPreference());
    expect(result.current.reduced).toBe(reduced);
  });

  it("follows the calm toggle live and persists it", () => {
    stubReducedMotion(false);
    const { result } = renderHook(() => useMotionPreference());
    expect(result.current.reduced).toBe(false);
    act(() => result.current.setCalm(true));
    expect(result.current.reduced).toBe(true);
    expect(localStorage.getItem("parley:calm")).toBe("1");
    act(() => result.current.setCalm(false));
    expect(result.current.reduced).toBe(false);
    expect(localStorage.getItem("parley:calm")).toBeNull();
  });
});
