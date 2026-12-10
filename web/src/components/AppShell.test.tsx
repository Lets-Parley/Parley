import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQuery } from "@tanstack/react-query";
import { AppShell, BuildStamp, ConnectionDot, Logo } from "./AppShell";
import { TOUCH_HIT, TOUCH_TARGET_MIN } from "../lib/breakpoints";
import { Avatar } from "./Avatar";
import { makePerson, pageStatus, renderApp } from "../test/render";
import { api, type Me, type SessionSummary } from "../lib/api";

const me: Me = { id: "carrie", name: "Carrie Whitfield", avatarHue: 200 };

const roster = [
  makePerson({ userId: "carrie", name: "Carrie Whitfield" }),
  makePerson({ userId: "derek", name: "Derek Okonjo" }),
  makePerson({ userId: "yolanda", name: "Yolanda Raman" }),
  makePerson({ userId: "rafael", name: "Rafael Herrera" }),
  makePerson({ userId: "meghan", name: "Meghan Kowalski" }),
  makePerson({ userId: "kyle", name: "Kyle Alvarez" }),
];

/** Answers the auth-mode probe every shell makes on mount. */
function stubAuthMode(mode: "open" | "oidc") {
  return vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => ({ status: 200, ok: true, text: async () => JSON.stringify({ mode }) }) as Response,
  );
}

