import { TOUCH_HIT } from "../lib/breakpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { renderApp } from "../test/render";
import { api, ApiError } from "../lib/api";
import type { Deck, Kudo, Me, SpaceView } from "../lib/api";
import { expectNoViolations } from "../test/axe";
import { SpacePage } from "./SpacePage";
import { rememberOpenSession } from "../lib/sessionMemory";
import { inviteLink, parkInviteHandle } from "../lib/invite";

const me: Me = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 };

// A kind id with a dot in it is the shape a namespaced plugin kind takes, and
// it is the one that breaks any filter that omits it from its allowlist
// entirely. "pokerful" is the shape that catches a *different* failure mode:
// a filter that matches loosely (substring/prefix) on the id instead of
// comparing it for exact equality.
const space = {
  slug: "platform-team",
  name: "Platform Team",
  member: true,
  protected: false,
  members: [],
  // s4 is ended *and* carries a count. The server never sends that pair, and
  // that is exactly why the fixture does: "ended" has to win on the row's own
  // logic rather than on the server happening to zero the count.
  // Nobody named and no progress anywhere in the base fixture: the tests that
  // read faces, progress or activity build their own sessions, so none of
  // them can pass on something this shared fixture happened to carry.
  sessions: [
    { id: "s1", kind: "poker", title: "Sprint 12 grooming", createdAt: "2026-08-18T10:00:00.000Z", endedAt: null, here: 3, lastActivityAt: "2026-08-18T10:00:00.000Z", present: [], progress: null },
    { id: "s2", kind: "standup", title: "Daily", createdAt: "2026-08-18T09:00:00.000Z", endedAt: null, here: 0, lastActivityAt: "2026-08-18T09:00:00.000Z", present: [], progress: null },
    { id: "s3", kind: "acme.retro", title: "Retro of record", createdAt: "2026-08-18T08:00:00.000Z", endedAt: null, here: 1, lastActivityAt: "2026-08-18T08:00:00.000Z", present: [], progress: null },
    { id: "s4", kind: "pokerful", title: "Pokerful planning", createdAt: "2026-08-18T07:00:00.000Z", endedAt: "2026-08-18T11:00:00.000Z", here: 2, lastActivityAt: "2026-08-18T11:00:00.000Z", present: [], progress: null },
  ],
} as unknown as SpaceView & { kinds?: string[] };

// Pad with ended rooms of a kind and a title that the filter assertions do not
// look for.
function paddedSessions(base: SpaceView["sessions"] = space.sessions, extra = 4) {
  const filler = Array.from({ length: extra }, (_, i) => ({
    id: `pad${i}`,
    kind: "misc.filler",
    title: `Misc ${i + 1}`,
    createdAt: "2026-08-17T10:00:00.000Z",
    endedAt: "2026-08-17T11:00:00.000Z",
    here: 0,
    lastActivityAt: "2026-08-17T11:00:00.000Z",
    present: [],
    progress: null,
  }));
  return [...(base ?? []), ...filler] as unknown as SpaceView["sessions"];
}
const paddedSpace = () => ({ ...space, sessions: paddedSessions() }) as unknown as SpaceView;

// The main column's own heading. The sidebar carries a "Sessions" heading
// too, so this is scoped to <main>, which also only exists once the space
// has loaded.
async function findSessionsHeading() {
  return within(await screen.findByRole("main")).findByRole("heading", { level: 1 });
}

// Every polite status region on the page, read together: the toast and the
// session list's match count are both one.
function statusText() {
  return screen
    .getAllByRole("status")
    .map((el) => el.textContent ?? "")
    .join(" | ");
}

// The api mock reads this, so a test can swap in a different space view.
let view: SpaceView = space;
// The space's saved decks, as the create dialog reads them.
let decks: Deck[] = [];
// The space's kudos, as the wall reads them. Newest first, the way the
// handler answers.
let kudos: Kudo[] = [];
// The space's team participation trend, as the standup panel reads it.
let trend: { weeks: { weekStart: string; ratio?: number; suppressed?: boolean }[] } = { weeks: [] };
// The viewer's own away ranges, as the away-days form beside the trend reads them.
let awayRanges: { id: string; startsOn: string; endsOn: string }[] = [];
// Flipped on to make the next space read fail, which is how a background
// refetch failure is reproduced.
let failSpace = false;
// Makes the space read never answer, which is a dead server or a stalled chunk.
let stallSpace = false;

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me") return me;
      if (path === "/api/auth") return { mode: "open" };
      if (path.endsWith("/decks")) return decks;
      if (path.endsWith("/kudos") && method === "GET") return kudos;
      // The letters waiting for the viewer: their own unread kudos.
      if (path.endsWith("/kudos?waiting=1")) return kudos.filter((k) => k.toUserId === me.id && k.unread);
      if (path.endsWith("/kudos") && method === "POST") {
        const b = body as { to: string; text: string };
        const k = {
          id: `k${kudos.length + 1}`,
          fromUserId: me.id,
          toUserId: b.to,
          text: b.text,
          createdAt: "2026-09-03T09:00:00.000Z",
          sessionId: "",
        };
        kudos = [k, ...kudos];
        return k;
      }
      if (path.includes("/kudos/") && method === "DELETE") {
        kudos = kudos.filter((k) => !path.endsWith(`/kudos/${k.id}`));
        return undefined;
      }
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path === "/api/orgs/acme/spaces/platform-team/standup-trend") return trend;
      if (path === "/api/me/away" && method === "GET") return { ranges: awayRanges };
      if (path === "/api/me/away" && method === "POST") {
        const b = body as { startsOn: string; endsOn: string };
        const r = { id: `a${awayRanges.length + 1}`, ...b };
        awayRanges = [...awayRanges, r];
        return r;
      }
      if (path.startsWith("/api/orgs/acme/spaces/")) {
        if (stallSpace) return new Promise(() => {});
        if (failSpace) throw new Error("network");
        return view;
      }
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }),
  };
});

/** The default mock, but with nobody signed in. */
function strangerish(original: typeof api): typeof api {
  return (async (method: string, path: string, body?: unknown) =>
    path === "/api/me" && method === "GET" ? Promise.reject(new ApiError(401, "unauthorized")) : original(method, path, body)) as typeof api;
}

// The api mock is module-scoped, so its call log outlives a test. Tests that
// count calls need the log to be about their own render and nothing else.
beforeEach(() => {
  vi.mocked(api).mockClear();
  view = space;
  failSpace = false;
  stallSpace = false;
  decks = [];
  kudos = [];
  trend = { weeks: [] };
  awayRanges = [];
});

describe("SpacePage join guidance", () => {
  it.each([true, false])("does not promise account-free entry while auth discovery is pending (protected: %s)", async (protectedSpace) => {
    view = { slug: "platform-team", name: "Platform Team", protected: protectedSpace };
    const original = vi.mocked(api).getMockImplementation()!;
    let resolveAuth!: (mode: { mode: "open" }) => void;
    const pending = new Promise<{ mode: "open" }>((resolve) => { resolveAuth = resolve; });
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) =>
      path === "/api/auth" ? pending : path === "/api/me" ? Promise.reject(new ApiError(401, "unauthorized")) : original(method, path, body)) as typeof api);
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await screen.findByRole("heading", { name: "Platform Team" });
      expect(screen.queryByText(/no account needed/i)).toBeNull();
      await act(async () => resolveAuth({ mode: "open" }));
      expect(await screen.findByText(/no account needed/i)).toBeTruthy();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it.each([true, false])("does not promise account-free entry when auth discovery fails (protected: %s)", async (protectedSpace) => {
    view = { slug: "platform-team", name: "Platform Team", protected: protectedSpace };
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/auth") throw new Error("offline");
      return original(method, path, body);
    }) as typeof api);
    try {
      const { queryClient } = renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await screen.findByRole("heading", { name: "Platform Team" });
      await waitFor(() => expect(queryClient.getQueryState(["auth-mode"])?.status).toBe("error"));
      expect(screen.queryByText(/no account needed/i)).toBeNull();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("requires a team account on a protected OIDC space", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true };
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) =>
      path === "/api/auth" ? { mode: "oidc" } : original(method, path, body)) as typeof api);
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      expect(await screen.findByText(/Your team account is required to join/)).toBeTruthy();
      expect(screen.queryByText(/no account needed/i)).toBeNull();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });
});

