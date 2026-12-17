import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import beacon from "./themes/beacon.theme.json";

afterEach(() => window.history.replaceState(null, "", "/"));

it("offers a way home from an unknown page", () => {
  window.history.replaceState(null, "", "/missing-page");
  render(<App />);
  expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Go to your spaces" }).getAttribute("href")).toBe("/");
});

/**
 * The pipeline end to end, at the level a user meets it: a pack sitting in
 * storage themes the running app with no screen and no reload, and clearing it
 * hands the page back to the built-in tokens. Asserted here rather than on the
 * hook, because a hook nothing mounts themes nothing.
 */
describe("theme packs reach the app", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("style");
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
  });

  it("applies an installed pack to the running app", async () => {
    localStorage.setItem("parley:theme-pack", JSON.stringify(beacon));
    render(<App />);
    await waitFor(() => {
      const sheet = document.querySelector<HTMLStyleElement>("style[data-theme-pack]")?.sheet;
      expect((sheet!.cssRules[0] as CSSStyleRule).style.getPropertyValue("--tt-ground")).toBe(beacon.modes.light.ground);
      expect(document.documentElement.style.getPropertyValue("--color-felt")).toBe(beacon.modes.light.ground);
    });
  });

  it("leaves the built-in tokens alone when nothing is installed", async () => {
    render(<App />);
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue("--color-felt")).toBe(""),
    );
  });
});
