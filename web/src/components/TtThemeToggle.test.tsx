import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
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
});
