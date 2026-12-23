import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCalm, useMotionPreference } from "./motionPreference";

/** A matchMedia stub whose reduced-motion answer can change and notify listeners. */
function stubReducedMotion(initial: boolean) {
  const listeners = new Set<() => void>();
  const mql = {
    matches: initial,
    media: "(prefers-reduced-motion: reduce)",
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  };
  vi.stubGlobal("matchMedia", (query: string) =>
    query === mql.media ? mql : { ...mql, matches: false, media: query },
  );
  return (next: boolean) => {
    mql.matches = next;
    for (const l of listeners) l();
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  act(() => setCalm(false));
  vi.unstubAllGlobals();
  document.documentElement.classList.remove("reduce");
});

describe("useMotionPreference", () => {
  // [os, toggle, reduced, calm]
  it.each([
    [false, false, false, false],
    [true, false, true, true],
    [false, true, false, true],
    [true, true, true, true],
  ])("os=%s toggle=%s -> reduced=%s calm=%s", (os, toggle, reduced, calm) => {
    stubReducedMotion(os);
    if (toggle) setCalm(true);
    const { result } = renderHook(() => useMotionPreference());
    expect(result.current.reduced).toBe(reduced);
    expect(result.current.calm).toBe(calm);
    expect(document.documentElement.classList.contains("reduce")).toBe(reduced);
  });

  it("follows the calm toggle live and persists it", () => {
    stubReducedMotion(false);
    const { result } = renderHook(() => useMotionPreference());
    act(() => result.current.setCalm(true));
    expect(result.current.calm).toBe(true);
    expect(result.current.reduced).toBe(false);
    expect(localStorage.getItem("parley:calm")).toBe("1");
    act(() => result.current.setCalm(false));
    expect(result.current.calm).toBe(false);
    expect(localStorage.getItem("parley:calm")).toBeNull();
  });

  it("holds calm for the session when storage refuses the write", () => {
    stubReducedMotion(false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const { result } = renderHook(() => useMotionPreference());
    act(() => result.current.setCalm(true));
    expect(result.current.calm).toBe(true);
  });

  it("picks up calm set in another tab", () => {
    stubReducedMotion(false);
    const { result } = renderHook(() => useMotionPreference());
    act(() => {
      localStorage.setItem("parley:calm", "1");
      dispatchEvent(new StorageEvent("storage", { key: "parley:calm", newValue: "1" }));
    });
    expect(result.current.calm).toBe(true);
  });

  it("follows the OS setting changing while mounted", () => {
    const change = stubReducedMotion(false);
    const { result } = renderHook(() => useMotionPreference());
    expect(result.current.reduced).toBe(false);
    act(() => change(true));
    expect(result.current.reduced).toBe(true);
    expect(result.current.calm).toBe(true);
    expect(document.documentElement.classList.contains("reduce")).toBe(true);
    act(() => change(false));
    expect(result.current.reduced).toBe(false);
    expect(document.documentElement.classList.contains("reduce")).toBe(false);
  });

  it("drops the html.reduce mirror when the last hook unmounts", () => {
    stubReducedMotion(true);
    const first = renderHook(() => useMotionPreference());
    const second = renderHook(() => useMotionPreference());
    first.unmount();
    expect(document.documentElement.classList.contains("reduce")).toBe(true);
    second.unmount();
    expect(document.documentElement.classList.contains("reduce")).toBe(false);
  });
});
