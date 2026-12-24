import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { setCalm } from "../lib/motionPreference";
import { RoomToolbar } from "./RoomToolbar";
import { RoomHeaderContext } from "../lib/roomHeader";

afterEach(() => {
  act(() => setCalm(false));
  vi.unstubAllGlobals();
});

const toolbar = (onAction = vi.fn()) =>
  render(<RoomToolbar kind="poker" presentHref="/present" soundOn canManage={false} onAction={onAction} />);
const openMenu = () => userEvent.click(screen.getByRole("button", { name: "Room options" }));

it("Celebration animations is a checkbox item, on by default, on the app-wide calm preference", async () => {
  toolbar();
  await openMenu();
  const calm = screen.getByRole("menuitemcheckbox", { name: "Celebration animations" });
  expect(calm.getAttribute("aria-checked")).toBe("true");
  await userEvent.click(calm);
  expect(localStorage.getItem("parley:calm")).toBe("1");
  expect(calm.getAttribute("aria-checked")).toBe("false");
});

it("under OS reduced motion Celebration animations stays focusable, reads off, and does not toggle", async () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media === "(prefers-reduced-motion: reduce)",
    media,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  act(() => setCalm(true));
  toolbar();
  await openMenu();
  await userEvent.keyboard("{End}");
  const calm = screen.getByRole("menuitemcheckbox", { name: "Celebration animations · off (system setting)" });
  expect(document.activeElement).toBe(calm);
  expect(calm.getAttribute("aria-disabled")).toBe("true");
  expect(calm.getAttribute("aria-checked")).toBe("false");
  await userEvent.click(calm);
  expect(localStorage.getItem("parley:calm")).toBe("1");
});

it("Export CSV closes the menu and reports csv", async () => {
  const onAction = vi.fn();
  toolbar(onAction);
  await openMenu();
  await userEvent.click(screen.getByRole("menuitem", { name: "Export CSV" }));
  expect(onAction).toHaveBeenCalledWith("csv");
  expect(screen.queryByRole("menu")).toBeNull();
});

it("Sounds shows its state and reports sound", async () => {
  const onAction = vi.fn();
  toolbar(onAction);
  const sounds = screen.getByRole("button", { name: "Sounds" });
  expect(sounds.getAttribute("aria-pressed")).toBe("true");
  await userEvent.click(sounds);
  expect(onAction).toHaveBeenCalledWith("sound");
});

it("Present opens a new tab without an opener", () => {
  toolbar();
  const present = screen.getByRole("link", { name: /Present/ });
  expect(present.getAttribute("href")).toBe("/present");
  expect(present.getAttribute("target")).toBe("_blank");
  expect(present.getAttribute("rel")).toBe("noopener");
});

it("Invite and Theme appear only with their handlers", async () => {
  const onInvite = vi.fn();
  const onToggleTheme = vi.fn();
  const { rerender } = toolbar();
  expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
  expect(screen.queryByRole("button", { name: /theme/ })).toBeNull();
  rerender(<RoomToolbar kind="poker" presentHref="/present" soundOn canManage={false} onAction={vi.fn()} onInvite={onInvite} onToggleTheme={onToggleTheme} />);
  await userEvent.click(screen.getByRole("button", { name: "Invite" }));
  await userEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
  expect(onInvite).toHaveBeenCalledOnce();
  expect(onToggleTheme).toHaveBeenCalledOnce();
});

it("the menu carries Present and a Sounds switch for phones", async () => {
  const onAction = vi.fn();
  toolbar(onAction);
  await openMenu();
  const present = screen.getByRole("menuitem", { name: "Present" });
  expect(present.getAttribute("target")).toBe("_blank");
  expect(present.getAttribute("rel")).toBe("noopener");
  const sounds = screen.getByRole("menuitemcheckbox", { name: "Sounds" });
  expect(sounds.getAttribute("aria-checked")).toBe("true");
  await userEvent.click(sounds);
  expect(onAction).toHaveBeenCalledWith("sound");
});

