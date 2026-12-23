import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import { api, ApiError, type Me, type OrgSpace, type OrgSpacePage } from "../lib/api";
import { Route, Routes } from "react-router-dom";
import { OrgDirectory } from "./OrgDirectory";

let directory: OrgSpace[] = [];
/** How many rows the fake server puts on a page. 0 means all of them. */
let pageSize = 0;
let fails: unknown = null;
let authMode: "open" | "oidc" = "oidc";
let me: Me | null = null;
let myOrgs: { slug: string; role: string }[] = [];

/** The paging the server actually does: a cursor naming the last row sent. */
function serve(after: string): OrgSpacePage {
  const from = after ? directory.findIndex((sp) => sp.slug === after) + 1 : 0;
  const rest = directory.slice(from);
  if (pageSize <= 0 || rest.length <= pageSize) return { spaces: rest };
  const spaces = rest.slice(0, pageSize);
  return { spaces, next: spaces[spaces.length - 1].slug };
}

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (_method: string, path: string) => {
      if (path.startsWith("/api/orgs/acme/spaces")) {
        if (fails) throw fails;
        return serve(new URL(path, "http://x").searchParams.get("after") ?? "");
      }
      if (path === "/api/auth") return { mode: authMode };
      if (path === "/api/me") return me;
      if (path === "/api/orgs") return myOrgs;
      throw new Error(`unexpected api call: ${path}`);
    }),
  };
});

function space(over: Partial<OrgSpace> = {}): OrgSpace {
  return {
    slug: "platform-team",
    name: "Platform Team",
    visibility: "org",
    protected: false,
    member: false,
    ...over,
  };
}

function show() {
  return renderApp(<OrgDirectory />, { route: "/o/acme", path: "/o/:org" });
}

beforeEach(() => {
  directory = [];
  pageSize = 0;
  fails = null;
  authMode = "oidc";
  me = null;
  myOrgs = [];
  vi.mocked(api).mockClear();
  document.documentElement.removeAttribute("data-theme");
});