describe("SpacePage invites that enroll", () => {
  const ROOM = "0b6f2a5e-8c1d-4e7a-9f3b-2d4c6e8a0b1c";
  const stranger = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
  const refusal = (status: number, code: string, message = "refused") =>
    new ApiError(status, message, undefined, undefined, { error: message, code });
  // Signed in under a provider, outside the org: join answers not_org_member.
  // The preview names the org; the real enroll answers whatever the case needs.
  function outsider(enrollAnswer: () => unknown, preview: () => unknown = () => ({ org: { name: "Acme Corp" } })) {
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/auth") return { mode: "oidc" };
      if (path.endsWith("/join")) throw refusal(404, "not_org_member", "no such org");
      if (path.endsWith("/enroll")) return (body as { preview?: boolean }).preview ? preview() : enrollAnswer();
      return original(method, path, body);
    }) as typeof api);
    return original;
  }
  const enrollCalls = () => vi.mocked(api).mock.calls.filter(([, p]) => String(p).endsWith("/enroll"));
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("asks before adding them to the org, by its name, and joins only on the button", async () => {
    view = stranger;
    const original = outsider(() => {
      view = space;
      return undefined;
    });
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=K7M2QXPA");
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      const join = await screen.findByRole("button", { name: "Join Acme Corp" });
      expect(screen.getByRole("heading", { name: "Join Acme Corp?" })).toBeTruthy();
      expect(screen.getByText(/makes you a member of Acme Corp\. You'll see its spaces listed for members, can enter any that has no join code, and can create spaces there/)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Not now" }).getAttribute("href")).toBe("/");
      expect(enrollCalls()).toEqual([["POST", "/api/orgs/acme/spaces/platform-team/enroll", { passcode: "K7M2QXPA", preview: true }]]);
      await userEvent.click(join);
      await waitFor(() =>
        expect(vi.mocked(api)).toHaveBeenCalledWith("POST", "/api/orgs/acme/spaces/platform-team/enroll", { passcode: "K7M2QXPA", room: false }),
      );
      expect(await findSessionsHeading()).toBeTruthy();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("still offers the org when the sign-in mode cannot be read", async () => {
    view = stranger;
    const original = outsider(() => undefined);
    const withMode = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/auth") throw new Error("auth read failed");
      return withMode(method, path, body);
    }) as typeof api);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=K7M2QXPA");
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      expect(await screen.findByRole("button", { name: "Join Acme Corp" })).toBeTruthy();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  // Same race as the signed-out one below: a join refused before the sign-in
  // mode is known cannot tell that an invite may enroll them.
  it("still offers the org when the sign-in mode answers after the session read", async () => {
    view = stranger;
    const original = outsider(() => undefined);
    const withMode = vi.mocked(api).getMockImplementation()!;
    let answerMode!: () => void;
    const late = new Promise<void>((resolve) => (answerMode = resolve));
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/auth") await late;
      return withMode(method, path, body);
    }) as typeof api);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=K7M2QXPA");
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await screen.findByText("Platform Team");
      await waitFor(() => expect(window.location.hash).toBe(""));
      answerMode();
      expect(await screen.findByRole("button", { name: "Join Acme Corp" })).toBeTruthy();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("lands a room invite on the room once they are in", async () => {
    view = stranger;
    const original = outsider(() => {
      view = space;
      return undefined;
    });
    window.history.replaceState(null, "", `/o/acme/s/platform-team?room=${ROOM}#c=K7M2QXPA`);
    try {
      renderApp(
        <Routes>
          <Route path="/o/:org/s/:slug" element={<SpacePage />} />
          <Route path="/session/:id" element={<p>room page</p>} />
        </Routes>,
        { route: `/o/acme/s/platform-team?room=${ROOM}` },
      );
      await userEvent.click(await screen.findByRole("button", { name: "Join Acme Corp" }));
      await waitFor(() =>
        expect(vi.mocked(api)).toHaveBeenCalledWith("POST", "/api/orgs/acme/spaces/platform-team/enroll", { passcode: "K7M2QXPA", room: true }),
      );
      expect(await screen.findByText("room page")).toBeTruthy();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("sends an existing member of a room link straight to the room", async () => {
    renderApp(
      <Routes>
        <Route path="/o/:org/s/:slug" element={<SpacePage />} />
        <Route path="/session/:id" element={<p>room page</p>} />
      </Routes>,
      { route: `/o/acme/s/platform-team?room=${ROOM}` },
    );
    expect(await screen.findByText("room page")).toBeTruthy();
  });

  it("offers nothing when join says the space is missing", async () => {
    view = stranger;
    const original = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/auth") return { mode: "oidc" };
      if (path.endsWith("/join")) throw new ApiError(404, "no such space");
      return original(method, path, body);
    }) as typeof api);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=K7M2QXPA");
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await waitFor(() => expect(vi.mocked(api).mock.calls.some(([, p]) => String(p).endsWith("/join"))).toBe(true));
      await act(async () => {});
      expect(enrollCalls()).toEqual([]);
      expect(screen.queryByRole("button", { name: /^Join / })).toBeNull();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("says a link with a changed join code is out of date, not to ask an admin", async () => {
    view = stranger;
    const original = outsider(
      () => undefined,
      () => {
        throw refusal(403, "join_code_mismatch");
      },
    );
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=K7M2QXPA");
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      expect(await screen.findByRole("heading", { name: "This invite link is out of date" })).toBeTruthy();
      expect(screen.getByText(/Ask whoever invited you for a new link/)).toBeTruthy();
      expect(screen.queryByText(/admin/)).toBeNull();
      expect(screen.queryByText(/Acme Corp/)).toBeNull();
      expect(document.querySelector("[data-code-cells]")).toBeNull();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("keeps the gate for a mistyped code, says so, and takes the corrected one", async () => {
    view = stranger;
    const original = outsider(
      () => undefined,
      () => {
        throw refusal(403, "join_code_mismatch", "that join code doesn't match this space");
      },
    );
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.type(await screen.findByRole("textbox", { name: "Character 1 of 8" }), "WRNGCDEF");
      await waitFor(() => expect(enrollCalls().length).toBe(1));
      expect(await screen.findByText(/doesn.t match this space/)).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "This invite link is out of date" })).toBeNull();
      outsider(() => undefined);
      await userEvent.type(screen.getByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");
      expect(await screen.findByRole("heading", { name: "Join Acme Corp?" })).toBeTruthy();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("dead-ends a refused enrollment without a join code prompt or the org's name", async () => {
    view = stranger;
    const original = outsider(
      () => undefined,
      () => {
        throw refusal(404, "enroll_refused", "no such org");
      },
    );
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=K7M2QXPA");
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      expect(await screen.findByRole("heading", { name: "This invite can't make you a member" })).toBeTruthy();
      expect(screen.getByText(/Ask one of that org's admins to add you/)).toBeTruthy();
      expect(document.querySelector("[data-code-cells]")).toBeNull();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("asks them to open the link again when the handle expired over sign-in", async () => {
    view = stranger;
    const original = outsider(
      () => undefined,
      () => {
        throw refusal(403, "invite_expired");
      },
    );
    parkInviteHandle("acme", "platform-team", "h-expired");
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      expect(await screen.findByRole("heading", { name: "This invite timed out" })).toBeTruthy();
      expect(screen.getByText(/Open the invite link again/)).toBeTruthy();
      expect(enrollCalls()).toEqual([["POST", "/api/orgs/acme/spaces/platform-team/enroll", { handle: "h-expired", preview: true }]]);
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("reports a session that cannot use invites without calling the code changed", async () => {
    view = stranger;
    const original = outsider(() => {
      throw refusal(403, "link_guest", "a guest joining by link cannot do that");
    });
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=K7M2QXPA");
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.click(await screen.findByRole("button", { name: "Join Acme Corp" }));
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.getByText("a guest joining by link cannot do that")).toBeTruthy();
      expect(screen.queryByText(/out of date|has changed/)).toBeNull();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });
});

/**
 * The main list in three groups: whatever has people in it right now, the
 * rooms still open, and a folded logbook of the ones that ended. The base
 * fixture has two live rooms (s1 with 3, s3 with 1), one open and empty (s2),
 * and one ended room that still carries a count (s4) — which must not be
 * offered as a live one.
 */
describe("SpacePage live, open and logbook groups", () => {
  const main = () => within(screen.getByRole("main"));

  afterEach(() => {
    view = space;
    vi.useRealTimers();
    try {
      localStorage.clear();
    } catch {
      // Nothing was remembered to forget.
    }
  });

  function sessions(n: number) {
    return Array.from({ length: n }, (_, i) => ({
      id: `n${i}`,
      kind: "poker",
      title: `Round ${i}`,
      createdAt: "2026-08-18T10:00:00.000Z",
      endedAt: null,
      here: 0,
      lastActivityAt: "2026-08-18T10:00:00.000Z",
      present: [],
      progress: null,
    }));
  }

  it("shows no table card when nobody is in any session", async () => {
    view = {
      ...space,
      sessions: space.sessions!.map((s) => ({ ...s, here: 0 })),
    } as unknown as SpaceView;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findAllByText("Sprint 12 grooming");
    expect(main().queryByRole("list", { name: "On the table now" })).toBe(null);
    expect(main().queryByRole("link", { name: /^Rejoin/ })).toBe(null);
  });

  // Live cards read `present`, which is who the server names: members only,
  // facilitator first. Their faces come from the roster by id.
  const crew = [
    { userId: "dana", name: "Dana", avatarHue: 20, spectator: false, role: "member" },
    { userId: "bojan", name: "Bojan", avatarHue: 120, spectator: false, role: "member" },
    { userId: "jalynn", name: "Jalynn", avatarHue: 240, spectator: false, role: "member" },
  ];
  function liveView(rooms: Record<string, unknown>[]) {
    return {
      ...space,
      members: crew,
      sessions: rooms.map((r, i) => ({
        id: `l${i}`,
        kind: "poker",
        title: `Live ${i}`,
        createdAt: "2026-08-18T10:00:00.000Z",
        endedAt: null,
        here: 1,
        lastActivityAt: "2026-08-18T10:00:00.000Z",
        present: [],
        progress: null,
        ...r,
      })),
    } as unknown as SpaceView;
  }
  const card = (title: string) => main().getByText(title, { selector: "[data-live-title]" }).closest("li")!;

  it("shows the faces of who is in, facilitator first, with brass on the facilitator alone", async () => {
    view = liveView([
      {
        title: "Refinement",
        here: 3,
        present: [
          { id: "dana", name: "Dana", facilitator: true },
          { id: "bojan", name: "Bojan", facilitator: false },
          { id: "jalynn", name: "Jalynn", facilitator: false },
        ],
      },
    ]);
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findAllByText("Refinement");

    const live = card("Refinement");
    expect(within(live).getByText("Dana, Bojan, and Jalynn are in")).toBeTruthy();
    const faces = live.querySelector("[data-live-stack]")!;
    expect(faces).toBeTruthy();
    const discs = Array.from(faces.querySelectorAll("[data-avatar-disc]"));
    expect(discs.map((d) => d.textContent)).toEqual(["DA", "BO", "JA"]);
    const brass = faces.querySelectorAll("[data-facilitator-dot]");
    expect(brass.length).toBe(1);
    expect(discs[0].contains(brass[0])).toBe(true);
  });

  it("counts the people it cannot name as more, and names nobody it was not given", async () => {
    view = liveView([
      {
        title: "Crowded",
        here: 5,
        present: [
          { id: "dana", name: "Dana", facilitator: true },
          { id: "bojan", name: "Bojan", facilitator: false },
        ],
      },
      { title: "Alone", here: 1, present: [{ id: "jalynn", name: "Jalynn", facilitator: false }] },
      // Two link guests: counted in `here`, never named.
      { title: "Guests only", here: 2, present: [] },
    ]);
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findAllByText("Crowded");

    expect(within(card("Crowded")).getByText("Dana, Bojan, and 3 more are in")).toBeTruthy();
    expect(within(card("Crowded")).queryAllByText(/Jalynn/)).toEqual([]);
    expect(within(card("Alone")).getByText("Jalynn is in")).toBeTruthy();
    const guests = card("Guests only");
    expect(within(guests).getByText(/\b2 here$/)).toBeTruthy();
    expect(within(guests).queryByText(/ in$/)).toBe(null);
    expect(guests.querySelector("[data-avatar-disc]")).toBe(null);
  });

  it("says how far a live room has got, by kind, and nothing when there is nothing to count", async () => {
    view = liveView([
      { title: "Estimating", progress: { kind: "poker", settled: 4, total: 9 } },
      { title: "Morning", kind: "standup", progress: { kind: "standup", answered: 5, total: 6 } },
      { title: "Plugin room", kind: "acme.retro", progress: null },
      { title: "No stories yet", progress: { kind: "poker", settled: 0, total: 0 } },
    ]);
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findAllByText("Estimating");

    expect(within(card("Estimating")).getByText(/· 4 of 9 settled ·/)).toBeTruthy();
    expect(within(card("Morning")).getByText(/· 5 of 6 answered ·/)).toBeTruthy();
    for (const quiet of ["Plugin room", "No stories yet"]) {
      expect(within(card(quiet)).queryByText(/settled|answered/)).toBe(null);
    }
    // We know how many are settled, not which story is up.
    expect(main().queryByText(/Story \d/)).toBe(null);
  });

  it("focuses search on / from the page, but types a / into a field that has focus", async () => {
    view = paddedSpace();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    const field = (await screen.findByLabelText("Find a room")) as HTMLInputElement;
    expect(document.activeElement).not.toBe(field);

    await userEvent.keyboard("/");
    expect(document.activeElement).toBe(field);
    // The shortcut key is not typed into the field it just focused.
    expect(field.value).toBe("");

    // Once inside a field, / is just a character.
    await userEvent.keyboard("a/b");
    expect(field.value).toBe("a/b");
  });

  // The lead follows the view (#1376): a live room's Join, else New room.
  const leads = () => {
    // A piece-edged control that is not the marked lead is a second edge: none may exist.
    const unmarked = [...document.querySelectorAll(":is(.tt-btn-piece, .tt-btn-signal, .tt-btn-go):not(.tt-btn-flat, :disabled, [data-lead])")];
    expect(unmarked.map((e) => e.textContent?.trim())).toEqual([]);
    return [...document.querySelectorAll("[data-lead]")].map((e) => [e.textContent?.trim(), e.className]);
  };
  it("leads with the first live room's Join while a room is live, New room quiet", async () => {
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    expect((await screen.findByRole("button", { name: "New room" })).className).toBe("tt-btn tt-btn-quiet");
    expect(leads()).toEqual([["Join", "tt-btn tt-btn-piece"]]);
    expect(within(document.querySelector<HTMLElement>("[data-lead]")!.closest("a")!).getByText("Sprint 12 grooming")).toBeTruthy();
  });

  it("leads a populated space with no live room with New room", async () => {
    view = { ...space, sessions: space.sessions!.map((s) => ({ ...s, here: 0 })) } as unknown as SpaceView;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findByRole("button", { name: "New room" });
    expect(leads()).toEqual([["New room", "tt-btn tt-btn-piece touch-hit"]]);
  });

  it("does not steal / from a field in an open dialog", async () => {
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: "New room" }));
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    await userEvent.type(title, "1/2");
    expect(title.value).toBe("1/2");
    expect(document.activeElement).toBe(title);

    // A button in the dialog is not a field, and / still stays put: the
    // search sits behind the dialog, where focus must not go.
    const cancel = within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" });
    cancel.focus();
    await userEvent.keyboard("/");
    expect(document.activeElement).toBe(cancel);
  });

  it("says the list stops at the latest 50 when the server sent 50", async () => {
    view = { ...space, sessions: sessions(50) } as unknown as SpaceView;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findAllByText("Round 0");
    expect(main().getByText("Showing the latest 50 rooms")).toBeTruthy();
  });

  it("says nothing about a cap at 49 sessions", async () => {
    view = { ...space, sessions: sessions(49) } as unknown as SpaceView;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findAllByText("Round 0");
    expect(main().queryByText(/latest 50/)).toBe(null);
  });

  it("keeps the member's session name when the sidebar session list is hidden", async () => {
    const session = space.sessions![0];
    view = { ...space, sessions: [session], members: [{
      userId: me.id, name: me.name, avatarHue: me.avatarHue, spectator: false, role: "member",
      at: { sessionId: session.id, title: session.title },
    }] };
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await findSessionsHeading();
    expect(screen.getByText(`in ${session.title}`)).toBeTruthy();
  });

});

describe("SpacePage create dialog", () => {
  it("offers only the kinds the space view lists, so a retired one cannot be picked", async () => {
    // The server omits a retired kind from the space view; the dialog must
    // offer what the server listed rather than every kind it can render.
    space.kinds = ["poker"];
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByRole("radio", { name: "Poker" })).toBeTruthy();
      // The tab strip still names Standup — that filters existing sessions —
      // so this assertion has to be scoped to the dialog, and it fails for a
      // dialog that simply rendered every built-in kind.
      expect(dialog.queryByRole("radio", { name: "Standup" })).toBe(null);
    } finally {
      delete space.kinds;
    }
  });

  it("offers every kind when the space view lists them all", async () => {
    space.kinds = ["poker", "standup"];
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByRole("radio", { name: "Poker" })).toBeTruthy();
      expect(dialog.getByRole("radio", { name: "Standup" })).toBeTruthy();
    } finally {
      delete space.kinds;
    }
  });

  it("offers every kind when the server omits the kinds field (older server)", async () => {
    // No `space.kinds` is set here: an older server sends no field at all,
    // and the page must fall back to offering everything rather than
    // treating the absence as an empty allowlist.
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: "New room" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("radio", { name: "Poker" })).toBeTruthy();
    expect(dialog.getByRole("radio", { name: "Standup" })).toBeTruthy();
  });

  // The picker shows each kind as its object, scaled up, and the object adds
  // nothing to the radio's name: "Poker", not "Poker Poker".
  it("shows each kind's object in the picker without changing the radio's name", async () => {
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: "New room" }));
    const dialog = within(screen.getByRole("dialog"));
    const poker = dialog.getByRole("radio", { name: "Poker" }).closest("label")!;
    expect([...poker.querySelector('[data-token="card"]')!.classList]).toContain("w-[34px]");
    // Hover is on the whole choice, so the label is the group.
    expect([...poker.classList]).toContain("group");
    const standup = dialog.getByRole("radio", { name: "Standup" }).closest("label")!;
    expect(standup.querySelector('[data-token="round"]')).toBeTruthy();
  });

  it("offers the kind as one named radio group, like Mode beside it", async () => {
    // The kind picker was a pair of aria-pressed buttons under a bare "Kind"
    // span: two tab stops, no group name, and a different pattern from the
    // Mode radios in the same dialog. A native radio group gives one tab
    // stop, arrow keys and the group's name from the platform.
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: "New room" }));
    const dialog = within(screen.getByRole("dialog"));
    const group = within(dialog.getByRole("group", { name: "Kind" }));
    const poker = group.getByRole("radio", { name: "Poker" }) as HTMLInputElement;
    const standup = group.getByRole("radio", { name: "Standup" }) as HTMLInputElement;
    expect(poker.checked).toBe(true);
    expect(standup.checked).toBe(false);
    expect(poker.name).toBe(standup.name);
    expect(dialog.queryByRole("button", { name: "Poker" })).toBe(null);

    await userEvent.click(standup);
    expect(standup.checked).toBe(true);
    expect(poker.checked).toBe(false);
    // Standup's own fields follow the choice.
    expect(dialog.getByRole("group", { name: "Mode" })).toBeTruthy();

    // Arrow keys move the choice, the platform's radio path.
    standup.focus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(poker.checked).toBe(true);
    expect(document.activeElement).toBe(poker);
    expect(dialog.queryByRole("group", { name: "Mode" })).toBe(null);
    await userEvent.keyboard("{ArrowRight}");
    expect(standup.checked).toBe(true);
    expect(document.activeElement).toBe(standup);
  });

  it("hides New room when the space offers no kinds", async () => {
    space.kinds = [];
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await findSessionsHeading();
      expect(screen.queryByRole("button", { name: "New room" })).toBe(null);
    } finally {
      delete space.kinds;
    }
  });

  it("offers poker's auto-reveal checkbox and omits it for standup", async () => {
    space.kinds = ["poker", "standup"];
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const dialog = within(screen.getByRole("dialog"));
      // Poker is first in registry order, so the dialog opens on it.
      expect(dialog.getByRole("checkbox", { name: /Auto-reveal when everyone has voted/ })).toBeTruthy();
      await userEvent.click(dialog.getByRole("radio", { name: "Standup" }));
      expect(dialog.queryByRole("checkbox", { name: /Auto-reveal when everyone has voted/ })).toBe(null);
      expect(dialog.queryByRole("checkbox", { name: /Wait for everyone who has joined/ })).toBe(null);
    } finally {
      delete space.kinds;
    }
  });

  it("posts autoReveal false by default and true when the poker toggle is on", async () => {
    space.kinds = ["poker"];
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    const createReply = {
      id: "new-1",
      kind: "poker",
      title: "Sprint",
      createdAt: "2026-08-18T12:00:00.000Z",
      endedAt: null,
      here: 0,
    };
    vi.mocked(api).mockImplementation((async (method: string, path: string, _body?: unknown) => {
      if (path === "/api/me") return me;
      if (path === "/api/auth") return { mode: "open" };
      if (method === "POST" && path === "/api/orgs/acme/spaces/platform-team/sessions") {
        return createReply;
      }
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as typeof defaultApi);
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const dialog = within(screen.getByRole("dialog"));
      await userEvent.type(dialog.getByLabelText("Title"), "Sprint off");
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
      await waitFor(() => {
        const create = vi.mocked(api).mock.calls.find(
          ([m, p]) => m === "POST" && String(p).endsWith("/sessions"),
        );
        expect(create?.[2]).toEqual({
          kind: "poker",
          title: "Sprint off",
          config: { deck: "fibonacci", autoReveal: false, openVoting: false, antics: false },
        });
      });
    } finally {
      delete space.kinds;
      vi.mocked(api).mockImplementation(defaultApi);
    }
  });

  it("lets a long kind name wrap inside its tile and keeps the full name accessible", async () => {
    const long = "Quarterly Retrospective Workshop";
    space.kinds = ["acme.retro", "poker", "standup"];
    space.kindOptions = [
      { kind: "acme.retro", display: long, plugin: true },
      { kind: "poker", display: "Planning Poker", plugin: false },
      { kind: "standup", display: "Standup", plugin: false },
    ];
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const dialog = within(screen.getByRole("dialog"));
      const tile = dialog.getByRole("radio", { name: long }).closest("label")!;
      // jsdom has no layout, so pin the classes that let the name shrink and break.
      const name = [...tile.querySelectorAll("span")].filter((e) => e.textContent === long).at(-1)!;
      expect([...name.classList]).toEqual(expect.arrayContaining(["min-w-0", "break-words"]));
      expect([...tile.classList]).toContain("basis-32");
      expect([...(name.parentElement as HTMLElement).classList]).toContain("min-w-0");
    } finally {
      delete space.kinds;
      delete space.kindOptions;
    }
  });

  it("offers a server-offered plugin kind by its display name and creates it with an empty config", async () => {
    space.kinds = ["acme.retro", "poker", "standup"];
    space.kindOptions = [
      { kind: "acme.retro", display: "Retrospective", plugin: true, icon_png: "aWNvbg==" },
      { kind: "poker", display: "Planning Poker", plugin: false },
      { kind: "standup", display: "Standup", plugin: false },
    ];
    view = { ...space, sessions: withKindDisplay(space.sessions, "acme.retro", "Retrospective") } as SpaceView;
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, _body?: unknown) => {
      if (method === "POST" && path === "/api/orgs/acme/spaces/platform-team/sessions") return { id: "new-1" };
      return defaultApi(method, path, _body);
    }) as typeof defaultApi);
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      // The room names the plugin kind by its display name, not its id.
      const card = (await screen.findByText("Retro of record", { selector: "[data-live-title]" })).closest("li")!;
      const icon = 'img[src="data:image/png;base64,aWNvbg=="]';
      expect(card.querySelector(icon)?.getAttribute("alt")).toBe("");
      expect(document.querySelector("[data-nav-row] " + icon)).toBeTruthy();
      expect(within(card).getAllByText(/^Retrospective \(plugin\) ·/)).not.toHaveLength(0);
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByRole("radio", { name: "Retrospective (plugin)" }).closest("label")?.querySelector(icon)).toBeTruthy();
      await userEvent.click(dialog.getByRole("radio", { name: "Retrospective (plugin)" }));
      await userEvent.type(dialog.getByLabelText("Title"), "Sprint 12 retro");
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
      await waitFor(() => {
        const create = vi.mocked(api).mock.calls.find(
          ([m, p]) => m === "POST" && String(p).endsWith("/sessions"),
        );
        expect(create?.[2]).toEqual({ kind: "acme.retro", title: "Sprint 12 retro", config: {} });
      });
    } finally {
      delete space.kinds;
      delete space.kindOptions;
      vi.mocked(api).mockImplementation(defaultApi);
    }
  });

  it("offers open voting in the create dialog and says what it changes", async () => {
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: "New room" }));
    const dialog = within(screen.getByRole("dialog"));
    const box = dialog.getByRole("checkbox", { name: /Wait for everyone who has joined/ });
    expect((box as HTMLInputElement).checked).toBe(false);
    // It is not a second reveal switch, and the dialog has to say so.
    expect(dialog.getByText(/waits for/)).toBeTruthy();
  });

  it("posts openVoting true when the create-dialog open-voting toggle is checked", async () => {
    space.kinds = ["poker"];
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, _body?: unknown) => {
      if (path === "/api/me") return me;
      if (path === "/api/auth") return { mode: "open" };
      if (method === "POST" && path === "/api/orgs/acme/spaces/platform-team/sessions") {
        return {
          id: "new-3",
          kind: "poker",
          title: "Sprint open",
          createdAt: "2026-08-18T12:00:00.000Z",
          endedAt: null,
          here: 0,
        };
      }
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as typeof defaultApi);
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const dialog = within(screen.getByRole("dialog"));
      await userEvent.type(dialog.getByLabelText("Title"), "Sprint open");
      await userEvent.click(dialog.getByRole("checkbox", { name: /Wait for everyone who has joined/ }));
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
      await waitFor(() => {
        const create = vi.mocked(api).mock.calls.find(
          ([m, p]) => m === "POST" && String(p).endsWith("/sessions"),
        );
        expect(create?.[2]).toEqual({
          kind: "poker",
          title: "Sprint open",
          config: { deck: "fibonacci", autoReveal: false, openVoting: true, antics: false },
        });
      });
    } finally {
      delete space.kinds;
      vi.mocked(api).mockImplementation(defaultApi);
    }
  });

  it("posts autoReveal true when the create-dialog toggle is checked", async () => {
    space.kinds = ["poker"];
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, _body?: unknown) => {
      if (path === "/api/me") return me;
      if (path === "/api/auth") return { mode: "open" };
      if (method === "POST" && path === "/api/orgs/acme/spaces/platform-team/sessions") {
        return {
          id: "new-2",
          kind: "poker",
          title: "Sprint",
          createdAt: "2026-08-18T12:00:00.000Z",
          endedAt: null,
          here: 0,
        };
      }
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as typeof defaultApi);
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const dialog = within(screen.getByRole("dialog"));
      await userEvent.type(dialog.getByLabelText("Title"), "Sprint on");
      await userEvent.click(dialog.getByRole("checkbox", { name: /Auto-reveal when everyone has voted/ }));
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
      await waitFor(() => {
        const create = vi.mocked(api).mock.calls.find(
          ([m, p]) => m === "POST" && String(p).endsWith("/sessions"),
        );
        expect(create?.[2]).toEqual({
          kind: "poker",
          title: "Sprint on",
          config: { deck: "fibonacci", autoReveal: true, openVoting: false, antics: false },
        });
      });
    } finally {
      delete space.kinds;
      vi.mocked(api).mockImplementation(defaultApi);
    }
  });
});

