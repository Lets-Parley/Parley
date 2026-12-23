import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppShell, BuildStamp, ConnectionDot, Logo } from "./AppShell";
import { TOUCH_HIT } from "../lib/breakpoints";
import { makePerson, pageStatus, renderApp } from "../test/render";
import type { Me, SessionSummary } from "../lib/api";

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

function renderShell(over: Partial<Parameters<typeof AppShell>[0]> = {}, route?: string) {
  return renderApp(
    <AppShell orgSlug="acme" spaceSlug="platform-team" spaceName="Platform Team" me={me} {...over}>
      <p>table</p>
    </AppShell>,
    { route },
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
    expect(screen.getByText("Live")).toBeTruthy();
    rerender(<ConnectionDot status="reconnecting" />);
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    rerender(<ConnectionDot status="stale" />);
    expect(screen.getByText("Offline")).toBeTruthy();
    rerender(<ConnectionDot status="removed" />);
    expect(screen.getByText("No access")).toBeTruthy();
    rerender(<ConnectionDot status="kicked" />);
    expect(screen.getByText("Removed")).toBeTruthy();
  });

  it("says ended, not live, once the room has ended", () => {
    renderApp(<ConnectionDot status="live" ended />);
    expect(screen.getByText("Ended")).toBeTruthy();
    expect(screen.queryByText("Live")).toBeNull();
  });

  // A lost connection outranks "Ended": an ended room that cannot reach the
  // server must still say so, not read as a quiet, finished room.
  it("says the connection is lost in an ended room, not ended alone", () => {
    renderApp(<ConnectionDot status="stale" ended />);
    expect(screen.getByText("Offline")).toBeTruthy();
    expect(screen.queryByText("Ended")).toBeNull();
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
    for (const s of ["Live", "Reconnecting", "Offline"]) expect(screen.queryByText(s)).toBeNull();
  });

  it("shows the dot and the banner when there is a socket to report on", () => {
    stubAuthMode("open");
    renderShell({ status: "stale" });
    expect(screen.getByText("Offline")).toBeTruthy();
    expect(pageStatus().textContent).toContain("Connection lost");
  });

  it("shows no overflow badge when everyone fits", () => {
    stubAuthMode("open");
    renderShell({ members: roster });
    expect(screen.queryByText(/^\+\d/)).toBeNull();
  });

  // Sign-out lives on /profile, where the name lives too: the header button
  // was hidden below sm, so on a phone there was no way to sign out at all.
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
  it("says nothing about more sessions when the list is whole", () => {
    stubAuthMode("open");
    renderShell({ sessions: manySessions(3) as never });
    expect(screen.queryByRole("link", { name: /All \d+ sessions/ })).toBeNull();
  });
});

describe("what the header says the screen is", () => {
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
});

