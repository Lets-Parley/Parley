import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { TtThemeToggle } from "./TtThemeToggle";

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

describe("TtThemeToggle", () => {
  it("cycles system, light, dark and back to system", async () => {
    render(<TtThemeToggle />);
    const button = () => screen.getByRole("button");
    expect(button().getAttribute("aria-label")).toBe("Theme: system. Switch to light theme");
    expect(localStorage.getItem("parley:theme")).toBeNull();

    await userEvent.click(button());
    expect(button().getAttribute("aria-label")).toBe("Theme: light. Switch to dark theme");
    expect(localStorage.getItem("parley:theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    await userEvent.click(button());
    expect(button().getAttribute("aria-label")).toBe("Theme: dark. Switch to system theme");
    expect(localStorage.getItem("parley:theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    await userEvent.click(button());
    expect(button().getAttribute("aria-label")).toBe("Theme: system. Switch to light theme");
    expect(localStorage.getItem("parley:theme")).toBeNull();
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });
});
