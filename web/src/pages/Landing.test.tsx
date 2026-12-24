import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ToastProvider } from "../lib/ui";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { api, NetworkError, type Me } from "../lib/api";
import { Landing } from "./Landing";
import { createSpacePath } from "../lib/paths";
import { expectNoViolations } from "../test/axe";
import { guardUndefinedQueries } from "../test/queryDiagnostics";

guardUndefinedQueries();

const me: Me = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 };
// A link guest: GET /api/me succeeds for them too, but linkSessionId is what
// says "this is not a full account" — the space list and create must not
// treat this the way they treat `me` above.
const guestMe: Me = {
  id: "guest-1",
  name: "Guest",
  avatarHue: 10,
  linkSessionId: "room-session-1",
  linkExpiresAt: "2099-01-01T00:00:00.000Z",
};

const navigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual =
    await vi.importActual<typeof import("react-router-dom")>(
      "react-router-dom",
    );
  return { ...actual, useNavigate: () => navigate };
});

vi.mock("../lib/api", async () => {
  const actual =
    await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (method: string, path: string, body?: unknown, headers?: Record<string, string>, signal?: AbortSignal) => {
      if (path === "/api/me") {
        if (method === "POST") {
          signedIn = true;
          return me;
        }
        if (asGuest) return guestMe;
        return signedIn ? me : null;
      }
      if (path === "/api/auth") return { mode: authMode };
      if (path === "/api/orgs" && method === "POST") {
        const b = body as { name: string; slug: string };
        return { slug: b.slug, name: b.name, claimValue: "" };
      }
      if (path === "/api/orgs") return myOrgs;
      if (path === "/api/spaces" && method === "GET") {
        if (useRealList) return actual.api(method, path, body, headers, signal);
        if (holdList) await holdList;
        if (listFails) throw new Error("Could not list your spaces.");
        return mySpaces;
      }
      if (path === "/api/spaces") {
        if (holdCreate) await holdCreate;
        if (createFails) throw new Error("Could not create the space.");
        if (createReply) return actual.api(method, path, body, headers, signal);
        return createResult;
      }
      if (path.includes("/plugins/panels")) return [];
      if (path === "/api/join-codes/lookup") return lookup();
      if (/^\/api\/orgs\/[^/]+\/spaces\/[^/]+$/.test(path) && method === "GET") {
        if (detailFails) throw new Error("Space not found.");
        return spaceDetail;
      }
      throw new Error(`unexpected api call: ${path}`);
    }),
  };
});

let signedIn = true;
let lookup: () => unknown = () => ({ org: "acme", space: "platform-team", path: "/elsewhere", handle: "h-123" });
let asGuest = false;
let authMode: "open" | "oidc" = "oidc";
let createFails = false;
let listFails = false;
// Makes the return table's read of its room fail.
let detailFails = false;
// Set to a promise a test resolves by hand, to hold the create in flight long
// enough to look at the button while it waits.
let holdCreate: Promise<void> | null = null;
// Holds GET /api/spaces open, to look at the page before the list answers.
let holdList: Promise<void> | null = null;
// What GET /api/orgs/{org}/spaces/{slug} answers: the room the return table
// reads its open rounds and roster from.
let spaceDetail: unknown = { slug: "platform-team", name: "Platform Team", protected: true, members: [], sessions: [] };
let mySpaces: { slug: string; name: string; orgSlug: string; protected: boolean; open?: number; here?: number; kudoWaiting?: boolean }[] = [];
// The orgs the caller belongs to. One by default, which is what a single-tenant
// instance looks like: the switcher stays out of the way and the list is flat.
let myOrgs: { slug: string; name: string; role: "admin" | "member" }[] = [
  { slug: "acme", name: "Acme", role: "member" },
];
const createdSpace = {
  slug: "platform-team",
  name: "Platform Team",
  orgSlug: "acme",
  protected: false,
};
// What the mock POST /api/spaces resolves with, including missing fields.
let createResult: unknown = createdSpace;
let createReply = false;
let useRealList = false;

function hideAbortSignalHelpers() {
  vi.stubGlobal("AbortSignal", new Proxy(AbortSignal, {
    get(target, property, receiver) {
      if (property === "any" || property === "timeout") return undefined;
      return Reflect.get(target, property, receiver);
    },
  }));
}

const pendingKey = "parley:pending-space";
const stash = (name: string, at = Date.now()) =>
  sessionStorage.setItem(pendingKey, JSON.stringify({ name, at }));
const spaceCalls = () =>
  vi.mocked(api).mock.calls.filter(
    (c) => c[1] === "/api/spaces" && c[0] === "POST",
  );
const listCalls = () =>
  vi.mocked(api).mock.calls.filter(
    (c) => c[1] === "/api/spaces" && c[0] === "GET",
  );

/** The create field, once the page has settled. */
async function openCreate() {
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Start a space" }) ?? screen.queryByPlaceholderText(/Platform Team/)).not.toBeNull(),
  );
  const start = screen.queryByRole("button", { name: "Start a space" });
  if (start) await userEvent.click(start);
}
const createField = async () => {
  await openCreate();
  return screen.getByPlaceholderText(/Platform Team/);
};
const createButton = async () => {
  await openCreate();
  return screen.getByRole("button", { name: "Create a space" });
};

beforeEach(() => {
  signedIn = true;
  asGuest = false;
  authMode = "oidc";
  createFails = false;
  listFails = false;
  detailFails = false;
  holdCreate = null;
  holdList = null;
  spaceDetail = { slug: "platform-team", name: "Platform Team", protected: true, members: [], sessions: [] };
  createResult = createdSpace;
  createReply = false;
  useRealList = false;
  myOrgs = [{ slug: "acme", name: "Acme", role: "member" }];
  mySpaces = [];
  sessionStorage.clear();
  localStorage.clear();
  navigate.mockClear();
  vi.mocked(api).mockClear();
});

describe("Landing, signed in with spaces", () => {
  beforeEach(() => {
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: true },
      { slug: "design-guild", name: "Design Guild", orgSlug: "acme", protected: false },
    ];
  });

  it("lists every space I am a member of, most recently active first", async () => {
    renderApp(<Landing />);

    const list = await screen.findByRole("list", { name: /your spaces/i });
    const links = within(list).getAllByRole("link");
    expect(within(links[0]).getByText("Platform Team")).toBeTruthy();
    expect(within(links[1]).getByText("Design Guild")).toBeTruthy();
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/o/acme/s/platform-team",
      "/o/acme/s/design-guild",
    ]);
  });

  // Whether a space wants a code is the difference between pasting the link and
  // having to go and ask for six characters, so the row says which it is.
  it("creates in the org the page is filtered to", async () => {
    myOrgs = [
      { slug: "acme", name: "Acme", role: "member" },
      { slug: "harbour-labs", name: "Harbour Labs", role: "member" },
    ];
    renderApp(<Landing />);

    await userEvent.click(await screen.findByRole("button", { name: "Harbour Labs" }));
    await userEvent.type(screen.getByPlaceholderText(/Platform Team/), "New Crew");
    await userEvent.click(screen.getByRole("button", { name: /create a space/i }));

    await waitFor(() =>
      expect(spaceCalls()).toContainEqual([
        "POST",
        "/api/spaces",
        { name: "New Crew", org: "harbour-labs" },
      ]),
    );
  });

  // Unfiltered, the form asks; left alone it names the first org rather than
  // leaving the server to guess, so the space lands where the picker says.
  it("names the org the form shows while several are shown unfiltered", async () => {
    myOrgs = [
      { slug: "acme", name: "Acme", role: "member" },
      { slug: "harbour-labs", name: "Harbour Labs", role: "member" },
    ];
    renderApp(<Landing />);

    await screen.findByRole("button", { name: "Harbour Labs" });
    await userEvent.type(screen.getByPlaceholderText(/Platform Team/), "New Crew");
    await userEvent.click(screen.getByRole("button", { name: /create a space/i }));

    await waitFor(() =>
      expect(spaceCalls()).toContainEqual(["POST", "/api/spaces", { name: "New Crew", org: "acme" }]),
    );
  });

  it("opens the create form focused on the org Start a space came from", async () => {
    myOrgs = [
      { slug: "acme", name: "Acme", role: "member" },
      { slug: "harbour-labs", name: "Harbour Labs", role: "member" },
    ];
    renderApp(<Landing />, { route: createSpacePath("harbour-labs") });

    const field = await screen.findByPlaceholderText(/Platform Team/);
    expect(document.activeElement).toBe(field);
    expect((screen.getByRole("combobox", { name: "Org" }) as HTMLSelectElement).value).toBe("harbour-labs");
    expect(screen.getByRole("heading", { name: "Start a space in Harbour Labs" })).toBeTruthy();
    expect(screen.queryByText(/Joining a teammate/)).toBeNull();
    expect(screen.getByRole("link", { name: "Back to Harbour Labs spaces" }).getAttribute("href")).toBe("/o/harbour-labs");

    await userEvent.type(field, "New Crew");
    await userEvent.click(screen.getByRole("button", { name: /create a space/i }));
    await waitFor(() =>
      expect(spaceCalls()).toContainEqual(["POST", "/api/spaces", { name: "New Crew", org: "harbour-labs" }]),
    );
  });

  it.each(["", "?create=", "?create=elsewhere"])("ignores an unusable create intent %j", async (q) => {
    myOrgs = [
      { slug: "acme", name: "Acme", role: "member" },
      { slug: "harbour-labs", name: "Harbour Labs", role: "member" },
    ];
    renderApp(<Landing />, { route: "/" + q });

    await screen.findByRole("button", { name: "Harbour Labs" });
    expect(screen.queryByRole("link", { name: /^Back to/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: /Start a space in/ })).toBeNull();
    await userEvent.type(screen.getByPlaceholderText(/Platform Team/), "New Crew");
    await userEvent.click(screen.getByRole("button", { name: /create a space/i }));
    await waitFor(() =>
      expect(spaceCalls()).toContainEqual(["POST", "/api/spaces", { name: "New Crew", org: "acme" }]),
    );
  });

  // A yes/no in the note's own words, never a count: two waiting in one space
  // read exactly like one.
  it("says a thank-you is waiting, without a number", async () => {
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: false, kudoWaiting: true },
      { slug: "design-guild", name: "Design Guild", orgSlug: "acme", protected: false },
    ];
    const { container } = renderApp(<Landing />);

    const list = await screen.findByRole("list", { name: /your spaces/i });
    const links = within(list).getAllByRole("link");
    const cue = within(links[0]).getByText("A thank-you is waiting");
    expect(cue.textContent).not.toMatch(/\d/);
    expect(links[0].textContent).not.toMatch(/\d/);
    expect(within(links[1]).queryByText(/thank-you/i)).toBeNull();
    // Read as one sentence: the name, a comma, the cue — never "you. ,".
    expect(links[0].textContent).toBe("Platform Team, A thank-you is waiting");
    await expectNoViolations(container);
  });

  // spaces[0] is the hero and the likeliest to hold the letter, so the table
  // you sat at last says it too, in the same words and still without a number.
  it("says a thank-you is waiting on the space you were in last, only when one is", async () => {
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: false, kudoWaiting: true },
    ];
    const { container, unmount } = renderApp(<Landing />);
    const hero = (await screen.findByRole("heading", { level: 1 })).closest("section")!;
    const cue = within(hero).getByText("A thank-you is waiting");
    expect(cue.textContent).not.toMatch(/\d/);
    // The hero has no preceding name for the list's comma to join, so a
    // screen reader must not hear a stray leading "comma" before the cue.
    expect(cue.parentElement!.textContent).toBe("A thank-you is waiting");
    await expectNoViolations(container);
    unmount();

    mySpaces = [{ slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: false }];
    renderApp(<Landing />);
    const quiet = (await screen.findByRole("heading", { level: 1 })).closest("section")!;
    expect(within(quiet).queryByText(/thank-you/i)).toBeNull();
  });

  it("marks the spaces that will ask for a passcode", async () => {
    renderApp(<Landing />);

    const list = await screen.findByRole("list", { name: /your spaces/i });
    const links = within(list).getAllByRole("link");
    expect(within(links[0]).queryByText(/join code/i)).not.toBeNull();
    expect(within(links[1]).queryByText(/join code/i)).toBeNull();
  });

  it("opts the space-name field out of payment autofill", async () => {
    renderApp(<Landing />);

    const field = await createField();
    expect(field.getAttribute("name")).toBe("space-name");
    expect(field.getAttribute("autocomplete")).toBe("off");
  });

  it("keeps creating a space available alongside the list", async () => {
    renderApp(<Landing />);

    await screen.findByRole("list", { name: /your spaces/i });
    await userEvent.type(
      screen.getByPlaceholderText(/Platform Team/),
      "New Crew",
    );
    await userEvent.click(screen.getByRole("button", { name: /create a space/i }));

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
    expect(spaceCalls()).toContainEqual(["POST", "/api/spaces", { name: "New Crew", org: "acme" }]);
  });

  it("still finishes a create left pending by a sign-in round trip", async () => {
    stash("Platform Team");

    renderApp(<Landing />);

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
    expect(spaceCalls()).toContainEqual([
      "POST",
      "/api/spaces",
      { name: "Platform Team", org: "acme" },
    ]);
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
  });
});

