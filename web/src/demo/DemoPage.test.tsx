import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DemoPage } from "./DemoPage";
import { GUIDE } from "./script";

/** Longer than a round of teammates takes, and than any handoff in the room. */
const ROUND_MS = 5000;
const outside = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  outside.mockReset();
  vi.stubGlobal("fetch", outside);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wait = () => act(() => vi.advanceTimersByTimeAsync(ROUND_MS));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
async function press(name: string | RegExp) {
  await act(async () => {
    // One click of a mouse: the room moves focus itself for a key press, which sends 0.
    fireEvent.click(button(name), { detail: 1 });
    await vi.advanceTimersByTimeAsync(50);
  });
}
const guide = () => within(screen.getByRole("region", { name: "Guide" })).getByRole("status").textContent;

async function open() {
  const page = render(<StrictMode><DemoPage /></StrictMode>);
  await act(() => vi.advanceTimersByTimeAsync(0));
  return page;
}

/** From the reveal of the first story to the end of the room. */
async function finish() {
  await wait();
  await press("Reveal");
  await wait();
  await press("Let them vote again");
  await wait();
  await press("Reveal");
  await wait();
  await press("Save 8 to story");
  await wait();
  await press(/^Next story/);
  await wait();
  await press("Reveal");
  await wait();
  await press("Save 3 to story");
  await wait();
  await press("End room");
  await act(async () => {
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "End room" }));
    await vi.advanceTimersByTimeAsync(ROUND_MS);
  });
}

it("plays from the first vote to the install link, and asks nothing outside the page", async () => {
  const page = await open();
  expect(guide()).toBe(GUIDE.start.text);
  // Controls that need a server, or another page.
  expect(screen.queryByRole("button", { name: /^(Split|Remove|Spectate|Add story)/ })).toBeNull();
  await press("5");
  await finish();
  expect(guide()).toBe(GUIDE.ended.text);
  expect(screen.getByText("Teammates are simulated")).toBeTruthy();
  expect(screen.getByText("11 points across 2 stories")).toBeTruthy();
  expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["Sprint planning"]);
  expect(screen.getByRole("link", { name: "Set up your own table" }).getAttribute("href")).toBe("/quickstart/");
  expect(outside).not.toHaveBeenCalled();
  page.unmount();
  expect(window.fetch).toBe(outside);
});

it("offers another vote outside the live region, and moves focus to the story", async () => {
  await open();
  await wait();
  expect(screen.queryByRole("button", { name: "Let them vote again" })).toBeNull();
  await press("Reveal");
  await wait();
  expect(guide()).toBe(GUIDE.reason.text);
  expect(button("Let them vote again").closest("[role=status]")).toBeNull();
  await press("Let them vote again");
  expect(screen.queryByRole("button", { name: "Let them vote again" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Retry failed webhook deliveries" }));
  expect(button("Reveal")).toBeTruthy();
});

it("deals a fresh room when played again", async () => {
  await open();
  await finish();
  await press("Play again");
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Planning poker demo" }));
  expect(guide()).toBe(GUIDE.start.text);
  expect(screen.queryByRole("link", { name: "Set up your own table" })).toBeNull();
  await wait();
  await press("Reveal");
  await wait();
  // Nobody has heard Yolanda's reason in this room, so the table splits again.
  expect(guide()).toBe(GUIDE.reason.text);
  expect(outside).not.toHaveBeenCalled();
});

it.each([
  { pick: "dark", before: "light", after: "dark" },
  { pick: "light", before: null, after: "light" },
  { pick: "", before: "dark", after: null },
  { pick: null, before: "dark", after: null },
])("shows the theme picked on the docs site: $pick", ({ pick, before, after }) => {
  const stored = new Map(Object.entries({ "starlight-theme": pick, "parley:theme": before }).filter((entry) => entry[1] !== null));
  const page = { documentElement: { dataset: {} as { theme?: string } } };
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  };
  // The page loads it as a plain script, so it is run as one.
  new Function("localStorage", "document", readFileSync("demo/theme.js", "utf8"))(storage, page);
  expect(stored.get("parley:theme") ?? null).toBe(after);
  expect(page.documentElement.dataset.theme ?? null).toBe(after);
});
