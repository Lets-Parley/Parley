import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { TtThemeToggle } from "./TtThemeToggle";

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

describe("TtThemeToggle", () => {
  // The test setup's matchMedia answers false: the device is on light.
  it("shows the theme in use and never spends the first click on a look already on screen", async () => {
    render(<TtThemeToggle />);
    const button = () => screen.getByRole("button");
    const icon = () => button().querySelector("svg")!.getAttribute("data-icon");
    expect(button().getAttribute("aria-label")).toBe("Theme: system. Switch to dark theme");
    expect(icon()).toBe("monitor");
    expect(localStorage.getItem("parley:theme")).toBeNull();

    await userEvent.click(button());
    expect(button().getAttribute("aria-label")).toBe("Theme: dark. Switch to light theme");
    expect(icon()).toBe("moon");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    await userEvent.click(button());
    expect(button().getAttribute("aria-label")).toBe("Theme: light. Switch to system theme");
    expect(icon()).toBe("sun");
    expect(localStorage.getItem("parley:theme")).toBe("light");

    await userEvent.click(button());
    expect(button().getAttribute("aria-label")).toBe("Theme: system. Switch to dark theme");
    expect(localStorage.getItem("parley:theme")).toBeNull();
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  // A dark device: the first click from system goes to light, the theme it is not on.
  it("on a dark device cycles system, light, dark, system and shows each in use", async () => {
    const real = window.matchMedia;
    onTestFinished(() => void (window.matchMedia = real));
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("min-width") || q.includes("prefers-color-scheme: dark") })) as typeof window.matchMedia;
    render(<TtThemeToggle />);
    const button = () => screen.getByRole("button");
    const icon = () => button().querySelector("svg")!.getAttribute("data-icon");
    const steps: Array<[string, string, string | null]> = [
      ["Theme: system. Switch to light theme", "monitor", null],
      ["Theme: light. Switch to dark theme", "sun", "light"],
      ["Theme: dark. Switch to system theme", "moon", "dark"],
      ["Theme: system. Switch to light theme", "monitor", null],
    ];
    for (const [i, [label, ic, attr]] of steps.entries()) {
      if (i > 0) await userEvent.click(button());
      expect(button().getAttribute("aria-label")).toBe(label);
      expect(icon()).toBe(ic);
      expect(document.documentElement.getAttribute("data-theme")).toBe(attr);
    }
  });
});