describe("SpacePage rooms, logbook and History (space.html)", () => {
  const ended = (id: string, kind: string, title: string, endedAt: string, progress: unknown, mins = 48) => ({
    id, kind, title, createdAt: new Date(Date.parse(endedAt) - mins * 60000).toISOString(), endedAt, here: 0,
    lastActivityAt: endedAt, present: [], progress,
  });
  const live = { id: "l1", kind: "poker", title: "Sprint 34 planning", createdAt: "2026-08-18T12:00:00.000Z", endedAt: null, here: 2, lastActivityAt: "2026-08-18T12:00:00.000Z", present: [], progress: null };
  const idle = { id: "i1", kind: "standup", title: "Sprint 34 sizing", createdAt: "2026-08-18T12:00:00.000Z", endedAt: null, here: 0, lastActivityAt: "2026-08-18T12:00:00.000Z", present: [], progress: null };
  const rooms = [
    live,
    idle,
    ended("e1", "poker", "Refinement", "2026-08-18T11:00:00.000Z", { kind: "poker", settled: 7, total: 9 }),
    ended("e2", "standup", "Morning", "2026-08-18T09:30:00.000Z", { kind: "standup", answered: 5, total: 6 }),
    ended("e3", "poker", "Sizing", "2026-08-17T11:00:00.000Z", { kind: "poker", settled: 12, total: 9 }),
    ended("e4", "acme.gone", "Retired kind room", "2026-08-16T11:00:00.000Z", null),
    { ...ended("e5", "poker", "Quick one", "2026-08-15T11:00:00.000Z", { kind: "poker", settled: 1, total: 1 }, 0), canExport: true },
    ended("e6", "standup", "Silent standup", "2026-08-14T09:00:00.000Z", { kind: "standup", answered: 0, total: 4 }),
  ];
  const withRooms = () => ({ ...space, kinds: ["poker", "standup"], sessions: rooms }) as unknown as SpaceView;
  afterEach(() => {
    view = space;
  });

  it("lays the rooms out as Live now cards with Join, idle rows with Join, and an open Logbook table", async () => {
    view = withRooms();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    const head = await within(await screen.findByRole("main")).findByRole("heading", { level: 1, name: "Platform Team" });
    expect(head).toBeTruthy();
    const liveNow = screen.getByRole("region", { name: "Live now" });
    const card = within(liveNow).getByRole("link");
    expect(card.getAttribute("href")).toBe("/session/l1");
    expect(within(card).getByText("Join")).toBeTruthy();
    const idleRow = screen.getByRole("link", { name: /^Sprint 34 sizing.*nobody hereJoin$/ });
    expect(idleRow.getAttribute("href")).toBe("/session/i1");
    // Always visible, no disclosure.
    const logbook = screen.getByRole("table", { name: "Recently ended rooms" });
    expect(logbook.closest("details")).toBeNull();
    // Hand-counted: 4 rows shown of the 6 ended rooms; the 2 open rooms are not counted.
    expect(within(logbook).getAllByRole("row")).toHaveLength(5);
    expect(screen.getByRole("link", { name: "All 6 ended rooms" }).getAttribute("href")).toBe("/o/acme/s/platform-team?state=history");
  });

  it("says how long a room ran in minutes, then hours, then days", async () => {
    const ran = (id: string, endedAt: string) => ({ id, kind: "poker", title: id, createdAt: "2026-03-01T09:00:00Z", endedAt, here: 0, present: [] });
    // Hand-computed from 09:00 on March 1: 59 min, 90 min, 24 h, 48 h (2 d).
    view = { ...space, sessions: [ran("short", "2026-03-01T09:59:00Z"), ran("long", "2026-03-01T10:30:00Z"), ran("day", "2026-03-02T09:00:00Z"), ran("days", "2026-03-03T09:00:00Z")] } as unknown as SpaceView;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team?state=history", path: "/o/:org/s/:slug" });
    const table = await screen.findByRole("table", { name: "Ended rooms" });
    const ranFor = (t: string) => within(table).getByRole("link", { name: t }).closest("tr")!.textContent;
    expect(ranFor("short")).toContain("· 59 min");
    expect(ranFor("long")).toContain("· 1 h 30 min");
    expect(ranFor("day")).toContain("· 24 h");
    expect(ranFor("days")).toContain("· 2 d");
  });

  it("states each outcome with its unit and draws agreement as a labeled, clamped bar", async () => {
    view = withRooms();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    const logbook = await screen.findByRole("table", { name: "Recently ended rooms" });
    const rowOf = (t: string) => within(logbook).getByRole("link", { name: t }).closest("tr")!;
    expect(rowOf("Refinement").textContent).toContain("9 stories");
    expect(rowOf("Refinement").textContent).toContain("48 min");
    expect(rowOf("Morning").textContent).toContain("5 spoke");
    expect(rowOf("Retired kind room").textContent).toContain("–");
    // 7 of 9 is 78%; 12 of 9 cannot be drawn past the end: 100%.
    const bar = (t: string) => (rowOf(t).querySelector("[data-hide-sm] [data-ratio] i") as HTMLElement).style.width;
    expect(within(rowOf("Refinement")).getAllByText("7 of 9 settled")).toHaveLength(2);
    expect(bar("Refinement")).toBe("78%");
    expect(bar("Sizing")).toBe("100%");
    expect(within(logbook).getByRole("link", { name: "Refinement" }).getAttribute("href")).toBe("/session/e1");
  });

  it("filters History by kind and search, links each row, and runs a room again", async () => {
    view = withRooms();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team?state=history", path: "/o/:org/s/:slug" });
    const table = await screen.findByRole("table", { name: "Ended rooms" });
    expect(screen.getByRole("heading", { level: 1, name: "History" })).toBeTruthy();
    expect(screen.getByText("6 ended rooms")).toBeTruthy();
    const titles = () => within(screen.getByRole("table", { name: "Ended rooms" })).getAllByRole("link").map((a) => a.textContent);
    expect(titles()).toEqual(["Refinement", "Morning", "Sizing", "Retired kind room", "Quick one", "Silent standup"]);
    expect(within(table).getByRole("link", { name: "Sizing" }).getAttribute("href")).toBe("/session/e3");
    // Nobody answered: no "0 spoke", just the dash.
    expect(within(table).getByRole("link", { name: "Silent standup" }).closest("tr")!.querySelector("[data-outcome-none]")).toBeTruthy();
    const kinds = within(screen.getByRole("group", { name: "Kind" }));
    await userEvent.click(kinds.getByRole("button", { name: "Poker" }));
    expect(titles()).toEqual(["Refinement", "Sizing", "Quick one"]);
    expect(screen.getByText("3 of 6 ended rooms")).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Search ended rooms"), "siz");
    expect(titles()).toEqual(["Sizing"]);
    await userEvent.click(screen.getByRole("button", { name: /^Actions for Sizing/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Run again" }));
    const dialog = await screen.findByRole("dialog", { name: "New poker room" });
    expect((within(dialog).getByLabelText("Title") as HTMLInputElement).value).toBe("Sizing");
  });

  it("says 1 story, floors a room's run to 1 min, and offers CSV only where export is allowed", async () => {
    view = withRooms();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team?state=history", path: "/o/:org/s/:slug" });
    const table = await screen.findByRole("table", { name: "Ended rooms" });
    const row = within(table).getByRole("link", { name: "Quick one" }).closest("tr")!;
    expect(row.querySelector("[data-outcome]")!.parentElement!.textContent).toBe("1 story");
    // Opened and closed in the same instant: still "1 min", never "0 min".
    expect(row.textContent).toContain("· 1 min");
    await userEvent.click(within(row).getByRole("button", { name: /^Actions for Quick one/ }));
    expect(screen.getByRole("menuitem", { name: "Download CSV" }).getAttribute("href")).toBe("/api/sessions/e5/export.csv");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: /^Actions for Sizing/ }));
    expect(screen.queryByRole("menuitem", { name: "Download CSV" })).toBeNull();
  });

  it("offers Run again only for a kind the space can still start", async () => {
    view = withRooms();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team?state=history", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: /^Actions for Retired kind room/ }));
    expect(screen.getByRole("menuitem", { name: "View summary" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Run again" })).toBeNull();
  });

  it("goes back from History to the space page", async () => {
    view = withRooms();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team?state=history", path: "/o/:org/s/:slug" });
    const back = await screen.findByRole("link", { name: "Platform Team" });
    expect(back.getAttribute("href")).toBe("/o/acme/s/platform-team");
    await userEvent.click(back);
    expect(await within(await screen.findByRole("main")).findByRole("heading", { level: 1, name: "Platform Team" })).toBeTruthy();
  });

  it("shows the one invite link, join code built in, in the header popover", async () => {
    view = { ...withRooms(), protected: true, passcode: "TEAM49" } as SpaceView;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    expect(screen.queryByTestId("invite-strip")).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    expect((screen.getByLabelText(/^Invite link/) as HTMLInputElement).value).toBe(`${window.location.origin}/o/acme/s/platform-team#c=TEAM49`);
  });
});

describe("SpacePage invite strip", () => {
  const protectedSpace = { ...space, protected: true, passcode: "TEAM49" } as SpaceView;

  function clipboard() {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    return writeText;
  }

  afterEach(() => {
    view = space;
  });

  // The passcode rides in the fragment so the link is the whole invite, and
  // so it never reaches the server or a Referer header on the way in.
  it("copies a one-click invite, with the passcode in the fragment", async () => {
    view = protectedSpace;
    const writeText = clipboard();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });

    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy invite link" }));

    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/o/acme/s/platform-team#c=TEAM49`,
    );
    expect(screen.getByText("Invite link copied — it seats them in one click")).toBeTruthy();
  });

  it("says so instead of claiming success when the clipboard refuses", async () => {
    view = protectedSpace;
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: {
        writeText: vi.fn(async () => {
          throw new Error("denied");
        }),
      },
      configurable: true,
    });
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });

    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy invite link" }));

    expect(await screen.findByText("Could not copy — copy it by hand.")).toBeTruthy();
    expect(screen.queryByText(/Invite link copied/)).toBe(null);
  });

  it("copies the bare link when the space is open", async () => {
    view = { ...space, protected: false, passcode: undefined } as SpaceView;
    const writeText = clipboard();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });

    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy invite link" }));

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/o/acme/s/platform-team`);
    expect(screen.getByText("Invite link copied — it seats them in one click")).toBeTruthy();
  });

  it("copies the bare passcode on its own, and says what the link button carries", async () => {
    view = protectedSpace;
    const writeText = clipboard();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });

    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    const strip = within(await screen.findByTestId("invite-strip"));
    expect(strip.getByRole("button", { name: "Copy invite link" }).getAttribute("title")).toMatch(/join code/i);
    await userEvent.click(strip.getByRole("button", { name: /^Copy join code/ }));
    expect(writeText).toHaveBeenCalledWith("TEAM49");
  });

  it("offers no passcode caption or button on an open space", async () => {
    view = { ...space, protected: false, passcode: undefined } as SpaceView;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });

    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    const strip = within(await screen.findByTestId("invite-strip"));
    expect(strip.queryByText(/Send the link/)).toBe(null);
    expect(strip.queryByRole("button", { name: /^Copy join code/ })).toBe(null);
  });
});

// The landing list is ordered by when you last opened a space, and the space
// read is a plain GET that must not write. The page therefore says "I opened
// this" out loud, and only when it is actually looking at a space it belongs
// to.
describe("SpacePage last-opened stamp", () => {
  afterEach(() => {
    view = space;
  });

  // Routed for real, so the stamp has to name the slug from the URL rather
  // than an empty string.
  const routed = (
    <Routes>
      <Route path="/o/:org/s/:slug" element={<SpacePage />} />
    </Routes>
  );

  it("posts the stamp once for a member", async () => {
    const { api } = await import("../lib/api");
    view = paddedSpace();
    renderApp(routed, { route: "/o/acme/s/platform-team" });
    await screen.findAllByText("Sprint 12 grooming");

    const stamps = () =>
      vi.mocked(api).mock.calls.filter(([, path]) => path === "/api/orgs/acme/spaces/platform-team/seen");
    expect(stamps().length).toBe(1);
    expect(stamps()[0][0]).toBe("POST");

    // Opening a space is one visit however many times the page re-renders.
    // Driving real re-renders is what makes "once" an assertion rather than
    // an artifact of the harness rendering once and stopping: an effect with
    // no dependency array would fire again on each of these.
    await userEvent.type(screen.getByLabelText("Find a room"), "spr");
    await userEvent.clear(screen.getByLabelText("Find a room"));
    expect(stamps().length).toBe(1);
  });

  it("does not stamp a space the visitor is not a member of", async () => {
    const { api } = await import("../lib/api");
    vi.mocked(api).mockClear();
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team" });
    await screen.findByText("Platform Team");

    expect(
      vi.mocked(api).mock.calls.some(([, path]) => path.endsWith("/seen")),
    ).toBe(false);
  });
});

describe("SpacePage session badge", () => {
  afterEach(() => {
    view = space;
    failSpace = false;
    vi.useRealTimers();
  });

  // A room's whole entry in the main column — the table card for a live
  // room, the list row otherwise — found by its title.
  function row(title: string) {
    // The sidebar lists the same sessions, so scope to the main column first.
    const main = within(screen.getByRole("main"));
    return within(main.getByText(title).closest("li")!);
  }

  it("counts the people in each session rather than calling every open one live", async () => {
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await findSessionsHeading();

    // A busy session says how many, and never the old word.
    expect(row("Sprint 12 grooming").getByText(/· 3 here$/)).toBeTruthy();
    expect(row("Sprint 12 grooming").queryByText("live")).toBe(null);
    // One person is still a count, not a special case.
    expect(row("Retro of record").getByText(/· 1 here$/)).toBeTruthy();
    // An open session nobody is in is quiet — no count, not "live".
    expect(row("Daily").queryByText(/\d here/)).toBe(null);
    expect(row("Daily").queryByText("live")).toBe(null);
    // Ended beats any count: it goes to the logbook, never to the table.
    expect(within(screen.getByRole("main")).getByText("Pokerful planning").closest("table")).toBeTruthy();
    expect(within(screen.getByRole("main")).getByText("Pokerful planning").closest("tr")!.textContent).not.toMatch(/here/);
  });

  it("re-reads the space on a timer, so the count does not freeze at page load", async () => {
    // Call history survives between tests in this file, so the count has to
    // start from a clean slate rather than from whatever ran before.
    vi.mocked(api).mockClear();
    vi.useFakeTimers();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    // findBy* is off the table under fake timers — its polling runs on the
    // clock the test is holding still. Advance instead, well short of the
    // poll interval, to let the first read settle.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spaceReads()).toBe(1);

    // The interval is armed once the first read settles, so land just past
    // 30s from there rather than exactly on the boundary.
    await vi.advanceTimersByTimeAsync(30_100);
    // Presence ages out after ~100s. A page that reads once shows a count
    // that is wrong within two minutes and stays wrong.
    expect(spaceReads()).toBe(2);
  });

  it("keeps the page up when a background refresh fails", async () => {
    vi.useFakeTimers();
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(within(screen.getByRole("main")).getByRole("heading", { level: 1 })).toBeTruthy();

    // One flaky response — a deploy, a proxy hiccup, a single 5xx. The cached
    // space is still perfectly good, so the dead-end screen must not appear.
    failSpace = true;
    await vi.advanceTimersByTimeAsync(30_000);

    expect(screen.queryByText("No space here, or it isn't open to you.")).toBe(null);
    expect(within(screen.getByRole("main")).getByRole("heading", { level: 1 })).toBeTruthy();
    expect(row("Sprint 12 grooming").getByText(/· 3 here$/)).toBeTruthy();
  });

  it("offers a read retry when the first request fails", async () => {
    failSpace = true;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to your spaces" }).getAttribute("href")).toBe("/");
  });

  it("says the table is still loading, and offers a reload, when the first read stalls", async () => {
    vi.useFakeTimers();
    stallSpace = true;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(screen.queryByRole("button", { name: "Reload" })).toBe(null);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByText(/still loading/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });
});

// spaceReads counts reads of the space itself. The "seen" POST rides the same
// prefix and must not be mistaken for a refresh, and the page is rendered
// without a Route here, so the slug in the path is empty. The panels hanging
// off the page read their own sub-resources under the same prefix; those are
// not the space, so they are excluded by suffix rather than counted as one.
function spaceReads(): number {
  return vi
    .mocked(api)
    .mock.calls.filter(
      (c) =>
        c[0] === "GET" &&
        String(c[1]).startsWith("/api/orgs/acme/spaces/") &&
        !/\/kudos(\?waiting=1)?$/.test(String(c[1])) &&
        !String(c[1]).endsWith("/decks") &&
        !String(c[1]).endsWith("/standup-trend"),
    ).length;
}

// kudosReads counts reads of the kudos panel specifically — spaceReads above
// excludes /kudos on purpose, so nothing else in this file would notice the
// wall over-polling.
function kudosReads(): number {
  return vi
    .mocked(api)
    .mock.calls.filter((c) => c[0] === "GET" && String(c[1]).endsWith("/kudos")).length;
}

/**
 * Renaming and deleting, from the space down to one room. The controls are a
 * courtesy — the server enforces the same owner rule — so what is asserted
 * here is that the right request goes out and that a member is not shown a
 * button that would only earn them a 403.
 */
describe("SpacePage room admin", () => {
  const owned = {
    ...space,
    members: [{ userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false, role: "owner" }],
  } as unknown as SpaceView;
  const asMember = {
    ...space,
    members: [{ userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false, role: "member" }],
  } as unknown as SpaceView;

  const calls = () => (api as unknown as { mock: { calls: unknown[][] } }).mock.calls;

  afterEach(() => {
    view = space;
  });

  it("offers nothing to manage to a plain member", async () => {
    view = asMember;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await findSessionsHeading();
    // The settings route is where renaming and deleting live now, and a
    // member is not pointed at it.
    expect(screen.queryByRole("link", { name: "Space settings" })).toBe(null);
    await userEvent.click(screen.getByRole("button", { name: /^Actions for Pokerful planning/ }));
    expect(screen.getByRole("menuitem", { name: "View summary" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Rename or delete…" })).toBe(null);
  });

  it("gives an owner ⋯ on live, idle and ended rooms, and a member none on open rooms", async () => {
    view = owned;
    const r = renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    for (const t of ["Sprint 12 grooming", "Daily", "Pokerful planning"]) {
      await userEvent.click(await screen.findByRole("button", { name: new RegExp(`^Actions for ${t}`) }));
      expect(screen.getByRole("menuitem", { name: "Rename or delete…" })).toBeTruthy();
      await userEvent.keyboard("{Escape}");
    }
    // Join stays the card's own action.
    expect(screen.getByRole("link", { name: /^Daily.*nobody hereJoin$/ }).getAttribute("href")).toBe("/session/s2");
    r.unmount();
    view = asMember;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findByRole("button", { name: /^Actions for Pokerful planning/ });
    expect(screen.queryByRole("button", { name: /^Actions for Sprint 12 grooming/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Actions for Daily/ })).toBeNull();
  });

  it("offers Rename or delete in History to an owner and not to a member", async () => {
    view = owned;
    const r = renderApp(<SpacePage />, { route: "/o/acme/s/platform-team?state=history", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: /^Actions for Pokerful planning/ }));
    expect(screen.getByRole("menuitem", { name: "Rename or delete…" })).toBeTruthy();
    r.unmount();
    view = asMember;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team?state=history", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: /^Actions for Pokerful planning/ }));
    expect(screen.queryByRole("menuitem", { name: "Rename or delete…" })).toBeNull();
  });

  it("renames one room through its manage dialog", async () => {
    view = owned;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: /^Actions for Pokerful planning/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename or delete…" }));

    const field = screen.getByRole("textbox", { name: "Room name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Sprint 13 grooming");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Rename" }));

    expect(calls()).toContainEqual([
      "PATCH",
      "/api/orgs/acme/spaces/platform-team/sessions/s4",
      { title: "Sprint 13 grooming" },
    ]);
  });

  it("sends one rename while pending and allows retry after a refusal", async () => {
    view = owned;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: /^Actions for Pokerful planning/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename or delete…" }));

    const dialog = screen.getByRole("dialog");
    const field = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Room name" });
    const rename = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Rename" });
    const form = rename.form;
    if (!form) throw new Error("Rename button must submit a form");
    await userEvent.clear(field);
    await userEvent.type(field, "Sprint 13 grooming");

    let refuseRename!: (reason: Error) => void;
    const pending = new Promise<never>((_, reject) => { refuseRename = reject; });
    vi.mocked(api).mockImplementationOnce(() => pending);
    const writes = () => calls().filter(([method, path]) =>
      method === "PATCH" && path === "/api/orgs/acme/spaces/platform-team/sessions/s4",
    );

    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(writes()).toHaveLength(1);
    expect(rename.disabled).toBe(true);

    await act(async () => {
      refuseRename(new ApiError(409, "That title was refused"));
    });
    expect((await within(dialog).findByRole("alert")).textContent).toBe("That title was refused");
    expect(field.value).toBe("Sprint 13 grooming");
    expect(rename.disabled).toBe(false);
    await userEvent.click(rename);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes()).toHaveLength(2);
  });

  it("holds a pending rename across reopening and keeps a newer room dialog open", async () => {
    view = owned;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });

    async function openRoom(name: RegExp) {
      await userEvent.click(await screen.findByRole("button", { name }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Rename or delete…" }));
      return screen.getByRole("dialog");
    }

    const first = await openRoom(/^Actions for Pokerful planning/);
    const firstTitle = within(first).getByRole("textbox", { name: "Room name" });
    await userEvent.clear(firstTitle);
    await userEvent.type(firstTitle, "New planning title");
    let confirmRename!: () => void;
    const pending = new Promise<void>((resolve) => { confirmRename = resolve; });
    vi.mocked(api).mockImplementationOnce(() => pending);
    const writes = () => calls().filter(([method, path]) =>
      method === "PATCH" && path === "/api/orgs/acme/spaces/platform-team/sessions/s4",
    );
    await userEvent.click(within(first).getByRole("button", { name: "Rename" }));
    expect(writes()).toHaveLength(1);
    await userEvent.click(within(first).getByRole("button", { name: "Close" }));

    const reopened = await openRoom(/^Actions for Pokerful planning/);
    const reopenedTitle = within(reopened).getByRole("textbox", { name: "Room name" });
    await userEvent.clear(reopenedTitle);
    await userEvent.type(reopenedTitle, "Another planning title");
    const rename = within(reopened).getByRole<HTMLButtonElement>("button", { name: "Rename" });
    const form = rename.form;
    if (!form) throw new Error("Rename button must submit a form");
    fireEvent.submit(form);
    expect(writes()).toHaveLength(1);
    expect(rename.disabled).toBe(true);
    expect(within(reopened).getByRole<HTMLButtonElement>("button", { name: "Delete this room…" }).disabled).toBe(true);
    await userEvent.click(within(reopened).getByRole("button", { name: "Close" }));

    const newer = await openRoom(/^Actions for Sprint 12 grooming/);
    await act(async () => { confirmRename(); });
    expect(await screen.findByText("Room renamed")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Rename or delete Sprint 12 grooming" })).toBe(newer);
  });

  it("deletes one room behind a second click, and says who it affects", async () => {
    view = owned;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: /^Actions for Pokerful planning/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename or delete…" }));

    // The entry point is quiet; red waits for the confirming step.
    const entry = screen.getByRole("button", { name: "Delete this room…" });
    expect(entry.classList.contains("tt-btn-danger")).toBe(false);
    await userEvent.click(entry);
    const confirm = screen.getByRole("dialog", { name: "Delete Pokerful planning?" });
    expect(confirm.textContent).toMatch(/for everyone\. It cannot be undone/);
    const go = within(confirm).getByRole("button", { name: "Delete for everyone" });
    expect(go.classList.contains("tt-btn-danger")).toBe(true);
    expect(calls()).not.toContainEqual(["DELETE", "/api/orgs/acme/spaces/platform-team/sessions/s4"]);
    await userEvent.click(go);

    expect(calls()).toContainEqual(["DELETE", "/api/orgs/acme/spaces/platform-team/sessions/s4"]);
  });

  it("hands focus back to Delete this room… when the confirm is canceled", async () => {
    view = owned;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: /^Actions for Pokerful planning/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename or delete…" }));
    const entry = screen.getByRole("button", { name: "Delete this room…" });
    await userEvent.click(entry);
    await userEvent.click(within(screen.getByRole("dialog", { name: "Delete Pokerful planning?" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(entry));
  });

  it("Escape on the delete confirm closes only the confirm", async () => {
    view = owned;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: /^Actions for Pokerful planning/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename or delete…" }));
    const entry = screen.getByRole("button", { name: "Delete this room…" });
    await userEvent.click(entry);
    const confirm = screen.getByRole("dialog", { name: "Delete Pokerful planning?" });
    confirm.dispatchEvent(new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete Pokerful planning?" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Rename or delete Pokerful planning" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(entry));
  });
});

/**
 * A copied invite carries the passcode in the URL fragment, so opening it is
 * the whole join. The fragment is wiped from the address bar on the way in:
 * it must not survive into a bookmark, the back button, or a screenshot.
 */
describe("SpacePage invite links", () => {
  const locked = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
  // Routed, because the join path comes from the URL parameter rather than
  // from the space payload.
  const routed = (
    <Routes>
      <Route path="/o/:org/s/:slug" element={<SpacePage />} />
    </Routes>
  );

  afterEach(() => {
    view = space;
    window.history.replaceState(null, "", "/");
    sessionStorage.clear();
  });

  // The round trip, not just the prefix: lib/invite mints the URL, the browser
  // is put at it, and takeInviteCode reads the code back out. Asserting the
  // path alone would pass on a link whose fragment the org prefix had eaten,
  // and a fragment never reaches the server, so nothing else would notice.
  it("seats someone from a link this build itself minted", async () => {
    view = locked;
    const minted = inviteLink("acme", "platform-team", "TEAM49");
    expect(minted).toBe(`${window.location.origin}/o/acme/s/platform-team#c=TEAM49`);
    window.history.replaceState(null, "", minted.slice(window.location.origin.length));
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    await screen.findByText("Platform Team");
    const joins = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
      ([, path]) => path === "/api/orgs/acme/spaces/platform-team/join",
    );
    expect(joins).toContainEqual([
      "POST",
      "/api/orgs/acme/spaces/platform-team/join",
      { passcode: "TEAM49" },
    ]);
  });

  it("joins with the passcode from the fragment, then wipes it", async () => {
    view = locked;
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    await screen.findByText("Platform Team");
    const joins = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
      ([, path]) => path === "/api/orgs/acme/spaces/platform-team/join",
    );
    expect(joins).toContainEqual(["POST", "/api/orgs/acme/spaces/platform-team/join", { passcode: "TEAM49" }]);
    expect(window.location.hash).toBe("");
  });

  // The join must fire once, not once per render. Without the autoJoined
  // guard the effect re-fires on every re-render and hammers the throttled
  // join endpoint; a toContainEqual assertion alone would not notice.
  it("attempts the invite join exactly once across re-renders", async () => {
    view = locked;
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    const before = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    const { rerender } = renderApp(routed, { route: "/o/acme/s/platform-team" });

    await screen.findByText("Platform Team");
    rerender(routed);
    rerender(routed);
    await waitFor(() =>
      expect(
        (api as unknown as { mock: { calls: unknown[][] } }).mock.calls
          .slice(before)
          .filter(([, path]) => path === "/api/orgs/acme/spaces/platform-team/join"),
      ).toHaveLength(1),
    );
  });

  // A placeholder vanishes the moment someone types; a visible label does not.
  it("labels the passcode field with visible text, not an aria-label alone", async () => {
    view = locked;
    window.history.replaceState(null, "", "/o/acme/s/platform-team");
    renderApp(routed, { route: "/o/acme/s/platform-team" });
    const group = await screen.findByRole("group", { name: "Join code" });
    expect(group.hasAttribute("aria-label")).toBe(false);
    expect(document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent).toBe("Join code");
  });

  // tabletop.css only styles inside the scope; outside it the gate drew bare.
  it("draws the passcode gate inside the Tabletop scope", async () => {
    view = locked;
    window.history.replaceState(null, "", "/o/acme/s/platform-team");
    renderApp(routed, { route: "/o/acme/s/platform-team" });
    const input = await screen.findByRole("textbox", { name: "Character 1 of 8" });
    expect(input.closest('[data-world="tabletop"]')).not.toBeNull();
  });

  it("tells a visitor to an open space that the name comes next", async () => {
    // A visitor with no name yet: only they are told a name comes next.
    vi.mocked(api).mockImplementation(strangerish(vi.mocked(api).getMockImplementation()! as typeof api));
    view = { slug: "platform-team", name: "Platform Team", protected: false } as SpaceView;
    window.history.replaceState(null, "", "/o/acme/s/platform-team");
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    expect(await screen.findByText(/You'll pick a display name next — no account needed/)).toBeTruthy();
  });

  it("leaves the gate up, and joins nothing, for a link with no code", async () => {
    // A visitor with no name yet: only they are told a name comes next.
    vi.mocked(api).mockImplementation(strangerish(vi.mocked(api).getMockImplementation()! as typeof api));
    view = locked;
    window.history.replaceState(null, "", "/o/acme/s/platform-team");
    // The mock accumulates across this file, so only the calls this render
    // makes are counted.
    const before = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    expect(await screen.findByLabelText("Join code")).toBeTruthy();
    // Passcode first, name second: the gate must not ask for a name up front.
    expect(screen.getByText(/Enter the join code from your teammate\./)).toBeTruthy();
    expect(await screen.findByText(/You'll pick a display name next/)).toBeTruthy();
    const joins = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .slice(before)
      .filter(([, path]) => path === "/api/orgs/acme/spaces/platform-team/join");
    expect(joins).toHaveLength(0);
  });
});

/**
 * Under an identity provider, taking a seat is a full-page trip to the provider
 * and back, and `next` is built from the path and query alone — the fragment
 * does not survive it. Because the fragment has already been wiped by then, a
 * lost invite strands the visitor at the passcode gate with nothing left to
 * type, so something is parked in sessionStorage for exactly one round trip.
 *
 * That something is never the passcode. The code is traded first for an opaque
 * server-issued handle — single use, five minutes, one space — and the handle
 * is what waits.
 */
describe("SpacePage invite links across a sign-in round trip", () => {
  const locked = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
  const routed = (
    <Routes>
      <Route path="/o/:org/s/:slug" element={<SpacePage />} />
    </Routes>
  );

  // The module mock is shared by the whole file, so anything that swaps its
  // implementation has to put the default back — a restoreAllMocks() here
  // leaves `api` returning undefined for every later test in the file.
  const defaultApi = vi.mocked(api).getMockImplementation()!;

  afterEach(() => {
    view = space;
    window.history.replaceState(null, "", "/");
    sessionStorage.clear();
    vi.mocked(api).mockImplementation(defaultApi);
    vi.restoreAllMocks();
  });

  it("parks a minted handle, and never the passcode, when the visitor has no identity yet", async () => {
    view = locked;
    // No identity, and a provider: the gate that follows is a full-page
    // navigation, which is the case the parking exists for.
    const seen: unknown[][] = [];
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      seen.push([method, path, body]);
      if (path === "/api/me") throw new ApiError(401, "unauthorized");
      if (path === "/api/auth") return { mode: "oidc" };
      if (path === "/api/orgs/acme/spaces/platform-team/invite") return { handle: "HANDLE-1" };
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    await screen.findByText("Platform Team");
    await waitFor(() => expect(sessionStorage.getItem("parley:pending-invite")).toBeTruthy());
    // The code was spent at the mint door, where the server checks it exactly
    // as the join door does.
    expect(seen).toContainEqual(["POST", "/api/orgs/acme/spaces/platform-team/invite", { passcode: "TEAM49" }]);
    const raw = sessionStorage.getItem("parley:pending-invite")!;
    const parked = JSON.parse(raw);
    expect(parked.handle).toBe("HANDLE-1");
    expect(parked.org).toBe("acme");
    expect(parked.slug).toBe("platform-team");
    // The whole point: the door code itself is nowhere in storage.
    expect(raw).not.toContain("TEAM49");
    expect(parked.code).toBeUndefined();
    // And it is out of the address bar already — the whole point of the wipe.
    expect(window.location.hash).toBe("");
  });

  // The two reads race on a real network. When "nobody is signed in" lands
  // before "this server uses a provider", the invite must wait for the second
  // answer: deciding early skips the mint, and the code is already wiped.
  it("parks the handle when the sign-in mode answers after the session read", async () => {
    view = locked;
    let answerMode!: (v: { mode: "oidc" }) => void;
    const mode = new Promise<{ mode: "oidc" }>((resolve) => (answerMode = resolve));
    const seen: unknown[][] = [];
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      seen.push([method, path, body]);
      if (path === "/api/me") throw new ApiError(401, "unauthorized");
      if (path === "/api/auth") return mode;
      if (path === "/api/orgs/acme/spaces/platform-team/invite") return { handle: "HANDLE-1" };
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    await screen.findByText("Platform Team");
    await waitFor(() => expect(window.location.hash).toBe(""));
    answerMode({ mode: "oidc" });

    expect(await screen.findByText("Sign in to join Platform Team")).toBeTruthy();
    await waitFor(() =>
      expect(JSON.parse(sessionStorage.getItem("parley:pending-invite") ?? "{}").handle).toBe("HANDLE-1"),
    );
    expect(seen).toContainEqual(["POST", "/api/orgs/acme/spaces/platform-team/invite", { passcode: "TEAM49" }]);
    expect(sessionStorage.getItem("parley:pending-invite")).not.toContain("TEAM49");
  });

  // A failed mode read is not "no provider": the code is already out of the
  // address bar, so parking a handle is the only way it survives.
  it("parks the handle when the sign-in mode cannot be read", async () => {
    view = locked;
    vi.mocked(api).mockImplementation((async (_method: string, path: string) => {
      if (path === "/api/me") throw new ApiError(401, "unauthorized");
      if (path === "/api/auth") throw new Error("auth read failed");
      if (path === "/api/orgs/acme/spaces/platform-team/invite") return { handle: "HANDLE-1" };
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    await screen.findByText("Platform Team");
    await waitFor(() =>
      expect(JSON.parse(sessionStorage.getItem("parley:pending-invite") ?? "{}").handle).toBe("HANDLE-1"),
    );
    expect(sessionStorage.getItem("parley:pending-invite")).not.toContain("TEAM49");
  });

  // A wrong code mints nothing, so there is nothing to park: the mint door
  // refuses it exactly as the join door would.
  it("parks nothing when the passcode is refused at the mint door", async () => {
    view = locked;
    vi.mocked(api).mockImplementation((async (_m: string, path: string) => {
      if (path === "/api/me") throw new ApiError(401, "unauthorized");
      if (path === "/api/auth") return { mode: "oidc" };
      if (path.endsWith("/invite")) throw new ApiError(403, "wrong code", undefined, undefined, { code: "join_code_mismatch" });
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=WRONG1");
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    expect(await screen.findByText("This invite link is out of date")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sessionStorage.getItem("parley:pending-invite")).toBeNull();
  });

  it("retries transient preparation only on request and warns before sign-in if storage is blocked", async () => {
    view = locked;
    let attempts = 0;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me") throw new ApiError(401, "unauthorized");
      if (path === "/api/auth") return { mode: "oidc" };
      if (path.endsWith("/invite")) {
        if (++attempts === 1) throw new ApiError(503, "offline");
        return { handle: "retry" };
      }
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    renderApp(routed, { route: "/o/acme/s/platform-team" });
    const retry = await screen.findByRole("button", { name: "Retry invite" });
    expect(attempts).toBe(1);
    await userEvent.click(retry);
    expect(await screen.findByText(/Open the original link again after signing in/)).toBeTruthy();
    expect(attempts).toBe(2);
    expect(sessionStorage.getItem("parley:pending-invite")).toBeNull();
  });

  it("resumes an open-mode invitation after reload without retaining the passcode", async () => {
    view = locked;
    vi.mocked(api).mockImplementation((async (_method: string, path: string) => {
      if (path === "/api/me") throw new ApiError(401, "unauthorized");
      if (path === "/api/auth") return { mode: "open" };
      if (path.endsWith("/invite")) return { handle: "fresh" };
      return view;
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    const first = renderApp(routed, { route: "/o/acme/s/platform-team" });
    await screen.findByRole("dialog");
    const record = sessionStorage.getItem("parley:pending-invite")!;
    expect(record).toContain("fresh");
    expect(record).not.toContain("TEAM49");
    first.unmount();
    renderApp(routed, { route: "/o/acme/s/platform-team" });
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(await screen.findByRole("button", { name: "Continue with your invite" })).toBe(document.activeElement);
    expect(screen.queryByLabelText("Join code")).toBeNull();
    expect(sessionStorage.getItem("parley:pending-invite")).toBe(record);
  });

  it("joins with the parked handle on the way back, with no fragment left", async () => {
    view = locked;
    sessionStorage.setItem(
      "parley:pending-invite",
      JSON.stringify({ handle: "HANDLE-1", org: "acme", slug: "platform-team", at: Date.now() }),
    );
    // Back from the provider: same path, no fragment, and now signed in.
    window.history.replaceState(null, "", "/o/acme/s/platform-team");
    const before = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    await screen.findByText("Platform Team");
    await waitFor(() =>
      expect(
        (api as unknown as { mock: { calls: unknown[][] } }).mock.calls
          .slice(before)
          .filter(([, path]) => path === "/api/orgs/acme/spaces/platform-team/join"),
      ).toContainEqual(["POST", "/api/orgs/acme/spaces/platform-team/join", { handle: "HANDLE-1" }]),
    );
    // One attempt only: a refused invite must land on the gate, not loop.
    expect(sessionStorage.getItem("parley:pending-invite")).toBeNull();
  });

  // Slugs are unique inside an org, not across the instance: two orgs can each
  // have a "platform-team". A handle parked for one must not be spent — and
  // burned — against the other's space of the same name.
  it("will not spend a handle parked for the same slug in another org", async () => {
    view = locked;
    sessionStorage.setItem(
      "parley:pending-invite",
      JSON.stringify({ handle: "HANDLE-1", org: "globex", slug: "platform-team", at: Date.now() }),
    );
    window.history.replaceState(null, "", "/o/acme/s/platform-team");
    const before = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    expect(await screen.findByLabelText("Join code")).toBeTruthy();
    expect(
      (api as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .slice(before)
        .filter(([, path]) => path === "/api/orgs/acme/spaces/platform-team/join"),
    ).toHaveLength(0);
  });

  it("will not spend a handle parked for a different space", async () => {
    view = locked;
    sessionStorage.setItem(
      "parley:pending-invite",
      JSON.stringify({ handle: "HANDLE-OTHER", org: "acme", slug: "another-team", at: Date.now() }),
    );
    window.history.replaceState(null, "", "/o/acme/s/platform-team");
    const before = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    expect(await screen.findByLabelText("Join code")).toBeTruthy();
    expect(
      (api as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .slice(before)
        .filter(([, path]) => path === "/api/orgs/acme/spaces/platform-team/join"),
    ).toHaveLength(0);
  });

  it("ignores a handle parked longer than a sign-in trip could take", async () => {
    view = locked;
    sessionStorage.setItem(
      "parley:pending-invite",
      JSON.stringify({
        handle: "HANDLE-1",
        org: "acme",
        slug: "platform-team",
        at: Date.now() - 5 * 60 * 1000,
      }),
    );
    window.history.replaceState(null, "", "/o/acme/s/platform-team");
    const before = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    expect(await screen.findByText(/This invite timed out/)).toBeTruthy();
    expect(sessionStorage.getItem("parley:pending-invite")).toBeNull();
    expect(await screen.findByLabelText("Join code")).toBeTruthy();
    expect(
      (api as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .slice(before)
        .filter(([, path]) => path === "/api/orgs/acme/spaces/platform-team/join"),
    ).toHaveLength(0);
  });

  // Storage can be unavailable — a locked-down browser, or a runner started
  // with webstorage off. The invite must degrade to the gate, not crash.
  it("still renders the gate when sessionStorage throws", async () => {
    view = locked;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    window.history.replaceState(null, "", "/o/acme/s/platform-team");
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    expect(await screen.findByLabelText("Join code")).toBeTruthy();
  });
});

// `GET /api/me` now succeeds for a link guest too (they hold an identity, just
// bound to a different room). Reusing that identity to join *this* space would
// be treating "a successful /api/me" as "a full account" again, the same
// mistake as the space list on Landing — so a guest here goes through the
// name gate exactly like a signed-out visitor, never straight to a join.
describe("SpacePage invite links, a link guest", () => {
  const locked = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
  const routed = (
    <Routes>
      <Route path="/o/:org/s/:slug" element={<SpacePage />} />
    </Routes>
  );

  const defaultApi = vi.mocked(api).getMockImplementation()!;

  afterEach(() => {
    view = space;
    window.history.replaceState(null, "", "/");
    sessionStorage.clear();
    vi.mocked(api).mockImplementation(defaultApi);
    vi.restoreAllMocks();
  });

  it("does not join with a guest identity bound to a different room", async () => {
    view = locked;
    vi.mocked(api).mockImplementation((async (_m: string, path: string) => {
      if (path === "/api/me") {
        return {
          id: "guest-1",
          name: "Guest",
          avatarHue: 10,
          linkSessionId: "some-other-session",
          linkExpiresAt: "2099-01-01T00:00:00.000Z",
        };
      }
      if (path === "/api/auth") return { mode: "open" };
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    const before = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    expect(await screen.findByText("You’re visiting as a room guest")).toBeTruthy();
    expect(vi.mocked(api).mock.calls.filter(([method]) => method === "POST")).toEqual([]);
    expect(
      (api as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .slice(before)
        .filter(([, path]) => path === "/api/orgs/acme/spaces/platform-team/join"),
    ).toHaveLength(0);
  });
});


describe("SpacePage expired-session remint", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  // Primary cookie Max-Age path for #187: cold reload has no member-shaped
  // cache — GET space is stranger JSON and GET /api/me is a bare 401. The
  // remembered open-mode name must still surface "Your session ended", not
  // only the room-code join gate.
  it("shows the expired-session gate on cold reload with a stranger space payload", async () => {
    rememberOpenSession("Marcus Okonjo");
    view = {
      slug: "platform-team",
      name: "Platform Team",
      protected: false,
    } as SpaceView;
    vi.mocked(api).mockImplementation(async (method: string, path: string) => {
      if (path === "/api/auth") return { mode: "open" };
      if (path === "/api/me" && method === "GET") {
        throw new ApiError(401, "unauthorized");
      }
      if (path === "/api/me" && method === "POST") {
        return { id: "u-new", name: "Ada", avatarHue: 40 };
      }
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) {
        if (path.endsWith("/seen") && method === "POST") return undefined;
        return view;
      }
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${method} ${path}`);
    });

    renderApp(<SpacePage />, {
      route: "/o/acme/s/platform-team",
      path: "/o/:org/s/:slug",
    });

    expect(await screen.findByRole("heading", { name: /your seat expired/i })).toBeTruthy();
  });

  it("keeps half-typed create-session fields mounted under the name gate", async () => {
    rememberOpenSession("Marcus Okonjo");
    view = {
      ...space,
      passcode: "TEAM49",
      members: [{ userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false }],
    } as SpaceView;
    let signedIn = true;
    vi.mocked(api).mockImplementation(async (method: string, path: string) => {
      if (path === "/api/auth") return { mode: "open" };
      if (path === "/api/me" && method === "GET") {
        if (!signedIn) throw new ApiError(401, "session ended");
        return me;
      }
      if (path === "/api/me" && method === "POST") {
        return { id: "u-new", name: "Ada", avatarHue: 40 };
      }
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) {
        if (path.endsWith("/seen") && method === "POST") return undefined;
        return view;
      }
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${method} ${path}`);
    });

    const { queryClient } = renderApp(<SpacePage />, {
      route: "/o/acme/s/platform-team",
      path: "/o/:org/s/:slug",
    });
    await findSessionsHeading();
    await userEvent.click(screen.getByRole("button", { name: "New room" }));
    const title = await screen.findByLabelText(/session title|title/i);
    await userEvent.type(title, "Half-typed planning");

    signedIn = false;
    await queryClient.resetQueries({ queryKey: ["me"] });

    expect(await screen.findByRole("heading", { name: /your seat expired/i })).toBeTruthy();
    expect(screen.getByDisplayValue("Half-typed planning")).toBeTruthy();
  });

  it("strips passcode/roster from the cache before accepting a reminted seat", async () => {
    rememberOpenSession("Marcus Okonjo");
    view = {
      ...space,
      passcode: "TEAM49",
      members: [{ userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false }],
    } as SpaceView;
    let signedIn = true;
    let reminted = false;
    const pendingSpace: { resolve: ((v: SpaceView) => void) | null } = { resolve: null };
    vi.mocked(api).mockImplementation(async (method: string, path: string) => {
      if (path === "/api/auth") return { mode: "open" };
      if (path === "/api/me" && method === "GET") {
        if (!signedIn) throw new ApiError(401, "session ended");
        return reminted ? { id: "u-new", name: "Ada", avatarHue: 40 } : me;
      }
      if (path === "/api/me" && method === "POST") {
        reminted = true;
        signedIn = true;
        return { id: "u-new", name: "Ada", avatarHue: 40 };
      }
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) {
        if (path.endsWith("/seen") && method === "POST") return undefined;
        if (reminted) {
          // Hang the refetch so only the stranger-shaped cache can be on screen.
          return new Promise<SpaceView>((resolve) => {
            pendingSpace.resolve = resolve;
          });
        }
        return view;
      }
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${method} ${path}`);
    });

    const { queryClient } = renderApp(<SpacePage />, {
      route: "/o/acme/s/platform-team",
      path: "/o/:org/s/:slug",
    });
    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    expect(await screen.findByText("TEAM49")).toBeTruthy();

    signedIn = false;
    await queryClient.resetQueries({ queryKey: ["me"] });
    expect(await screen.findByRole("heading", { name: /your seat expired/i })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: /take a seat as a new guest/i }));

    await waitFor(() => {
      expect(screen.queryByText("TEAM49")).toBeNull();
    });
    // Still a stranger while the space refetch hangs — join gate, not roster.
    expect(document.querySelector("[data-space]")).toBeNull();

    pendingSpace.resolve?.({
      slug: "platform-team",
      name: "Platform Team",
      protected: false,
    } as SpaceView);
  });
});

describe("SpacePage deck chooser", () => {
  const house: Deck = {
    id: "d1",
    name: "House deck",
    cards: ["S", "M", "L"],
    ordinal: true,
    createdAt: "2026-08-18T10:00:00.000Z",
  };

  // The suite above leaves its own hung-refetch mock installed, so re-seat a
  // plain one rather than inheriting whatever ran last.
  beforeEach(() => {
    view = space;
    vi.mocked(api).mockImplementation((async (_method: string, path: string) => {
      if (path === "/api/me") return me;
      if (path === "/api/auth") return { mode: "open" };
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as never);
  });

  async function openDialog() {
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: "New room" }));
    return within(screen.getByRole("dialog"));
  }

  it("opens New room with the title field focused", async () => {
    space.kinds = ["poker"];
    try {
      const dialog = await openDialog();
      expect(document.activeElement).toBe(dialog.getByLabelText("Title"));
    } finally {
      delete space.kinds;
    }
  });

  it("offers the space's own decks after the built-in four", async () => {
    space.kinds = ["poker"];
    decks = [house];
    try {
      const dialog = await openDialog();
      const deck = await dialog.findByRole("radio", { name: /House deck/ });
      expect(deck).toBeTruthy();
      expect(dialog.getByRole("radio", { name: /^Fibonacci/ })).toBeTruthy();
    } finally {
      delete space.kinds;
    }
  });

  it("posts a custom deck as its cards, never as a row id", async () => {
    space.kinds = ["poker"];
    decks = [house];
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string) => {
      if (path === "/api/me") return me;
      if (path === "/api/auth") return { mode: "open" };
      if (method === "POST" && path.endsWith("/sessions")) {
        return { id: "new-3", kind: "poker", title: "Sprint", createdAt: "2026-08-18T12:00:00.000Z", endedAt: null, here: 0 };
      }
      if (path.endsWith("/decks")) return decks;
      if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }) as typeof defaultApi);
    try {
      const dialog = await openDialog();
      await userEvent.type(dialog.getByLabelText("Title"), "Sizing");
      await userEvent.click(await dialog.findByRole("radio", { name: /House deck/ }));
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
      await waitFor(() => {
        const create = vi.mocked(api).mock.calls.find(([m, p]) => m === "POST" && String(p).endsWith("/sessions"));
        expect(create?.[2]).toEqual({
          kind: "poker",
          title: "Sizing",
          // The cards themselves: deleting the deck row afterwards must not
          // change what this session deals.
          config: { deck: { name: "House deck", values: ["S", "M", "L"], ordinal: true }, autoReveal: false, openVoting: false, antics: false },
        });
      });
    } finally {
      delete space.kinds;
      vi.mocked(api).mockImplementation(defaultApi);
    }
  });

  it("reaches the chooser by keyboard and announces which deck is chosen", async () => {
    space.kinds = ["poker"];
    decks = [house];
    try {
      const dialog = await openDialog();
      const fib = await dialog.findByRole("radio", { name: /^Fibonacci/ });
      expect(fib.getAttribute("aria-checked") ?? String((fib as HTMLInputElement).checked)).toBe("true");
      const custom = dialog.getByRole("radio", { name: /House deck/ }) as HTMLInputElement;
      custom.focus();
      await userEvent.keyboard(" ");
      expect(custom.checked).toBe(true);
      expect((fib as HTMLInputElement).checked).toBe(false);
      // The group says what is being chosen, so the announcement is not a
      // bare "House deck" with no context.
      expect(dialog.getByRole("group", { name: "Deck" })).toBeTruthy();
    } finally {
      delete space.kinds;
    }
  });

  // #444: the sample chips were fixed-width boxes on a nowrap row, so a deck
  // of long ordinal words ran together into "lowmediuhigh". At 375px — the
  // narrowest viewport this UI supports — five 8-character chips cannot sit
  // on one line, so the row has to wrap and each chip has to size to its word.
  it("renders a deck of 8-character ordinal words legibly", async () => {
    space.kinds = ["poker"];
    decks = [{ ...house, name: "Sizes", cards: ["smallest", "mediumly", "largerly"] }];
    try {
      const dialog = await openDialog();
      await dialog.findByRole("radio", { name: /Sizes/ });
      const chip = dialog.getByText("smallest");
      const classes = [...chip.classList];
      // No fixed width in any form: a chip narrower than its word clips the
      // word, whether the width is a scale step (w-5), an arbitrary value
      // (w-[999px]) or hidden behind a breakpoint (sm:w-5). This is
      // deliberately blind to which width utility is used, so it also rejects
      // content-sized ones like w-fit and w-auto. Those would be fine here;
      // swap this assertion rather than working around it.
      expect(classes.filter((c) => /(^|:)w-/.test(c))).toEqual([]);
      // The word still gets a gutter, and a one-character sample still holds
      // the 20px floor the shipped decks are drawn at. Two-character samples
      // (16, XS, XL) clear the floor at ~22.5px.
      expect(classes).toContain("px-[3px]");
      expect(classes).toContain("min-w-5");
      // And the row wraps forwards rather than overflowing the option.
      expect([...chip.parentElement!.classList]).toContain("flex-wrap");
    } finally {
      delete space.kinds;
    }
  });

  it("is reachable via Tab, not only programmatic focus", async () => {
    space.kinds = ["poker"];
    decks = [house];
    try {
      const dialog = await openDialog();
      await dialog.findByRole("radio", { name: /House deck/ });
      dialog.getByLabelText("Title").focus();
      let active: Element | null = null;
      for (let i = 0; i < 10; i += 1) {
        await userEvent.tab();
        active = document.activeElement;
        if ((active as HTMLInputElement | null)?.type === "radio") break;
      }
      expect(active).toBe(dialog.getByRole("radio", { name: /^Fibonacci/ }));
    } finally {
      delete space.kinds;
    }
  });

  it("has no axe violations in the create dialog", async () => {
    space.kinds = ["poker", "standup"];
    decks = [house];
    try {
      const dialog = await openDialog();
      await dialog.findByRole("radio", { name: /House deck/ });
      await expectNoViolations(screen.getByRole("dialog"));
    } finally {
      delete space.kinds;
    }
  });

  it("offers the standup a mode, not a deck, and asks for no decks", async () => {
    space.kinds = ["standup"];
    try {
      const dialog = await openDialog();
      expect(dialog.queryByRole("group", { name: "Deck" })).toBe(null);
      expect(dialog.getByRole("group", { name: "Mode" })).toBeTruthy();
      expect(vi.mocked(api).mock.calls.some(([, p]) => String(p).endsWith("/decks"))).toBe(false);
    } finally {
      delete space.kinds;
    }
  });

  it("posts mode async when the standup is created async", async () => {
    space.kinds = ["standup"];
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (method === "POST" && path.endsWith("/sessions")) {
        return { id: "new-1", kind: "standup", title: "Daily", createdAt: "2026-08-18T12:00:00.000Z", endedAt: null, here: 0 };
      }
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    try {
      const dialog = await openDialog();
      await userEvent.type(dialog.getByLabelText("Title"), "Daily");
      await userEvent.click(dialog.getByRole("radio", { name: /Async/ }));
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
      await waitFor(() => {
        const create = vi.mocked(api).mock.calls.find(([m, p]) => m === "POST" && String(p).endsWith("/sessions"));
        expect(create?.[2]).toEqual({ kind: "standup", title: "Daily", config: { mode: "async" } });
      });
    } finally {
      delete space.kinds;
      vi.mocked(api).mockImplementation(defaultApi);
    }
  });

  /**
   * The cutoff is driven through the dialog the way a person fills it: by
   * keyboard, in their own local time. The expected instant is worked out by
   * hand for a pinned zone — 17:00 on 23 September in Chicago is CDT, UTC-5 —
   * rather than computed with the same Date call the dialog makes, which would
   * agree with any conversion at all.
   */
  describe("async cutoff", () => {
    const realTZ = process.env.TZ;
    // The module's own mock, captured before any test swaps it.
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    let refuse = "";

    beforeEach(() => {
      process.env.TZ = "America/Chicago";
      // Pinned well before every cutoff typed in this suite (17:00-17:30
      // Chicago), so these tests don't fail once the wall clock catches up
      // to a hardcoded cutoff later the same day.
      vi.setSystemTime(new Date("2026-09-23T08:00:00.000Z")); // 03:00 Chicago
      space.kinds = ["standup"];
      refuse = "";
      const fallback = defaultApi;
      vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
        if (method === "POST" && path === "/api/orgs/acme/spaces/platform-team/sessions") {
          if (refuse) throw new ApiError(400, refuse);
          return { id: "new-1", kind: "standup", title: "Daily", createdAt: "2026-08-18T12:00:00.000Z", endedAt: null, here: 0 };
        }
        return fallback(method, path, body);
      }) as typeof fallback);
    });

    afterEach(() => {
      process.env.TZ = realTZ;
      vi.useRealTimers();
      delete space.kinds;
      vi.mocked(api).mockImplementation(defaultApi);
    });

    const created = () =>
      vi.mocked(api).mock.calls.find(([m, p]) => m === "POST" && String(p).endsWith("/sessions"))?.[2];

    it("stores the exact instant typed, entered with the keyboard alone", async () => {
      const dialog = await openDialog();
      // The title is autofocused; nothing below touches the mouse.
      await userEvent.keyboard("Daily");
      await userEvent.tab();
      expect(document.activeElement).toBe(dialog.getByRole("radio", { name: /Live round/ }));
      expect(dialog.queryByLabelText(/Cutoff/)).toBe(null);
      await userEvent.keyboard("{ArrowRight}");
      expect((dialog.getByRole("radio", { name: /Async/ }) as HTMLInputElement).checked).toBe(true);
      await userEvent.tab();
      expect(document.activeElement).toBe(dialog.getByLabelText(/Cutoff/));
      await userEvent.keyboard("2026-09-23T17:00");
      await userEvent.keyboard("{Enter}");
      await waitFor(() =>
        expect(created()).toEqual({
          kind: "standup",
          title: "Daily",
          config: { mode: "async", closesAt: "2026-09-23T22:00:00.000Z" },
        }),
      );
    });

    it("drops a cutoff typed before the mode went back to a live round", async () => {
      const dialog = await openDialog();
      await userEvent.type(dialog.getByLabelText("Title"), "Daily");
      await userEvent.click(dialog.getByRole("radio", { name: /Async/ }));
      await userEvent.type(dialog.getByLabelText(/Cutoff/), "2026-09-23T17:00");
      await userEvent.click(dialog.getByRole("radio", { name: /Live round/ }));
      expect(dialog.queryByLabelText(/Cutoff/)).toBe(null);
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
      // The server refuses a cutoff on a live round, so it must not be sent.
      await waitFor(() =>
        expect(created()).toEqual({ kind: "standup", title: "Daily", config: { mode: "sync", secondsPerPerson: 90 } }),
      );
    });

    it("D-058: sends the turn length chosen in minutes, and not at all for an async standup", async () => {
      const dialog = await openDialog();
      await userEvent.type(dialog.getByLabelText("Title"), "Daily");
      const mins = dialog.getByLabelText("Minutes per person") as HTMLInputElement;
      expect(mins.value).toBe("1.5");
      await userEvent.clear(mins);
      await userEvent.type(mins, "2");
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
      await waitFor(() => expect(created()).toEqual({ kind: "standup", title: "Daily", config: { mode: "sync", secondsPerPerson: 120 } }));
    });

    it("D-058: refuses an empty, out-of-range or off-step length and focuses the field", async () => {
      const dialog = await openDialog();
      await userEvent.type(dialog.getByLabelText("Title"), "Daily");
      const mins = dialog.getByLabelText("Minutes per person") as HTMLInputElement;
      for (const bad of ["", "0", "11", "1.3"]) {
        await userEvent.clear(mins);
        if (bad) await userEvent.type(mins, bad);
        await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
        expect((await dialog.findByRole("alert")).textContent).toMatch(/Minutes per person has to be between/);
        expect(mins.getAttribute("aria-invalid")).toBe("true");
        expect(document.activeElement).toBe(mins);
      }
      expect(created()).toBe(undefined);
      // Correcting the value clears the invalid mark straight away.
      await userEvent.clear(mins);
      await userEvent.type(mins, "2");
      expect(mins.getAttribute("aria-invalid")).toBeNull();
    });

    it("D-058: describes each mode in a sentence, and hides the turn length for async", async () => {
      const dialog = await openDialog();
      expect(dialog.getByText("Everyone speaks in turn.")).toBeTruthy();
      await userEvent.click(dialog.getByRole("radio", { name: /Async/ }));
      expect(dialog.queryByLabelText("Minutes per person")).toBeNull();
    });

    it("shows the server's refusal inside the dialog and keeps it open", async () => {
      refuse = "closesAt is only meaningful for an async standup";
      const dialog = await openDialog();
      await userEvent.type(dialog.getByLabelText("Title"), "Daily");
      await userEvent.click(dialog.getByRole("radio", { name: /Async/ }));
      await userEvent.type(dialog.getByLabelText(/Cutoff/), "2026-09-23T17:00");
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));
      const alert = await dialog.findByRole("alert");
      expect(alert.textContent).toContain("closesAt is only meaningful for an async standup");
      // Still open, still holding what was typed, so it can be corrected.
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect((dialog.getByLabelText(/Cutoff/) as HTMLInputElement).value).toBe("2026-09-23T17:00");
      await expectNoViolations(screen.getByRole("dialog"));
    });

    // Date.* alone is mocked here — setSystemTime without useFakeTimers, per
    // Vitest's own docs — so findByRole/userEvent keep running on the real
    // clock and only "now" as the component reads it is pinned.
    describe("with a fixed clock", () => {
      beforeEach(() => {
        vi.setSystemTime(new Date("2026-09-23T22:30:00.000Z")); // 17:30 in Chicago
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("sets the cutoff's minimum to now, in the viewer's local time", async () => {
        const dialog = await openDialog();
        await userEvent.click(dialog.getByRole("radio", { name: /Async/ }));
        expect((dialog.getByLabelText(/Cutoff/) as HTMLInputElement).min).toBe("2026-09-23T17:30");
      });

      it("refuses a cutoff already in the past and sends nothing", async () => {
        const dialog = await openDialog();
        await userEvent.type(dialog.getByLabelText("Title"), "Daily");
        await userEvent.click(dialog.getByRole("radio", { name: /Async/ }));
        await userEvent.type(dialog.getByLabelText(/Cutoff/), "2026-09-23T17:00");
        await userEvent.click(dialog.getByRole("button", { name: "Start room" }));

        const alert = await dialog.findByRole("alert");
        expect(alert.textContent).toBe("The cutoff has to be in the future.");
        expect(screen.getByRole("dialog")).toBeTruthy();
        expect(created()).toBe(undefined);
      });
    });

    /**
     * At hh:mm:20 the picker's own `min` still offers the current minute
     * (localNowMinute truncates to minute precision), so the submit check has
     * to agree with it rather than compare against the exact millisecond —
     * otherwise the option the picker hands out is refused the instant it is
     * chosen.
     */
    describe("with a clock mid-minute", () => {
      beforeEach(() => {
        vi.setSystemTime(new Date("2026-09-23T22:30:20.000Z")); // 17:30:20 in Chicago
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("accepts the current minute the picker offers and sends it", async () => {
        const dialog = await openDialog();
        await userEvent.type(dialog.getByLabelText("Title"), "Daily");
        await userEvent.click(dialog.getByRole("radio", { name: /Async/ }));
        await userEvent.type(dialog.getByLabelText(/Cutoff/), "2026-09-23T17:30");
        await userEvent.click(dialog.getByRole("button", { name: "Start room" }));

        await waitFor(() =>
          expect(created()).toEqual({
            kind: "standup",
            title: "Daily",
            config: { mode: "async", closesAt: "2026-09-23T22:30:00.000Z" },
          }),
        );
      });

      it("still refuses the minute before", async () => {
        const dialog = await openDialog();
        await userEvent.type(dialog.getByLabelText("Title"), "Daily");
        await userEvent.click(dialog.getByRole("radio", { name: /Async/ }));
        await userEvent.type(dialog.getByLabelText(/Cutoff/), "2026-09-23T17:29");
        await userEvent.click(dialog.getByRole("button", { name: "Start room" }));

        const alert = await dialog.findByRole("alert");
        expect(alert.textContent).toBe("The cutoff has to be in the future.");
        expect(created()).toBe(undefined);
      });
    });

    /**
     * noValidate turns off the browser's own validation bubble, so a
     * half-typed value ("" with validity.badInput set) must be caught by hand
     * before it is silently skipped — otherwise the standup is created with no
     * cutoff at all.
     */
    it("refuses a half-typed cutoff instead of sending nothing", async () => {
      const dialog = await openDialog();
      await userEvent.type(dialog.getByLabelText("Title"), "Daily");
      await userEvent.click(dialog.getByRole("radio", { name: /Async/ }));
      const cutoff = dialog.getByLabelText(/Cutoff/) as HTMLInputElement;
      Object.defineProperty(cutoff, "validity", {
        configurable: true,
        value: { badInput: true },
      });
      await userEvent.click(dialog.getByRole("button", { name: "Start room" }));

      const alert = await dialog.findByRole("alert");
      expect(alert.textContent).toBe("The cutoff is not a complete date and time.");
      expect(created()).toBe(undefined);
    });
  });
});


/**
 * The wall driven through the page that owns it, not through the panel in
 * isolation. Feeding a kudo straight into the component would prove it renders
 * a list; it would not prove SpacePage can ever produce one.
 */
describe("SpacePage kudos wall", () => {
  const roster = {
    ...space,
    members: [
      { userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false, role: "member" },
      { userId: "dana", name: "Dana Whitfield", avatarHue: 120, spectator: false, role: "owner" },
    ],
  } as unknown as SpaceView;

  // Earlier describes swap the api implementation in; this one wants the
  // module's own, so it puts it back rather than inheriting whatever ran last.
  const defaultApi = vi.mocked(api).getMockImplementation()!;

  afterEach(() => {
    view = space;
    vi.useRealTimers();
  });

  async function open() {
    vi.mocked(api).mockImplementation(defaultApi);
    view = roster;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    return within(await screen.findByTestId("kudos"));
  }

  it("gives a kudo from the page and shows it on the wall", async () => {
    const wall = await open();
    expect(await wall.findByTestId("kudos-empty")).toBeTruthy();

    await userEvent.click(wall.getByRole("button", { name: "Thank someone" }));
    await userEvent.click(wall.getByRole("group", { name: "To" }).querySelector<HTMLInputElement>('input[value="dana"]')!);
    await userEvent.type(wall.getByLabelText("For what"), "Unblocked the release.");
    await userEvent.click(wall.getByRole("button", { name: "Give kudos" }));

    const row = await wall.findByTestId("kudo-k1");
    expect(row.textContent).toContain("Unblocked the release.");
    expect(row.textContent).toContain("Dana Whitfield");
    expect(wall.queryByTestId("kudos-empty")).toBe(null);
    // Announced, not merely rendered.
    // The session list keeps its own polite status region, so the toast is
    // one of two.
    await waitFor(() => expect(statusText()).toContain("Kudos sent"));
  });

  it("never offers you as a recipient", async () => {
    const wall = await open();
    await userEvent.click(await wall.findByRole("button", { name: "Thank someone" }));
    const names = within(wall.getByRole("group", { name: "To" })).getAllByRole("radio").map((o) => o.parentElement!.lastElementChild!.textContent);
    expect(names).toContain("Dana Whitfield");
    expect(names).not.toContain("Marcus Okonjo");
  });

  it("withdraws your own kudo, in two steps", async () => {
    kudos = [
      {
        id: "k9",
        fromUserId: "marcus",
        toUserId: "dana",
        text: "Wrote the migration nobody wanted to.",
        createdAt: "2026-09-03T09:00:00.000Z",
        sessionId: "",
      },
    ];
    const wall = await open();
    const row = await wall.findByTestId("kudo-k9");

    await userEvent.click(within(row).getByRole("button", { name: /^Withdraw:/ }));
    await userEvent.click(within(row).getByRole("button", { name: "Withdraw it" }));

    await waitFor(() => expect(wall.queryByTestId("kudo-k9")).toBe(null));
    expect(await wall.findByTestId("kudos-empty")).toBeTruthy();
  });

  it("renders kudos in the order the GET returns them, newest first", async () => {
    kudos = [
      {
        id: "k11",
        fromUserId: "dana",
        toUserId: "marcus",
        text: "Second kudo, given later.",
        createdAt: "2026-09-03T10:00:00.000Z",
        sessionId: "",
      },
      {
        id: "k10",
        fromUserId: "marcus",
        toUserId: "dana",
        text: "First kudo, given earlier.",
        createdAt: "2026-09-03T09:00:00.000Z",
        sessionId: "",
      },
    ];
    const wall = await open();
    await wall.findByTestId("kudo-k11");
    const ids = wall.getAllByTestId(/^kudo-k\d+$/).map((el) => el.getAttribute("data-testid"));
    expect(ids).toEqual(["kudo-k11", "kudo-k10"]);
  });

  it("offers no withdraw control on somebody else's kudo", async () => {
    kudos = [
      {
        id: "k8",
        fromUserId: "dana",
        toUserId: "marcus",
        text: "Reviewed everything on a Friday.",
        createdAt: "2026-09-03T09:00:00.000Z",
        sessionId: "",
      },
    ];
    const wall = await open();
    const row = await wall.findByTestId("kudo-k8");
    expect(within(row).queryByRole("button", { name: /Withdraw/ })).toBe(null);
  });

  it("shows the server's error when giving a kudo is rejected", async () => {
    const wall = await open();
    // Only the kudo POST is made to fail; everything else keeps reading the
    // normal fixtures, exactly like the server's real 409 cap response.
    vi.mocked(api).mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (method === "POST" && path.endsWith("/kudos")) {
        throw new ApiError(409, "This space has reached its kudos cap for today.");
      }
      return defaultApi(method, path, body);
    });

    await userEvent.click(await wall.findByRole("button", { name: "Thank someone" }));
    await userEvent.click(wall.getByRole("group", { name: "To" }).querySelector<HTMLInputElement>('input[value="dana"]')!);
    await userEvent.type(wall.getByLabelText("For what"), "Shipped the fix.");
    await userEvent.click(wall.getByRole("button", { name: "Give kudos" }));

    await waitFor(() =>
      expect(statusText()).toContain("This space has reached its kudos cap for today."),
    );
    // The failed kudo never joined the wall.
    expect(wall.queryByTestId("kudos-empty")).toBeTruthy();
  });

  it("reads the kudos wall once per mount and does not poll it on a timer", async () => {
    vi.useFakeTimers();
    vi.mocked(api).mockImplementation(defaultApi);
    view = roster;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(kudosReads()).toBe(1);

    // The space itself polls every 30s (see "re-reads the space on a timer"
    // above); the kudos wall must not ride along with it.
    await vi.advanceTimersByTimeAsync(30_100);
    expect(kudosReads()).toBe(1);
  });
});

describe("SpacePage standup participation trend", () => {
  const defaultApi = vi.mocked(api).getMockImplementation()!;
  afterEach(() => {
    view = space;
  });

  async function open() {
    vi.mocked(api).mockImplementation(defaultApi);
    const r = renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    return { region: await screen.findByRole("region", { name: "Standup rhythm" }), ...r };
  }

  it("shows the team's weekly ratio and says plainly when a week is not shown", async () => {
    trend = {
      weeks: [
        { weekStart: "2026-09-07", suppressed: true },
        { weekStart: "2026-09-14", ratio: 0.75 },
      ],
    };
    const { region, container } = await open();
    await waitFor(() => expect(region.textContent).toContain("75%"));
    const rows = within(region).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Not shown");
    expect(rows[1].textContent).toContain("75%");
    // One series on a 0–100 scale: a 0.75 week stands 75% tall, a hidden week has no bar height.
    expect((rows[1].querySelector("[data-rhythm-bar]") as HTMLElement).style.height).toBe("75%");
    expect((rows[0].querySelector("[data-rhythm-bar]") as HTMLElement).style.height).toBe("");
    expect(rows[1].textContent).toContain("Sep 14");
    expect(within(region).getByText("Share who answered")).toBeTruthy();
    // The latest week carries the week before; here that week was hidden, so no mark.
    expect(region.querySelector("[data-rhythm-prev]")).toBeNull();
    expect(within(region).getByText("Last week 75% answered.")).toBeTruthy();
    await expectNoViolations(container);
  });

  it("marks the week before on the latest week and says what changed", async () => {
    trend = { weeks: [{ weekStart: "2026-11-23", ratio: 0.9 }, { weekStart: "2026-11-30", ratio: 1 }] };
    const { region } = await open();
    await waitFor(() => expect(within(region).getByText("Last week everyone answered, up 10 points.")).toBeTruthy());
    expect((region.querySelector("[data-rhythm-prev]") as HTMLElement).style.bottom).toBe("calc(90% - 1px)");
    expect(within(region).getByText("Week before")).toBeTruthy();
  });

  it("says everyone answered only at 100%, not at 99%", async () => {
    trend = { weeks: [{ weekStart: "2026-11-30", ratio: 0.99 }] };
    const { region } = await open();
    await waitFor(() => expect(within(region).getByText("Last week 99% answered.")).toBeTruthy());
  });

  it("never draws a bar past the top of the scale", async () => {
    trend = { weeks: [{ weekStart: "2026-11-30", ratio: 1.2 }] };
    const { region } = await open();
    await waitFor(() => expect(region.querySelector("[data-rhythm-bar]")).toBeTruthy());
    expect((region.querySelector("[data-rhythm-bar]") as HTMLElement).style.height).toBe("100%");
  });

  it("draws the latest six of the twelve weeks", async () => {
    trend = { weeks: Array.from({ length: 12 }, (_, i) => ({ weekStart: `2026-09-${String(i + 1).padStart(2, "0")}`, ratio: 0.5 })) };
    const { region } = await open();
    await waitFor(() => expect(within(region).getAllByRole("listitem")).toHaveLength(6));
    expect(within(region).getAllByRole("listitem")[0].textContent).toContain("Sep 7");
  });

  it("explains the threshold when no week can be shown", async () => {
    trend = { weeks: [{ weekStart: "2026-09-07", suppressed: true }, { weekStart: "2026-09-14", suppressed: true }] };
    const { region } = await open();
    await waitFor(() => expect(region.textContent).toContain("No weeks to show yet."));
    // The threshold is in the rule behind "How it is counted", not the empty text.
    const rule = within(region).getByText("How it is counted").closest("details")!;
    expect(rule.textContent).toMatch(/at least four people/i);
    expect(within(region).getByText("No weeks to show yet.").textContent).not.toMatch(/four people/i);
    expect(within(region).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("sets your own away days from the space page, outside any room", async () => {
    const user = userEvent.setup();
    const { region } = await open();
    const first = await within(region).findByLabelText("First day away");
    await user.click(first);
    await user.keyboard("2026-10-05");
    await user.click(within(region).getByLabelText("Last day away"));
    await user.keyboard("2026-10-09");
    await user.click(within(region).getByRole("button", { name: "Add away days" }));
    await waitFor(() =>
      expect(
        vi.mocked(api).mock.calls.filter((c) => c[0] === "POST" && c[1] === "/api/me/away").map((c) => c[2]),
      ).toEqual([{ startsOn: "2026-10-05", endsOn: "2026-10-09" }]),
    );
    expect(
      await within(region).findByRole("button", { name: "Remove away days 2026-10-05 to 2026-10-09" }),
    ).toBeTruthy();
  });

  it("asks for the trend only for a space that holds standups", async () => {
    view = { ...space, sessions: (space.sessions ?? []).filter((s) => s.kind !== "standup") } as SpaceView;
    vi.mocked(api).mockImplementation(defaultApi);
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findAllByText("Sprint 12 grooming");
    expect(screen.queryByRole("region", { name: "Standup rhythm" })).toBeNull();
    expect(vi.mocked(api).mock.calls.some((c) => String(c[1]).endsWith("/standup-trend"))).toBe(false);
  });
});

/**
 * Kudos and standup participation as a column beside the sessions. jsdom has
 * no layout, so the column itself cannot be seen here; what is pinned is the
 * order everything reads in, which is the same at every width, and the
 * disclosure that keeps the give form out of the way until it is wanted.
 */
describe("SpacePage kudos rail", () => {
  const roster = {
    ...space,
    members: [
      { userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false, role: "member" },
      { userId: "dana", name: "Dana Whitfield", avatarHue: 120, spectator: false, role: "owner" },
      { userId: "visitor", name: "Link Visitor", avatarHue: 200, spectator: false, guest: true },
    ],
  } as unknown as SpaceView;

  const defaultApi = vi.mocked(api).getMockImplementation()!;

  afterEach(() => {
    view = space;
  });

  async function open() {
    vi.mocked(api).mockImplementation(defaultApi);
    view = roster;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    return within(await screen.findByTestId("kudos"));
  }

  /** Thank lives on the member card, one press past the person's row. */
  async function thankFromCard() {
    const nav = within(screen.getByRole("navigation", { name: "Space" }));
    await userEvent.click(await nav.findByRole("button", { name: /^Dana Whitfield/ }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Thank Dana Whitfield" }));
  }

  function precedes(a: Node, b: Node) {
    return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  }

  it("gives each small control a phone-sized hit area", async () => {
    await open();
    const rhythm = await screen.findByRole("region", { name: "Standup rhythm" });
    const hits = [
      document.querySelector("[data-logbook-all]"),
      document.querySelector("[data-logbook-room]"),
      await within(rhythm).findByText("How it is counted", { selector: "summary" }),
    ];
    for (const el of hits) expect(el?.classList.contains(TOUCH_HIT), el?.outerHTML.slice(0, 80)).toBe(true);
  });

  it("gives History's back link a phone-sized hit area", async () => {
    vi.mocked(api).mockImplementation(defaultApi);
    view = roster;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team?state=history", path: "/o/:org/s/:slug" });
    const back = await screen.findByRole("link", { name: "Platform Team" });
    expect(back.hasAttribute("data-history-back")).toBe(true);
    expect(back.classList.contains(TOUCH_HIT)).toBe(true);
  });

  it("reads standup rhythm before kudos, and the wall before the form", async () => {
    kudos = [
      {
        id: "k1",
        fromUserId: "dana",
        toUserId: "marcus",
        text: "Untangled the flaky seat test.",
        createdAt: "2026-09-03T09:00:00.000Z",
        sessionId: "",
      },
    ];
    const wall = await open();
    const trendRegion = await screen.findByRole("region", { name: "Standup rhythm" });
    expect(precedes(trendRegion, screen.getByTestId("kudos"))).toBe(true);
    const row = await wall.findByTestId("kudo-k1");
    expect(precedes(row, wall.getByRole("button", { name: "Thank someone" }))).toBe(true);
  });

  it("keeps the form folded until Thank someone opens it, then hands focus to To", async () => {
    const wall = await open();
    const trigger = await wall.findByRole("button", { name: "Thank someone" });
    expect(wall.queryByLabelText("To")).toBe(null);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(trigger);
    const to = wall.getByRole("group", { name: "To" });
    await waitFor(() => expect(document.activeElement).toBe(within(to).getAllByRole("radio")[0]));
  });

  it("folds the form on Escape and gives focus back to Thank someone", async () => {
    const wall = await open();
    await userEvent.click(await wall.findByRole("button", { name: "Thank someone" }));
    await waitFor(() => expect(document.activeElement).toBe(within(wall.getByRole("group", { name: "To" })).getAllByRole("radio")[0]));
    await userEvent.keyboard("{Escape}");
    expect(wall.queryByLabelText("To")).toBe(null);
    await waitFor(() =>
      expect(document.activeElement).toBe(wall.getByRole("button", { name: "Thank someone" })),
    );
  });

  it("folds the form on Cancel too", async () => {
    const wall = await open();
    await userEvent.click(await wall.findByRole("button", { name: "Thank someone" }));
    await userEvent.click(wall.getByRole("button", { name: "Cancel" }));
    expect(wall.queryByLabelText("To")).toBe(null);
    await waitFor(() =>
      expect(document.activeElement).toBe(wall.getByRole("button", { name: "Thank someone" })),
    );
  });

  it("thanks a member from the sidebar: the form opens with them chosen and For what focused", async () => {
    const wall = await open();
    await thankFromCard();
    const to = wall.getByRole("group", { name: "To" });
    expect(to.querySelector<HTMLInputElement>("input:checked")?.value).toBe("dana");
    await waitFor(() => expect(document.activeElement).toBe(wall.getByLabelText("For what")));
  });

  it("hands focus back to For what on a second Thank, with the form already open", async () => {
    const wall = await open();
    await thankFromCard();
    await waitFor(() => expect(document.activeElement).toBe(wall.getByLabelText("For what")));
    await thankFromCard();
    await waitFor(() => expect(document.activeElement).toBe(wall.getByLabelText("For what")));
  });

  it("offers no Thank on the people rows, nor on your own card", async () => {
    await open();
    const nav = within(screen.getByRole("navigation", { name: "Space" }));
    await userEvent.click(await nav.findByRole("button", { name: /^Marcus Okonjo/ }));
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /^Thank / })).toBe(null);
    expect(nav.queryByRole("button", { name: /^Thank / })).toBe(null);
  });

  it("says the wall could not be read, with a Retry, rather than claiming it is empty", async () => {
    let failing = true;
    vi.mocked(api).mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (failing && method === "GET" && path.endsWith("/kudos")) throw new Error("network");
      return defaultApi(method, path, body);
    });
    view = roster;
    kudos = [
      {
        id: "k2",
        fromUserId: "dana",
        toUserId: "marcus",
        text: "Held the release together.",
        createdAt: "2026-09-03T09:00:00.000Z",
        sessionId: "",
      },
    ];
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    const wall = within(await screen.findByTestId("kudos"));
    expect(await wall.findByText(/could not read the kudos/i)).toBeTruthy();
    expect(wall.queryByTestId("kudos-empty")).toBe(null);
    failing = false;
    await userEvent.click(wall.getByRole("button", { name: "Retry" }));
    expect(await wall.findByTestId("kudo-k2")).toBeTruthy();
  });

  it("says the participation trend could not be read, with a Retry, rather than nothing to show", async () => {
    let failing = true;
    vi.mocked(api).mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (failing && path.endsWith("/standup-trend")) throw new Error("network");
      return defaultApi(method, path, body);
    });
    trend = { weeks: [{ weekStart: "2026-09-14", ratio: 0.8 }] };
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    const region = within(await screen.findByRole("region", { name: "Standup rhythm" }));
    expect(await region.findByText(/could not read the participation trend/i)).toBeTruthy();
    expect(region.queryByText(/No weeks to show yet/)).toBe(null);
    failing = false;
    await userEvent.click(region.getByRole("button", { name: "Retry" }));
    expect(await region.findByText("80%")).toBeTruthy();
  });
});

function withKindDisplay(sessions: SpaceView["sessions"], kind: string, display: string) {
  return (sessions ?? []).map((x) => (x.kind === kind ? { ...x, kindDisplay: display } : x));
}

describe("SpacePage sidebar: History", () => {
  // Two rooms still open and ten ended: the sidebar lists eight and offers the
  // rest, while the main column folds nine ended rooms into the Logbook and
  // keeps the latest ended standup inline.
  const many = {
    ...space,
    sessions: Array.from({ length: 12 }, (_, i) => ({
      id: `m${i}`,
      kind: i % 2 ? "standup" : "poker",
      title: `Round ${i}`,
      createdAt: "2026-08-18T10:00:00.000Z",
      endedAt: i < 2 ? null : "2026-08-18T11:00:00.000Z",
      here: 0,
      lastActivityAt: "2026-08-18T10:00:00.000Z",
      present: [],
      progress: null,
    })),
  } as unknown as SpaceView;
  const main = () => within(screen.getByRole("main"));
  const logbook = () => main().getByText("Logbook · 9 ended").closest("details")!;

  it("links History from the space nav, counting every ended room", async () => {
    view = many;
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await screen.findAllByText("Round 0");
    // Ten of the twelve have ended.
    const nav = within(screen.getByRole("navigation", { name: "Space" }));
    await userEvent.click(nav.getByRole("link", { name: /^History\s*10$/ }));
    expect(await screen.findByRole("table", { name: "Ended rooms" })).toBeTruthy();
    expect(logbook).toBeTruthy();
  });
});

describe("SpacePage first run", () => {
  const route = { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" };
  const emptySpace = { ...space, sessions: [], protected: true, passcode: "TEAM49" } as unknown as SpaceView;
  afterEach(() => {
    view = space;
  });

  it("offers a whiteboard only where the server does", async () => {
    view = { ...emptySpace, kinds: ["poker", "standup", "core.retro"] };
    renderApp(<SpacePage />, route);
    await screen.findByRole("button", { name: "Start a retrospective" });
    expect(screen.queryByRole("button", { name: "Start a whiteboard" })).toBeNull();
  });

  it("puts the first jobs inside the empty state, in order, with the round as the main action", async () => {
    view = emptySpace;
    renderApp(<SpacePage />, route);

    await screen.findByText("No rooms yet");
    expect(screen.getByText(/Share the link from Invite above, then start a room/)).toBeTruthy();
    const heading = screen.getByText("No rooms yet");
    const empty = within(heading.parentElement!);
    const names = empty.getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Start a poker room", "Start a standup", "Start a retrospective", "Start a whiteboard"]);
    expect(empty.getByRole("button", { name: "Start a poker room" }).className).toContain("tt-btn-piece");
    expect(empty.getByRole("button", { name: "Start a standup" }).className).not.toContain("tt-btn-piece");
  });

  it("ignores a copy completion from before passcode rotation", async () => {
    view = emptySpace;
    let finish!: () => void;
    const writeText = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
      .mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });
    const { queryClient } = renderApp(<SpacePage />, route);
    await screen.findByText("No rooms yet");
    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(writeText).toHaveBeenCalledTimes(1);
    queryClient.setQueryData(["space", "acme", "platform-team"], { ...emptySpace, passcode: "NEW123" });
    await screen.findByText("NEW123");
    await act(async () => finish());
    expect(screen.queryByText("Invite link copied — it seats them in one click")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/o/acme/s/platform-team#c=NEW123`);
  });

  it("opens the create dialog already on the kind the button names", async () => {
    view = emptySpace;
    renderApp(<SpacePage />, route);

    const heading = await screen.findByText("No rooms yet");
    await userEvent.click(within(heading.parentElement!).getByRole("button", { name: "Start a standup" }));

    const dialog = within(screen.getByRole("dialog", { name: "New standup room" }));
    // The button already answered the kind question; the dialog doesn't ask it again.
    expect(dialog.queryByRole("radio", { name: "Standup" })).toBeNull();
  });

  it("starts a session without a typed title, named for its kind and the day", async () => {
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (method === "POST" && path.endsWith("/sessions")) return { id: "new-1" };
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    try {
      renderApp(<SpacePage />, route);
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const dialog = within(screen.getByRole("dialog"));
      const start = dialog.getByRole("button", { name: "Start room" }) as HTMLButtonElement;
      expect(start.disabled).toBe(false);
      await userEvent.click(start);

      const day = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" });
      await waitFor(() => {
        const create = vi.mocked(api).mock.calls.find(([m, p]) => m === "POST" && String(p).endsWith("/sessions"));
        expect(create?.[2]).toMatchObject({ title: `Poker ${day}` });
      });
    } finally {
      vi.mocked(api).mockImplementation(defaultApi);
    }
  });

  it("shows session creation in progress and refuses repeated submissions", async () => {
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    let complete: (value: { id: string }) => void;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (method === "POST" && path.endsWith("/sessions")) return new Promise((resolve) => { complete = resolve; });
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    try {
      renderApp(<SpacePage />, route);
      await userEvent.click(await screen.findByRole("button", { name: "New room" }));
      const start = within(screen.getByRole("dialog")).getByRole("button", { name: "Start room" });
      fireEvent.submit(start.closest("form")!);
      fireEvent.submit(start.closest("form")!);
      expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Starting…" }).getAttribute("disabled")).not.toBeNull();
      expect(vi.mocked(api).mock.calls.filter(([m, p]) => m === "POST" && p.endsWith("/sessions"))).toHaveLength(1);
      await act(async () => complete!({ id: "new-1" }));
    } finally {
      vi.mocked(api).mockImplementation(defaultApi);
    }
  });

  it("gives each kind its own example title", async () => {
    renderApp(<SpacePage />, route);
    await userEvent.click(await screen.findByRole("button", { name: "New room" }));
    const dialog = within(screen.getByRole("dialog"));
    const title = dialog.getByLabelText("Title") as HTMLInputElement;
    expect(title.placeholder).toBe("Sprint 43 planning");
    await userEvent.click(dialog.getByRole("radio", { name: "Standup" }));
    expect(title.placeholder).toBe("Daily sync");
    expect(dialog.getByText(/Left blank, it's called/)).toBeTruthy();
  });
});

describe("SpacePage, a stranger joining in open mode", () => {
  const strangerApi = (calls: unknown[][]) => (async (method: string, path: string, body?: unknown) => {
    if (path === "/api/auth") return { mode: "open" };
    if (path === "/api/me" && method === "GET") throw new ApiError(401, "unauthorized");
    if (path === "/api/me" && method === "POST") {
      calls.push([method, path, body]);
      return { id: "u-new", name: "Ada", avatarHue: 40 };
    }
    if (path === "/api/me/avatar") {
      calls.push([method, path, body]);
      return { id: "u-new", name: "Ada", avatarHue: 40, avatarIcon: (body as { icon: string }).icon };
    }
    if (path.endsWith("/join")) {
      calls.push([method, path, body]);
      return undefined;
    }
    if (path.startsWith("/api/orgs/acme/spaces/")) return view;
    if (path.includes("/plugins/panels")) return [];
    if (/\/kudos(\?waiting=1)?$/.test(path)) return [];
    throw new Error(`unexpected api call: ${method} ${path}`);
  }) as typeof api;

  beforeEach(() => { localStorage.clear(); window.history.replaceState(null, "", "/"); });

  it("offers the face strip, names the space, can be canceled, and saves the face after the seat", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: false } as SpaceView;
    const calls: unknown[][] = [];
    vi.mocked(api).mockImplementation(strangerApi(calls));
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });

    await userEvent.click(await screen.findByRole("button", { name: "Take a seat" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("You’re invited to Platform Team")).toBeTruthy();
    expect(dialog.getByRole("radiogroup", { name: "Choose your face" })).toBeTruthy();
    expect(dialog.getByRole("radio", { checked: true }).getAttribute("aria-label")).toBe("Face 10 of 30: curls, wayfarers");

    await userEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Take a seat" }));
    const again = within(await screen.findByRole("dialog"));
    await userEvent.type(again.getByLabelText("Your name"), "Ada");
    await userEvent.click(again.getByRole("button", { name: "Join space" }));

    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls).toEqual([
      ["POST", "/api/me", { name: "Ada" }],
      ["PATCH", "/api/me/avatar", { icon: "a-7220542" }],
      ["POST", "/api/orgs/acme/spaces/platform-team/join", {}],
    ]);
  });

  it("takes the join code in the same eight cells as the join-code box, and joins on the last one", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    const calls: unknown[][] = [];
    vi.mocked(api).mockImplementation(strangerApi(calls));
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });

    expect(await screen.findByLabelText("Join code")).toBeTruthy();
    expect(screen.queryByText(/room code/i)).toBeNull();
    await userEvent.type(screen.getByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.type(dialog.getByLabelText("Your name"), "Ada");
    await userEvent.click(dialog.getByRole("button", { name: "Join space" }));
    await waitFor(() => expect(calls.map((c) => c[1])).toContain("/api/orgs/acme/spaces/platform-team/join"));
    expect(calls.find((c) => c[1] === "/api/orgs/acme/spaces/platform-team/join")).toEqual([
      "POST",
      "/api/orgs/acme/spaces/platform-team/join",
      { passcode: "ACDEFGHJ" },
    ]);
  });

  it("still seats the joiner when the face fails to save, and says so", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: false } as SpaceView;
    const calls: unknown[][] = [];
    const ok = strangerApi(calls);
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me/avatar") throw new ApiError(500, "boom");
      return ok(method, path, body);
    }) as typeof api);
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.click(await screen.findByRole("button", { name: "Take a seat" }));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.type(dialog.getByLabelText("Your name"), "Ada");
    await userEvent.click(dialog.getByRole("button", { name: "Join space" }));
    await waitFor(() => expect(calls.map((c) => c[1])).toEqual(["/api/me", "/api/orgs/acme/spaces/platform-team/join"]));
    expect(await screen.findByText("Your face did not save. You are seated with your initials.")).toBeTruthy();
  });

  it("says a wrong join code in its own words, and keeps the code and focus after Cancel", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    const calls: unknown[][] = [];
    const ok = strangerApi(calls);
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path.endsWith("/join")) throw new ApiError(403, "that room code doesn't match this space. room codes are 8 characters");
      return ok(method, path, body);
    }) as typeof api);
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    const first = await screen.findByRole("textbox", { name: "Character 1 of 8" });
    expect(document.activeElement).toBe(first);
    await userEvent.type(first, "ACDEFGHJ");
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" }));
    const resume = await screen.findByRole("button", { name: "Take a seat" });
    await waitFor(() => expect(document.activeElement).toBe(resume));
    expect((screen.getByRole("textbox", { name: "Character 8 of 8" }) as HTMLInputElement).value).toBe("J");
    await userEvent.click(resume);
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.type(dialog.getByLabelText("Your name"), "Ada");
    await userEvent.click(dialog.getByRole("button", { name: "Join space" }));
    expect(await screen.findByText("That join code doesn’t match this space. Check for a typo, or ask whoever invited you.")).toBeTruthy();
    expect(screen.queryByText(/room code/i)).toBeNull();
  });

  const failingJoin = (calls: unknown[][], status: number, text: string) => {
    const ok = strangerApi(calls);
    return (async (method: string, path: string, body?: unknown) => {
      if (path.endsWith("/join")) {
        calls.push([method, path, body]);
        throw new ApiError(status, text);
      }
      return ok(method, path, body);
    }) as typeof api;
  };
  const seatAs = async (name: string) => {
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.type(dialog.getByLabelText("Your name"), name);
    await userEvent.click(dialog.getByRole("button", { name: "Join space" }));
  };

  it("says a throttled join in its own words and puts focus back on the cells", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    vi.mocked(api).mockImplementation(failingJoin([], 429, "too many tries — wait a minute, then enter the room code again"));
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.type(await screen.findByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");
    await seatAs("Ada");
    expect(await screen.findByText("Too many tries. Wait a minute, then enter the join code again.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Character 1 of 8"));
    expect(screen.queryByText(/room code/i)).toBeNull();
  });

  it("asks for the code again when a parked handle has run out, never the server's words", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    sessionStorage.setItem("parley:pending-invite", JSON.stringify({ handle: "HANDLE-OLD", org: "acme", slug: "platform-team", at: Date.now() }));
    const calls: unknown[][] = [];
    vi.mocked(api).mockImplementation(failingJoin(calls, 403, "that room code doesn't match this space. room codes are 8 characters"));
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await seatAs("Ada");
    expect(await screen.findByText("Open the original invite link again, or paste it below.")).toBeTruthy();
    expect(calls.find((c) => c[1] === "/api/orgs/acme/spaces/platform-team/join")?.[2]).toEqual({ handle: "HANDLE-OLD" });
    expect(screen.queryByText(/room code/i)).toBeNull();
  });

  it("uses a pasted replacement after canceling the name prompt", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true };
    const calls: unknown[][] = [];
    vi.mocked(api).mockImplementation(strangerApi(calls));
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    const first = await screen.findByLabelText("Character 1 of 8");
    await userEvent.type(first, "ACDEFGHJ");
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" }));
    await userEvent.click(first);
    await userEvent.paste("MNPQRTUV");
    await seatAs("Ada");
    await waitFor(() => expect(calls).toContainEqual(["POST", "/api/orgs/acme/spaces/platform-team/join", { passcode: "MNPQRTUV" }]));
  });

  it("drops the held code once the cells change, and joins with what they show", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    const calls: unknown[][] = [];
    vi.mocked(api).mockImplementation(strangerApi(calls));
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.type(await screen.findByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" }));
    await screen.findByRole("button", { name: "Take a seat" });
    const last = screen.getByRole("textbox", { name: "Character 8 of 8" });
    await userEvent.clear(last);
    expect(screen.queryByRole("button", { name: "Take a seat" })).toBeNull();
    await userEvent.type(last, "K");
    await seatAs("Ada");
    await waitFor(() =>
      expect(calls.find((c) => c[1] === "/api/orgs/acme/spaces/platform-team/join")?.[2]).toEqual({ passcode: "ACDEFGHK" }),
    );
  });

  it("sends one join for a new code typed after a refusal, not one per keystroke", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    const calls: unknown[][] = [];
    vi.mocked(api).mockImplementation(failingJoin(calls, 403, "no"));
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.type(await screen.findByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");
    await seatAs("Ada");
    await screen.findByText("That join code doesn’t match this space. Check for a typo, or ask whoever invited you.");
    const joins = () => calls.filter((c) => c[1] === "/api/orgs/acme/spaces/platform-team/join");
    expect(joins()).toHaveLength(1);
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Character 1 of 8"));
    await userEvent.keyboard("MNPQRTUV");
    await waitFor(() => expect(joins()).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(joins().map((c) => c[2])).toEqual([{ passcode: "ACDEFGHJ" }, { passcode: "MNPQRTUV" }]);
  });

  it("never moves focus off the cell being edited when the cancel's frame lands late", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    vi.mocked(api).mockImplementation(strangerApi([]));
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    try {
      renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
      await userEvent.type(await screen.findByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");
      await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" }));
      const last = screen.getByRole("textbox", { name: "Character 8 of 8" });
      await userEvent.clear(last);
      act(() => frames.splice(0).forEach((cb) => cb(0)));
      expect(document.activeElement).toBe(last);
    } finally {
      raf.mockRestore();
    }
  });

  it("sends no second join while one is in flight, and a late refusal sends the new code", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    const calls: unknown[][] = [];
    const ok = strangerApi(calls);
    let refuse!: () => void;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path.endsWith("/join")) {
        calls.push([method, path, body]);
        await new Promise<void>((resolve) => { refuse = resolve; });
        throw new ApiError(403, "no");
      }
      return ok(method, path, body);
    }) as typeof api);
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    await userEvent.type(await screen.findByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");
    await seatAs("Ada");
    const joins = () => calls.filter((c) => c[1] === "/api/orgs/acme/spaces/platform-team/join");
    await waitFor(() => expect(joins()).toHaveLength(1));
    await userEvent.click(screen.getByRole("textbox", { name: "Character 1 of 8" }));
    await userEvent.keyboard("MNPQRT");
    expect(joins()).toHaveLength(1);
    await act(async () => refuse());
    expect(await screen.findByText("That join code doesn’t match this space. Check for a typo, or ask whoever invited you.")).toBeTruthy();
    const shown = screen.getAllByRole("textbox", { name: /^Character \d of 8$/ }).map((c) => (c as HTMLInputElement).value).join("");
    expect(shown).toBe("MNPQRTHJ");
    expect(joins().map((c) => c[2])).toEqual([{ passcode: "ACDEFGHJ" }, { passcode: "MNPQRTHJ" }]);
  });

  it("announces a repeated refusal again, in a fresh alert", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    const calls: unknown[][] = [];
    vi.mocked(api).mockImplementation(failingJoin(calls, 403, "no"));
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    const copy = "That join code doesn’t match this space. Check for a typo, or ask whoever invited you.";
    await userEvent.type(await screen.findByRole("textbox", { name: "Character 1 of 8" }), "ACDEFGHJ");
    await seatAs("Ada");
    const first = await screen.findByText(copy);
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Character 1 of 8"));
    await userEvent.keyboard("MNPQRTUV");
    await waitFor(() => expect(calls.filter((c) => String(c[1]).endsWith("/join"))).toHaveLength(2));
    await waitFor(() => expect(screen.getByText(copy)).not.toBe(first));
    expect(screen.getByText(copy).closest("[role=alert]")).not.toBeNull();
  });

  it("does not promise a name step to a visitor who already has one", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    const ok = strangerApi([]);
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) =>
      path === "/api/me" && method === "GET" ? me : ok(method, path, body)) as typeof api);
    renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    expect(await screen.findByText(/Enter the join code from your teammate\./)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Enter the join code from your teammate\./).textContent).toBe("Enter the join code from your teammate."));
    expect(screen.queryByText(/pick a display name next/)).toBeNull();
  });
});