describe("the sidebar on a phone", () => {
  it("keeps the sheet shut on arrival even where the rail would start open", () => {
    asPhone();
    stubAuthMode("open");
    renderShell({ members: roster.slice(0, 2) });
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
    expect(screen.getByText("Reconnecting").closest("[aria-live]")).toBeTruthy();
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

describe("the chip you wear", () => {
  it("links to /profile from the account menu", async () => {
    stubAuthMode("open");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    expect(screen.getByRole("link", { name: "Your profile" }).getAttribute("href")).toBe("/profile");
  });

  it("is reachable under an identity provider, where the name gate returns early", async () => {
    stubAuthMode("oidc");
    renderShell();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Carrie Whitfield — account menu" })).toBeTruthy(),
    );
  });

});

describe("the sidebar's Thank action", () => {
  const withGuest = [...roster, makePerson({ userId: "visitor", name: "Link Visitor", guest: true })];

  it("keeps Thank off the people rows and offers it on a member's card, handing over who", async () => {
    stubAuthMode("open");
    const onThank = vi.fn();
    renderShell({ members: withGuest, onThank });
    const nav = within(screen.getByRole("navigation", { name: "Space" }));
    expect(nav.queryByRole("button", { name: /^Thank / })).toBe(null);
    // Never yourself, never somebody seated by a link.
    for (const row of [/^Carrie Whitfield/, /^Link Visitor/]) {
      await userEvent.click(nav.getByRole("button", { name: row }));
      const card = within(screen.getByRole("dialog"));
      expect(card.queryByRole("button", { name: /^Thank / })).toBe(null);
      await userEvent.click(card.getByRole("button", { name: "Close" }));
    }
    await userEvent.click(nav.getByRole("button", { name: /^Derek Okonjo/ }));
    const thank = within(screen.getByRole("dialog")).getByRole("button", { name: "Thank Derek Okonjo" });
    expect(thank.className).toContain(TOUCH_HIT);
    await userEvent.click(thank);
    expect(onThank).toHaveBeenCalledWith("derek");
    expect(screen.queryByRole("dialog")).toBe(null);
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

});

describe("audit polish (#882)", () => {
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

      members: [
        makePerson({ userId: "kyle", name: "Kyle Bennett", guest: true }),
        makePerson({ userId: "levi", name: "Levi Turner" }),
      ],
      presence: ["kyle"],
    });
    const rows = document.querySelectorAll("[data-nav-person] [data-nav-row]");
    expect(rows[0].querySelector(".sr-only")?.textContent).toBe(", online");
    expect(rows[1].querySelector(".sr-only")?.textContent).toBe(undefined);
    expect(rows[1].textContent).not.toMatch(/away|offline/i);
    expect(rows[0].querySelector("[data-nav-name]")?.textContent).toBe("Kyle Bennett");
    expect(rows[0].querySelector("[data-nav-guest]")?.textContent).toBe("\u00b7 guest");
    expect(rows[1].querySelector("[data-nav-where]")).toBeNull();
  });

  it("lights someone in a room even when the presence feed does not name them", () => {
    stubAuthMode("open");
    renderShell({
      members: [makePerson({ userId: "levi", name: "Levi Turner", at: { sessionId: "s2", title: "Retro" } })],
      presence: [],
    });
    const row = document.querySelector("[data-nav-person] [data-nav-row]")!;
    expect(row.querySelector("[data-presence]")?.getAttribute("data-presence")).toBe("on");
    expect(row.querySelector(".sr-only")?.textContent).toBe(", online");
    expect(row.querySelector("[data-nav-where]")?.textContent).toMatch(/^in /);
  });

  it("never puts a sign-out in the open-mode account menu", async () => {
    stubAuthMode("open");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();
  });

  it("closes the account panel on Escape and refocuses the chip", async () => {
    stubAuthMode("open");
    renderShell();
    const chip = screen.getByRole("button", { name: "Carrie Whitfield — account menu" });
    await userEvent.click(chip);
    expect(screen.getByRole("region", { name: "Account" })).toBeTruthy();
    screen.getByRole("link", { name: "Your profile" }).focus();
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
    screen.getByRole("link", { name: "Your profile" }).focus();
    await userEvent.tab();
    await userEvent.tab();
    expect(screen.queryByRole("region", { name: "Account" })).toBeNull();
  });

});

describe("AppShell Tabletop frame", () => {
  it("keeps the closed phone drawer inert and hands focus back to its trigger", async () => {
    stubAuthMode("open");
    const desktop = window.matchMedia;
    vi.spyOn(window, "matchMedia").mockImplementation((q) => ({ ...desktop(q), matches: false }));
    renderShell({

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
    renderShell({ guest: true, title: "Sprint 34" });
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
      <AppShell orgSlug="acme" spaceSlug="platform-team" spaceName="Platform Team" me={me}>
        <p>table</p>
      </AppShell>,
      { route: "/o/acme/admin" },
    );
    const rail = within(screen.getAllByRole("navigation", { name: "Main" })[0]);
    expect((await rail.findByRole("link", { name: "Admin" })).getAttribute("aria-current")).toBe("page");
    expect(rail.getByRole("link", { name: "Catalog" })).toBeTruthy();
    expect(rail.getByRole("link", { name: "Spaces" }).getAttribute("aria-current")).toBeNull();
  });

  it("offers no Admin to a member of this org, even one who admins another", async () => {
    stubOrgList([
      { slug: "acme", name: "Acme", role: "member" },
      { slug: "guild", name: "Guild", role: "admin" },
    ]);
    renderShell();
    await screen.findByRole("button", { name: "Acme, switch organization" });
    expect(screen.queryAllByRole("link", { name: "Admin" })).toHaveLength(0);
    expect(screen.queryAllByRole("link", { name: "Catalog" })).toHaveLength(0);
  });

  it("never asks a guest's browser for the org list", () => {
    const f = stubOrgList([]);
    renderShell({ guest: true });
    expect(f.mock.calls.some(([u]) => String(u).endsWith("/api/orgs"))).toBe(false);
  });

  it("closes the drawer on narrowing without moving focus", () => {
    stubAuthMode("open");
    const setWide = controlWidth(true);
    renderShell();
    const nav = screen.getByRole("navigation", { name: "Space", hidden: true });
    expect(nav.hasAttribute("inert")).toBe(false);
    setWide(false);
    expect(nav.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it("holds the page inert behind the open drawer and closes on Escape from a header control", async () => {
    stubAuthMode("open");
    controlWidth(false);
    const { container } = renderShell();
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
    const { container } = renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Rooms and people" }));
    fireEvent.keyDown(screen.getByText("table"), { key: "Escape" });
    expect(container.querySelector("#space-nav")!.hasAttribute("inert")).toBe(false);
  });

  it("closes the phone drawer when a row is tapped", async () => {
    stubAuthMode("open");
    controlWidth(false);
    const { container } = renderShell({

      sessions: [{ id: "s1", kind: "poker", title: "Sprint 34" } as SessionSummary],
    });
    await userEvent.click(screen.getByRole("button", { name: "Rooms and people" }));
    await userEvent.click(screen.getByRole("link", { name: /Sprint 34/ }));
    expect(container.querySelector("#space-nav")!.hasAttribute("inert")).toBe(true);
  });

  it("shows the desktop nav again after narrowing and widening", () => {
    stubAuthMode("open");
    const setWide = controlWidth(true);
    const { container } = renderShell();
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
    const { container } = renderShell();
    expect(container.querySelector("#space-nav")!.hasAttribute("inert")).toBe(false);
  });

  it("switches the theme and remembers the choice", async () => {
    stubAuthMode("open");
    localStorage.setItem("parley:theme", "dark");
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: "Theme: dark. Switch to light theme" }));
    expect(localStorage.getItem("parley:theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(screen.getByRole("button", { name: "Theme: light. Switch to system theme" })).toBeTruthy();
    localStorage.removeItem("parley:theme");
    document.documentElement.removeAttribute("data-theme");
  });
});

/** Answers each "(min-width: Npx)" query as a window this many pixels wide would. */
function atWidth(px: number) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (q) =>
      ({
        matches: Number(/min-width:\s*(\d+)px/.exec(q)?.[1] ?? Infinity) <= px,
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

describe("AppShell room frame, round 2", () => {
  it("treats missing presence as unknown, not as everyone being here", () => {
    stubAuthMode("open");
    const { container } = renderShell({ members: roster.slice(0, 3) });
    const dots = [...container.querySelectorAll("#space-nav [data-presence]")];
    expect(dots.map((d) => d.getAttribute("data-presence"))).toEqual(["unknown", "unknown", "unknown"]);
  });

  it("lights only the members the presence feed names", () => {
    stubAuthMode("open");
    const { container } = renderShell({ members: roster.slice(0, 3), presence: ["derek"] });
    const dots = [...container.querySelectorAll("#space-nav [data-presence]")];
    expect(dots.map((d) => d.getAttribute("data-presence"))).toEqual(["unknown", "on", "unknown"]);
  });

  it("keeps a room's nav behind its toggle below 1800px and opens it from there", () => {
    stubAuthMode("open");
    atWidth(1440);
    const narrow = renderShell({ room: true, members: roster.slice(0, 2) });
    expect(narrow.container.querySelector("[data-shell]")!.getAttribute("data-nav")).toBe("closed");
    narrow.unmount();
    atWidth(1920);
    const { container } = renderShell({ room: true, members: roster.slice(0, 2) });
    expect(container.querySelector("[data-shell]")!.getAttribute("data-nav")).toBe("open");
    expect(screen.getByText("In this room · 2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rooms and people" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("opens a room's nav at exactly 1800px and not a pixel narrower", () => {
    stubAuthMode("open");
    atWidth(1799);
    const below = renderShell({ room: true, members: roster.slice(0, 2) });
    expect(below.container.querySelector("[data-shell]")!.getAttribute("data-nav")).toBe("closed");
    below.unmount();
    atWidth(1800);
    const { container } = renderShell({ room: true, members: roster.slice(0, 2) });
    expect(container.querySelector("[data-shell]")!.getAttribute("data-nav")).toBe("open");
  });

  it("closes a wide room's open nav from its toggle", async () => {
    stubAuthMode("open");
    atWidth(1920);
    const { container } = renderShell({ room: true, members: roster.slice(0, 2) });
    await userEvent.click(screen.getByRole("button", { name: "Rooms and people" }));
    expect(container.querySelector("[data-shell]")!.getAttribute("data-nav")).toBe("closed");
    expect(screen.getByRole("button", { name: "Rooms and people" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("retries the connection from the banner", async () => {
    stubAuthMode("open");
    const onRetry = vi.fn();
    renderShell({ room: true, status: "stale", onRetry });
    await userEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("keeps the current room's row past the cap, and offers every room", () => {
    stubAuthMode("open");
    const nine = manySessions(9) as SessionSummary[];
    const { container } = renderShell({ room: true, sessions: nine, activeSessionId: nine[8].id });
    const nav = within(container.querySelector("#space-nav") as HTMLElement);
    const current = nav.getByRole("link", { current: "page" });
    expect(current.getAttribute("href")).toBe(`/session/${nine[8].id}`);
    expect(nav.getByRole("link", { name: "All 9 open rooms" }).getAttribute("href")).toBe("/o/acme/s/platform-team");
  });

  // Round 0 and 2 have ended, Round 1 has people in it, Round 3 is open and empty.
  const mixed = manySessions(4).map((x, i) => ({ ...x, here: i === 1 ? 2 : 0, endedAt: i % 2 ? null : "2026-01-01" })) as SessionSummary[];

  it("lists rooms with people in them under Live now, open ones under Rooms, and folds ended ones into History", () => {
    stubAuthMode("open");
    const { container } = renderShell({ sessions: mixed });
    const nav = within(container.querySelector("#space-nav") as HTMLElement);
    expect([...container.querySelectorAll("#space-nav :is([data-nav-head], a[data-nav-row])")].map((el) => el.textContent)).toEqual([
      "Live now", "Round 1, live", "Rooms", "Round 3", "History2",
    ]);
    // On the space page itself no row is where you are.
    expect(nav.queryByRole("link", { current: "page" })).toBe(null);
  });

  it("marks History as the current row on the history view and in an ended room", () => {
    stubAuthMode("open");
    const history = renderShell({ sessions: mixed }, "/o/acme/s/platform-team?state=history");
    expect(within(history.container.querySelector("#space-nav") as HTMLElement).getByRole("link", { current: "page" }).textContent).toBe("History2");
    history.unmount();
    const ended = renderShell({ room: true, sessions: mixed, activeSessionId: "s2" });
    expect(within(ended.container.querySelector("#space-nav") as HTMLElement).getByRole("link", { current: "page" }).getAttribute("href")).toBe("/o/acme/s/platform-team?state=history");
    ended.unmount();
    // The room says it ended before the list has heard: no live row for it, and History counts it.
    const stale = renderShell({ room: true, ended: true, sessions: mixed, activeSessionId: "s1" });
    expect([...stale.container.querySelectorAll("#space-nav a[data-nav-row]")].map((el) => `${el.textContent}${el.getAttribute("aria-current") ? " (current)" : ""}`)).toEqual([
      "Round 3", "History3 (current)",
    ]);
  });

  it("draws no Live now head over nothing, and no Rooms head when there is nothing under it", () => {
    stubAuthMode("open");
    const { container } = renderShell({ sessions: [mixed[1]] });
    expect([...container.querySelectorAll("#space-nav [data-nav-head]")].map((el) => el.textContent)).toEqual(["Live now"]);
  });
});