function renderShell(over: Partial<Parameters<typeof AppShell>[0]> = {}) {
  return renderApp(
    <AppShell orgSlug="acme" spaceSlug="platform-team" spaceName="Platform Team" me={me} {...over}>
      <p>table</p>
    </AppShell>,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("Logo and ConnectionDot", () => {
  it("hides the logo from screen readers — it carries no information", () => {
    const { container } = renderApp(<Logo />);
    expect(container.querySelector("[aria-hidden]")).toBeTruthy();
  });

  it("names each connection state in words a room understands, not wire enums", () => {
    const { rerender } = renderApp(<ConnectionDot status="live" />);
    expect(screen.getByText("live")).toBeTruthy();
    rerender(<ConnectionDot status="reconnecting" />);
    expect(screen.getByText("reconnecting")).toBeTruthy();
    rerender(<ConnectionDot status="stale" />);
    expect(screen.getByText("offline")).toBeTruthy();
    rerender(<ConnectionDot status="removed" />);
    expect(screen.getByText("no access")).toBeTruthy();
  });

  it("says ended, not live, once the room has ended", () => {
    renderApp(<ConnectionDot status="live" ended />);
    expect(screen.getByText("ended")).toBeTruthy();
    expect(screen.queryByText("live")).toBeNull();
  });
});

describe("AppShell", () => {
  it("renders the space and its children", () => {
    stubAuthMode("open");
    renderShell();
    expect(screen.getByText("Platform Team")).toBeTruthy();
    expect(screen.getByText("table")).toBeTruthy();
  });

  it("claims no connection state on a page that never opened a socket", () => {
    stubAuthMode("open");
    renderShell();
    for (const s of ["live", "reconnecting", "stale"]) expect(screen.queryByText(s)).toBeNull();
  });

  it("shows the dot and the banner when there is a socket to report on", () => {
    stubAuthMode("open");
    renderShell({ status: "stale" });
    expect(screen.getByText("offline")).toBeTruthy();
    expect(pageStatus().textContent).toContain("Connection lost");
  });

  it("treats missing presence as unknown, not as everyone being here", () => {
    // Falling back to the whole roster lit a green dot beside people who were
    // nowhere near the space.
    stubAuthMode("open");
    renderShell({ members: roster.slice(1, 3) });
    for (const m of roster.slice(1, 3)) {
      expect(screen.getByRole("button", { name: m.name }).querySelector("span")!.style.opacity).toBe(
        "0.7",
      );
    }
  });

  it("lights only the members the presence feed names", () => {
    stubAuthMode("open");
    renderShell({ members: roster.slice(0, 3), presence: ["yolanda"] });
    const opacity = (name: string) =>
      screen.getByRole("button", { name }).querySelector("span")!.style.opacity;
    expect(opacity("Yolanda Raman")).toBe("1");
    expect(opacity("Derek Okonjo")).toBe("0.7");
  });

  it("caps the avatar stack at five and counts the rest", () => {
    stubAuthMode("open");
    renderShell({ members: [...roster, makePerson({ userId: "zed", name: "Zed Quill" })] });
    const more = screen.getByText("+1");
    expect(more.style.marginLeft).toBe("");
    expect(more.className).not.toMatch(/-ml-/);
    expect(
      within(document.querySelector("header")!).queryByRole("button", { name: "Zed Quill" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Kyle Alvarez" })).toBeTruthy();
  });

  it("shows no overflow badge when everyone fits", () => {
    stubAuthMode("open");
    renderShell({ members: roster });
    expect(screen.queryByText(/^\+\d/)).toBeNull();
  });

  it("opens a member card from the stack and closes it again", async () => {
    stubAuthMode("open");
    renderShell({ members: roster.slice(0, 2) });
    await userEvent.click(screen.getByRole("button", { name: "Derek Okonjo" }));
    expect(screen.getByRole("dialog", { name: "Derek Okonjo" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // Sign-out moved into the profile dialog, where the name lives too: the
  // header button was hidden below sm, so on a phone there was no way to sign
  // out at all. The mode-gated behavior is asserted in ProfileDialog.test.
  // The header no longer asks the server anything about auth at all, which is
  // what makes the missing button a decision rather than a race with a probe.
  it("keeps sign-out out of the header, and stops probing the auth mode for it", async () => {
    const fetchMock = stubAuthMode("open");
    const { queryClient } = renderShell();
    await waitFor(() => expect(screen.getByText("table")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
    expect(queryClient.getQueryState(["auth-mode"])).toBeUndefined();
    expect(fetchMock.mock.calls.map(([path]) => path)).not.toContain("/api/auth");
  });

  it("toggles the sidebar and reports its state", async () => {
    stubAuthMode("open");
    renderShell();
    const toggle = screen.getByRole("button", { name: /^(hide|show) sidebar$/i });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("starts closed where the table wants the width", () => {
    stubAuthMode("open");
    renderShell({ sidebarDefault: false });
    expect(
      screen.getByRole("button", { name: /^(hide|show) sidebar$/i }).getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("names the palette it is on, and can get back to system", async () => {
    stubAuthMode("open");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Theme: system. Switch to light." }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    await userEvent.click(screen.getByRole("button", { name: "Theme: light. Switch to dark." }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    await userEvent.click(screen.getByRole("button", { name: "Theme: dark. Switch to system." }));
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  it("shows which palette is pinned, rather than hiding it in a shadow", () => {
    stubAuthMode("open");
    renderShell();
    expect(screen.getByText("system")).toBeTruthy();
  });
});

/** Renders as a phone: every min-width query answers no. */
function asPhone() {
  vi.stubGlobal("matchMedia", ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia);
}

function manySessions(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `s${i}`,
    kind: "poker",
    title: `Round ${i}`,
    createdAt: "2026-01-01T00:00:00Z",
    endedAt: null,
  }));
}

describe("what the sidebar admits it is hiding", () => {
  it("offers the way to the rest when the list is cut", () => {
    stubAuthMode("open");
    renderShell({ sessions: manySessions(12) as never });
    const more = screen.getByRole("link", { name: "All 12 sessions" });
    expect(more.getAttribute("href")).toBe("/o/acme/s/platform-team");
  });

  it("acts in place where the page already holds every session", async () => {
    stubAuthMode("open");
    const onShowAllSessions = vi.fn();
    renderShell({ sessions: manySessions(12) as never, onShowAllSessions });
    // A link here would point at the page it is on, and do nothing.
    expect(screen.queryByRole("link", { name: /12 sessions/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show all 12 sessions" }));
    expect(onShowAllSessions).toHaveBeenCalledTimes(1);
    // Only the phone sheet gets out of the way; the rail is beside the list.
    expect(screen.getByRole("button", { name: /^(hide|show) sidebar$/i }).getAttribute("aria-expanded")).toBe("true");
  });

  it("says nothing about more sessions when the list is whole", () => {
    stubAuthMode("open");
    renderShell({ sessions: manySessions(3) as never });
    expect(screen.queryByRole("link", { name: /All \d+ sessions/ })).toBeNull();
  });

  // registry.go: "Nothing stops a guest choosing a member's display name, so
  // the roster has to say which seat is which." The table has always honored
  // that. The header did not have to while it was fed space members — a link
  // guest is never one — but it is fed the room's roster now, so an unlabeled
  // twin is an impersonation the header renders for free.
  it("tells a link guest from the member whose name they took", async () => {
    stubAuthMode("open");
    const twin = makePerson({ userId: "imposter", name: "Carrie Whitfield", guest: true });
    renderShell({ members: [roster[0], twin, ...roster.slice(1, 6)] });

    const header = within(document.querySelector("header")!);
    // You are the chip, not the stack; only the imposter is in it.
    expect(header.queryByRole("button", { name: "Carrie Whitfield" })).toBeNull();
    expect(header.getByRole("button", { name: "Carrie Whitfield \u00b7 guest" })).toBeTruthy();

    const list = screen.getByRole("heading", { name: /Members/ }).parentElement!;
    expect(within(list).getAllByRole("button", { name: /Carrie Whitfield/ }).length).toBe(2);
    expect(within(list).getAllByRole("button", { name: /Carrie Whitfield.*guest/i }).length).toBe(1);

    await userEvent.click(screen.getByRole("button", { name: "Show all 7 members" }));
    const modal = within(screen.getByRole("dialog", { name: "Members" }));
    expect(modal.getAllByText(/Carrie Whitfield/).length).toBe(2);
    expect(modal.getAllByText(/guest/i).length).toBe(1);
  });

  it("makes the overflow badge open the roster it is counting", async () => {
    stubAuthMode("open");
    renderShell({ members: [...roster, makePerson({ userId: "zed", name: "Zed Quill" })] });
    await userEvent.click(screen.getByRole("button", { name: "Show all 7 members" }));
    expect(screen.getByRole("dialog", { name: "Members" })).toBeTruthy();
  });
});

describe("what the header says the screen is", () => {
  it("sizes the home mark to the sidebar toggle's box", () => {
    stubAuthMode("open");
    renderShell();
    const header = within(document.querySelector("header")!);
    const home = header.getByRole("link", { name: "Parley home" });
    const img = home.querySelector("img")!;
    expect(img.getAttribute("width")).toBe(String(TOUCH_TARGET_MIN));
    expect(img.getAttribute("height")).toBe(String(TOUCH_TARGET_MIN));
    const toggle = header.getByRole("button", { name: /^(hide|show) sidebar$/i });
    expect(toggle.className).toContain(TOUCH_HIT);
  });

  it("puts the room first when there is one, and the space under it", () => {
    stubAuthMode("open");
    renderShell({ title: "Checkout rewrite" });
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Checkout rewrite");
    // The space is still one click away, just no longer the loudest thing.
    expect(screen.getByRole("link", { name: "Platform Team" })).toBeTruthy();
  });

  it("D-056: wraps a long room title to two lines on a phone and names it in full", () => {
    stubAuthMode("open");
    const long = "Platform standup with a rather long title";
    renderShell({ title: long });
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.className).toMatch(/line-clamp-2/);
    expect(heading.className).not.toMatch(/\btruncate\b/);
    expect(heading.getAttribute("title")).toBe(long);
  });

  it("falls back to the space where the page is the space itself", () => {
    stubAuthMode("open");
    renderShell();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Platform Team");
  });

  it("keeps the way home without spending the header on a wordmark", () => {
    stubAuthMode("open");
    renderShell({ title: "Checkout rewrite" });
    expect(screen.getByRole("link", { name: "Parley home" })).toBeTruthy();
    // The slug is in the address bar already; the header's tightest region
    // does not repeat it.
    expect(screen.queryByText("/o/acme/s/platform-team")).toBeNull();
  });
});

describe("the header's focus order", () => {
  // Below md the room's controls take a second row. That used to be done with
  // order-last on a wrapper that sat before the profile chip and the theme
  // toggle in the DOM, so on a phone Tab visited the second row before the
  // end of the first (WCAG 2.4.3). Visual order has to come from source
  // order: nothing in the header may be moved with a CSS order utility, and
  // the source order is the desktop row's, which the phone layout also reads.
  it("keeps visual order in source order: no CSS order utilities in the header", () => {
    stubAuthMode("open");
    renderShell({ title: "Checkout rewrite", actions: <button type="button">Sounds off</button> });
    const header = document.querySelector("header")!;
    const reordered = [header, ...header.querySelectorAll("*")].filter((el) =>
      /(^|\s)([\w-]+:)*-?order-/.test(el.getAttribute("class") ?? ""),
    );
    expect(reordered.map((el) => el.getAttribute("class"))).toEqual([]);
  });

  // At 768-1000px Sounds, Guest links, the chip and the toggle left the h1
  // 7-59px. The chip's name and the toggle's word wait for lg.
  it("keeps the account name and theme word out of the header until lg", () => {
    stubAuthMode("open");
    renderShell({ title: "Checkout rewrite" });
    const header = document.querySelector("header")!;
    const chip = within(header).getByRole("button", { name: /account menu/ });
    const name = chip.querySelector("span.truncate")!;
    expect(name.className).toContain("lg:inline");
    expect(name.className).not.toContain("sm:inline");
    const theme = within(header).getByRole("button", { name: /^Theme:/ });
    expect(theme.querySelector("span")!.className).toContain("md:max-lg:hidden");
  });

  it("tabs through the title's row, the room's controls, then profile and theme", () => {
    stubAuthMode("open");
    renderShell({ title: "Checkout rewrite", actions: <button type="button">Sounds off</button> });
    const header = document.querySelector("header")!;
    const stops = [...header.querySelectorAll<HTMLElement>("a[href], button")];
    const at = (el: HTMLElement) => stops.indexOf(el);
    const space = within(header).getByRole("link", { name: "Platform Team" });
    const sounds = within(header).getByRole("button", { name: "Sounds off" });
    const profile = within(header).getByRole("button", { name: /account menu/ });
    const theme = within(header).getByRole("button", { name: /^Theme:/ });
    expect(at(space)).toBeLessThan(at(sounds));
    expect(at(sounds)).toBeLessThan(at(profile));
    expect(at(profile)).toBeLessThan(at(theme));
  });
});

describe("the sidebar on a phone", () => {
  it("opens the space nav as a sheet, because the rail has nowhere to go", async () => {
    asPhone();
    stubAuthMode("open");
    renderShell({ members: roster.slice(0, 2), sessions: [] });
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^(hide|show) sidebar$/i }));
    const sheet = screen.getByRole("dialog", { name: "Platform Team" });
    expect(within(sheet).getByRole("heading", { name: /Members/ })).toBeTruthy();
  });

  it("keeps the sheet shut on arrival even where the rail would start open", () => {
    asPhone();
    stubAuthMode("open");
    renderShell({ members: roster.slice(0, 2), sidebarDefault: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders the rail, not a sheet, once there is width for it", async () => {
    stubAuthMode("open");
    renderShell({ members: roster.slice(0, 2), sessions: [] });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Space" })).toBeTruthy();
  });
});

describe("getting to the table", () => {
  it("offers a skip link that lands on the main region", async () => {
    stubAuthMode("open");
    const { container } = renderShell({ members: roster, sessions: [] });
    const skip = screen.getByRole("link", { name: "Skip to the table" });
    expect(skip.getAttribute("href")).toBe("#main");
    const main = container.querySelector("main");
    expect(main?.id).toBe("main");
    // The skip link must be the very first focusable thing on the page,
    // otherwise it saves nobody the traversal it exists to bypass.
    await userEvent.tab();
    expect(document.activeElement).toBe(skip);
  });

  it("announces a change of connection state to assistive tech", () => {
    renderApp(<ConnectionDot status="reconnecting" />);
    expect(screen.getByText("reconnecting").closest("[aria-live]")).toBeTruthy();
  });

  it("says online or offline in words, not only as a colored dot", () => {
    stubAuthMode("open");
    renderShell({ members: roster.slice(0, 2), presence: ["carrie"] });
    const list = screen.getByRole("heading", { name: /Members/ }).parentElement!;
    expect(within(list).getByRole("button", { name: /Carrie Whitfield.*online/i })).toBeTruthy();
    expect(within(list).getByRole("button", { name: /Derek Okonjo.*offline/i })).toBeTruthy();
  });

  it("chips only the owners, so a plain member's name keeps the width", () => {
    stubAuthMode("open");
    // Every row but the name is shrink-0, so a chip on all six rows takes the
    // width out of the names — which is the one thing the roster is for.
    renderShell({
      members: [
        makePerson({ userId: "carrie", name: "Carrie Whitfield", role: "owner" }),
        makePerson({ userId: "derek", name: "Derek Okonjo", role: "member" }),
      ],
    });
    const list = screen.getByRole("heading", { name: /Members/ }).parentElement!;
    expect(within(list).getByText("Owner")).toBeTruthy();
    expect(within(list).queryByText("Member")).toBeNull();
  });

  it("says a name once, not twice, where a label already carries it", () => {
    stubAuthMode("open");
    renderShell({ members: roster.slice(0, 1) });
    // Where a visible label or an aria-label already names the person, the
    // avatar beside it is decoration — announcing it makes a reader stutter.
    expect(screen.queryAllByRole("img", { name: "Carrie Whitfield" }).length).toBe(0);
  });
});

/** Answers both mount probes: the auth mode and the build's version. */
function stubShell(version: string | "fail") {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/version") {
      if (version === "fail") throw new Error("offline");
      return { status: 200, ok: true, text: async () => JSON.stringify({ version }) } as Response;
    }
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify({ mode: "open" }),
    } as Response;
  });
}

describe("the build stamp", () => {
  it("links a released build to its release notes", async () => {
    stubShell("0.3.0");
    renderShell();
    const link = await screen.findByRole("link", { name: "Parley 0.3.0 release notes" });
    expect(link.getAttribute("href")).toBe(
      "https://github.com/lets-parley/parley/releases/tag/v0.3.0",
    );
  });

  it("does not double-prefix a version that already carries the v", async () => {
    stubShell("v0.3.0");
    renderShell();
    const link = await screen.findByRole("link", { name: "Parley v0.3.0 release notes" });
    expect(link.getAttribute("href")).toBe(
      "https://github.com/lets-parley/parley/releases/tag/v0.3.0",
    );
  });

  it("says dev for an unstamped build, and points at the releases page", async () => {
    stubShell("dev");
    renderShell();
    const link = await screen.findByRole("link", { name: "Parley dev release notes" });
    expect(link.getAttribute("href")).toBe("https://github.com/lets-parley/parley/releases");
  });

  // Asserted on the rendered output rather than on the absence of a link: a
  // guard that failed open with an error message renders no link either, so
  // querying for one passes on exactly the regression this test exists to catch.
  it("renders nothing at all when the version cannot be fetched", async () => {
    stubShell("fail");
    const { container, queryClient } = renderApp(<BuildStamp />);
    await waitFor(() => expect(queryClient.getQueryState(["version"])?.status).toBe("error"));
    // Only the toast provider's standing live region; the stamp adds nothing.
    expect([...container.children].filter((n) => !n.hasAttribute("data-toast"))).toEqual([]);
  });
});

describe("sidebar kind labels", () => {
  // The summary fields the sidebar does not read.
  const idle = { lastActivityAt: "", present: [], progress: null };
  const sessions = [
    { id: "s1", kind: "poker", title: "Sprint 12", createdAt: "", endedAt: null, here: 0, ...idle },
    { id: "s2", kind: "standup", title: "Daily", createdAt: "", endedAt: null, here: 0, ...idle },
    { id: "s3", kind: "acme.retro", title: "Retro", createdAt: "", endedAt: null, here: 0, ...idle },
    { id: "s4", kind: "poker", title: "Sprint 11", createdAt: "", endedAt: "2024-01-01", here: 0, ...idle },
  ];

  // Color alone is not a distinction, but a repeated "Poker" down a narrow
  // list is noise: each row carries the kind's object without its label, and
  // the object still names its kind to assistive tech.
  it("marks each row with the kind's object and no visible label", () => {
    stubAuthMode("open");
    renderShell({ sessions });
    const poker = screen.getByRole("link", { name: "Poker · Sprint 12" });
    expect(within(poker).getByRole("img", { name: "Poker" }).querySelector('[data-token="card"]')).not.toBe(null);
    expect(within(poker).queryByText("Poker")).toBe(null);
    const standup = screen.getByRole("link", { name: "Standup · Daily" });
    expect(within(standup).getByRole("img", { name: "Standup" }).querySelector('[data-token="round"]')).not.toBe(null);
    expect(within(standup).queryByText("Standup")).toBe(null);
  });

  // The kind has to reach the accessible name cleanly — separated from the
  // title, not run together with it.
  it("names the kind in the accessible name, separated from the title", () => {
    stubAuthMode("open");
    renderShell({ sessions });
    expect(screen.getByRole("link", { name: "Poker · Sprint 12" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Standup · Daily" })).toBeDefined();
  });

  // An ended session still says so once the row names itself explicitly.
  it("keeps the ended marker in the accessible name", () => {
    stubAuthMode("open");
    renderShell({ sessions });
    expect(screen.getByRole("link", { name: "Poker · Sprint 11 · ended" })).toBeDefined();
  });

  // Status words and section headings are UI text in the sans face; mono is
  // kept for identifiers.
  it("sets status words and section headings in sans, not mono caps", () => {
    stubAuthMode("open");
    renderShell({ sessions, members: roster, status: "live" });
    const labels = [
      screen.getByRole("heading", { name: "Sessions" }),
      screen.getByRole("heading", { name: /Members/ }),
      within(screen.getByRole("link", { name: "Poker · Sprint 11 · ended" })).getByText("ended"),
      ...screen.getAllByText("live"),
    ];
    for (const el of labels) {
      expect(el.className).not.toMatch(/font-mono|uppercase/);
      expect(el.closest(".font-mono")).toBe(null);
    }
  });

  // The object leads the row so every one sits in the same column: placed
  // after the title it floated with the title's length and the ended marker.
  it("puts the kind's object first, before the title", () => {
    stubAuthMode("open");
    renderShell({ sessions });
    for (const name of ["Poker · Sprint 12", "Standup · Daily", "Poker · Sprint 11 · ended"]) {
      const row = screen.getByRole("link", { name });
      const token = within(row).getByRole("img");
      const title = within(row).getByText(name.split(" · ")[1]);
      expect(token.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  // An unregistered kind has no object to draw, so its wire id stays on the
  // row as text rather than the row going silent — and it never borrows
  // another kind's object.
  it("falls back to the wire id, as text, for an unknown kind", () => {
    stubAuthMode("open");
    renderShell({ sessions });
    const unknown = screen.getByRole("link", { name: "acme.retro · Retro" });
    expect(within(unknown).getByText("acme.retro")).toBeDefined();
    expect(unknown.querySelector("[data-token]")).toBe(null);
  });
});

describe("the chip you wear", () => {
  it("opens the profile dialog, and names you once while doing it", async () => {
    stubAuthMode("open");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    await userEvent.click(screen.getByRole("button", { name: "Your profile" }));
    expect(await screen.findByRole("dialog", { name: "Your profile" })).toBeTruthy();
  });

  it("is reachable under an identity provider, where the name gate returns early", async () => {
    stubAuthMode("oidc");
    renderShell();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Carrie Whitfield — account menu" })).toBeTruthy(),
    );
  });

  it("hides the duplicate visible name from the accessibility tree", async () => {
    stubAuthMode("open");
    renderShell();
    const chip = screen.getByRole("button", { name: "Carrie Whitfield — account menu" });
    const nameSpan = chip.querySelector("span.truncate");
    expect(nameSpan).toBeTruthy();
    expect(nameSpan?.getAttribute("aria-hidden")).not.toBeNull();
    expect(nameSpan?.textContent).toBe("Carrie Whitfield");
  });
});

/**
 * The write-then-reload round trip, driven where both halves live: the `me`
 * query and the PATCH. AvatarDialog can only prove it sent the right body —
 * nothing there fails if the value stops surviving a refetch. Here the stub
 * server keeps the stored avatar, the picker's invalidation refetches `me`,
 * and the chip is asserted on what came back.
 */
describe("the avatar survives a reload", () => {
  /** A `me` query that a caller owns, exactly as the real pages do. */
  function MeHost() {
    const { data } = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("GET", "/api/me") });
    return (
      <AppShell orgSlug="acme" spaceSlug="platform-team" spaceName="Platform Team" me={data ?? null}>
        <p>table</p>
      </AppShell>
    );
  }

  /** Stores what the PATCH writes and serves it back on the next GET /api/me. */
  function stubServer(stored: { icon?: string }) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const path = String(input);
      const json = (v: unknown) =>
        ({ status: 200, ok: true, text: async () => JSON.stringify(v) }) as Response;
      if (path === "/api/me/avatar") {
        Object.assign(stored, JSON.parse(init!.body as string));
        return json({ ok: true });
      }
      if (path === "/api/me") {
        return json({ ...me, avatarIcon: stored.icon });
      }
      return json({ mode: "open" });
    });
  }

  /** What Avatar itself draws for an id — the portrait to hold the chip against. */
  function portraitFor(icon: string) {
    const { container, unmount } = renderApp(
      <Avatar name={me.name} hue={me.avatarHue} icon={icon} size="sm" decorative />,
    );
    const src = container.querySelector("img")!.getAttribute("src");
    unmount();
    return src;
  }

  async function wear(iconLabel: string) {
    const stored: { icon?: string } = {};
    stubServer(stored);
    renderApp(<MeHost />);
    const chip = await screen.findByRole("button", {
      name: "Carrie Whitfield — account menu",
    });
    await userEvent.click(chip);
    await userEvent.click(screen.getByRole("button", { name: "Your profile" }));
    await userEvent.click(await screen.findByRole("radio", { name: iconLabel }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    // React re-renders the chip in place, so this node is the one the refetch
    // updates — held rather than re-queried, so a failure costs one poll, not
    // a full accessibility-tree scan per retry.
    return { stored, chip };
  }

  it("wears the chosen portrait after the refetch", async () => {
    const { stored, chip } = await wear("Ada");
    await waitFor(() => expect(stored).toEqual({ icon: "ada" }));
    const want = portraitFor("ada");
    await waitFor(() => expect(chip.querySelector("img")?.getAttribute("src")).toBe(want));
  });
});

describe("the sidebar's Thank action", () => {
  const withGuest = [...roster, makePerson({ userId: "visitor", name: "Link Visitor", guest: true })];

  it("offers Thank on everybody else's row, and hands over who", async () => {
    stubAuthMode("open");
    const onThank = vi.fn();
    renderShell({ members: withGuest, onThank });
    const nav = within(screen.getByRole("navigation", { name: "Space" }));
    const thank = nav.getByRole("button", { name: "Thank Derek Okonjo" });
    expect(thank.className).toContain(TOUCH_HIT);
    // Never yourself, never somebody seated by a link.
    expect(nav.queryByRole("button", { name: "Thank Carrie Whitfield" })).toBe(null);
    expect(nav.queryByRole("button", { name: /Thank Link Visitor/ })).toBe(null);
    await userEvent.click(thank);
    expect(onThank).toHaveBeenCalledWith("derek");
  });

  it("offers nothing where no kudos wall is listening", () => {
    stubAuthMode("open");
    renderShell({ members: withGuest });
    expect(screen.queryByRole("button", { name: /^Thank / })).toBe(null);
  });

  it("offers nothing to a viewer holding a guest link", () => {
    stubAuthMode("open");
    renderShell({ members: withGuest, onThank: vi.fn(), guest: true });
    expect(screen.queryByRole("button", { name: /^Thank / })).toBe(null);
  });

  it("closes the phone sheet so the form it opens can be seen", async () => {
    stubAuthMode("open");
    asPhone();
    const onThank = vi.fn();
    renderShell({ members: withGuest, onThank });
    await userEvent.click(screen.getByRole("button", { name: /^(hide|show) sidebar$/i }));
    const nav = within(screen.getByRole("navigation", { name: "Space" }));
    await userEvent.click(nav.getByRole("button", { name: "Thank Derek Okonjo" }));
    expect(onThank).toHaveBeenCalledWith("derek");
    expect(screen.queryByRole("navigation", { name: "Space" })).toBe(null);
  });
});

describe("sidebar session chip for a plugin kind", () => {
  it("gives a long kind name room, truncates it and names it in full", () => {
    stubAuthMode("open");
    const sessions = [
      { id: "r1", kind: "acme.retro", kindDisplay: "Retrospective of record", title: "Sprint retro", createdAt: "2026-08-18T08:00:00.000Z", endedAt: null, here: 0 },
    ];
    renderShell({ sessions: sessions as never });
    const link = screen.getByRole("link", { name: /Sprint retro/ });
    const chip = within(link).getByTitle("Retrospective of record");
    expect([...chip.classList]).toContain("truncate");
    expect([...chip.parentElement!.classList]).not.toContain("w-6");
    expect([...chip.parentElement!.classList]).toContain("min-w-0");
  });
});

describe("audit polish (#882)", () => {
  /** /api/orgs answers with the given standing; everything else is the auth probe. */
  function stubOrgs(role: "admin" | "member") {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const body =
        String(input) === "/api/orgs" ? [{ slug: "acme", name: "Acme", role }] : { mode: "open" };
      return { status: 200, ok: true, text: async () => JSON.stringify(body) } as Response;
    });
  }

  it("names the sidebar toggle by its action, in words, on a wide screen", async () => {
    stubAuthMode("open");
    renderShell();
    const hide = screen.getByRole("button", { name: "Hide sidebar" });
    expect(hide.textContent).toContain("Hide sidebar");
    // The word only shows from xl: at tablet widths it squeezed the session
    // title out of the facilitator's header entirely.
    const word = [...hide.querySelectorAll("span")].find((s) => s.textContent === "Hide sidebar")!;
    expect(word.className).toMatch(/\bhidden\b/);
    expect(word.className).toMatch(/\bxl:inline\b/);
    await userEvent.click(hide);
    expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
  });

  it("draws a different theme icon for each state", async () => {
    stubAuthMode("open");
    renderShell();
    const seen = new Set<string | null | undefined>();
    for (const name of [/^Theme: system/, /^Theme: light/, /^Theme: dark/]) {
      const btn = screen.getByRole("button", { name });
      seen.add(btn.querySelector("svg")?.getAttribute("data-icon"));
      await userEvent.click(btn);
    }
    expect(seen.size).toBe(3);
    expect(seen.has(undefined)).toBe(false);
  });

  it("titles the tab for the route", () => {
    stubAuthMode("open");
    const { unmount } = renderShell({ title: "Checkout rewrite" });
    expect(document.title).toBe("Checkout rewrite - Platform Team - Parley");
    unmount();
    renderShell();
    expect(document.title).toBe("Platform Team - Parley");
    // A link guest's room can arrive with no space name and no title.
    renderShell({ spaceName: "", title: "", guest: true });
    expect(document.title).toBe("Parley");
  });

  it("leaves out a roster stack that is only you, and labels one that is not", () => {
    stubAuthMode("open");
    const { unmount } = renderShell({ members: [roster[0]] });
    const header = document.querySelector("header")!;
    expect(within(header).queryByRole("button", { name: "Carrie Whitfield" })).toBeNull();
    unmount();
    renderShell({ members: roster.slice(0, 3) });
    const stack = within(document.querySelector("header")!).getByRole("group", { name: "In this room" });
    for (const b of stack.querySelectorAll<HTMLElement>("button")) {
      expect(b.style.marginLeft).toBe("");
    }
  });

  it("says which session a member is sitting in", () => {
    stubAuthMode("open");
    renderShell({
      members: [makePerson({ userId: "derek", name: "Derek Okonjo", at: { sessionId: "s1" } as never })],
      sessions: [{ id: "s1", kind: "poker", title: "Sprint 42 planning", createdAt: "", endedAt: null }] as never,
      activeSessionId: "s9",
    });
    expect(screen.getByText("in Sprint 42 planning")).toBeTruthy();
  });

  it("keeps an owner's name visible and puts where they are and Owner on a line of their own", () => {
    stubAuthMode("open");
    renderShell({
      tabletop: true,
      members: [makePerson({ userId: "carrie", name: "Carrie Whitfield", role: "owner", at: { sessionId: "s1" } as never })],
      sessions: [{ id: "s1", kind: "poker", title: "Sprint 34 planning", createdAt: "", endedAt: null }] as never,
      activeSessionId: "s9",
    });
    const row = document.querySelector("[data-nav-person] [data-nav-row]")!;
    expect(within(row as HTMLElement).getByText("Carrie Whitfield")).toBeTruthy();
    const name = row.querySelector("[data-nav-name]")!;
    expect(name.textContent).toBe("Carrie Whitfield");
    const tells = row.querySelector("[data-nav-tells]")!;
    expect(name.contains(tells)).toBe(false);
    expect(within(tells as HTMLElement).getByText("in Sprint 34 planning")).toBeTruthy();
    expect(within(tells as HTMLElement).getByText("Owner")).toBeTruthy();
  });

  it("says presence in words and keeps the guest label apart from the name", () => {
    stubAuthMode("open");
    renderShell({
      tabletop: true,
      members: [
        makePerson({ userId: "kyle", name: "Kyle Bennett", guest: true }),
        makePerson({ userId: "levi", name: "Levi Turner" }),
      ],
      presence: ["kyle"],
    });
    const rows = document.querySelectorAll("[data-nav-person] [data-nav-row]");
    expect(rows[0].querySelector(".sr-only")?.textContent).toBe(", online");
    expect(rows[1].querySelector(".sr-only")?.textContent).toBe(", offline");
    expect(rows[0].querySelector("[data-nav-name]")?.textContent).toBe("Kyle Bennett");
    expect(rows[0].querySelector("[data-nav-guest]")?.textContent).toBe("\u00b7 guest");
    expect(rows[1].querySelector("[data-nav-where]")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("opens the profile from an account menu", async () => {
    stubAuthMode("open");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    await userEvent.click(screen.getByRole("button", { name: "Your profile" }));
    expect(await screen.findByRole("dialog", { name: "Your profile" })).toBeTruthy();
  });

  it("offers org admins a way to Plugins and Catalog, and nobody else", async () => {
    stubOrgs("admin");
    const { unmount } = renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    expect((await screen.findByRole("link", { name: "Plugins" })).getAttribute("href")).toBe(
      "/o/acme/admin/plugins",
    );
    expect(screen.getByRole("link", { name: "Catalog" }).getAttribute("href")).toBe("/catalog");
    expect(screen.getByRole("link", { name: "Spaces and members" }).getAttribute("href")).toBe("/o/acme/admin");
    unmount();
    vi.restoreAllMocks();
    stubOrgs("member");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    await screen.findByRole("button", { name: "Your profile" });
    expect(screen.queryByRole("link", { name: "Plugins" })).toBeNull();
  });

  it("never puts a sign-out in the open-mode account menu", async () => {
    stubAuthMode("open");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();
  });

  it("leaves your own avatar out of the stack", () => {
    stubAuthMode("open");
    renderShell({ members: roster.slice(0, 3) });
    const stack = within(document.querySelector("header")!).getByRole("group", { name: "In this room" });
    expect(within(stack).queryByRole("button", { name: "Carrie Whitfield" })).toBeNull();
    expect(within(stack).getByRole("button", { name: "Derek Okonjo" })).toBeTruthy();
  });

  it("closes the account panel on Escape and refocuses the chip", async () => {
    stubAuthMode("open");
    renderShell();
    const chip = screen.getByRole("button", { name: "Carrie Whitfield — account menu" });
    await userEvent.click(chip);
    expect(screen.getByRole("region", { name: "Account" })).toBeTruthy();
    screen.getByRole("button", { name: "Your profile" }).focus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Account" })).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it("closes the account panel on a press outside it", async () => {
    stubAuthMode("open");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    await userEvent.click(screen.getByText("table"));
    expect(screen.queryByRole("region", { name: "Account" })).toBeNull();
  });

  it("closes the account panel when focus leaves it", async () => {
    stubAuthMode("open");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    screen.getByRole("button", { name: "Your profile" }).focus();
    await userEvent.tab();
    await userEvent.tab();
    expect(screen.queryByRole("region", { name: "Account" })).toBeNull();
  });

  it("returns focus to the chip after the profile dialog closes", async () => {
    stubAuthMode("open");
    renderShell();
    const chip = screen.getByRole("button", { name: "Carrie Whitfield — account menu" });
    await userEvent.click(chip);
    await userEvent.click(screen.getByRole("button", { name: "Your profile" }));
    await userEvent.click(await within(await screen.findByRole("dialog", { name: "Your profile" })).findByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(chip));
  });
});

describe("AppShell Tabletop frame", () => {
  it("keeps the closed phone drawer inert and hands focus back to its trigger", async () => {
    stubAuthMode("open");
    const desktop = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation((q) => ({ ...desktop(q), matches: false }));
    renderShell({
      tabletop: true,
      sessions: [{ id: "s1", kind: "poker", title: "Sprint 34" } as SessionSummary],
    });
    const nav = screen.getByRole("navigation", { name: "Space", hidden: true });
    expect(nav.hasAttribute("inert")).toBe(true);
    const trigger = screen.getByRole("button", { name: "Rooms and people" });
    await userEvent.click(trigger);
    expect(nav.hasAttribute("inert")).toBe(false);
    expect(nav.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(nav.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("gives a guest the banner, plain-text crumbs, and no rail or tab bar", () => {
    stubAuthMode("open");
    renderShell({ tabletop: true, guest: true, title: "Sprint 34" });
    expect(screen.getByText("Guest link")).toBeTruthy();
    expect(screen.queryAllByRole("navigation", { name: "Main" })).toHaveLength(0);
    expect(screen.queryByRole("link", { name: /Platform Team/ })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sprint 34");
  });
});

/** A width the test can change: every min-width query answers `wide`. */
function controlWidth(initial: boolean) {
  let wide = initial;
  const listeners = new Set<() => void>();
  vi.spyOn(window, "matchMedia").mockImplementation(
    (q) =>
      ({
        get matches() {
          return q.includes("min-width") ? wide : false;
        },
        media: q,
        addEventListener: (_: string, f: () => void) => listeners.add(f),
        removeEventListener: (_: string, f: () => void) => listeners.delete(f),
      }) as unknown as MediaQueryList,
  );
  return (next: boolean) => {
    wide = next;
    act(() => listeners.forEach((f) => f()));
  };
}

/** Answers /api/orgs with `orgs`, and anything else with the auth mode. */
function stubOrgList(orgs: { slug: string; name: string; role: "admin" | "member" }[]) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(
    async (url) =>
      ({
        status: 200,
        ok: true,
        text: async () => JSON.stringify(String(url).endsWith("/api/orgs") ? orgs : { mode: "open" }),
      }) as Response,
  );
}

describe("AppShell Tabletop frame, round 1", () => {
  it("marks only Admin current on the admin hub", async () => {
    stubOrgList([{ slug: "acme", name: "Acme", role: "admin" }]);
    renderApp(
      <AppShell tabletop orgSlug="acme" spaceSlug="platform-team" spaceName="Platform Team" me={me}>
        <p>table</p>
      </AppShell>,
      { route: "/o/acme/admin" },
    );
    const rail = within(screen.getAllByRole("navigation", { name: "Main" })[0]);
    expect((await rail.findByRole("link", { name: "Admin" })).getAttribute("aria-current")).toBe("page");
    expect(rail.getByRole("link", { name: "Spaces" }).getAttribute("aria-current")).toBeNull();
  });

  it("offers no Admin to a member of this org, even one who admins another", async () => {
    stubOrgList([
      { slug: "acme", name: "Acme", role: "member" },
      { slug: "guild", name: "Guild", role: "admin" },
    ]);
    renderShell({ tabletop: true });
    await screen.findByRole("button", { name: "Acme, switch organization" });
    expect(screen.queryAllByRole("link", { name: "Admin" })).toHaveLength(0);
  });

  it("never asks a guest's browser for the org list", () => {
    const f = stubOrgList([]);
    renderShell({ tabletop: true, guest: true });
    expect(f.mock.calls.some(([u]) => String(u).endsWith("/api/orgs"))).toBe(false);
  });

  it("closes the drawer on narrowing without moving focus", () => {
    stubAuthMode("open");
    const setWide = controlWidth(true);
    renderShell({ tabletop: true });
    const nav = screen.getByRole("navigation", { name: "Space", hidden: true });
    expect(nav.hasAttribute("inert")).toBe(false);
    setWide(false);
    expect(nav.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it("holds the page inert behind the open drawer and closes on Escape from a header control", async () => {
    stubAuthMode("open");
    controlWidth(false);
    const { container } = renderShell({ tabletop: true });
    await userEvent.click(screen.getByRole("button", { name: "Rooms and people" }));
    expect(document.getElementById("main")!.hasAttribute("inert")).toBe(true);
    expect(container.querySelector("[data-rail]")!.hasAttribute("inert")).toBe(true);
    expect(container.querySelector("[data-tabbar]")!.hasAttribute("inert")).toBe(true);
    fireEvent.keyDown(screen.getByRole("button", { name: /Switch to/ }), { key: "Escape" });
    expect(container.querySelector("#space-nav")!.hasAttribute("inert")).toBe(true);
  });

  it("ignores an Escape from outside the drawer and the top bar", async () => {
    stubAuthMode("open");
    controlWidth(false);
    const { container } = renderShell({ tabletop: true });
    await userEvent.click(screen.getByRole("button", { name: "Rooms and people" }));
    fireEvent.keyDown(screen.getByText("table"), { key: "Escape" });
    expect(container.querySelector("#space-nav")!.hasAttribute("inert")).toBe(false);
  });

  it("closes the phone drawer when a row is tapped", async () => {
    stubAuthMode("open");
    controlWidth(false);
    const { container } = renderShell({
      tabletop: true,
      sessions: [{ id: "s1", kind: "poker", title: "Sprint 34" } as SessionSummary],
    });
    await userEvent.click(screen.getByRole("button", { name: "Rooms and people" }));
    await userEvent.click(screen.getByRole("link", { name: /Sprint 34/ }));
    expect(container.querySelector("#space-nav")!.hasAttribute("inert")).toBe(true);
  });

  it("shows the desktop nav again after narrowing and widening, even with sidebarDefault off", () => {
    stubAuthMode("open");
    const setWide = controlWidth(true);
    const { container } = renderShell({ tabletop: true, sidebarDefault: false });
    const nav = container.querySelector("#space-nav")!;
    expect(nav.hasAttribute("inert")).toBe(false);
    setWide(false);
    setWide(true);
    expect(nav.hasAttribute("inert")).toBe(false);
    expect(container.querySelector("[data-shell]")!.getAttribute("data-nav")).toBe("open");
  });

  it("switches to desktop at 761px, not at the legacy 768px", () => {
    stubAuthMode("open");
    vi.spyOn(window, "matchMedia").mockImplementation(
      (q) => ({ matches: q === "(min-width: 761px)", media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList,
    );
    const { container } = renderShell({ tabletop: true });
    expect(container.querySelector("#space-nav")!.hasAttribute("inert")).toBe(false);
  });

  it("switches the theme and remembers the choice", async () => {
    stubAuthMode("open");
    localStorage.setItem("parley:theme", "light");
    renderShell({ tabletop: true });
    await userEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(localStorage.getItem("parley:theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(screen.getByRole("button", { name: "Switch to light theme" })).toBeTruthy();
    localStorage.removeItem("parley:theme");
    document.documentElement.removeAttribute("data-theme");
  });
});