it("the Theme icon shows the theme it switches to", () => {
  const { container, rerender } = render(<RoomToolbar kind="retro" presentHref="#" soundOn canManage={false} onAction={vi.fn()} onToggleTheme={vi.fn()} />);
  const d = () => screen.getByRole("button", { name: /theme/ }).querySelector("path")?.getAttribute("d");
  expect(d()).toBe("M15.5 12.5A6 6 0 0 1 7.5 4.5a6 6 0 1 0 8 8z");
  rerender(<RoomToolbar kind="retro" presentHref="#" soundOn canManage={false} onAction={vi.fn()} onToggleTheme={vi.fn()} isDark />);
  expect(d()?.startsWith("M13.2 10")).toBe(true);
  const theme = screen.getByRole("button", { name: "Switch to light theme" });
  expect(theme.getAttribute("data-tip")).toBe("Switch to light theme");
  const trigger = screen.getByRole("button", { name: "Room options" });
  expect(trigger.getAttribute("data-tip")).toBe("Room options");
  expect(trigger.getAttribute("title")).toBeNull();
  expect(container.querySelector("[title]")).toBeNull();
});

it("in the room header on a dark device, the first click leaves system for light", async () => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  const real = window.matchMedia;
  window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("min-width") || q.includes("prefers-color-scheme: dark") })) as typeof window.matchMedia;
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  try {
    render(
      <RoomHeaderContext.Provider value={{ slot }}>
        <RoomToolbar kind="poker" presentHref="/present" soundOn canManage={false} onAction={vi.fn()} />
      </RoomHeaderContext.Provider>,
    );
    const names = ["Theme: system. Switch to light theme", "Theme: light. Switch to dark theme", "Theme: dark. Switch to system theme"];
    const icons = ["M3.5 4.5h13v9h-13z", "M13.2 10a3.2", "M15.5 12.5A6"];
    const attrs = [null, "light", "dark"];
    for (const [i, name] of names.entries()) {
      const b = screen.getByRole("button", { name });
      expect(b.querySelector("path")!.getAttribute("d")!.startsWith(icons[i])).toBe(true);
      expect(document.documentElement.getAttribute("data-theme")).toBe(attrs[i]);
      await userEvent.click(b);
    }
    expect(screen.getByRole("button", { name: names[0] })).toBeTruthy();
  } finally {
    window.matchMedia = real;
    slot.remove();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  }
});

it("in the room header, the theme switch cycles system, light and dark", async () => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  render(
    <RoomHeaderContext.Provider value={{ slot }}>
      <RoomToolbar kind="poker" presentHref="/present" soundOn canManage={false} onAction={vi.fn()} />
    </RoomHeaderContext.Provider>,
  );
  // As the top bar's switch: the icon is the theme in use, and a light device leaves system for dark first.
  const names = ["Theme: system. Switch to dark theme", "Theme: dark. Switch to light theme", "Theme: light. Switch to system theme"];
  const icons = ["M3.5 4.5h13v9h-13zM7.5 16.5h5M10 13.5v3", "M15.5 12.5A6 6 0 0 1 7.5 4.5a6 6 0 1 0 8 8z", "M13.2 10a3.2"];
  for (const [i, name] of names.entries()) {
    const b = screen.getByRole("button", { name });
    expect(b.querySelector("path")!.getAttribute("d")!.startsWith(icons[i])).toBe(true);
    await userEvent.click(b);
  }
  expect(screen.getByRole("button", { name: names[0] })).toBeTruthy();
  expect(localStorage.getItem("parley:theme")).toBeNull();
  expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  slot.remove();
});

it.each([undefined, false])("keeps End room with or without Hand off: canHandOff %s", async (canHandOff) => {
  render(<RoomToolbar kind="poker" presentHref="/present" canManage canHandOff={canHandOff} onAction={vi.fn()} />);
  await openMenu();
  expect(screen.queryAllByRole("menuitem", { name: /Hand off the room/ })).toHaveLength(canHandOff === false ? 0 : 1);
  expect(screen.getByRole("menuitem", { name: "End room" })).toBeTruthy();
});