describe("SpacePage a join refused late, and the parked invite", () => {
  const locked = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
  const defaultApi = vi.mocked(api).getMockImplementation()!;
  const page = () => renderApp(<SpacePage />, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
  const joins = () => vi.mocked(api).mock.calls.filter(([, p]) => String(p).endsWith("/join")).map((c) => c[2]);
  const parked = () => sessionStorage.getItem("parley:pending-invite");

  afterEach(() => {
    window.history.replaceState(null, "", "/");
    sessionStorage.clear();
    vi.mocked(api).mockImplementation(defaultApi);
  });

  it.each([
    ["typed", "WXY34679"],
    ["pasted six-character", "WXY346"],
  ])("sends a %s code entered during a refused join exactly once", async (how, next) => {
    view = locked;
    const refuse: (() => void)[] = [];
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path.endsWith("/join")) {
        return new Promise((_, reject) => refuse.push(() => reject(new ApiError(403, "refused"))));
      }
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    page();
    const first = await screen.findByRole("textbox", { name: "Character 1 of 8" });
    await userEvent.type(first, "ACDEFGHJ");
    await waitFor(() => expect(joins()).toHaveLength(1));
    if (how === "typed") await userEvent.type(first, next);
    else {
      await userEvent.click(first);
      await userEvent.paste(next);
    }
    expect(joins()).toHaveLength(1);

    await act(async () => refuse[0]());
    expect(joins()).toEqual([{ passcode: "ACDEFGHJ" }, { passcode: next }]);

    // The second refusal clears the cells and sends nothing more.
    await act(async () => refuse[1]());
    expect(joins()).toHaveLength(2);
    expect((first as HTMLInputElement).value).toBe("");
  });

  it("shows a throttle refusal after a failed invite retry", async () => {
    localStorage.clear();
    view = locked;
    let tries = 0;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me") throw new ApiError(401, "unauthorized");
      if (path.endsWith("/invite")) throw new ApiError(++tries === 1 ? 503 : 429, "failed");
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Retry invite" }));
    expect(await screen.findByText(/Too many tries/)).toBeTruthy();
    expect(screen.queryByText("Continue with your invite")).toBeNull();
    expect(tries).toBe(2);
  });

  it("waits for fresh membership before discarding a parked invitation", async () => {
    view = locked;
    parkInviteHandle("acme", "platform-team", "saved");
    let finish!: (value: SpaceView) => void;
    const fresh = new Promise<SpaceView>(done => { finish = done; });
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) =>
      path.endsWith("/platform-team") ? fresh : defaultApi(method, path, body)) as typeof defaultApi);
    const { queryClient, rerender } = renderApp(<></>, { route: "/o/acme/s/platform-team", path: "/o/:org/s/:slug" });
    queryClient.setQueryData(["space", "acme", "platform-team"], space);
    rerender(<SpacePage />);
    expect(parked()).toContain("saved");
    await act(async () => finish(locked));
    await waitFor(() => expect(joins()).toEqual([{ handle: "saved" }]));
  });

  it("holds manual input until identity discovery finishes", async () => {
    view = locked;
    let finish!: (value: Me) => void;
    const identity = new Promise<Me>(done => { finish = done; });
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) =>
      path === "/api/me" ? identity : defaultApi(method, path, body)) as typeof defaultApi);
    const { queryClient } = page();
    await waitFor(() => expect(queryClient.getQueryData(["space", "acme", "platform-team"])).toBeTruthy());
    expect(screen.queryByLabelText("Join code")).toBeNull();
    await act(async () => finish(me));
    await userEvent.click(await screen.findByLabelText("Character 1 of 8"));
    await userEvent.paste("ACDEFG");
    await waitFor(() => expect(joins()).toEqual([{ passcode: "ACDEFG" }]));
  });

  it("retires the name form when a full identity arrives during registration", async () => {
    localStorage.clear();
    view = locked;
    parkInviteHandle("acme", "platform-team", "saved");
    vi.mocked(api).mockImplementation(strangerish(defaultApi as typeof api));
    const { queryClient } = page();
    await screen.findByRole("dialog");
    act(() => { queryClient.setQueryData(["me"], me); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(joins()).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Continue with your invite" }));
    await waitFor(() => expect(joins()).toEqual([{ handle: "saved" }]));
    expect(vi.mocked(api).mock.calls.some(([m, p]) => m === "POST" && p === "/api/me")).toBe(false);
  });

  it("resumes an expired seat once, even if the visitor submits again while saving", async () => {
    rememberOpenSession("Sam");
    view = locked;
    let finish!: () => void;
    const saving = new Promise<void>(done => { finish = done; });
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me" && method === "GET") throw new ApiError(401, "unauthorized");
      if (path === "/api/me") await saving;
      if (path === "/api/me/avatar") return me;
      if (path.endsWith("/join")) view = { ...space, sessions: [] };
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    parkInviteHandle("acme", "platform-team", "saved");
    page();
    const submit = await screen.findByRole("button", { name: "Take a seat as a new guest" });
    await userEvent.click(submit);
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(submit.closest("form")!);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    await act(async () => finish());
    expect(await screen.findByText("You’re in")).toBeTruthy();
    expect(vi.mocked(api).mock.calls.filter(([method, path]) => method === "POST" && path === "/api/me")).toHaveLength(1);
    expect(vi.mocked(api).mock.calls.filter(([, path]) => path === "/api/me/avatar")).toHaveLength(1);
    expect(joins()).toEqual([{ handle: "saved" }]);
  });

  it("shows progress without taking a manual code away during a slow join", async () => {
    view = locked;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) =>
      path.endsWith("/join") ? new Promise(() => {}) : defaultApi(method, path, body)) as typeof defaultApi);
    page();
    const first = await screen.findByLabelText("Character 1 of 8");
    await userEvent.type(first, "ACDEFG");
    expect(joins()).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Use six-character code" }));
    expect(await screen.findByText("Joining Platform Team…")).toBeTruthy();
    expect(screen.getByLabelText("Character 1 of 8")).toBe(first);
    expect(joins()).toEqual([{ passcode: "ACDEFG" }]);
  });

  it("explains missing organization access for a space with no code", async () => {
    view = { ...locked, protected: false };
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/auth") return { mode: "oidc" };
      if (path.endsWith("/join")) throw new ApiError(404, "no such org", undefined, undefined, { code: "not_org_member" });
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    page();
    await userEvent.click(await screen.findByRole("button", { name: "Take a seat" }));
    expect(await screen.findByText(/Ask the sender for an organization invitation/)).toBeTruthy();
    expect(joins()).toEqual([{}]);
    expect(vi.mocked(api).mock.calls.some(([, path]) => path.endsWith("/enroll"))).toBe(false);
  });

  it("discards an obsolete mint response when a new link replaces it", async () => {
    localStorage.clear();
    view = locked;
    let resolve!: (value: { handle: string }) => void;
    const old = new Promise<{ handle: string }>(done => { resolve = done; });
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me") throw new ApiError(401, "unauthorized");
      if (path.endsWith("/invite")) return (body as { passcode: string }).passcode === "TEAM49" ? old : { handle: "new" };
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=TEAM49");
    page();
    await waitFor(() => expect(vi.mocked(api).mock.calls.some(([, path]) => path.endsWith("/invite"))).toBe(true));
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=K7M2QXPA");
    act(() => { window.dispatchEvent(new Event("hashchange")); });
    await screen.findByRole("dialog");
    await act(async () => resolve({ handle: "old" }));
    expect(JSON.parse(parked()!).handle).toBe("new");
  });

  it("lets a nonmember return to manual entry after an uncertain write", async () => {
    view = locked;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path.endsWith("/join")) throw new Error("offline");
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    page();
    await userEvent.type(await screen.findByLabelText("Character 1 of 8"), "ACDEFGHJ");
    await userEvent.click(await screen.findByRole("button", { name: "Back to join" }));
    expect(await screen.findByLabelText("Join code")).toBeTruthy();
    expect(joins()).toEqual([{ passcode: "ACDEFGHJ" }]);
  });

  it("checks an uncertain join without submitting a second write", async () => {
    view = locked;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path.endsWith("/join")) throw new Error("lost response");
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    parkInviteHandle("acme", "platform-team", "single-use");
    page();
    const retry = await screen.findByRole("button", { name: "Check membership" });
    expect(screen.queryByLabelText("Join code")).toBeNull();
    view = { ...space, sessions: [] };
    await userEvent.click(retry);
    expect(await screen.findByText("You’re in")).toBeTruthy();
    expect(screen.queryByText("Start a poker room")).toBeNull();
    expect(joins()).toEqual([{ handle: "single-use" }]);
  });

  it("does not join before a slow read identifies an existing member", async () => {
    let resolve!: (value: SpaceView) => void;
    const waiting = new Promise<SpaceView>(done => { resolve = done; });
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) =>
      path.endsWith("/platform-team") ? waiting : defaultApi(method, path, body)) as typeof defaultApi);
    parkInviteHandle("acme", "platform-team", "unused");
    page();
    await screen.findByText("Finding the space…");
    await act(async () => resolve(space));
    await findSessionsHeading();
    expect(joins()).toEqual([]);
  });

  it("wipes malformed invitation fragments and offers manual recovery", async () => {
    view = locked;
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=%EF%");
    page();
    expect(await screen.findByText(/Check the invite link/)).toBeTruthy();
    expect(window.location.hash).toBe("");
    expect(joins()).toEqual([]);
  });

  it("accepts an invite reopened in the same tab", async () => {
    view = locked;
    page();
    await screen.findByLabelText("Join code");
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=ACDEFGHJ");
    act(() => { window.dispatchEvent(new Event("hashchange")); });
    await waitFor(() => expect(joins()).toEqual([{ passcode: "ACDEFGHJ" }]));
    expect(window.location.hash).toBe("");
  });

  it("retries identity discovery without offering registration on a failed read", async () => {
    view = locked;
    let failed = true;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me" && failed) throw new ApiError(500, "failed");
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=ACDEFGHJ");
    page();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("dialog")).toBeNull();
    failed = false;
    await userEvent.click(retry);
    await waitFor(() => expect(joins()).toEqual([{ passcode: "ACDEFGHJ" }]));
  });

  it("keeps a parked invite across a reload of the sign-in gate", async () => {
    view = locked;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me") throw new ApiError(401, "unauthorized");
      if (path === "/api/auth") return { mode: "oidc" };
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    parkInviteHandle("acme", "platform-team", "HANDLE-1");
    const before = parked();
    const first = page();
    expect(await screen.findByText("Sign in to join Platform Team")).toBeTruthy();
    first.unmount();

    // The reload, then back from the provider: same handle, same timestamp.
    expect(parked()).toBe(before);
    vi.mocked(api).mockImplementation(defaultApi);
    page();
    await waitFor(() => expect(joins()).toEqual([{ handle: "HANDLE-1" }]));
    expect(parked()).toBeNull();
  });

  it("retries authentication discovery before submitting a name", async () => {
    view = locked;
    let named = false;
    let offline = true;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me") {
        named ||= method === "POST";
        return named ? me : Promise.reject(new ApiError(401, "unauthorized"));
      }
      if (path === "/api/me/avatar") return me;
      if (path === "/api/auth" && offline) throw new Error("auth read failed");
      if (path.endsWith("/invite")) return { handle: "HANDLE-1" };
      if (path.endsWith("/join")) return undefined;
      return defaultApi(method, path, body);
    }) as typeof defaultApi);
    window.history.replaceState(null, "", "/o/acme/s/platform-team#c=K7M2QXPA");
    page();
    await waitFor(() => expect(parked()).not.toBeNull());
    offline = false;
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await userEvent.type(await screen.findByLabelText(/name/i, { selector: "input" }), "Marcus{Enter}");
    await waitFor(() => expect(joins()).toEqual([{ handle: "HANDLE-1" }]));
    await waitFor(() => expect(parked()).toBeNull());
  });
});