describe("Landing", () => {
  it("shows no space list, and asks the server for none, while signed out", async () => {
    signedIn = false;
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: true },
    ];

    renderApp(<Landing />);

    await createButton();
    await waitFor(() =>
      expect(vi.mocked(api).mock.calls.some((c) => c[1] === "/api/me")).toBe(true),
    );
    expect(listCalls()).toHaveLength(0);
    expect(screen.queryByRole("list", { name: /your spaces/i })).toBeNull();
  });

  it("draws the demo cast with Avataaars faces, not voxel portraits", async () => {
    const { container } = renderApp(<Landing />);

    await createButton();
    const avataaars = (el: Element | null | undefined) => el?.querySelector("[data-avatar-disc] img")?.getAttribute("src") ?? "";
    const seats = [...container.querySelectorAll("[data-dseat]")];
    for (const name of ["Kyle", "Yolanda", "Derek", "Meghan", "Carrie"]) {
      const seat = seats.find((s) => s.querySelector("[data-dname]")?.textContent === name);
      expect(avataaars(seat), name).toMatch(/^data:image\/svg\+xml/);
    }
    const strip = [...container.querySelectorAll("[data-steps-card] [data-avatar-disc]")];
    expect(strip).toHaveLength(4);
    for (const disc of strip) expect(disc.querySelector("img")?.getAttribute("src") ?? "").toMatch(/^data:image\/svg\+xml/);
  });

  it("falls back to the create-first view when I am in no spaces", async () => {
    renderApp(<Landing />);

    await createButton();
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(0));
    expect(screen.queryByRole("list", { name: /your spaces/i })).toBeNull();
  });

  it("finishes the create left pending by a sign-in round trip", async () => {
    stash("Platform Team");

    renderApp(<Landing />);

    const input = await screen.findByPlaceholderText<HTMLInputElement>(
      /Platform Team/,
    );
    expect(input.value).toBe("Platform Team");
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
    expect(vi.mocked(api).mock.calls).toContainEqual([
      "POST",
      "/api/spaces",
      { name: "Platform Team", org: "acme" },
    ]);
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
  });

  it("does not create anything on its own while signed out", async () => {
    signedIn = false;
    stash("Platform Team");

    renderApp(<Landing />);

    await createButton();
    await waitFor(() =>
      expect(vi.mocked(api).mock.calls.some((c) => c[1] === "/api/me")).toBe(
        true,
      ),
    );
    expect(spaceCalls()).toHaveLength(0);
    // The list route is 401 for a signed-out visitor, so it must not be asked
    // at all — and asserting it here keeps this test independent of the
    // dedicated listing tests.
    expect(listCalls()).toHaveLength(0);
    expect(navigate).not.toHaveBeenCalled();
  });

  // Escape is the reflex on any modal, and this one offered no other way out.
  // Closing the dialog without telling Landing left needName true: the button
  // that raised the gate became inert, and only a reload got the page back.
  it("lets Escape dismiss the name gate and raises it again on the next press", async () => {
    signedIn = false;

    renderApp(<Landing />);

    const field = await createField();
    await userEvent.type(field, "Platform Team");
    const open = screen.getByRole("button", { name: "Create a space" });
    await userEvent.click(open);
    const dialog = await screen.findByRole("dialog");

    // Escape on a native <dialog> reaches the page as a cancel event; jsdom
    // does not raise one from the keypress, so it is dispatched directly here.
    // The point under test is what Landing does with it, not who sends it.
    await act(async () => {
      dialog.dispatchEvent(new Event("cancel", { bubbles: false, cancelable: true }));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Backing out of the gate abandons the create; nothing may be left behind
    // to fire it later from the resume path.
    expect(sessionStorage.getItem("parley:pending-space")).toBeNull();
    expect(spaceCalls()).toHaveLength(0);

    await userEvent.click(open);
    await screen.findByRole("dialog");
  });

  it("creates on submit for someone already signed in", async () => {
    renderApp(<Landing />);

    await userEvent.type(
      await createField(),
      "Platform Team",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create a space" }));

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
  });

  it("creates nothing on a plain signed-in visit with nothing pending", async () => {
    renderApp(<Landing />);

    await createButton();
    await waitFor(() =>
      expect(vi.mocked(api).mock.calls.some((c) => c[1] === "/api/me")).toBe(
        true,
      ),
    );
    expect(spaceCalls()).toHaveLength(0);
    await waitFor(() => expect(listCalls()).toHaveLength(1));
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    ["a stale", JSON.stringify({ name: "Platform Team", at: Date.now() - 16 * 60 * 1000 })],
    ["an unparseable", "Platform Team"],
  ])("discards %s pending value instead of replaying it", async (_label, raw) => {
    sessionStorage.setItem(pendingKey, raw);

    renderApp(<Landing />);

    await createButton();
    await waitFor(() =>
      expect(vi.mocked(api).mock.calls.some((c) => c[1] === "/api/me")).toBe(
        true,
      ),
    );
    expect(spaceCalls()).toHaveLength(0);
    await waitFor(() => expect(listCalls()).toHaveLength(1));
    expect(navigate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
  });

  it("leaves nothing pending when the resumed create fails", async () => {
    createFails = true;
    stash("Platform Team");

    const view = renderApp(<Landing />);

    await screen.findByText("Could not create the space.");
    expect(sessionStorage.getItem(pendingKey)).toBeNull();

    view.unmount();
    vi.mocked(api).mockClear();
    renderApp(<Landing />);

    await createButton();
    await waitFor(() =>
      expect(vi.mocked(api).mock.calls.some((c) => c[1] === "/api/me")).toBe(
        true,
      ),
    );
    expect(spaceCalls()).toHaveLength(0);
    await waitFor(() => expect(listCalls()).toHaveLength(1));
  });

  // Try again is the visible half of a failed create. It may only be offered
  // while there is something to retry: once the POST has landed the space
  // exists, and the button would be an inert control sitting next to an error.
  it("offers Try again after a failed create, and withdraws it once the space exists", async () => {
    createFails = true;

    renderApp(<Landing />);

    await userEvent.type(
      await createField(),
      "Platform Team",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create a space" }));
    await screen.findByText("Could not create the space.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

    // The retry lands the POST, then stumbles on a body with no slug. The space
    // is real from here on, so the retry must go away with it.
    createFails = false;
    createResult = undefined;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    await screen.findByText(/may have been created/i);
    expect(spaceCalls()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says it is working, and refuses a second press, while the create is in flight", async () => {
    let release!: () => void;
    holdCreate = new Promise<void>((res) => {
      release = res;
    });

    renderApp(<Landing />);

    await userEvent.type(
      await createField(),
      "Platform Team",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create a space" }));

    const waiting = await screen.findByRole("button", { name: "Creating…" });
    expect((waiting as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      release();
    });
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
    expect(spaceCalls()).toHaveLength(1);
  });

  // A list that could not be read is not a list with nothing in it. Rendering
  // the failure as an empty roster tells someone with six spaces they have none.
  it("says so when the space list cannot be read, and reads it again on request", async () => {
    listFails = true;

    renderApp(<Landing />);

    await screen.findByText(/couldn't load your spaces/i);
    expect(screen.queryByRole("list", { name: /your spaces/i })).toBeNull();

    listFails = false;
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: false },
    ];
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    const list = await screen.findByRole("list", { name: /your spaces/i });
    expect(within(list).getByText("Platform Team")).toBeTruthy();
  });

  it("lets a failed create be retried by hand", async () => {
    createFails = true;

    renderApp(<Landing />);

    await userEvent.type(
      await createField(),
      "Platform Team",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create a space" }));
    await screen.findByText("Could not create the space.");
    expect(spaceCalls()).toHaveLength(1);

    createFails = false;
    await userEvent.click(screen.getByRole("button", { name: "Create a space" }));

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
    expect(spaceCalls()).toHaveLength(2);
  });

  // Production mounts the app inside StrictMode, which runs every effect twice
  // on mount. Two things are needed for that to reach the resume path at all,
  // and the shared harness supplies neither: StrictMode has to be the root
  // element handed to render (nested under a testing-library wrapper it does
  // not re-invoke), and me has to be answered before the first render, or
  // me.data only lands a tick later — long after the double mount is over.
  // So this one test builds its own tree.
  it("finishes a pending create exactly once under StrictMode", async () => {
    stash("Platform Team");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["me"], me);

    render(
      <StrictMode>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ToastProvider>
              <Landing />
            </ToastProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </StrictMode>,
    );

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
    await act(async () => {});
    expect(spaceCalls()).toEqual([
      ["POST", "/api/spaces", { name: "Platform Team", org: "acme" }],
    ]);
  });

  // The POST landing is the point of no return. Everything after it — reading
  // the body, changing route — is about showing the space, and a stumble there
  // must not offer a button press that buys a second one. The latch stays shut
  // for that case alone: the space already exists on the server.
  it("does not re-run a create whose POST already succeeded", async () => {
    createResult = undefined;

    renderApp(<Landing />);

    await userEvent.type(
      await createField(),
      "Platform Team",
    );
    const open = screen.getByRole("button", { name: "Create a space" });
    await userEvent.click(open);

    // A response missing the address leaves the result uncertain.
    await screen.findByText(/may have been created/i);
    expect(screen.queryByText(/slug/)).toBeNull();
    expect(spaceCalls()).toHaveLength(1);
    expect(navigate).not.toHaveBeenCalled();

    await userEvent.click(open);
    await act(async () => {});
    expect(spaceCalls()).toHaveLength(1);

    // The space is real, so it must not be stranded: the list refreshes and
    // offers it as a link rather than leaving an error and an inert button.
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(1));
  });

  it("refreshes spaces after a committed create with an unreadable HTTP response", async () => {
    createReply = true;
    const post = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      mySpaces = [createdSpace];
      return new Response("<html>private upstream page</html>", { status: 201, headers: { "Content-Type": "text/html" } });
    });
    try {
      renderApp(<Landing />);
      await userEvent.type(await createField(), "Platform Team");
      await userEvent.click(screen.getByRole("button", { name: "Create a space" }));
      await screen.findByText(/may have been created/i);
      expect(screen.queryByText(/private upstream page/i)).toBeNull();
      await within(await screen.findByRole("list", { name: /your spaces/i })).findByText("Platform Team");
      await userEvent.click(screen.getByRole("button", { name: "Refresh your spaces" }));
      expect(post).toHaveBeenCalledTimes(1);
      expect(spaceCalls()).toHaveLength(1);
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      post.mockRestore();
    }
  });

  it.each([
    ["object envelope", () => new Response("{}")],
    ["invalid row", () => new Response('[{"name":11}]')],
    ["HTML", () => new Response("<html>private upstream page</html>")],
    ["empty 200", () => new Response(null)],
    ["204", () => new Response(null, { status: 204 })],
  ] as const)("retains the prior list when the reconciliation read receives %s", async (_, reply) => {
    mySpaces = [{ ...createdSpace, name: "Existing space" }];
    createReply = true;
    let goodList = false;
    const wire = vi.spyOn(globalThis, "fetch").mockImplementation(async (_path, init) => {
      if (init?.method === "POST") {
        useRealList = true;
        return new Response("broken response", { status: 201 });
      }
      return goodList ? new Response(JSON.stringify(mySpaces)) : reply();
    });
    try {
      renderApp(<Landing />);
      await userEvent.type(await createField(), "Attempted space");
      await userEvent.click(screen.getByRole("button", { name: "Create a space" }));
      await screen.findByText(/couldn't load your spaces/i);
      expect(within(screen.getByRole("list", { name: /your spaces/i })).getByText("Existing space")).toBeTruthy();
      expect(screen.queryByText(/private upstream page/i)).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry the same create" })).toBeNull();
      expect(spaceCalls()).toHaveLength(1);

      goodList = true;
      await userEvent.click(screen.getByRole("button", { name: "Refresh your spaces" }));
      await userEvent.click(await screen.findByRole("button", { name: "Done checking" }));
      expect(screen.queryByText(/may have been created/i)).toBeNull();
      expect((await createField() as HTMLInputElement).value).toBe("");
      expect(spaceCalls()).toHaveLength(1);
    } finally {
      wire.mockRestore();
    }
  });

  it("forwards a query cancellation that predates the membership read", async () => {
    hideAbortSignalHelpers();
    mySpaces = [createdSpace];
    const { queryClient } = renderApp(<Landing />);
    await within(await screen.findByRole("list", { name: /your spaces/i })).findByText("Platform Team");
    const queryKey = ["my-spaces"];
    const read = queryClient.getQueryCache().find({ queryKey, exact: true })?.options.queryFn;
    if (typeof read !== "function") throw new Error("missing membership query");

    useRealList = true;
    const query = new AbortController();
    const reason = new Error("query canceled");
    query.abort(reason);
    const wire = vi.spyOn(globalThis, "fetch").mockImplementation(async (_path, init) => {
      if (init?.signal?.aborted) throw init.signal.reason;
      return new Response("[]");
    });
    try {
      await expect(read({ client: queryClient, queryKey, signal: query.signal, meta: undefined })).rejects.toBeInstanceOf(NetworkError);
      expect(wire.mock.calls[0][1]?.signal).toMatchObject({ aborted: true, reason });
    } finally {
      wire.mockRestore();
    }
  });

  it("times out a stalled recovery read and lets the reader refresh again without signal helpers", async () => {
    createReply = true;
    hideAbortSignalHelpers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let pendingSignal: AbortSignal | null | undefined;
    let refreshedSignal: AbortSignal | null | undefined;
    const wire = vi.spyOn(globalThis, "fetch").mockImplementation((_path, init) => {
      if (init?.method === "POST") {
        useRealList = true;
        return Promise.resolve(new Response("broken response", { status: 201 }));
      }
      if (pendingSignal) {
        refreshedSignal = init?.signal;
        return Promise.resolve(new Response(JSON.stringify([createdSpace])));
      }
      pendingSignal = init?.signal;
      return new Promise((_resolve, reject) => {
        pendingSignal?.addEventListener("abort", () => reject(pendingSignal?.reason), { once: true });
      });
    });
    try {
      renderApp(<Landing />);
      await user.type(await createField(), "Attempted space");
      await user.click(screen.getByRole("button", { name: "Create a space" }));
      const refresh = await screen.findByRole("button", { name: "Refresh your spaces" }) as HTMLButtonElement;
      await waitFor(() => expect(refresh.disabled).toBe(true));
      expect(pendingSignal?.aborted).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await waitFor(() => expect(refresh.disabled).toBe(false));
      expect(pendingSignal?.aborted).toBe(true);

      await user.click(refresh);
      await within(await screen.findByRole("list", { name: /your spaces/i })).findByText("Platform Team");
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(refreshedSignal?.aborted).toBe(false);
      expect(spaceCalls()).toHaveLength(1);
    } finally {
      wire.mockRestore();
      vi.useRealTimers();
    }
  });

  it("replaces a stale list read after a resumed create without signal helpers", async () => {
    hideAbortSignalHelpers();
    stash("Platform Team");
    useRealList = true;
    createReply = true;
    let firstSignal: AbortSignal | null | undefined;
    let reads = 0;
    const wire = vi.spyOn(globalThis, "fetch").mockImplementation((_path, init) => {
      if (init?.method === "POST") return Promise.resolve(new Response("broken response", { status: 201 }));
      if (++reads > 1) return Promise.resolve(new Response(JSON.stringify([createdSpace])));
      firstSignal = init?.signal;
      return new Promise((_resolve, reject) => {
        firstSignal?.addEventListener("abort", () => reject(firstSignal?.reason), { once: true });
      });
    });
    try {
      renderApp(<Landing />);
      await screen.findByRole("button", { name: "Done checking" });
      expect(firstSignal?.aborted).toBe(true);
      expect(reads).toBe(2);
      expect(spaceCalls()).toHaveLength(1);
    } finally {
      wire.mockRestore();
    }
  });

  it("retries only the original name and org by hand and reconciles a slug conflict", async () => {
    createReply = true;
    const posts: unknown[] = [];
    const wire = vi.spyOn(globalThis, "fetch").mockImplementation(async (_path, init) => {
      if (init?.method === "POST") {
        useRealList = true;
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) throw new TypeError("connection ended after sending");
        return new Response('{"error":"that space name is taken — pick another"}', { status: 409 });
      }
      return new Response(JSON.stringify(posts.length === 1 ? [] : [createdSpace]));
    });
    try {
      renderApp(<Landing />);
      const field = await createField();
      await userEvent.type(field, "Platform Team");
      await userEvent.click(screen.getByRole("button", { name: "Create a space" }));
      await screen.findByText(/may have been created/i);
      const retry = await screen.findByRole("button", { name: "Retry the same create" });
      expect(posts).toEqual([{ name: "Platform Team", org: "acme" }]);

      await userEvent.clear(field);
      await userEvent.type(field, "Changed input");
      await userEvent.click(retry);
      await screen.findByText(/name is already in use in the same org/i);
      await within(await screen.findByRole("list", { name: /your spaces/i })).findByText("Platform Team");
      expect(posts).toEqual([{ name: "Platform Team", org: "acme" }, { name: "Platform Team", org: "acme" }]);
      expect(screen.queryByRole("button", { name: "Retry the same create" })).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      wire.mockRestore();
    }
  });

  // The latch is an in-flight guard, not a permanent seal: after a successful
  // create it releases. In the app the navigate unmounts this screen; the test
  // holds it mounted to pin that a later press is allowed to create again.
  it("releases the create latch after a successful create", async () => {
    renderApp(<Landing />);

    await userEvent.type(
      await createField(),
      "Platform Team",
    );
    const open = screen.getByRole("button", { name: "Create a space" });
    await userEvent.click(open);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
    expect(spaceCalls()).toEqual([
      ["POST", "/api/spaces", { name: "Platform Team", org: "acme" }],
    ]);

    await userEvent.click(open);
    await waitFor(() =>
      expect(spaceCalls()).toEqual([
        ["POST", "/api/spaces", { name: "Platform Team", org: "acme" }],
        ["POST", "/api/spaces", { name: "Platform Team", org: "acme" }],
      ]),
    );
  });
});

// The sign-in round trip and the name gate can each finish a pending create.
// Only the resume-first ordering is a genuine race: the gate hands over the
// name synchronously, so when it goes first the effect finds nothing left to
// do. When the resume effect wins, the gate is still on screen and about to
// call through — onDone must create only from a pending value it consumed, not
// from the typed name still sitting in React state, or a second POST leaves a
// stray space with its own membership row.
describe("Landing, a pending create raced by both paths", () => {
  beforeEach(() => {
    signedIn = false;
    authMode = "open";
  });

  async function stashViaTheForm() {
    const view = renderApp(<Landing />);
    await userEvent.type(
      await createField(),
      "Platform Team",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create a space" }));
    await screen.findByRole("heading", { name: /what should we call you/i });
    expect(JSON.parse(sessionStorage.getItem(pendingKey) ?? "{}").name).toBe(
      "Platform Team",
    );
    return view;
  }

  async function finishTheGate() {
    await userEvent.type(screen.getByPlaceholderText("Your name"), "Marcus");
    await userEvent.click(screen.getByRole("button", { name: /take a seat/i }));
  }

  // The gate's own create path. It is the only path on an open-mode server
  // where nothing has resolved me yet, so if it stops creating, or stops
  // taking the name from the pending slot, nobody notices until a stray space
  // appears on the next mount.
  it("creates the space itself when the gate finishes first", async () => {
    await stashViaTheForm();

    await finishTheGate();

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
    expect(spaceCalls()).toEqual([
      ["POST", "/api/spaces", { name: "Platform Team" }],
    ]);
  });

  it("creates from the pending name, and consumes it, when the gate finishes first", async () => {
    await stashViaTheForm();
    // The name that survived the round trip is the one that counts, not
    // whatever the box happens to hold now.
    stash("Pending Crew");

    await finishTheGate();

    await waitFor(() => expect(spaceCalls()).toHaveLength(1));
    expect(spaceCalls()).toEqual([
      ["POST", "/api/spaces", { name: "Pending Crew" }],
    ]);
    // Nothing left behind: a leftover key replays as a stray space on the
    // next mount within the window.
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
  });

  it("creates once when the sign-in resolves before the gate is finished", async () => {
    const { queryClient } = await stashViaTheForm();

    // The resume effect wakes as soon as me.data lands, which can happen while
    // the gate is still on screen.
    await act(async () => {
      queryClient.setQueryData(["me"], me);
    });
    await waitFor(() => expect(spaceCalls()).toHaveLength(1));

    await finishTheGate();

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"),
    );
    expect(spaceCalls()).toEqual([
      ["POST", "/api/spaces", { name: "Platform Team", org: "acme" }],
    ]);
  });
});

// GET /api/me now succeeds for a link guest as well as a full account, so
// Landing must tell them apart itself instead of reading "me.data is truthy"
// as "I have an account". Without that, a guest whose localStorage was
// cleared and who wanders here from the logo sees a space list request the
// server refuses ("Couldn't load your spaces") and a create button that
// would fail the same way.
describe("Landing, a link guest", () => {
  beforeEach(() => {
    asGuest = true;
  });

  it("does not ask for the space list as a link guest", async () => {
    renderApp(<Landing />);

    // Let the me query settle and, if the space list is (wrongly) enabled,
    // let its fetch actually fire — that happens a render cycle after
    // me.data lands, not in the same tick as the /api/me call itself.
    await waitFor(() => expect(screen.getByText("Parley")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));
    expect(listCalls()).toHaveLength(0);
    expect(screen.queryByText(/couldn't load your spaces/i)).toBeNull();
  });

  it("points a link guest back to their room instead of the space list", async () => {
    renderApp(<Landing />);

    const back = await screen.findByRole("link", { name: /back to your room/i });
    expect(back.getAttribute("href")).toBe("/session/room-session-1");
    expect(screen.queryByRole("list", { name: /your spaces/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /open a space|create a space/i })).toBeNull();
  });

  it("does not attempt to create a space as a link guest", async () => {
    renderApp(<Landing />);

    await waitFor(() => expect(screen.getByText("Parley")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));
    expect(spaceCalls()).toHaveLength(0);
  });
});

describe("Landing, signed out on an OIDC server", () => {
  beforeEach(() => {
    signedIn = false;
  });

  it("offers a way in without first making up a space name", async () => {
    renderApp(<Landing />);

    const signin = await screen.findByRole("link", { name: /sign in/i });
    expect(signin.getAttribute("href")).toBe("/auth/login?next=%2F");
  });

  it("does not offer it on a server with no identity provider", async () => {
    authMode = "open";
    renderApp(<Landing />);

    await createField();
    expect(screen.queryByRole("link", { name: /sign in/i })).toBeNull();
  });
});

describe("Landing, signed in on an OIDC server", () => {
  it("says who you are and offers the way out", async () => {
    renderApp(<Landing />);

    expect(await screen.findByText("Marcus Okonjo")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /sign out/i }));

    await waitFor(() =>
      expect(
        vi.mocked(api).mock.calls.some((c) => c[0] === "DELETE" && c[1] === "/api/me"),
      ).toBe(true),
    );
  });

  it("says nothing about accounts on a server with no identity provider", async () => {
    authMode = "open";
    renderApp(<Landing />);

    await createField();
    expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();
    expect(screen.queryByText(/signed in as/i)).toBeNull();
  });

  it("leaves a link guest alone", async () => {
    asGuest = true;
    renderApp(<Landing />);

    await screen.findByRole("link", { name: /back to your room/i });
    expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();
    expect(screen.queryByText(/seated as/i)).toBeNull();
  });
});

/**
 * Everything the org cutover added to this page: the switcher, the grouping a
 * slug's org-scoping makes necessary, and the dead end for an account the
 * identity provider put in no org at all.
 */
describe("Landing across orgs", () => {
  const twoOrgs = () => {
    myOrgs = [
      { slug: "acme", name: "Acme", role: "member" },
      { slug: "globex", name: "Globex", role: "admin" },
    ];
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: true },
      { slug: "platform-team", name: "Platform Team", orgSlug: "globex", protected: false },
      { slug: "design-guild", name: "Design Guild", orgSlug: "acme", protected: false },
    ];
  };

  // The plugin surface is only reachable at all if something links to it, and
  // it must not be advertised to somebody the API will refuse.
  it("offers the plugin surface for orgs the account administers, and no others", async () => {
    twoOrgs();
    renderApp(<Landing />);

    const globex = within(await screen.findByRole("region", { name: "Globex" }));
    expect(globex.getByRole("link", { name: /Plugins in Globex/ }).getAttribute("href")).toBe(
      "/o/globex/admin/plugins",
    );
    expect(screen.queryByRole("link", { name: /Plugins in Acme/ })).toBe(null);
  });

  it("offers it to nobody when the account administers no org", async () => {
    myOrgs = [{ slug: "acme", name: "Acme", role: "member" }];
    renderApp(<Landing />);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("link", { name: /Plugins in/ })).toBe(null);
  });

  // Two orgs can each hold a "platform-team", so the slug alone is ambiguous
  // and both links have to name their own org or one of them goes to the
  // wrong space.
  it("groups the list by org and links each space through its own", async () => {
    twoOrgs();
    renderApp(<Landing />);

    const acme = within(await screen.findByRole("list", { name: "Your spaces in Acme" }));
    expect(acme.getByRole("link", { name: /Platform Team/ }).getAttribute("href")).toBe(
      "/o/acme/s/platform-team",
    );
    const globex = within(screen.getByRole("list", { name: "Your spaces in Globex" }));
    expect(globex.getByRole("link", { name: /Platform Team/ }).getAttribute("href")).toBe(
      "/o/globex/s/platform-team",
    );
  });

  it("keeps the switcher out of the way on a single-org instance", async () => {
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: false },
    ];
    renderApp(<Landing />);

    await screen.findByRole("list", { name: /your spaces/i });
    expect(screen.queryByRole("group", { name: "Show spaces from" })).toBeNull();
  });

  it("narrows the list to the org the switcher names", async () => {
    twoOrgs();
    renderApp(<Landing />);

    await userEvent.click(await screen.findByRole("button", { name: "Globex" }));

    expect(screen.getByRole("list", { name: "Your spaces in Globex" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Your spaces in Acme" })).toBeNull();
  });

  // Every new control has to be reachable and operable without a pointer: a
  // switcher only a mouse can work is a switcher some of the team cannot use.
  it("is switched by keyboard alone", async () => {
    twoOrgs();
    renderApp(<Landing />);

    const all = await screen.findByRole("button", { name: "All orgs" });
    all.focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Acme" }));
    await userEvent.tab();
    const globex = screen.getByRole("button", { name: "Globex" });
    expect(document.activeElement).toBe(globex);

    await userEvent.keyboard("{Enter}");
    expect(globex.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("list", { name: "Your spaces in Acme" })).toBeNull();
  });

  // A signed-in account whose claims matched no org has nowhere to put a
  // space. Offering the create form would only produce a refusal, and an
  // empty page would read as a bug.
  it("tells an account in no org what to do about it, without crashing", async () => {
    myOrgs = [];
    mySpaces = [];
    renderApp(<Landing />);

    const dead = await screen.findByRole("region", { name: "No org yet" });
    expect(within(dead).getByText("Marcus Okonjo")).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Platform Team/)).toBeNull();
  });

  // Anyone signed in through OIDC may make their own org: no claim value (only
  // the operator may set one), and they land in it as its admin.
  it("offers an account in no org to create one, without a claim value", async () => {
    myOrgs = [];
    mySpaces = [];
    renderApp(<Landing />);

    const dead = await screen.findByRole("region", { name: "No org yet" });
    expect(within(dead).queryByText(/ask an administrator/i)).toBeNull();
    await userEvent.click(within(dead).getByRole("button", { name: "Create an org" }));
    expect(screen.queryByRole("textbox", { name: "Claim value" })).toBeNull();
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Night Shift");
    await userEvent.click(screen.getByRole("button", { name: "Create organization" }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/o/night-shift"));
    const posts = vi.mocked(api).mock.calls.filter((c) => c[0] === "POST" && c[1] === "/api/orgs");
    expect(posts.map((c) => c[2])).toEqual([{ name: "Night Shift", slug: "night-shift" }]);
  });

  it("offers no org create in open mode", async () => {
    authMode = "open";
    myOrgs = [];
    mySpaces = [];
    renderApp(<Landing />);

    const dead = await screen.findByRole("region", { name: "No org yet" });
    expect(within(dead).queryByRole("button", { name: "Create an org" })).toBeNull();
  });

  // The resume runs on its own, with no click behind it, so a caller in no org
  // would have a space created for them that every follow-up call then refuses.
  // The dead end is the answer for them, and the name stays theirs to retry.
  it("does not resume a pending create for an account in no org", async () => {
    myOrgs = [];
    mySpaces = [];
    stash("Platform Team");
    renderApp(<Landing />);

    await screen.findByRole("region", { name: "No org yet" });
    expect(spaceCalls()).toHaveLength(0);
    expect(navigate).not.toHaveBeenCalled();
  });

  // The whole point of the directory is finding a room nobody sent you a link
  // to — which is exactly the position of someone who has joined no space yet.
  // Hanging its only door off the space list put it out of reach of the one
  // person it was built for.
  it("offers the directory to an org member who has no spaces at all", async () => {
    mySpaces = [];
    renderApp(<Landing />);

    const browse = await screen.findByRole("link", { name: /browse acme/i });
    expect(browse.getAttribute("href")).toBe("/o/acme");
    // No header bar for an unnamed, empty panel: the door is in the copy.
    expect(browse.closest("p")?.textContent).toMatch(/^No spaces of yours here yet\. Browse to find/);
  });

  it("offers a directory door for every org, and narrows with the switcher", async () => {
    twoOrgs();
    renderApp(<Landing />);

    const browse = () =>
      screen.getAllByRole("link", { name: /^Browse / }).map((a) => a.getAttribute("href"));
    await screen.findByRole("link", { name: "Browse Acme" });
    expect(browse()).toEqual(["/o/acme", "/o/globex"]);

    await userEvent.click(screen.getByRole("button", { name: "Globex" }));
    await waitFor(() => expect(browse()).toEqual(["/o/globex"]));
  });

  it("puts the directory door in the tab order, no pointer needed", async () => {
    mySpaces = [];
    renderApp(<Landing />);
    const browse = await screen.findByRole("link", { name: /browse acme/i });

    browse.focus();
    expect(document.activeElement).toBe(browse);
  });

  // axe in both render passes. It deliberately skips color contrast — jsdom
  // has no layout — so contrast on these controls stays a review item.
  for (const theme of ["light", "dark"] as const) {
    it(`has no axe violations in the ${theme} pass, directory door with no spaces`, async () => {
      mySpaces = [];
      localStorage.setItem("parley:theme", theme);
      const { container } = renderApp(<Landing />);
      await screen.findByRole("link", { name: /browse acme/i });
      await expectNoViolations(container);
    });

    it(`has no axe violations in the ${theme} pass, switcher and grouping`, async () => {
      twoOrgs();
      localStorage.setItem("parley:theme", theme);
      const { container } = renderApp(<Landing />);
      await screen.findByRole("group", { name: "Show spaces from" });
      await expectNoViolations(container);
    });

    it(`has no axe violations in the ${theme} pass, no-org dead end`, async () => {
      myOrgs = [];
      mySpaces = [];
      localStorage.setItem("parley:theme", theme);
      const { container } = renderApp(<Landing />);
      await screen.findByRole("region", { name: "No org yet" });
      await expectNoViolations(container);
    });
  }
});

describe("Landing, coming back to the table", () => {
  const twoOrgs = () => {
    myOrgs = [
      { slug: "acme", name: "Acme", role: "member" },
      { slug: "globex", name: "Globex", role: "admin" },
    ];
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: true },
      { slug: "research", name: "Research", orgSlug: "globex", protected: false },
    ];
  };

  beforeEach(() => {
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: true },
      { slug: "design-guild", name: "Design Guild", orgSlug: "acme", protected: false },
    ];
  });

  // The list is most-recently-active first, so its head is the table this
  // person last sat at — and it is the page's heading, not a row among rows.
  it("leads with the space you were in last", async () => {
    renderApp(<Landing />);

    const h1 = await screen.findByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Platform Team");
    expect(
      screen.getByRole("link", { name: "Open Platform Team" }).getAttribute("href"),
    ).toBe("/o/acme/s/platform-team");
  });

  it("says who is at an open round, and seats you at it in one step", async () => {
    spaceDetail = {
      slug: "platform-team",
      name: "Platform Team",
      protected: true,
      members: [
        { userId: "b", name: "Ben Alvarez", avatarHue: 1, spectator: false, at: { sessionId: "s1", title: "Sprint 34" } },
        { userId: "n", name: "Nina Kowalski", avatarHue: 2, spectator: false, at: { sessionId: "s1", title: "Sprint 34" } },
        { userId: "t", name: "Tomas Herrera", avatarHue: 3, spectator: false },
      ],
      sessions: [
        { id: "s1", kind: "poker", title: "Sprint 34", createdAt: "", endedAt: null, here: 3 },
        { id: "s0", kind: "standup", title: "Monday", createdAt: "", endedAt: "2026-01-01T00:00:00Z", here: 0 },
      ],
    };
    renderApp(<Landing />);

    const open = within(await screen.findByRole("list", { name: "Rooms open now" }));
    const join = open.getByRole("link");
    expect(join.getAttribute("href")).toBe("/session/s1");
    // Two named from the roster; the third socket is a link guest the roster
    // does not carry, counted rather than dropped.
    expect(within(join).getByText("Ben Alvarez, Nina Kowalski, and 1 other at the table")).toBeTruthy();
    expect(open.queryByText("Monday")).toBeNull();
  });

  it("says the table is quiet when no round is open", async () => {
    renderApp(<Landing />);
    expect(await screen.findByText(/No room open/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Rooms open now" })).toBeNull();
  });

  // `data ?? []` read a list still in flight as "no spaces", so every signed-in
  // load dealt the stranger's hand and printed the pitch before tearing both
  // down. Nothing of the stranger's page may render while the answer is out.
  it("never shows a returning account the stranger's page while the list loads", async () => {
    let release!: () => void;
    holdList = new Promise((r) => (release = r));
    renderApp(<Landing />);

    await waitFor(() => expect(listCalls()).toHaveLength(1));
    expect(screen.queryByText(/Name a space\. Share/)).toBeNull();
    expect(screen.queryByText(/Self-hosted: one binary/)).toBeNull();

    release();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Platform Team");
    expect(screen.queryByText(/Name a space\. Share/)).toBeNull();
  });

  // The switcher is the page saying which org it is showing; a create sent to
  // the instance's default org from under another org's heading lands where
  // the person is not looking.
  it("creates in the org the switcher is showing", async () => {
    twoOrgs();
    renderApp(<Landing />);

    await userEvent.click(await screen.findByRole("button", { name: "Globex" }));
    expect((screen.getByLabelText("Org") as HTMLSelectElement).value).toBe("globex");
    await userEvent.type(screen.getByPlaceholderText(/Platform Team/), "Night Watch");
    await userEvent.click(screen.getByRole("button", { name: /create a space/i }));

    await waitFor(() =>
      expect(spaceCalls()).toContainEqual(["POST", "/api/spaces", { name: "Night Watch", org: "globex" }]),
    );
  });

  // The picker stays on screen under a filter, so the switcher is never a
  // silent second control over where a create lands — and a pick made in it
  // outranks whatever the switcher says afterwards.
  it("keeps the org picker in view under a filter, and lets an explicit pick win", async () => {
    twoOrgs();
    renderApp(<Landing />);

    const picker = (await screen.findByLabelText("Org")) as HTMLSelectElement;
    expect(picker.value).toBe("acme");
    await userEvent.click(screen.getByRole("button", { name: "Globex" }));
    expect((screen.getByLabelText("Org") as HTMLSelectElement).value).toBe("globex");
    await userEvent.selectOptions(screen.getByLabelText("Org"), "acme");
    await userEvent.click(screen.getByRole("button", { name: "Globex" }));
    expect((screen.getByLabelText("Org") as HTMLSelectElement).value).toBe("acme");
    await userEvent.type(screen.getByPlaceholderText(/Platform Team/), "Night Watch");
    await userEvent.click(screen.getByRole("button", { name: /create a space/i }));

    await waitFor(() =>
      expect(spaceCalls()).toContainEqual(["POST", "/api/spaces", { name: "Night Watch", org: "acme" }]),
    );
  });

  // Nobody at an empty round is waiting on you; "Join" with the accent's
  // weight promised company that is not there.
  it("offers to open an empty round and to join an occupied one", async () => {
    spaceDetail = {
      slug: "platform-team",
      name: "Platform Team",
      protected: true,
      members: [],
      sessions: [
        { id: "s1", kind: "poker", title: "Sprint 34", createdAt: "", endedAt: null, here: 2 },
        { id: "s2", kind: "standup", title: "Daily", createdAt: "", endedAt: null, here: 0 },
      ],
    };
    renderApp(<Landing />);

    const open = within(await screen.findByRole("list", { name: "Rooms open now" }));
    const [busy, empty] = open.getAllByRole("link");
    expect(within(busy).getByText("Join")).toBeTruthy();
    expect(within(empty).getByText("Join")).toBeTruthy();
    expect(within(empty).queryByText("Open")).toBeNull();
    expect(empty.getAttribute("href")).toBe("/session/s2");
  });

  it("asks which org when the page is showing all of them", async () => {
    twoOrgs();
    renderApp(<Landing />);

    await userEvent.selectOptions(await screen.findByLabelText("Org"), "globex");
    await userEvent.type(screen.getByPlaceholderText(/Platform Team/), "Night Watch");
    await userEvent.click(screen.getByRole("button", { name: /create a space/i }));

    await waitFor(() =>
      expect(spaceCalls()).toContainEqual(["POST", "/api/spaces", { name: "Night Watch", org: "globex" }]),
    );
  });

  it("finds a space by typing, and opens the only match on Enter", async () => {
    mySpaces = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"].map((n) => ({
      slug: n.toLowerCase(),
      name: n,
      orgSlug: "acme",
      protected: false,
    }));
    renderApp(<Landing />);

    const find = await screen.findByRole("searchbox", { name: "Find a space" });
    await userEvent.type(find, "trot");
    const list = within(screen.getByRole("list", { name: "Your spaces in Acme" }));
    expect(list.getAllByRole("link").map((a) => a.textContent)).toEqual(["Foxtrot"]);

    await userEvent.keyboard("{Enter}");
    expect(navigate).toHaveBeenCalledWith("/o/acme/s/foxtrot");
  });

  it("opens the first match on Enter when several match", async () => {
    mySpaces = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"].map((n) => ({
      slug: n.toLowerCase(),
      name: n,
      orgSlug: "acme",
      protected: false,
    }));
    renderApp(<Landing />);

    await userEvent.type(await screen.findByRole("searchbox", { name: "Find a space" }), "o{Enter}");
    expect(navigate).toHaveBeenCalledWith("/o/acme/s/bravo");
  });

  // A live region mounted already holding its text is often never announced.
  it("keeps the no-match announcement mounted before it has anything to say", async () => {
    mySpaces = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"].map((n) => ({
      slug: n.toLowerCase(),
      name: n,
      orgSlug: "acme",
      protected: false,
    }));
    const { container } = renderApp(<Landing />);

    const find = await screen.findByRole("searchbox", { name: "Find a space" });
    const main = within(container.querySelector("main")!);
    const status = main.getByRole("status");
    expect(status.textContent).toBe("");
    await userEvent.type(find, "zzz");
    expect(main.getByRole("status")).toBe(status);
    expect(status.textContent).toMatch(/No space of yours matches/);
  });

  it("names each org panel by its heading rather than a second copy of it", async () => {
    renderApp(<Landing />);
    const region = await screen.findByRole("region", { name: "Acme" });
    expect(region.getAttribute("aria-label")).toBeNull();
    expect(document.getElementById(region.getAttribute("aria-labelledby")!)!.tagName).toBe("H2");
  });

  it("never sets a form label below 11px", async () => {
    renderApp(<Landing />);
    await screen.findByRole("list", { name: /your spaces/i });
    const label = screen.getByText("New space");
    // Sentence case at 14px now; never the old 9-10px mono.
    expect(label.className).toContain("text-sm");
    expect(label.className).not.toMatch(/text-\[(9|10)px\]|uppercase/);
  });

  // Below sm the word is hidden; the kind's object has to say poker or
  // standup alone.
  it("marks a round's kind with its token where the word does not fit", async () => {
    spaceDetail = {
      slug: "platform-team",
      name: "Platform Team",
      protected: true,
      members: [],
      sessions: [{ id: "s1", kind: "standup", title: "Daily", createdAt: "", endedAt: null, here: 1 }],
    };
    renderApp(<Landing />);

    const row = within(await screen.findByRole("list", { name: "Rooms open now" })).getByRole("link");
    const small = row.querySelector<HTMLElement>(".sm\\:hidden")!;
    expect(within(small).getByRole("img", { name: "Standup" })).toBeTruthy();
  });

  // "Two at the table" is a claim about now, so the room is re-read — but a
  // read that failed is not retried every 15s for as long as the tab is open.
  it("stops re-reading the last table once its read fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      detailFails = true;
      renderApp(<Landing />);
      await screen.findByRole("heading", { level: 1 });
      const detailCalls = () =>
        vi.mocked(api).mock.calls.filter((c) => /^\/api\/orgs\/acme\/spaces\//.test(c[1])).length;
      await waitFor(() => expect(detailCalls()).toBe(1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(46_000);
      });
      expect(detailCalls()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the find box away from a list short enough to read at a glance", async () => {
    renderApp(<Landing />);
    await screen.findByRole("list", { name: /your spaces/i });
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  // A screen reader used to hear "Platform TeamPASSCODE" as one word.
  it("names a locked space and its passcode as two words", async () => {
    renderApp(<Landing />);
    const list = within(await screen.findByRole("list", { name: /your spaces/i }));
    expect(list.getByRole("link", { name: /^Platform Team\W+join code$/i })).toBeTruthy();
  });

  // The load used to lay out the stranger's narrow centered column and snap to
  // the wide top-aligned one when the list landed — the page's biggest layout
  // shift. A full account gets the signed-in shell, and a skeleton in the same
  // two columns, from the first paint.
  it("holds the signed-in shell, in two columns, while the list loads", async () => {
    let release!: () => void;
    holdList = new Promise((r) => (release = r));
    const { container } = renderApp(<Landing />);

    await waitFor(() => expect(listCalls()).toHaveLength(1));
    const main = container.querySelector("main")!;
    expect(main.className).toContain("max-w-6xl");
    expect(main.querySelector("[aria-hidden].lg\\:col-start-2")).not.toBeNull();

    release();
    await screen.findByRole("heading", { level: 1 });
    expect(main.className).toContain("max-w-6xl");
  });

  // A list that failed is not an empty one: no pitch to someone who already
  // has tables, and no panel claiming there are none.
  it("shows a signed-in account neither the pitch nor an empty list when the list fails", async () => {
    listFails = true;
    renderApp(<Landing />);

    await screen.findByText(/couldn't load your spaces/i);
    await screen.findByRole("region", { name: "Acme" });
    expect(screen.queryByText(/Name a space\. Share/)).toBeNull();
    expect(screen.queryByText(/Self-hosted: one binary/)).toBeNull();
    expect(screen.queryByText(/No spaces of yours/)).toBeNull();
  });

  // One unbroken name used to widen the grid past a 390px viewport.
  it("lets a long unbroken space name wrap rather than widen the page", async () => {
    const long = "x".repeat(80);
    mySpaces = [{ slug: "long", name: long, orgSlug: "acme", protected: false }];
    const { container } = renderApp(<Landing />);

    const h1 = await screen.findByRole("heading", { level: 1 });
    expect(h1.className).toContain("[overflow-wrap:anywhere]");
    const row = within(screen.getByRole("list", { name: /your spaces/i })).getByText(long);
    expect(row.className).toContain("[overflow-wrap:anywhere]");
    expect(screen.getByRole("link", { name: `Open ${long}` }).className).toContain("[overflow-wrap:anywhere]");
    expect(container.querySelector("main .grid")!.className).toContain("grid-cols-[minmax(0,1fr)]");
  });

  // At lg the form sits under the hero, on the left; it has to come before the
  // right-hand list in the tab order too, not after every space row.
  it("puts the create form before the list in the reading order", async () => {
    renderApp(<Landing />);

    const list = await screen.findByRole("list", { name: /your spaces/i });
    const field = screen.getByPlaceholderText(/Platform Team/);
    expect(field.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // Every row says whether its table is live, not only the one in the hero.
  it("marks a row whose round is open, and whether anyone is at it", async () => {
    mySpaces = [
      { slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: true, open: 1, here: 3 },
      { slug: "design-guild", name: "Design Guild", orgSlug: "acme", protected: false, open: 1, here: 0 },
      { slug: "research", name: "Research", orgSlug: "acme", protected: false, open: 0, here: 0 },
    ];
    renderApp(<Landing />);

    const list = within(await screen.findByRole("list", { name: /your spaces/i }));
    const busy = list.getByRole("link", { name: /^Platform Team, room open, 3 at the table\W+join code$/ });
    expect(busy.querySelector(".bg-\\(--tt-card-back\\)")).not.toBeNull();
    const empty = list.getByRole("link", { name: "Design Guild, room open" });
    expect(empty.querySelector(".border-dashed")).not.toBeNull();
    expect(empty.querySelector(".bg-\\(--tt-card-back\\)")).toBeNull();
    const quiet = list.getByRole("link", { name: "Research" });
    expect(quiet.querySelector("[aria-hidden]")).toBeNull();
  });

  it("stops explaining invites once there are a few tables", async () => {
    renderApp(<Landing />);
    await screen.findByRole("list", { name: /your spaces/i });
    expect(screen.queryByText(/That link is your invite/)).toBeNull();
  });

  for (const theme of ["light", "dark"] as const) {
    it(`has no axe violations in the ${theme} pass, with a round open`, async () => {
      twoOrgs();
      spaceDetail = {
        slug: "platform-team",
        name: "Platform Team",
        protected: true,
        members: [],
        sessions: [{ id: "s1", kind: "poker", title: "Sprint 34", createdAt: "", endedAt: null, here: 2 }],
      };
      localStorage.setItem("parley:theme", theme);
      const { container } = renderApp(<Landing />);
      await screen.findByRole("list", { name: "Rooms open now" });
      await expectNoViolations(container);
    });
  }

describe("Landing passcode tags", () => {
  it("omits the tag when every space in the list is locked", async () => {
    mySpaces = [
      { slug: "a", name: "Alpha", orgSlug: "acme", protected: true },
      { slug: "b", name: "Beta", orgSlug: "acme", protected: true },
    ];
    renderApp(<Landing />);
    const list = await screen.findByRole("list", { name: /your spaces/i });
    expect(within(list).queryByText(/join code/i)).toBeNull();
  });
});
});

describe("Landing, first-run and onboarding polish", () => {
  // Ending an open-mode seat cannot be undone and strands its spaces, so the
  // page names the seat and offers no way to end it.
  it("names the open-mode identity and offers no way to end it", async () => {
    authMode = "open";
    renderApp(<Landing />);

    await screen.findByText("Marcus Okonjo");
    expect(screen.getByText(/seated as/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /start fresh|sign out/i })).toBeNull();
  });

  it("previews the invite and keeps the self-hosting line in the footer", async () => {
    const { container } = renderApp(<Landing />);

    await createButton();
    expect(screen.getByText("You’ll get a link and a join code to share.")).toBeTruthy();
    expect(screen.queryByText(/no seat counts/)).toBeNull();
    expect(within(container.querySelector("footer")!).getByText(/Self-hosted/)).toBeTruthy();
  });

  it("puts the joiner hint above the form", async () => {
    const { container } = renderApp(<Landing />);

    const hint = await screen.findByText(/Joining a teammate\?/);
    await openCreate();
    const form = container.querySelector("form[data-create]")!;
    expect(hint.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens a pasted invite from this instance instead of creating a space named for it", async () => {
    renderApp(<Landing />);

    const invite = `${window.location.origin}/o/acme/s/platform-team#ABC123`;
    await userEvent.type(await createField(), invite);
    await userEvent.click(screen.getByRole("button", { name: "Open that space" }));

    expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team#ABC123");
    expect(spaceCalls()).toHaveLength(0);
  });

  for (const [label, link] of [
    ["another site", "https://example.com/x"],
    ["an API path", `${window.location.origin}/api/spaces`],
    ["the bare origin", window.location.origin],
  ] as const) {
    it(`refuses ${label} rather than naming a space after it`, async () => {
      renderApp(<Landing />);

      await userEvent.type(await createField(), link);
      await userEvent.click(screen.getByRole("button", { name: /create a space|open that space/i }));

      // The join-code box keeps its own empty live region; the refusal is the one with words.
      expect((await screen.findByText(/not a Parley space link/)).closest('[role="alert"]')).not.toBeNull();
      expect(spaceCalls()).toHaveLength(0);
      expect(navigate).not.toHaveBeenCalled();
    });
  }

  it("clears the refusal when the field changes", async () => {
    renderApp(<Landing />);

    const field = await createField();
    await userEvent.type(field, "https://example.com/x");
    await userEvent.click(screen.getByRole("button", { name: "Create a space" }));
    await screen.findByText(/not a Parley space link/);
    await userEvent.type(field, "y");

    expect(screen.getAllByRole("alert").filter((a) => a.textContent)).toEqual([]);
  });

  it("says the same product line at every width", async () => {
    const { container } = renderApp(<Landing />);

    const line = await within(container.querySelector("main")!).findByText(
      "Planning poker, daily standups, retrospectives and kudos for your team, at your table.",
    );
    expect(line.className).not.toMatch(/hidden/);
    expect(within(container.querySelector("main")!).queryByText("Planning poker and standups for your team.")).toBeNull();
  });

  it("puts the pitch and the join code before the demo in reading order", async () => {
    const { container } = renderApp(<Landing />);

    const join = await screen.findByRole("heading", { name: "Have a join code?" });
    const demo = container.querySelector("[data-demo-wrap]")!;
    expect(join.compareDocumentPosition(demo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).compareDocumentPosition(demo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  describe("returning", () => {
    beforeEach(() => {
      mySpaces = [{ slug: "platform-team", name: "Platform Team", orgSlug: "acme", protected: true }];
    });

    it("speaks to the viewer in the second person", async () => {
      spaceDetail = {
        slug: "platform-team",
        name: "Platform Team",
        protected: true,
        members: [
          { userId: "marcus", name: "Marcus Okonjo", avatarHue: 1, spectator: false, at: { sessionId: "s1", title: "Sprint 34" } },
          { userId: "b", name: "Ben Alvarez", avatarHue: 2, spectator: false, at: { sessionId: "s1", title: "Sprint 34" } },
        ],
        sessions: [{ id: "s1", kind: "poker", title: "Sprint 34", createdAt: "", endedAt: null, here: 3 }],
      };
      renderApp(<Landing />);

      expect(await screen.findByText("You, Ben Alvarez, and 1 other at the table")).toBeTruthy();
    });

    it("says you are at the table when nobody else is", async () => {
      spaceDetail = {
        slug: "platform-team",
        name: "Platform Team",
        protected: true,
        members: [
          { userId: "marcus", name: "Marcus Okonjo", avatarHue: 1, spectator: false, at: { sessionId: "s1", title: "Sprint 34" } },
        ],
        sessions: [{ id: "s1", kind: "poker", title: "Sprint 34", createdAt: "", endedAt: null, here: 1 }],
      };
      renderApp(<Landing />);

      expect(await screen.findByText("You are at the table")).toBeTruthy();
    });

    it("lets the open round be the main door, and Go to the quiet one", async () => {
      spaceDetail = {
        slug: "platform-team",
        name: "Platform Team",
        protected: true,
        members: [],
        sessions: [{ id: "s1", kind: "poker", title: "Sprint 34", createdAt: "", endedAt: null, here: 2 }],
      };
      renderApp(<Landing />);

      await screen.findByRole("list", { name: "Rooms open now" });
      expect(screen.getByRole("link", { name: "Open Platform Team" }).className).not.toContain("tt-btn-piece");
      // Exactly one edged lead: the open round's own Join (#1183).
      const edged = [...document.querySelectorAll(":is(.tt-btn-piece, .tt-btn-signal):not(.tt-btn-flat, :disabled)")];
      expect(edged.map((e) => e.textContent)).toEqual(["Join"]);
    });

    it("keeps Go to as the main door when no round is open", async () => {
      renderApp(<Landing />);

      await screen.findByText(/No room open/);
      expect(screen.getByRole("link", { name: "Open Platform Team" }).className).toContain("tt-btn-piece");
    });

    it("shows no org name on a one-org instance for a member, and shows it to an admin", async () => {
      const { unmount } = renderApp(<Landing />);
      expect((await screen.findByRole("heading", { name: "Acme" })).className).toContain("sr-only");
      unmount();

      myOrgs = [{ slug: "acme", name: "Acme", role: "admin" }];
      renderApp(<Landing />);
      expect((await screen.findByRole("heading", { name: "Acme" })).className).not.toContain("sr-only");
    });
  });
});

describe("Landing, a stranger with a join code", () => {
  beforeEach(() => {
    signedIn = false;
    // `path` is ignored on purpose: the page builds the address itself.
    lookup = () => ({ org: "acme", space: "platform-team", path: "/elsewhere", handle: "h-123" });
  });

  it("finds the space by its code, parks the handle and opens the space", async () => {
    renderApp(<Landing />);
    await screen.findByRole("heading", { name: "Have a join code?" });
    await userEvent.type(screen.getByRole("textbox", { name: "Character 1 of 8" }), "ACDE-FGHJ");

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/o/acme/s/platform-team"));
    expect(vi.mocked(api).mock.calls.filter((c) => c[1] === "/api/join-codes/lookup")).toEqual([
      ["POST", "/api/join-codes/lookup", { code: "ACDEFGHJ" }],
    ]);
    const parked = JSON.parse(sessionStorage.getItem("parley:pending-invite") ?? "{}");
    expect([parked.handle, parked.org, parked.slug]).toEqual(["h-123", "acme", "platform-team"]);
  });

  it("says one thing for a code that finds nothing, and parks nothing", async () => {
    const { ApiError } = await import("../lib/api");
    lookup = () => {
      throw new ApiError(404, "no space has that join code");
    };
    renderApp(<Landing />);
    await screen.findByRole("heading", { name: "Have a join code?" });
    await userEvent.type(screen.getByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");

    expect(await screen.findByText("No space has that join code. Check it, or paste the invite link.")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("parley:pending-invite")).toBeNull();
  });

  for (const [status, copy] of [
    [429, "Too many tries from here. Wait an hour, then try again."],
    [500, "Couldn’t check that code just now. Try again in a moment."],
  ] as const) {
    it(`says what a ${status} means, not that the code is wrong`, async () => {
      const { ApiError } = await import("../lib/api");
      lookup = () => {
        throw new ApiError(status, "server words");
      };
      renderApp(<Landing />);
      await screen.findByRole("heading", { name: "Have a join code?" });
      await userEvent.type(screen.getByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");

      expect(await screen.findByText(copy)).toBeTruthy();
      expect(screen.queryByText(/No space has that join code/)).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
    });
  }

  it("shows the demo result as the people strip: Most, Median, Mean, Min and Max labeled", async () => {
    renderApp(<Landing />);
    // The hand is 3, 5, 5, 8, 5.
    // Most 5 (three of five), median 5, mean (3+5+5+8+5)/5 = 5.2, min 3, max 8; no "Revealed" line.
    const strip = (await screen.findByText("Median")).closest<HTMLElement>("[data-vote-distribution]")!;
    expect(strip.querySelector("[data-vd-hero]")?.textContent).toBe("5");
    expect(strip.querySelector("[data-vd-hero-lab]")?.textContent).toBe("Most 3 of 5No consensus");
    expect([...strip.querySelectorAll("[data-vd-mk]")].map((e) => e.textContent)).toEqual(["Median 5", "Mean 5.2"]);
    expect([...strip.querySelectorAll("[data-vd-axis] small")].map((e) => `${e.textContent} ${e.parentElement?.firstChild?.textContent}`)).toEqual(["Min 3", "Max 8"]);
    // Deck 1 2 3 5 8 13: Meghan on 3, Carrie, Kyle and Derek on 5, Yolanda on 8.
    expect([...strip.querySelectorAll("[data-vd-col]")].map((c) => c.querySelectorAll("[data-vd-dot]").length)).toEqual([0, 0, 1, 3, 1, 0]);
    // Shown once: the strip's numeral, no second card on the table.
    expect(document.querySelector("[data-dres]")).toBeNull();
    expect(screen.queryByText(/Revealed/)).toBeNull();
    expect(screen.getByRole("img", { name: /Most 5, 3 of 5 votes\. Median 5, mean 5\.2, min 3, max 8\.$/ })).toBeTruthy();
  });

  it("holds every moving layer of the demo on Pause and lets them all go on Play", async () => {
    renderApp(<Landing />);
    await userEvent.click(await screen.findByRole("button", { name: "Pause" }));
    const layers = Array.from(document.querySelectorAll<HTMLElement>("[data-demo-wrap] [style*='animation']"));
    // 5 deals + 5 faces + 5 backs + 6 voting steps + Carrie's hand card.
    expect(layers.length).toBe(22);
    expect(layers.filter((l) => l.style.animationPlayState !== "paused")).toEqual([]);
    expect(layers.some((l) => /infinite/.test(l.style.animation))).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(layers.filter((l) => l.style.animationPlayState !== "running")).toEqual([]);
  });

  it("slides a far card for longer than a near one", async () => {
    renderApp(<Landing />);
    await screen.findByText("Carrie", { selector: "[data-dname]" });
    const deal = (who: string) =>
      screen.getByText(who, { selector: "[data-dname]" }).closest("[data-dseat]")!.querySelector<HTMLElement>("[data-deal]")!.style.animation;
    // t = 80 * sqrt(distance in felt percent) from (50, 96):
    // Carrie's leaves her hand at (50, 112): 32 away -> 453ms. Kyle at (20, 22)
    // is ~79.85 away -> 715ms.
    expect(deal("Carrie")).toMatch(/^tt-demo-hand-deal 453ms /);
    expect(deal("Kyle")).toMatch(/^tt-demo-deal 715ms /);
  });

  it("refuses a lookup answer whose address is not slug-shaped", async () => {
    lookup = () => ({ org: "../evil", space: "platform-team", handle: "h-123" });
    renderApp(<Landing />);
    await screen.findByRole("heading", { name: "Have a join code?" });
    await userEvent.type(screen.getByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");

    expect(await screen.findByText("Couldn’t check that code just now. Try again in a moment.")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("parley:pending-invite")).toBeNull();
  });

  it("turns Pause into Replay in the same place once the strip settles, and Replay plays again", async () => {
    // jsdom has no Web Animations: every piece of the strip "finishes" when its settle promise resolves.
    let settle = () => {};
    const settled = new Promise<void>((done) => (settle = done));
    const real = Element.prototype.animate;
    Element.prototype.animate = (() => ({ finished: settled, cancel() {} })) as unknown as typeof real;
    try {
      renderApp(<Landing />);
      const toggle = await screen.findByRole("button", { name: "Pause" });
      expect(toggle.textContent).toBe("Pause");
      settle();
      await waitFor(() => expect(toggle.textContent).toBe("Replay"));
    } finally {
      Element.prototype.animate = real;
    }
    const toggle = screen.getByRole("button", { name: "Replay" });
    const hand = document.querySelector("[data-dhand]");
    await userEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Pause" })).toBe(toggle);
    // The hand restarts with the felt, so the 5 is back in Carrie's hand.
    expect(document.querySelector("[data-dhand]")).not.toBe(hand);
    expect(document.querySelectorAll("[data-demo]")).toHaveLength(1);
  });

  it("draws the demo at rest with no control under Calm", async () => {
    localStorage.setItem("parley:calm", "1");
    renderApp(<Landing />);
    await screen.findByText("Median");
    expect(screen.queryByRole("button", { name: /^(Pause|Play|Replay)$/ })).toBeNull();
    expect(document.querySelector("[data-demo-back]")).toBeNull();
    expect(document.querySelector<HTMLElement>("[data-demo-face]")!.style.animation).toBe("");
  });

  it("draws the demo at rest with no control under reduced motion", async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q.includes("reduced-motion") || q.includes("min-width") })) as typeof window.matchMedia;
    try {
      renderApp(<Landing />);
      await screen.findByText("Median");
      expect(screen.queryByRole("button", { name: /^(Pause|Play|Replay)$/ })).toBeNull();
      expect(document.documentElement.classList.contains("reduce")).toBe(true);
    } finally {
      window.matchMedia = real;
    }
  });
});

describe("Landing, signed in with no spaces yet", () => {
  beforeEach(() => {
    mySpaces = [];
    myOrgs = [{ slug: "acme", name: "Acme", role: "member" }];
  });

  it("puts the create form first when Start a space brought them here", async () => {
    const { container } = renderApp(<Landing />, { route: createSpacePath("acme") });

    const field = await screen.findByPlaceholderText(/Platform Team/);
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole("link", { name: "Back to Acme spaces" }).getAttribute("href")).toBe("/o/acme");
    expect(screen.getByRole("heading", { level: 1, name: "Start a space in Acme" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Have a join code?" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Character 1 of 8" })).toBeNull();
    // The only join-code words on the page are the create form's promise.
    expect(screen.getAllByText(/join code/i).map((e) => e.textContent)).toEqual(["You’ll get a link and a join code to share."]);
    expect(screen.queryByText(/Name a space\. Share/)).toBeNull();
    expect(container.querySelector("[data-steps]")).toBeNull();
    expect(container.querySelector("[data-demo], [data-felt-demo]")).toBeNull();
    expect(container.querySelector('form[data-create="panel"]')).not.toBeNull();
    // The directory card would repeat "name one" under the form that does exactly that.
    expect(screen.queryByText(/name one/)).toBeNull();
  });

  it("keeps join-first on plain /", async () => {
    const { container } = renderApp(<Landing />);

    await screen.findByText(/Name a space/);
    expect(screen.getAllByText(/join code/i).length).toBeGreaterThan(0);
    expect(container.querySelector("[data-steps]")).not.toBeNull();
  });
});

describe("Landing, a returning member with a join code", () => {
  beforeEach(() => {
    mySpaces = [{ slug: "design-guild", name: "Design Guild", orgSlug: "acme", protected: false }];
    lookup = () => ({ org: "globex", space: "platform-team", path: "/elsewhere", handle: "h-9" });
  });

  it("offers the join-code box and lands through the org-scoped space entry", async () => {
    renderApp(<Landing />);
    await screen.findByRole("heading", { name: "Have a join code?" });
    await userEvent.type(screen.getByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/o/globex/s/platform-team"));
    const parked = JSON.parse(sessionStorage.getItem("parley:pending-invite") ?? "{}");
    expect([parked.handle, parked.org, parked.slug]).toEqual(["h-9", "globex", "platform-team"]);
  });

  it("hides the box only when the server says lookup is off", async () => {
    for (const [joinCodeLookup, shown] of [[false, false], [true, true]] as const) {
      const original = vi.mocked(api).getMockImplementation()!;
      vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) =>
        path === "/api/me" ? { ...me, joinCodeLookup } : original(method, path, body)) as typeof api);
      try {
        const { unmount } = renderApp(<Landing />);
        await screen.findAllByRole("link", { name: /Design Guild/ });
        expect(screen.queryByRole("heading", { name: "Have a join code?" }) !== null).toBe(shown);
        unmount();
      } finally {
        vi.mocked(api).mockImplementation(original);
      }
    }
  });
});

describe("Landing, a stranger deciding", () => {
  beforeEach(() => {
    signedIn = false;
  });

  it("names a space in the hero and shows the create field beside the join box", async () => {
    renderApp(<Landing />);
    expect(await screen.findByRole("heading", { level: 1, name: "Name a space. Share the link. Start the round." })).toBeTruthy();
    expect(screen.getByLabelText("Name your space")).toBeTruthy();
    expect(screen.getByText("You’ll get a link and a join code to share.")).toBeTruthy();
    expect(screen.queryByText(/passcode/i)).toBeNull();
  });

  it("makes Create the one lead once a name is typed, and none before", async () => {
    const { container } = renderApp(<Landing />);
    const field = await screen.findByLabelText("Name your space");
    expect(container.querySelectorAll("[data-lead]")).toHaveLength(0);
    await userEvent.type(field, "Platform Team");
    expect([...container.querySelectorAll("[data-lead]")].map((e) => e.textContent)).toEqual(["Create a space"]);
  });
});