describe("OrgDirectory", () => {
  it("lets a known member open their profile from the directory", async () => {
    me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    show();
    await userEvent.click(await screen.findByRole("button", { name: /Dana Whitfield.*account menu/ }));
    expect(screen.getByRole("link", { name: "Your profile" }).getAttribute("href")).toBe("/profile");
  });

  it("moves focus into the account menu when it opens", async () => {
    me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    show();
    await userEvent.click(await screen.findByRole("button", { name: /Dana Whitfield.*account menu/ }));
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Your profile" }));
  });

  it("makes Start a space the main action in an empty org", async () => {
    show();
    const start = await screen.findByRole("link", { name: "Start a space" });
    expect(start.getAttribute("href")).toBe("/?create=acme");
  });

  it("keeps a cached account out of the sign-in gate", async () => {
    fails = new ApiError(401, "unauthorized");
    const { queryClient } = show();
    queryClient.setQueryData(["me"], { id: "dana", name: "Dana Whitfield", avatarHue: 12 });
    await screen.findByText("Sign in to see what acme keeps here.");
    expect(screen.queryByRole("button", { name: /Dana Whitfield.*account menu/ })).toBeNull();
  });

  it("makes the loaded-page search scope visible when the room may be on a later page", async () => {
    directory = Array.from({ length: 12 }, (_, i) => space({ slug: `room-${i}`, name: `Room ${i}` }));
    pageSize = 9;
    show();
    await userEvent.type(await screen.findByRole("searchbox"), "Room 11");
    expect(screen.getByPlaceholderText("Filter loaded spaces")).toBeTruthy();
    expect(screen.getByText(/No matches in the spaces loaded so far/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /show more spaces/i }));
    expect(await screen.findByRole("link", { name: "Room 11" })).toBeTruthy();
  });

  it("lists what the server sent, and links each space at its org-scoped URL", async () => {
    directory = [
      space(),
      space({ slug: "design", name: "Design", protected: true }),
      space({ slug: "secret", name: "Secret", visibility: "private", member: true }),
    ];
    show();

    await userEvent.click(await screen.findByRole("tab", { name: /Browse/ }));
    const list = await screen.findByRole("list", { name: /spaces in acme/i });
    const links = within(list).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/o/acme/s/secret",
      "/o/acme/s/platform-team",
      "/o/acme/s/design",
    ]);
  });

  it("warns that a listed space can still be locked", async () => {
    // The security statement the page has to make: org visibility governs
    // being found, never being let in. A row with no badge would read as
    // "click and you're in", which is false for a protected space.
    directory = [space({ slug: "design", name: "Design", protected: true })];
    show();

    const row = await screen.findByRole("link", { name: /design/i });
    expect(within(row).getByText("Join code")).toBeTruthy();
  });

  it("says so when the org has nothing to show, rather than looking broken", async () => {
    show();
    expect(await screen.findByRole("heading", { name: "No spaces yet" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start a space" }).getAttribute("href")).toBe("/?create=acme");
    // Nothing that promises spaces the caller does not have.
    expect(screen.queryByRole("link", { name: "Back to your spaces" })).toBeNull();
    expect(screen.queryByRole("list", { name: /spaces in acme/i })).toBeNull();
  });

  it("names an org that does not exist and offers no futile retry", async () => {
    fails = new ApiError(404, "no such org");
    show();

    expect(await screen.findByText("No org called acme.")).toBeTruthy();
    expect(screen.queryByText(/no such org/)).toBe(null);
    expect(screen.queryByRole("button", { name: /try again/i })).toBe(null);
    expect(screen.getByRole("link", { name: "Go to your spaces" }).getAttribute("href")).toBe("/");
  });

  it("surfaces a server failure and offers a retry", async () => {
    fails = new ApiError(500, "database is down");
    show();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("database is down");

    fails = null;
    directory = [space()];
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.getByRole("link", { name: /platform team/i })).toBeTruthy());
  });

  // The docs advertise /o/:org as the address of the directory, so a bookmark
  // or a link pasted into a channel is opened by somebody with no session at
  // all. "Unauthorized" with a Try again button is a dead end for them: the
  // button cannot conjure an identity. The rest of the app answers a 401 with
  // the gate, and so does this.
  it("sends a signed-out visitor to sign in rather than showing a raw refusal", async () => {
    fails = new ApiError(401, "unauthorized");
    show();

    const signin = await screen.findByRole("link", { name: /sign in/i });
    expect(signin.getAttribute("href")).toContain("/auth/login?next=");
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    expect(screen.queryByText(/unauthorized/i)).toBeNull();
  });

  it("asks an open-mode visitor for a name instead of refusing them", async () => {
    authMode = "open";
    fails = new ApiError(401, "unauthorized");
    show();

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByLabelText(/your name/i)).toBeTruthy();
  });

  // The directory is bounded, so an org with more rooms than one page has to
  // offer a way to the rest of them — and it has to be one that works without
  // a mouse. A button is in the tab order and says what it does; an
  // infinite-scroll sentinel is neither.
  it("asks for the next page from a keyboard-operable control", async () => {
    directory = [
      space({ slug: "aaa", name: "Aaa" }),
      space({ slug: "bbb", name: "Bbb" }),
      space({ slug: "ccc", name: "Ccc" }),
    ];
    pageSize = 2;
    show();

    const list = await screen.findByRole("list", { name: /spaces in acme/i });
    await waitFor(() => expect(within(list).getAllByRole("link")).toHaveLength(2));

    const more = screen.getByRole("button", { name: /show more/i });
    more.focus();
    expect(document.activeElement).toBe(more);
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(within(list).getAllByRole("link")).toHaveLength(3));
    // The end of the list is the end of the control: no button left offering
    // a page that is not there.
    expect(screen.queryByRole("button", { name: /show more/i })).toBeNull();
  });

  // The cursor is opaque and belongs to the server. The page hands back
  // exactly what it was given, because a client that parses it is a client
  // that breaks the day the paging key changes.
  it("hands the server's cursor back untouched", async () => {
    directory = [
      space({ slug: "aaa", name: "Aaa" }),
      space({ slug: "b b/b", name: "Bbb" }),
      space({ slug: "ccc", name: "Ccc" }),
    ];
    pageSize = 1;
    show();

    await screen.findByRole("link", { name: /aaa/i });
    await userEvent.click(screen.getByRole("button", { name: /show more/i }));
    await screen.findByRole("link", { name: /bbb/i });
    await userEvent.click(screen.getByRole("button", { name: /show more/i }));
    await screen.findByRole("link", { name: /ccc/i });

    expect(vi.mocked(api).mock.calls.map(([, path]) => path)).toContain(
      `/api/orgs/acme/spaces?after=${encodeURIComponent("b b/b")}`,
    );
  });

  it("has no axe violations with more pages to load, in either theme", async () => {
    directory = [
      space({ slug: "aaa", name: "Aaa" }),
      space({ slug: "bbb", name: "Bbb", member: true }),
    ];
    pageSize = 1;
    for (const theme of ["light", "dark"] as const) {
      document.documentElement.setAttribute("data-theme", theme);
      const { container, unmount } = show();
      await screen.findByRole("button", { name: /show more/i });
      await expectNoViolations(container);
      unmount();
    }
  });

  it("has no axe violations on the sign-in gate, in either theme", async () => {
    fails = new ApiError(401, "unauthorized");
    for (const theme of ["light", "dark"] as const) {
      document.documentElement.setAttribute("data-theme", theme);
      const { container, unmount } = show();
      await screen.findByRole("link", { name: /sign in/i });
      await expectNoViolations(container);
      unmount();
    }
  });

  it("has no axe violations in either theme", async () => {
    directory = [
      space(),
      space({ slug: "design", name: "Design", protected: true, member: true }),
    ];
    for (const theme of ["light", "dark"] as const) {
      document.documentElement.setAttribute("data-theme", theme);
      const { container, unmount } = show();
      await screen.findByRole("list", { name: /spaces in acme/i });
      await expectNoViolations(container);
      unmount();
    }
  });

  it("leads Browse with the caveat and offers a way to start a space", async () => {
    directory = [space()];
    show();
    const panel = await screen.findByRole("tabpanel", { name: /Browse/ });
    expect(panel.firstElementChild?.textContent).toMatch(/finding it is not the same as getting in/i);
    expect((await screen.findByRole("link", { name: "Start a space" })).getAttribute("href")).toBe("/?create=acme");
  });

  it("separates the Joined and Needs passcode chips", async () => {
    directory = [space({ protected: true, member: true })];
    show();
    await userEvent.click(await screen.findByRole("tab", { name: /Browse/ }));
    const row = await screen.findByRole("link", { name: /platform team/i });
    expect(within(row).getByText("Joined")).toBeTruthy();
    expect(within(row).getByText("Join code")).toBeTruthy();
  });

  it("filters only once the list is long", async () => {
    directory = Array.from({ length: 8 }, (_, i) => space({ slug: `s${i}`, name: `Space ${i}` }));
    show();
    await screen.findByRole("list", { name: /spaces in acme/i });
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("narrows a long list by name", async () => {
    directory = Array.from({ length: 9 }, (_, i) => space({ slug: `s${i}`, name: `Space ${i}` }));
    show();
    await userEvent.type(await screen.findByRole("searchbox", { name: /filter spaces/i }), "Space 3");
    const list = screen.getByRole("list", { name: /spaces in acme/i });
    expect(within(list).getAllByRole("link")).toHaveLength(1);
  });

  it("says so, with a Clear button, when the filter matches nothing", async () => {
    directory = Array.from({ length: 9 }, (_, i) => space({ slug: `s${i}`, name: `Space ${i}` }));
    show();
    await userEvent.type(await screen.findByRole("searchbox", { name: /filter/i }), "zzz");
    expect(screen.getByText('No space named "zzz"')).toBeTruthy();
    expect(screen.queryByText(/nothing is listed here yet/i)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(within(screen.getByRole("list", { name: /spaces in acme/i })).getAllByRole("link")).toHaveLength(9);
  });

  it("shows the filter at 9 rows and not at 8", async () => {
    directory = Array.from({ length: 9 }, (_, i) => space({ slug: `s${i}`, name: `Space ${i}` }));
    show();
    expect(await screen.findByRole("searchbox")).toBeTruthy();
  });

  it("labels the filter as covering only loaded spaces while more remain", async () => {
    directory = Array.from({ length: 12 }, (_, i) => space({ slug: `s${i}`, name: `Space ${i}` }));
    pageSize = 10;
    show();
    expect(await screen.findByRole("searchbox", { name: "Filter loaded spaces" })).toBeTruthy();
    expect(screen.getByText("Showing 10 so far")).toBeTruthy();
    await userEvent.type(screen.getByRole("searchbox"), "Space 1");
    expect(screen.getByText("Showing 10 so far")).toBeTruthy();
  });

  it("hides the top Start a space link when the empty state offers a way back", async () => {
    show();
    await screen.findByRole("heading", { name: "No spaces yet" });
    expect(screen.getAllByRole("link", { name: "Start a space" })).toHaveLength(1);
  });
});

describe("OrgDirectory tabs", () => {
  const five = () => [
    space({ slug: "a", name: "Alpha", member: true }),
    space({ slug: "b", name: "Bravo", member: true, protected: true }),
    space({ slug: "c", name: "Charlie" }),
    space({ slug: "d", name: "Delta" }),
    space({ slug: "e", name: "Echo", protected: true }),
  ];

  it("counts joined spaces and every listed space, and opens on Your spaces", async () => {
    directory = five();
    show();
    const yours = await screen.findByRole("tab", { name: "Your spaces 2" });
    expect(yours.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Browse 5" })).toBeTruthy();
    const list = screen.getByRole("list", { name: /spaces in acme/i });
    expect(within(list).getAllByRole("link").map((a) => a.textContent)).toEqual([
      expect.stringContaining("Alpha"),
      expect.stringContaining("Bravo"),
    ]);
  });

  it("shows every listed space under Browse, and moves between tabs by arrow key", async () => {
    directory = five();
    show();
    (await screen.findByRole("tab", { name: "Your spaces 2" })).focus();
    await userEvent.keyboard("{ArrowRight}");
    const browse = screen.getByRole("tab", { name: "Browse 5" });
    expect(browse.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(browse);
    expect(within(screen.getByRole("list", { name: /spaces in acme/i })).getAllByRole("link")).toHaveLength(5);
  });

  it("marks the Browse count open-ended while more pages remain", async () => {
    directory = five();
    pageSize = 3;
    show();
    expect(await screen.findByRole("tab", { name: "Browse 3+" })).toBeTruthy();
  });

  it("opens on Browse when nothing is joined", async () => {
    directory = [space({ slug: "c", name: "Charlie" })];
    show();
    expect((await screen.findByRole("tab", { name: "Browse 1" })).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Your spaces 0" })).toBeTruthy();
  });

  it("gives each row its lock state in the status column and the tile", async () => {
    directory = [space({ slug: "e", name: "Echo", protected: true }), space({ slug: "c", name: "Charlie" })];
    show();
    const echo = await screen.findByRole("link", { name: /Echo/ });
    expect(echo.querySelector("[data-home-now]")!.textContent).toBe("Asks for the join code");
    expect(echo.querySelector("[data-home-tile] [data-icon]")!.getAttribute("data-icon")).toBe("lock");
    const charlie = screen.getByRole("link", { name: /Charlie/ });
    expect(charlie.querySelector("[data-home-now]")!.textContent).toBe("Open to the org");
    expect(charlie.querySelector("[data-home-tile] [data-icon]")!.getAttribute("data-icon")).toBe("spaces");
  });
});

describe("OrgDirectory Live now and member rows", () => {
  const room = (id: string, title: string, kind: string, here: number, progress: unknown = null, status = "gathering") => ({
    id, kind, kindDisplay: kind === "poker" ? "Planning poker" : "Standup", title, status, here, progress,
  });
  const platform = () =>
    space({
      slug: "platform", name: "Platform Team", member: true, role: "owner",
      liveSessions: [
        room("s2", "Daily standup", "standup", 4, { kind: "standup", answered: 4, total: 6 }),
        room("s1", "Sprint 34 planning", "poker", 5, { kind: "poker", settled: 3, total: 5 }),
      ],
      memberCount: 6,
      memberPreview: [
        { userId: "c", name: "Carrie Lane", avatarHue: 30, avatarIcon: "" },
        { userId: "k", name: "Kyle Ford", avatarHue: 200, avatarIcon: "" },
        { userId: "y", name: "Yolanda Park", avatarHue: 120, avatarIcon: "" },
      ],
      lastSession: null,
    } as Partial<OrgSpace>);
  const mobile = () =>
    space({
      slug: "mobile", name: "Mobile Squad", member: true, role: "member",
      liveSessions: [room("s3", "Mobile standup", "standup", 2)],
      memberCount: 4,
      memberPreview: [{ userId: "m", name: "Meghan Cole", avatarHue: 340, avatarIcon: "" }],
      lastSession: null,
    } as Partial<OrgSpace>);
  const infra = () =>
    space({
      slug: "infra", name: "Data Infra", member: true, role: "member",
      liveSessions: [], memberCount: 2,
      memberPreview: [
        { userId: "d", name: "Derek Hill", avatarHue: 280, avatarIcon: "" },
        { userId: "r", name: "Rafael Diaz", avatarHue: 60, avatarIcon: "" },
      ],
      // Midday UTC: Nov 28 in every zone from UTC-11 to UTC+11.
      lastSession: { title: "Sprint 11 planning", endedAt: "2026-11-28T12:00:00Z" },
    } as Partial<OrgSpace>);

  it("lists every live room in space order, each space's newest first, with Join", async () => {
    directory = [mobile(), platform(), infra()];
    show();
    const list = await screen.findByRole("list", { name: "Live now" });
    const rows = within(list).getAllByRole("link");
    expect(rows.map((a) => a.querySelector("[data-home-name]")!.textContent + " / " + a.querySelector("[data-home-sub]")!.textContent)).toEqual([
      "Mobile standup / Mobile Squad",
      "Daily standup / Platform Team",
      "Sprint 34 planning / Platform Team",
    ]);
    expect(within(list).getByRole("link", { name: /^Join\s*Daily standup/ })).toBe(rows[1]);
    expect(rows.map((a) => a.getAttribute("href"))).toEqual(["/session/s3", "/session/s2", "/session/s1"]);
    expect(rows[0].querySelector("[data-home-meta]")!.textContent).toBe("Gathering· 2 here");
    expect(rows[1].querySelector("[data-home-meta]")!.textContent).toBe("4 of 6 answered· 4 here");
    expect(rows[2].querySelector("[data-home-meta]")!.textContent).toBe("3 of 5 settled· 5 here");
  });

  it("hides Live now when nothing is live", async () => {
    directory = [infra()];
    show();
    await screen.findByRole("link", { name: /Data Infra/ });
    expect(screen.queryByRole("list", { name: "Live now" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Live now" })).toBeNull();
  });

  it("gives member rows their count, people, rooms and owner badge", async () => {
    directory = [mobile(), platform(), infra()];
    show();
    const yours = await screen.findByRole("list", { name: /spaces in acme/i });
    const row = (name: RegExp) => within(yours).getByRole("link", { name });
    const p = row(/Platform Team/);
    expect(within(p).getByText("Owner")).toBeTruthy();
    expect(within(p).queryByText("Joined")).toBeNull();
    expect(within(p).getByText("6 members")).toBeTruthy();
    expect(p.querySelector("[data-home-more]")!.textContent).toBe("+3");
    expect(p.querySelector("[data-home-now]")!.textContent).toBe("Daily standup and Sprint 34 planning live");
    const m = row(/Mobile Squad/);
    expect(within(m).queryByText("Owner")).toBeNull();
    expect(m.querySelector("[data-home-more]")!.textContent).toBe("+3");
    expect(m.querySelector("[data-home-now]")!.textContent).toBe("Mobile standup live");
    const d = row(/Data Infra/);
    expect(d.querySelector("[data-home-more]")).toBeNull();
    expect(d.querySelector("[data-home-now]")!.textContent).toBe("Last room: Sprint 11 planning · Nov 28");
  });

  it("gives a listed, unjoined row no people and no rooms", async () => {
    directory = [space({ slug: "sec", name: "Security Guild", protected: true })];
    show();
    const r = await screen.findByRole("link", { name: /Security Guild/ });
    expect(r.querySelector("[data-home-stack]")!.children).toHaveLength(0);
    expect(within(r).queryByText(/members?$/)).toBeNull();
    expect(r.querySelector("[data-home-now]")!.textContent).toBe("Asks for the join code");
  });
});

describe("OrgDirectory round 4", () => {
  const live = (id: string, status: string) => ({ id, kind: "poker", kindDisplay: "Planning poker", title: `Room ${id}`, status, here: 3, progress: null });

  it("says the phase when a room has nothing to count", async () => {
    directory = [space({ slug: "p", name: "P", member: true, liveSessions: [live("a", "open"), live("b", "revealed"), live("c", "wrapup")], memberCount: 1, memberPreview: [], lastSession: null } as Partial<OrgSpace>)];
    show();
    const list = await screen.findByRole("list", { name: "Live now" });
    expect([...list.querySelectorAll("[data-home-meta]")].map((m) => m.textContent)).toEqual([
      "Voting· 3 here",
      "Revealed· 3 here",
      "Wrapup· 3 here",
    ]);
  });

  it("puts spaces with an open room first under Your spaces, then the server order", async () => {
    const idle = (slug: string) => space({ slug, name: slug, member: true, liveSessions: [], memberCount: 1, memberPreview: [], lastSession: null } as Partial<OrgSpace>);
    directory = [idle("aaa"), idle("bbb"), { ...idle("ccc"), liveSessions: [live("x", "open")] }, idle("ddd")];
    show();
    const yours = await screen.findByRole("list", { name: /spaces in acme/i });
    expect(within(yours).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/o/acme/s/ccc",
      "/o/acme/s/aaa",
      "/o/acme/s/bbb",
      "/o/acme/s/ddd",
    ]);
  });

  it("shows Joined only under Browse, never on Your spaces", async () => {
    directory = [space({ slug: "m", name: "Member Room", member: true, role: "member", liveSessions: [], memberCount: 2, memberPreview: [], lastSession: null } as Partial<OrgSpace>)];
    show();
    const row = await screen.findByRole("link", { name: /Member Room/ });
    expect(within(row).queryByText("Joined")).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: /Browse/ }));
    expect(within(screen.getByRole("link", { name: /Member Room/ })).getByText("Joined")).toBeTruthy();
  });

  it("gives an unjoined row no Owner or Joined badge, and keeps its rooms out of Live now", async () => {
    directory = [space({ slug: "x", name: "Outside", protected: true, role: "owner", liveSessions: [live("z", "open")] } as Partial<OrgSpace>)];
    show();
    const r = await screen.findByRole("link", { name: /Outside/ });
    expect(within(r).queryByText("Owner")).toBeNull();
    expect(within(r).queryByText("Joined")).toBeNull();
    expect(screen.queryByRole("list", { name: "Live now" })).toBeNull();
  });
});

describe("OrgDirectory tab title", () => {
  it("shows the current organization’s display name and keeps its slug in links", async () => {
    const namedOrg = { slug: "acme", name: "Acme Studio", role: "member" };
    myOrgs = [namedOrg];
    directory = [space()];
    show();
    await screen.findByRole("heading", { name: "Spaces in Acme Studio" });
    expect(document.title).toBe("Spaces in Acme Studio - Parley");
    expect(screen.getByRole("link", { name: /Platform Team/ }).getAttribute("href")).toBe("/o/acme/s/platform-team");
  });

  it("names the org in the tab", async () => {
    directory = [space()];
    show();
    await screen.findByRole("heading", { name: "Spaces in acme" });
    expect(document.title).toBe("Spaces in acme - Parley");
  });
});

describe("the org admin link", () => {
  it("is offered to an admin of this org only", async () => {
    directory = [space()];
    myOrgs = [{ slug: "acme", role: "admin" }];
    const { container } = show();
    const link = await screen.findByRole("link", { name: "Admin" });
    expect(link.getAttribute("href")).toBe("/o/acme/admin");
    expect(screen.getByRole("link", { name: "Catalog" })).toBeTruthy();
    await expectNoViolations(container);
  });

  it("is absent for a member", async () => {
    directory = [space()];
    myOrgs = [{ slug: "acme", role: "member" }, { slug: "other", role: "admin" }];
    show();
    await screen.findByText("Platform Team");
    await waitFor(() => expect(vi.mocked(api).mock.calls.map(([, p]) => p)).toContain("/api/orgs"));
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Catalog" })).toBeNull();
  });
});

// The count sits beside the tab's name; without the gap the tab read "Your spaces15".
describe("OrgDirectory tabs", () => {
  it("spaces a tab's name from its count", () => {
    const css = readFileSync(resolve(__dirname, "../tabletop.css"), "utf-8");
    const rule = css.match(/\.tt-tabs \[role="tab"\] \{([^}]*)\}/);
    expect(rule?.[1]).toMatch(/gap:\s*6px/);
  });
});

describe("OrgDirectory, an empty org and a join code", () => {
  it("leaves the join-code box out when the server says lookup is off", async () => {
    me = { id: "dana", name: "Dana Whitfield", avatarHue: 12, joinCodeLookup: false };
    renderApp(
      <Routes>
        <Route path="/o/:org" element={<OrgDirectory />} />
      </Routes>,
      { route: "/o/acme" },
    );
    await screen.findByRole("heading", { name: "Start your own" });
    await waitFor(() => expect(vi.mocked(api).mock.calls.some((c) => c[1] === "/api/me")).toBe(true));
    await act(async () => {});
    expect(screen.queryByRole("heading", { name: "Have a join code?" })).toBeNull();
  });

  it("puts the join-code box in the empty state and lands through the org-scoped entry", async () => {
    me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) =>
      path === "/api/join-codes/lookup" ? { org: "acme", space: "platform-team", handle: "h-7" } : original(method, path, body)) as typeof api);
    try {
      renderApp(
        <Routes>
          <Route path="/o/:org" element={<OrgDirectory />} />
          <Route path="/o/:org/s/:slug" element={<p>space entry</p>} />
        </Routes>,
        { route: "/o/acme" },
      );
      await screen.findByRole("heading", { name: "Have a join code?" });
      await userEvent.type(screen.getByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");
      expect(await screen.findByText("space entry")).toBeTruthy();
      const parked = JSON.parse(sessionStorage.getItem("parley:pending-invite") ?? "{}");
      expect([parked.handle, parked.org, parked.slug]).toEqual(["h-7", "acme", "platform-team"]);
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });
});
