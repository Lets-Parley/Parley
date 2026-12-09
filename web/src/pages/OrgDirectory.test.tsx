import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import { api, ApiError, type Me, type OrgSpace, type OrgSpacePage } from "../lib/api";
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
    await userEvent.click(screen.getByRole("button", { name: "Your profile" }));
    expect(await screen.findByRole("dialog", { name: "Your profile" })).toBeTruthy();
  });

  it("picks a theme in the profile and the top bar follows it", async () => {
    me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    show();
    expect(await screen.findByRole("button", { name: "Switch to dark theme" })).toBeTruthy();
    await userEvent.click(await screen.findByRole("button", { name: /Dana Whitfield.*account menu/ }));
    await userEvent.click(screen.getByRole("button", { name: "Your profile" }));
    const theme = within(await screen.findByRole("group", { name: "Theme" }));
    await userEvent.click(theme.getByRole("button", { name: "Dark" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(theme.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Switch to light theme", hidden: true })).toBeTruthy();
    await userEvent.click(theme.getByRole("button", { name: "System" }));
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  it("moves focus into the account menu when it opens", async () => {
    me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    show();
    await userEvent.click(await screen.findByRole("button", { name: /Dana Whitfield.*account menu/ }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Your profile" }));
  });

  it("makes Start a space the main action in an empty org", async () => {
    show();
    const start = await screen.findByRole("link", { name: "Start a space" });
    expect(start.getAttribute("href")).toBe("/");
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
    expect(within(row).getByText("Needs room code")).toBeTruthy();
  });

  it("says so when the org has nothing to show, rather than looking broken", async () => {
    show();
    expect(await screen.findByText(/nothing here yet/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to your spaces" }).getAttribute("href")).toBe("/");
    expect(screen.queryByRole("list", { name: /spaces in acme/i })).toBeNull();
  });

  it("names an org that does not exist and offers no futile retry", async () => {
    fails = new ApiError(404, "no such org");
    show();

    expect(await screen.findByText("No org called acme.")).toBeTruthy();
    expect(screen.queryByText(/no such org/)).toBe(null);
    expect(screen.queryByRole("button", { name: /try again/i })).toBe(null);
    expect(screen.getByRole("link", { name: "Back to your spaces" }).getAttribute("href")).toBe("/");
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
    expect((await screen.findByRole("link", { name: "Start a space" })).getAttribute("href")).toBe("/");
  });

  it("separates the Joined and Needs passcode chips", async () => {
    directory = [space({ protected: true, member: true })];
    show();
    const row = await screen.findByRole("link", { name: /platform team/i });
    expect(within(row).getByText("Joined")).toBeTruthy();
    expect(within(row).getByText("Needs room code")).toBeTruthy();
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
    expect(screen.queryByText(/nothing here yet/i)).toBeNull();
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
    await screen.findByText(/nothing here yet/i);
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
    expect(echo.querySelector("[data-home-now]")!.textContent).toBe("Asks for the room code");
    expect(echo.querySelector("[data-home-tile] [data-icon]")!.getAttribute("data-icon")).toBe("lock");
    const charlie = screen.getByRole("link", { name: /Charlie/ });
    expect(charlie.querySelector("[data-home-now]")!.textContent).toBe("Open to the org");
    expect(charlie.querySelector("[data-home-tile] [data-icon]")!.getAttribute("data-icon")).toBe("spaces");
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
    await expectNoViolations(container);
  });

  it("is absent for a member", async () => {
    directory = [space()];
    myOrgs = [{ slug: "acme", role: "member" }, { slug: "other", role: "admin" }];
    show();
    await screen.findByText("Platform Team");
    await waitFor(() => expect(vi.mocked(api).mock.calls.map(([, p]) => p)).toContain("/api/orgs"));
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });
});
