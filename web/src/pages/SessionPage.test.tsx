import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { renderApp } from "../test/render";
import { api, ApiError, action } from "../lib/api";
import { createPluginBridge } from "../lib/pluginBridge";
import type { Envelope, Me, SpaceView } from "../lib/api";
import { SessionPage } from "./SessionPage";
import { rememberOpenSession } from "../lib/sessionMemory";
import { useSession } from "../lib/useSession";
import * as kinds from "../lib/kinds";
import { notificationAudio } from "../lib/notificationAudio";

const me: Me = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40, announceThrows: false };

const envelope: Envelope = {
  id: "sess-1",
  kind: "standup",
  title: "Daily",
  phase: "speaking",
  revealed: false,
  version: 1,
  facilitatorId: "dana",
  facilitatorConnected: true,
  endedAt: null,
  presence: ["marcus"],
  orgSlug: "acme",
  spaceSlug: "platform-team",
  participants: [{ userId: "dana", name: "Dana Whitfield", avatarHue: 120, spectator: false }],
  serverTime: "2026-08-18T10:00:00.000Z",
  state: {
    entries: [{ userId: "dana", yesterday: "", today: "", blockers: "", position: 1, skipped: false }],
    currentSpeakerId: "dana",
    speakerStartedAt: "2026-08-18T10:00:00.000Z",
    secondsPerPerson: 90,
  },
} as unknown as Envelope;

/**
 * Mirrors Envelope.RedactForGuest (internal/session/registry.go): blank both
 * tenancy slugs and keep only presence ∪ facilitator ∪ self. Guest tests must
 * drive this shape — putting orgSlug back on a hand-written mock is the blind
 * spot that hid #402.
 */
function redactForGuest(env: Envelope, selfID: string): Envelope {
  const here = new Set<string>([...env.presence, env.facilitatorId]);
  if (selfID) here.add(selfID);
  return {
    ...env,
    orgSlug: "",
    spaceSlug: "",
    participants: env.participants.filter((p) => here.has(p.userId)),
  };
}

// api() is called by useMe, the sidebar space query, and AppShell's auth-mode
// query. Only the session's own connection status matters for this test, so
// every other call is answered with a harmless stand-in.
vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (_method: string, path: string, body?: unknown) => {
      if (path === "/api/me") return apiMeResponse;
      if (path === "/api/me/settings") return (apiMeResponse = { ...apiMeResponse, ...(body as Partial<Me>) });
      if (path === "/api/auth") return { mode: "open" };
      if (path.startsWith("/api/orgs/acme/spaces/"))
        return { name: "Platform Team", members: mockSpaceMembers, sessions: [], ...mockSpaceExtra };
      if (path.endsWith("/links")) return { links: [] };
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    }),
    action: vi.fn(async () => undefined),
  };
});

vi.mock("../lib/pluginBridge", async () => {
  const actual = await vi.importActual<typeof import("../lib/pluginBridge")>("../lib/pluginBridge");
  return {
    ...actual,
    createPluginBridge: vi.fn(actual.createPluginBridge),
  };
});

// Who the SPACE says its members are — deliberately not the same list as the
// room's roster, so a case can prove the shell is fed the room's.
let mockSpaceMembers: {
  userId: string;
  name: string;
  avatarHue: number;
  spectator: boolean;
  at?: { sessionId: string; title: string };
}[] = [];

// Extra SpaceView fields per case: protected/passcode decide the invite link.
let mockSpaceExtra: Record<string, unknown> = {};

vi.mock("../lib/notificationAudio", () => ({
  notificationAudio: {
    activate: vi.fn(async () => true),
    play: vi.fn(async () => true),
    hits: vi.fn(() => () => {}),
    stop: vi.fn(),
    enabled: false,
  },
}));

// What GET /api/me answers. Swapped per-case: a link guest whose storage is
// gone recovers its identity from exactly this route.
let apiMeResponse: Me = me;
// The kind under test is swapped per-case; the mock reads it at render time.
let mockKind = "standup";
// Who the room says is running it. Swapped per-case: the guest-link panel is
// the facilitator's alone.
let mockFacilitatorId = "dana";
// The room state is kind-shaped (poker carries stories/deck, standup carries
// entries) — swapped alongside mockKind so a poker render gets poker state.
let mockState: unknown = envelope.state;
// The org the envelope names. The sidebar's space lookup is addressed by it,
// and a slug alone is not an address — for a *member*, empty is a broken
// envelope. Link guests get "" from RedactForGuest; see mockData.
let mockOrgSlug = "acme";
// Full envelope override. Guest cases set this to a RedactForGuest result so
// the page is exercised against the real redacted wire shape.
let mockData: Envelope | null = null;
// A background refetch that failed while prior data is still cached — the
// react-query shape after invalidate+retry:false rejects. Distinct from a
// genuine miss, which leaves data undefined.
let mockSessionError = false;
let mockSessionHasData = true;
let mockStatus = "stale";
const retryConnection = vi.fn();

vi.mock("../lib/useSession", () => ({
  REACTION_TTL_MS: 3000,
  useSession: vi.fn(() => ({
    data: !mockSessionHasData
      ? undefined
      : (mockData ??
        ({
          ...envelope,
          kind: mockKind,
          facilitatorId: mockFacilitatorId,
          state: mockState,
          orgSlug: mockOrgSlug,
        } as Envelope)),
    isLoading: false,
    isError: mockSessionError,
    status: mockStatus,
    retryConnection,
    refetch: () => {},
    reactions: [],
  })),
}));

beforeEach(() => {
  mockSpaceMembers = [];
  mockSpaceExtra = {};
  mockKind = "standup";
  mockFacilitatorId = "dana";
  mockState = envelope.state;
  mockOrgSlug = "acme";
  mockData = null;
  mockSessionError = false;
  mockSessionHasData = true;
  mockStatus = "stale";
  retryConnection.mockClear();
  apiMeResponse = me;
  localStorage.clear();
  sessionStorage.clear();
  vi.mocked(createPluginBridge).mockClear();
  vi.mocked(action).mockClear();
  vi.mocked(notificationAudio.play).mockClear();
  // The expired-session case swaps api's implementation; put the default back
  // so later cases are not stranded behind a closed-over signedIn=false.
  vi.mocked(api).mockImplementation(async (_method: string, path: string, body?: unknown) => {
    if (path === "/api/me") return apiMeResponse;
    if (path === "/api/me/settings") return (apiMeResponse = { ...apiMeResponse, ...(body as Partial<Me>) });
    if (path === "/api/auth") return { mode: "open" };
    if (path.startsWith("/api/orgs/acme/spaces/"))
      return { name: "Platform Team", members: mockSpaceMembers, sessions: [], ...mockSpaceExtra };
    if (path.endsWith("/links")) return { links: [] };
    if (path.includes("/plugins/panels")) return [];
    throw new Error(`unexpected api call: ${path}`);
  });
});

describe("Standup summary link", () => {
  const url = "/session/sess-1?view=summary";
  const route = { route: url, path: "/session/:id" };
  function summaryRead(read: () => Promise<Envelope>) {
    const ordinary = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((method, path) =>
      path === "/api/sessions/sess-1" ? read() : ordinary(method, path),
    );
  }
  const closed = {
    ...envelope,
    endedAt: "2026-08-18T10:30:00.000Z",
    state: {
      entries: [
        { userId: "dana", today: "Finish the rollout", yesterday: "", blockers: "Waiting for sign-off", postedAt: envelope.serverTime },
        { userId: "skipped", name: "Priya Shah", today: "Skipped draft", yesterday: "", blockers: "", skipped: true },
      ],
    },
  } as unknown as Envelope;

  it("offers a direct summary URL in an ended standup", async () => {
    mockData = { ...envelope, endedAt: closed.endedAt };
    renderApp(<SessionPage />, { ...route, route: "/session/sess-1" });
    const link = await screen.findByRole("link", { name: "Open read-only summary" });
    expect(link.getAttribute("href")).toBe(url);
  });

  it.each(["member", "bound guest"])("renders only the ended digest for a %s via the existing GET", async (viewer) => {
    const admitted = viewer === "bound guest" ? redactForGuest(closed, me.id) : closed;
    vi.mocked(api).mockClear();
    vi.mocked(useSession).mockClear();
    summaryRead(async () => admitted);

    renderApp(<SessionPage />, route);

    expect(await screen.findByRole("heading", { name: "Daily" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Updates" })).getByText("Finish the rollout")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Blockers" })).getByText(/Waiting for sign-off/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "Who spoke" }).textContent).toMatch(/1 of 2 spoke.*Skipped: Priya Shah/);
    expect(screen.queryByText("Skipped draft")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(vi.mocked(api).mock.calls).toEqual([["GET", "/api/sessions/sess-1"]]);
    expect(vi.mocked(useSession)).not.toHaveBeenCalled();
  });

  it("withholds the cached recap and controls when the room reopens", async () => {
    summaryRead(vi.fn().mockResolvedValueOnce(closed).mockResolvedValueOnce({ ...closed, endedAt: null }));
    const { queryClient } = renderApp(<SessionPage />, route);
    await screen.findByRole("heading", { name: "Daily" });

    await act(async () => { await queryClient.refetchQueries(); });

    expect(await screen.findByText("The summary is available after the standup ends.")).toBeTruthy();
    expect(screen.queryByText("Finish the rollout")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("discards a recap when the room read is denied on revalidation", async () => {
    summaryRead(vi.fn().mockResolvedValueOnce(closed).mockRejectedValueOnce(new ApiError(404, "session not found")));
    const { queryClient } = renderApp(<SessionPage />, route);
    await screen.findByText("Finish the rollout");

    await act(async () => { await queryClient.refetchQueries(); });

    expect(await screen.findByRole("heading", { name: "Summary unavailable" })).toBeTruthy();
    expect(screen.queryByText("Finish the rollout")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("SessionPage wiring", () => {
  it("saves the announce-others setting from your own seat and keeps it on", async () => {
    mockStatus = "live";
    mockData = {
      ...envelope,
      presence: ["marcus", "dana"],
      participants: [...envelope.participants, { userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false }],
      state: { ...envelope.state, entries: [...(envelope.state as unknown as { entries: unknown[] }).entries, { userId: "marcus", yesterday: "", today: "", blockers: "", position: 2, skipped: false }] },
    } as Envelope;
    renderApp(<SessionPage />);
    const seat = async () => (await screen.findAllByRole("button", { name: /^Marcus Okonjo, you/ }))[0];
    await userEvent.click(await seat());
    const item = screen.getByRole("menuitemcheckbox", { name: /Announce others' throws/ });
    expect(item.getAttribute("aria-checked")).toBe("false");
    await userEvent.click(item);
    expect(api).toHaveBeenCalledWith("PATCH", "/api/me/settings", expect.objectContaining({ announceThrows: true }));
    await userEvent.click(await seat());
    await waitFor(() => expect(screen.getByRole("menuitemcheckbox", { name: /Announce others' throws/ }).getAttribute("aria-checked")).toBe("true"));
  });

  it("hands a member the room's invite link, which lands on this room", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderApp(<SessionPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy invite link for teammates" }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/o/acme/s/platform-team?room=sess-1`);
  });

  it("announces a room that is still loading its component", async () => {
    const kind = kinds.getKind("standup")!;
    const pending = new Promise<never>(() => {});
    const lookup = vi.spyOn(kinds, "getKind").mockReturnValue({
      ...kind,
      Room: () => { throw pending; },
    });
    try {
      renderApp(<SessionPage />);
      expect(await screen.findByText("Opening the room…")).toBeTruthy();
      // The header keeps its tools while the room loads.
      expect(document.querySelector("[data-room-actions] [data-room-tools]")).not.toBeNull();
    } finally {
      lookup.mockRestore();
    }
  });

  it("starts a connection retry when the room is stale", async () => {
    renderApp(<SessionPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Retry now" }));
    expect(retryConnection).toHaveBeenCalledOnce();
  });

  it("plays classified transitions while the tab is hidden", async () => {
    apiMeResponse = { ...me, notificationSounds: true };
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    renderApp(<SessionPage />);
    await screen.findByRole("button", { name: "Mute notification sounds" });
    const onTransition = vi.mocked(useSession).mock.calls.at(-1)?.[2];
    expect(onTransition).toBeTypeOf("function");
    onTransition?.(
      envelope,
      {
        ...envelope,
        version: 2,
        state: { ...envelope.state, currentSpeakerId: "marcus" },
      } as unknown as Envelope,
    );
    await waitFor(() => expect(notificationAudio.play).toHaveBeenCalledWith("standup-turn"));
  });

  it("arms impact sounds only while the preference is on, and disarms on leaving", async () => {
    notificationAudio.enabled = false;
    apiMeResponse = { ...me, notificationSounds: true };
    const { unmount } = renderApp(<SessionPage />);
    await screen.findByRole("button", { name: "Mute notification sounds" });
    expect(notificationAudio.enabled).toBe(true);
    unmount();
    expect(notificationAudio.enabled).toBe(false);
  });

  it("leaves impact sounds off for a viewer who has not turned sounds on", async () => {
    notificationAudio.enabled = true;
    renderApp(<SessionPage />);
    await screen.findByRole("button", { name: "Unmute notification sounds" });
    expect(notificationAudio.enabled).toBe(false);
  });

  it("puts the saved sound preference in the header for built-in sessions", async () => {
    renderApp(<SessionPage />);
    const button = await screen.findByRole("button", { name: "Unmute notification sounds" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(button);
    await waitFor(() =>
      expect(vi.mocked(api)).toHaveBeenCalledWith("PATCH", "/api/me/settings", expect.objectContaining({
        notificationSounds: true,
      })),
    );
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  it("restores the saved header state and reports a failed change", async () => {
    vi.mocked(api).mockImplementation(async (method: string, path: string) => {
      if (method === "PATCH" && path === "/api/me/settings") {
        throw new ApiError(500, "settings failed");
      }
      if (path === "/api/me") return apiMeResponse;
      if (path === "/api/auth") return { mode: "open" };
      if (path.startsWith("/api/orgs/acme/spaces/")) {
        return { name: "Platform Team", members: [], sessions: [] };
      }
      throw new Error(`unexpected api call: ${path}`);
    });
    renderApp(<SessionPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Unmute notification sounds" }),
    );
    expect(await screen.findByText("settings failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unmute notification sounds" })).toBeTruthy();
  });

  // The sidebar's space lookup is org-scoped now, and the org comes from the
  // socket envelope. Pin the URL it is actually asked for: a slug on its own
  // addresses nothing.
  it("looks the space up under the org the envelope names", async () => {
    renderApp(<SessionPage />);
    await waitFor(() =>
      expect(
        vi.mocked(api).mock.calls.some(
          (c) => c[0] === "GET" && c[1] === "/api/orgs/acme/spaces/platform-team",
        ),
      ).toBe(true),
    );
  });

  // For a member, an envelope with no org used to disable the space query
  // silently: the sidebar simply came up empty and nothing said why. A
  // regression in what the socket sends has to be visible. (Link guests are
  // the deliberate exception — see the RedactForGuest cases below.)
  it("says so when a member envelope carries no org", async () => {
    mockOrgSlug = "";
    renderApp(<SessionPage />);
    expect(await screen.findByText(/no seat in this room/i)).toBeTruthy();
    // A dead end is a page, with a way out for someone who has an account.
    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to your spaces" }).getAttribute("href")).toBe("/");
  });

  // The shell used to be handed every member of the space, so somebody who
  // had never opened the meeting sat in the roster looking like an attendee —
  // the same confusion the table was fixed for, one panel over.
  it("lists the room's roster in the space nav, not the whole space, beside this room", async () => {
    mockSpaceMembers = [
      { userId: "dana", name: "Dana Whitfield", avatarHue: 120, spectator: false },
      { userId: "priya", name: "Priya Rao", avatarHue: 220, spectator: false },
    ];
    mockSpaceExtra = {
      sessions: [
        { id: "sess-1", kind: "standup", title: "Daily", endedAt: null },
        { id: "sess-9", kind: "poker", title: "Sprint 34 planning", endedAt: null },
      ],
    };
    renderApp(<SessionPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Rooms and people" }));
    const nav = within(document.getElementById("space-nav")!);
    await waitFor(() => expect(nav.getByRole("link", { name: /^Daily/ })).toBeTruthy());
    expect(nav.getByRole("link", { name: /^Daily/ }).getAttribute("aria-current")).toBe("page");
    expect(nav.getByRole("link", { name: /^Sprint 34 planning/ }).getAttribute("aria-current")).toBe(null);
    // Dana is on the envelope's roster; Priya is a member who never opened it.
    expect(nav.getByText("In this room · 1")).toBeTruthy();
    expect(nav.getAllByRole("button", { name: /^Dana Whitfield/ }).length).toBe(1);
    expect(nav.queryByRole("button", { name: /^Priya Rao/ })).toBeNull();
  });

  // Person.at is populated by the space endpoint alone. Feeding the shell the
  // envelope's roster instead therefore stripped every seat's `at`, and the
  // card went on to say "not in a session right now" about somebody visibly
  // sitting at the table the reader is looking at.
  it("says a seated person is at this table, not that they are nowhere", async () => {
    mockData = { ...envelope, presence: ["marcus", "dana"] };
    renderApp(<SessionPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Rooms and people" }));
    const nav = () => within(document.getElementById("space-nav")!);
    await waitFor(() => expect(nav().getByRole("button", { name: /^Dana Whitfield/ })).toBeTruthy());
    await userEvent.click(nav().getByRole("button", { name: /^Dana Whitfield/ }));

    const card = within(screen.getByRole("dialog", { name: "Dana Whitfield" }));
    expect(card.getByText("in this room now")).toBeTruthy();
    // And the offer to travel says so too: there is nowhere else to go.
    expect(card.getByText("Already in this room")).toBeTruthy();
  });

  // A seated member who is not present in *this* room but is present in
  // another one must not fall back to "not in a session right now" either —
  // the space's own roster already knows where they are, and that fallback
  // is exactly what the fix restores for a name not covered by presence.
  it("says a member seated in another session is there, from the space roster's own at", async () => {
    mockData = {
      ...envelope,
      participants: [
        ...envelope.participants,
        { userId: "priya", name: "Priya Rao", avatarHue: 220, spectator: false },
      ],
    };
    mockSpaceMembers = [
      { userId: "dana", name: "Dana Whitfield", avatarHue: 120, spectator: false },
      {
        userId: "priya",
        name: "Priya Rao",
        avatarHue: 220,
        spectator: false,
        at: { sessionId: "sess-2", title: "Sprint Planning" },
      },
    ];
    renderApp(<SessionPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Rooms and people" }));
    const nav = () => within(document.getElementById("space-nav")!);
    await waitFor(() => expect(nav().getByRole("button", { name: /^Priya Rao/ })).toBeTruthy());
    await userEvent.click(nav().getByRole("button", { name: /^Priya Rao/ }));

    const card = within(screen.getByRole("dialog", { name: "Priya Rao" }));
    expect(card.getAllByText(/Sprint Planning/).length).toBeGreaterThan(0);
    expect(card.getByRole("button", { name: /^Join / })).toBeTruthy();
  });

  it("passes the live connection status through to the room, so a stale link stays silent", async () => {
    renderApp(<SessionPage />);
    // StandupRoom's announcer defaults to "live" when no status prop is wired
    // through — this pins that SessionPage actually threads its own status
    // rather than relying on that permissive default.
    // The connection banner also carries role="status", so pick out the
    // turn announcer specifically — the sr-only <p>.
    const announcer = () =>
      screen.queryAllByRole("status").find((el) => el.tagName === "P" && !/…$/.test(el.textContent ?? ""))!;
    await waitFor(() => expect(announcer()).toBeTruthy());
    expect(announcer().textContent).toBe("");
  });

  // The kind fan-out used to be a ternary whose else-branch was standup, so a
  // session of any unrecognized kind silently rendered the standup room —
  // wrong controls, wrong actions, against real session state.
  it("tells the header the room has ended, so it says ended and not live", async () => {
    mockStatus = "live";
    mockData = { ...envelope, phase: "done", endedAt: "2026-08-18T10:30:00.000Z" } as Envelope;
    renderApp(<SessionPage />);
    await waitFor(() => expect(screen.getAllByText("Ended").length).toBeGreaterThan(0));
    expect(screen.queryByText("Live")).toBeNull();
  });

  // The space list is cached and may not have heard: the room's own word wins.
  it("files an ended room under History in the nav, even while the space list still calls it open", async () => {
    mockStatus = "live";
    mockData = { ...envelope, phase: "done", endedAt: "2026-08-18T10:30:00.000Z" } as Envelope;
    mockSpaceExtra = {
      sessions: [
        { id: "sess-1", kind: "standup", title: "Daily", endedAt: null, here: 2 },
        { id: "sess-9", kind: "poker", title: "Sprint 34 planning", endedAt: null, here: 0 },
      ],
    };
    renderApp(<SessionPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Rooms and people" }));
    const nav = within(document.getElementById("space-nav")!);
    await waitFor(() => expect(nav.getByRole("link", { name: /^Sprint 34 planning/ })).toBeTruthy());
    expect(nav.queryByRole("link", { name: /^Daily/ })).toBeNull();
    expect(nav.queryByText("Live now")).toBeNull();
    expect(nav.getAllByRole("link", { current: "page" }).map((a) => a.textContent)).toEqual(["History1"]);
  });

  it("renders no room at all for a kind it does not know", async () => {
    mockKind = "acme.retro";
    renderApp(<SessionPage />);
    expect(await screen.findByText(/doesn't know how to open/i)).toBeTruthy();
  });

  // A plugin-provided kind is not in KINDS on purpose — the ceremony lives in
  // the sandbox, not as a compiled Room. The envelope names the install so
  // this page can frame it without a second websocket or a hardcoded KindDef.
  it("opens a throw menu from a seat in a live room", async () => {
    mockStatus = "live";
    renderApp(<SessionPage />);
    await screen.findAllByRole("button", { name: /^Dana Whitfield, / });
    const dana = document.querySelector<HTMLElement>('[data-seat] button[data-throw-anchor="dana"]')!;
    expect(dana.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(dana);
    expect(screen.getByRole("menuitem", { name: "Heart at Dana" })).toBeTruthy();
  });

  it("seats a plugin room's present people in a host strip, outside the frame", async () => {
    mockStatus = "live";
    mockData = {
      ...envelope,
      kind: "acme-retro",
      kindUnavailable: false,
      plugin: { name: "retro", version: "1.0.0", grants: ["session:read"] },
      state: { columns: ["went-well"] },
      presence: ["marcus", "dana"],
      participants: [...envelope.participants, { userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false }],
    } as unknown as Envelope;
    renderApp(<SessionPage />);
    const strip = await screen.findByRole("group", { name: "People in the room" });
    expect(within(strip).getByRole("button", { name: /^Dana Whitfield, / })).toBeTruthy();
    expect(within(strip).getByRole("button", { name: /^Marcus Okonjo, you/ })).toBeTruthy();
    expect(strip.contains(screen.getByTitle("retro plugin panel"))).toBe(false);
  });

  describe("ending a plugin room", () => {
    const pluginRoom = (facilitatorId: string, extra: Partial<Envelope> = {}) =>
      ({
        ...envelope,
        kind: "acme-retro",
        kindUnavailable: false,
        plugin: { name: "retro", version: "1.0.0", grants: ["session:read"] },
        state: { columns: ["went-well"] },
        facilitatorId,
        ...extra,
      }) as unknown as Envelope;
    const openOptions = async () => fireEvent.click(await screen.findByRole("button", { name: "Room options" }));

    it("offers the facilitator End room, and confirming closes the session", async () => {
      mockData = pluginRoom("marcus");
      const ordinary = vi.mocked(api).getMockImplementation()!;
      vi.mocked(api).mockImplementation(async (method, path, body) =>
        method === "DELETE" ? undefined : ordinary(method, path, body),
      );
      renderApp(<SessionPage />);
      await openOptions();
      fireEvent.click(screen.getByRole("menuitem", { name: "End room" }));
      fireEvent.click(await screen.findByRole("button", { name: "End room" }));
      await waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledWith("DELETE", "/api/sessions/sess-1"));
    });

    it("tells the facilitator the room closed, and clears an earlier failure once a retry lands", async () => {
      mockData = pluginRoom("marcus");
      const ordinary = vi.mocked(api).getMockImplementation()!;
      let fail = true;
      vi.mocked(api).mockImplementation(async (method, path, body) => {
        if (method !== "DELETE") return ordinary(method, path, body);
        if (fail) throw new ApiError(500, "boom");
      });
      renderApp(<SessionPage />);
      const end = async () => {
        await openOptions();
        fireEvent.click(screen.getByRole("menuitem", { name: "End room" }));
        fireEvent.click(await screen.findByRole("button", { name: "End room" }));
      };
      await end();
      expect(await screen.findByText("Could not end the room. Try again.")).toBeTruthy();
      fail = false;
      await end();
      expect(await screen.findByText(/Room ended — members can still open the results/)).toBeTruthy();
      expect(screen.queryByText("Could not end the room. Try again.")).toBeNull();
    });

    it("hands the chair over through the facilitator endpoint", async () => {
      mockData = pluginRoom("marcus");
      const ordinary = vi.mocked(api).getMockImplementation()!;
      vi.mocked(api).mockImplementation(async (method, path, body) =>
        method === "POST" && path.endsWith("/facilitator") ? undefined : ordinary(method, path, body),
      );
      renderApp(<SessionPage />);
      await openOptions();
      fireEvent.click(screen.getByRole("menuitem", { name: "Hand off the room…" }));
      const dialog = await screen.findByRole("dialog", { name: "Hand the room to someone else" });
      fireEvent.click(within(dialog).getByRole("button", { name: /Dana Whitfield/ }));
      await waitFor(() =>
        expect(vi.mocked(api)).toHaveBeenCalledWith("POST", "/api/sessions/sess-1/facilitator", { userId: "dana" }),
      );
    });

    it("offers the facilitator Reopen on an ended room, and a participant none", async () => {
      const ordinary = vi.mocked(api).getMockImplementation()!;
      vi.mocked(api).mockImplementation(async (method, path, body) =>
        method === "POST" && path.endsWith("/reopen") ? undefined : ordinary(method, path, body),
      );
      mockData = pluginRoom("dana", { endedAt: "2026-08-18T11:00:00.000Z" });
      const { unmount } = renderApp(<SessionPage />);
      expect(await screen.findByText("This room has ended")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Reopen it" })).toBeNull();
      unmount();
      mockData = pluginRoom("marcus", { endedAt: "2026-08-18T11:00:00.000Z" });
      renderApp(<SessionPage />);
      fireEvent.click(await screen.findByRole("button", { name: "Reopen it" }));
      await waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledWith("POST", "/api/sessions/sess-1/reopen"));
    });

    it("offers a participant no End room", async () => {
      mockData = pluginRoom("dana");
      renderApp(<SessionPage />);
      await openOptions();
      expect(screen.queryByRole("menuitem", { name: "End room" })).toBeNull();
    });

    it("offers no End room once the room has ended", async () => {
      mockData = pluginRoom("marcus", { endedAt: "2026-08-18T11:00:00.000Z" });
      renderApp(<SessionPage />);
      await openOptions();
      expect(screen.queryByRole("menuitem", { name: "End room" })).toBeNull();
    });

    it("offers a link guest no End room, even one the envelope names as facilitator", async () => {
      apiMeResponse = { id: "guest-1", name: "Priya Raman", avatarHue: 200, linkSessionId: "sess-1", linkExpiresAt: "2099-01-01T10:00:00.000Z" };
      mockData = redactForGuest(pluginRoom("guest-1", { presence: ["guest-1"] }), "guest-1");
      renderApp(routed, { route: "/session/sess-1" });
      await openOptions();
      expect(screen.queryByRole("menuitem", { name: "End room" })).toBeNull();
    });
  });

  it("frames a plugin-provided kind in the full-room slot", async () => {
    mockKind = "acme-retro";
    mockData = {
      ...envelope,
      kind: "acme-retro",
      kindUnavailable: false,
      plugin: { name: "retro", version: "1.0.0", grants: ["session:read"] },
      state: { columns: ["went-well"] },
    } as unknown as Envelope;
    const posted = vi.spyOn(MessagePort.prototype, "postMessage");
    renderApp(<SessionPage />);
    const frame = await screen.findByTitle("retro plugin panel");
    expect(frame.getAttribute("src")).toBe("/plugin-ui/retro/1.0.0?slot=room");
    expect(frame.className.split(/\s+/)).not.toContain("h-64");
    expect(frame.className.split(/\s+/)).toContain("h-full");
    expect(screen.getByLabelText(/retro room/i).dataset.pluginSlot).toBe("room");
    expect(screen.queryByText(/doesn't know how to open/i)).toBeNull();
    expect(screen.queryByTestId("kind-unavailable")).toBeNull();

    await waitFor(() => expect(vi.mocked(createPluginBridge)).toHaveBeenCalled());
    const bridgeOpts = vi.mocked(createPluginBridge).mock.calls.at(-1)![0];
    expect(bridgeOpts.grants).toContain("session:read");
    // The frame is told which install it is, or its own room's state is
    // withheld from it as if it were somebody else's.
    expect((bridgeOpts as unknown as { plugin?: string }).plugin).toBe("retro");
    // And who is looking, so the plugin can mark the viewer's own notes.
    await waitFor(() =>
      expect(posted.mock.calls.some((c) => String(c[0]).includes('"selfId":"marcus"'))).toBe(true),
    );
    posted.mockRestore();

    await bridgeOpts.onAction("gather", { col: "went-well" });
    expect(vi.mocked(action)).toHaveBeenCalledWith("sess-1", "gather", { col: "went-well" }, {
      "X-Parley-Plugin-Route": "retro",
    });
  });

  // A ceremony whose plugin has been switched off is not the same thing as a
  // kind this build never heard of, and saying the wrong one sends an admin
  // looking for an upgrade instead of for the switch they flipped. The room
  // and its history are intact either way, so the copy says so.
  it("says the ceremony is switched off when its plugin is disabled", async () => {
    mockKind = "acme.retro";
    mockData = {
      ...envelope,
      kind: "acme.retro",
      state: null,
      kindUnavailable: true,
      plugin: { name: "retro", version: "1.0.0", grants: ["session:read"] },
    } as unknown as Envelope;
    renderApp(<SessionPage />);
    const said = await screen.findByTestId("kind-unavailable");
    expect(said.textContent).toMatch(/isn't running/i);
    expect(said.textContent).toMatch(/switches it on again/i);
    expect(screen.queryByText(/doesn't know how to open/i)).toBeNull();
    expect(screen.queryByTitle("retro plugin panel")).toBeNull();
    // A registered kind's own toolbar never mounts here, so the page brings one.
    expect(document.querySelector("[data-room-actions] [data-room-tools]")).not.toBeNull();
  });

  it("keeps the header tools when a registered ceremony is switched off", async () => {
    mockData = { ...envelope, kindUnavailable: true } as unknown as Envelope;
    renderApp(<SessionPage />);
    await screen.findByTestId("kind-unavailable");
    expect(document.querySelector("[data-room-actions] [data-room-tools]")).not.toBeNull();
  });

  it("gives a whiteboard its seats, its toolbar with an export, and its way out", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    mockKind = "core.board";
    mockFacilitatorId = "marcus";
    mockStatus = "live";
    mockData = { ...envelope, kind: "core.board", facilitatorId: "marcus", presence: ["dana"], state: { frozen: false, elements: [] } } as unknown as Envelope;
    const { unmount } = renderApp(<SessionPage />);
    await screen.findByRole("heading", { name: "Nothing on the board yet" });
    const people = screen.getAllByRole("group", { name: "People in the room" });
    expect(people).toHaveLength(1);
    expect(people[0].textContent).toContain("Dana");
    expect(document.querySelectorAll("[data-room-actions] [data-room-tools]")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Room options" }));
    expect(screen.getByRole("menuitem", { name: "Export CSV" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Deleted items…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
    await userEvent.click(screen.getByRole("menuitem", { name: "Freeze board" }));
    expect(action).toHaveBeenCalledWith(mockData.id, "freeze", {});
    await userEvent.click(screen.getByRole("button", { name: "Room options" }));
    expect(screen.getByRole("menuitem", { name: "End room" })).toBeTruthy();
    unmount();
    mockStatus = "removed";
    renderApp(<SessionPage />);
    expect(await screen.findByText("You no longer have access to this whiteboard.")).toBeTruthy();
  });

  it("gives a plugin room the header toolbar", async () => {
    mockKind = "acme-retro";
    mockData = {
      ...envelope,
      kind: "acme-retro",
      kindUnavailable: false,
      plugin: { name: "retro", version: "1.0.0", grants: ["session:read"] },
      state: { columns: ["went-well"] },
    } as unknown as Envelope;
    renderApp(<SessionPage />);
    await screen.findByTitle("retro plugin panel");
    const slot = document.querySelector("[data-room-actions]") as HTMLElement;
    expect(within(slot).getByRole("button", { name: "Room options" })).toBeTruthy();
  });

  it("keeps the header tools and the export in an ended poker room", async () => {
    mockData = { ...envelope, kind: "poker", state: pokerState, endedAt: "2026-08-18T10:30:00.000Z" } as unknown as Envelope;
    renderApp(<SessionPage />);
    // Poker's own toolbar, not the page's stand-in while the room loads.
    const present = await waitFor(() => {
      const el = document.querySelector('[data-room-actions] a[href*="kind=poker"]');
      expect(el).not.toBeNull();
      return el!;
    }, { timeout: 5000 });
    const slot = present.closest("[data-room-tools]") as HTMLElement;
    await userEvent.click(within(slot).getByRole("button", { name: "Room options" }));
    expect(await screen.findByText("Export CSV")).toBeTruthy();
  });
});

/**
 * A link guest holds a capability to take part in one room and nothing else.
 * Every control it must not see is refused by the server too — the point of
 * these assertions is that it is never offered one that would 403.
 */
// The guest identity is looked up by the room id from the URL, so these cases
// mount the real route rather than the bare page.
const routed = (
  <Routes>
    <Route path="/session/:id" element={<SessionPage />} />
  </Routes>
);

// Poker's guest guards (isFacilitator, canSpectate, Export CSV) only fire on
// poker's own state shape — a standup fixture never exercises them, so this
// mirrors the standup fixture with a poker-shaped state alongside it.
const pokerState = {
  deck: { name: "fibonacci", values: ["1", "2", "3", "5", "8"], ordinal: false },
  autoReveal: false,
  openVoting: false,
  currentStoryId: "story-1",
  stories: [
    {
      id: "story-1",
      ref: "PLAT-412",
      title: "Rate-limit the join endpoint",
      notes: "",
      position: 1,
      estimate: null,
      status: "voting",
      votedUserIds: [],
    },
  ],
};

describe.each([
  ["standup", envelope.state],
  ["poker", pokerState],
])("SessionPage for a link guest (%s)", (kind, state) => {
  const guest = { id: "guest-1", name: "Priya Raman", avatarHue: 200 };

  beforeEach(() => {
    mockKind = kind;
    mockState = state;
    // Real redacted wire shape — blank org/space, roster trimmed. Putting the
    // org slug back here is exactly how these tests used to miss #402.
    mockData = redactForGuest(
      {
        ...envelope,
        kind,
        state,
        presence: ["guest-1", "dana"],
        participants: [
          { userId: "dana", name: "Dana Whitfield", avatarHue: 120, spectator: false },
          { userId: "guest-1", name: guest.name, avatarHue: guest.avatarHue, spectator: false },
          // Space member not in the room — RedactForGuest must drop them.
          { userId: "absent", name: "Absent Member", avatarHue: 10, spectator: false },
        ],
      } as Envelope,
      guest.id,
    );
    expect(mockData.orgSlug).toBe("");
    expect(mockData.spaceSlug).toBe("");
    expect(mockData.participants.map((p) => p.userId).sort()).toEqual(["dana", "guest-1"]);
    sessionStorage.setItem(
      "parley.link-guest",
      JSON.stringify({
        sessionId: "sess-1",
        me: guest,
        expiresAt: "2099-01-01T10:00:00.000Z",
      }),
    );
  });

  it("says what the link is and when it runs out", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    expect((await screen.findByTestId("link-guest-banner")).textContent).toMatch(/guest link/i);
    // The redacted envelope must not be mistaken for a failed session read.
    expect(screen.queryByText(/no seat in this room/i)).toBe(null);
  });

  // The room renders in the Tabletop frame, and a link guest's frame is one
  // room: no rail, no space nav or its toggle, no tab bar, no crumb out.
  it("frames a guest in one room: banner, no rail, space nav or tab bar", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    const banner = await screen.findByTestId("link-guest-banner");
    const shell = document.querySelector('[data-world="tabletop"][data-shell]')!;
    expect(shell.hasAttribute("data-guest")).toBe(true);
    expect(shell.getAttribute("data-nav")).toBe("closed");
    expect(banner.closest("[data-guest-banner]")!.parentElement!.id).toBe("main");
    expect(banner.textContent).toContain("this room only, until");
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Space" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rooms and people" })).toBeNull();
    expect(document.querySelector("[data-rail], [data-tabbar], #space-nav")).toBeNull();
    // The redacted envelope has no space name, so the crumb is the room alone.
    expect(document.querySelector("[data-crumb-sep]")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Daily");
  });

  it("offers a guest no sounds control", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    expect(screen.queryByRole("button", { name: /sounds/i })).toBeNull();
  });

  it("offers a guest no invite of any kind", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    expect(screen.queryByRole("button", { name: /invite|guest links/i })).toBeNull();
  });

  // Split into one assertion per control (rather than one packed it()) so a
  // regression report names which control broke instead of just the first.
  it("has no space breadcrumb, or other way out into the space", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    expect(document.querySelector('a[href="/o/acme/s/platform-team"]')).toBe(null);
  });

  it("offers no export", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    expect(screen.queryByText("Export CSV")).toBe(null);
  });

  it("offers no end-session control", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    expect(screen.queryByRole("button", { name: /end session/i })).toBe(null);
  });

  it("offers no guest-links panel of its own", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    expect(screen.queryByRole("button", { name: /guest links/i })).toBe(null);
  });

  it("offers no profile dialog — renaming itself is refused, so it is not offered", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    expect(screen.queryByRole("button", { name: /account menu/i })).toBe(null);
  });

  it("offers no sidebar toggle either", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    expect(screen.queryByRole("button", { name: /^(hide|show) sidebar$/i })).toBe(null);
  });

  // A guest link is aimed at someone on a borrowed or shared machine, so the
  // seat has to be droppable on purpose: closing the tab leaves the HttpOnly
  // cookie valid for the whole life of the link.
  it("can leave the room, which spends the credential and strands nothing", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    await userEvent.click(screen.getByRole("button", { name: /leave room/i }));

    await waitFor(() =>
      expect(
        vi.mocked(api).mock.calls.some((c) => c[0] === "DELETE" && c[1] === "/api/me"),
      ).toBe(true),
    );
    // A dead link, not a seat — and the cached identity goes with it, so a
    // reload cannot paint the room back from session storage.
    expect(await screen.findByText(/no seat in this room/i)).toBeTruthy();
    expect(screen.getByRole("main")).toBeTruthy();
    // A guest has no spaces to go back to; the way onward is the sentence.
    expect(screen.queryByRole("link")).toBe(null);
    expect(screen.queryByTestId("link-guest-banner")).toBe(null);
    expect(sessionStorage.getItem("parley.link-guest")).toBe(null);
  });

  
  // Leave room is link-guest only. rememberOpenSession already skips link
  // principals, so wiping last-name here would discard an unrelated open-mode
  // seat this browser held before redeeming the guest link.
  it("preserves open-mode session memory when a link guest leaves", async () => {
    rememberOpenSession("Priya Raman");
    expect(localStorage.getItem("parley:last-name")).toBe("Priya Raman");
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    await userEvent.click(screen.getByRole("button", { name: /leave room/i }));
    await waitFor(() =>
      expect(
        vi.mocked(api).mock.calls.some((c) => c[0] === "DELETE" && c[1] === "/api/me"),
      ).toBe(true),
    );
    expect(localStorage.getItem("parley:last-name")).toBe("Priya Raman");
  });

  it("never asks the space route it is refused", async () => {
    // The mock accumulates across this file, so only this render's calls count.
    const before = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    const paths = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .slice(before)
      .map(([, path]) => path);
    // No org on a redacted envelope — any space lookup would be wrong.
    expect(paths.filter((p) => String(p).includes("/spaces/"))).toEqual([]);
    expect(paths).not.toContain("/api/me");
  });
});

describe("SessionPage guest departure with queued standup edits", () => {
  it.each([false, true])("cancels queued edits on Leave intent even when credential deletion fails: %s", async (deleteFails) => {
    window.dispatchEvent(new Event("parley:session-cleared"));
    const guest = { id: "guest-1", name: "Priya Raman", avatarHue: 200 };
    mockStatus = "live";
    mockData = redactForGuest({
      ...envelope,
      phase: "gathering",
      presence: [guest.id, "dana"],
      participants: [
        { userId: "dana", name: "Dana Whitfield", avatarHue: 120, spectator: false },
        { userId: guest.id, name: guest.name, avatarHue: guest.avatarHue, spectator: false },
      ],
      state: {
        ...envelope.state,
        mode: "async",
        commitments: [],
        kudos: [],
        entries: [{ userId: guest.id, yesterday: "", today: "", blockers: "", position: 1, skipped: false, ready: false }],
      },
    } as unknown as Envelope, guest.id);
    sessionStorage.setItem("parley.link-guest", JSON.stringify({ sessionId: "sess-1", me: guest, expiresAt: "2099-01-01T10:00:00.000Z" }));
    rememberOpenSession("Earlier open-mode seat");
    const writes: string[] = [];
    let releaseSave: () => void;
    let finishDelete: () => void;
    const defaultApi = vi.mocked(api).getMockImplementation()!;
    vi.mocked(action).mockImplementation(async (_id, name, payload) => {
      if (name !== "standup") return undefined;
      writes.push((payload as { today: string }).today);
      if (writes.length === 1) await new Promise<void>((resolve) => { releaseSave = resolve; });
      return undefined;
    });
    vi.mocked(api).mockImplementation((method, path) => {
      if (method === "DELETE" && path === "/api/me") {
        return new Promise((resolve, reject) => {
          finishDelete = () => deleteFails ? reject(new Error("could not delete token")) : resolve(undefined);
        });
      }
      return defaultApi(method, path);
    });
    try {
      renderApp(routed, { route: "/session/sess-1" });
      const today = await screen.findByLabelText("today");
      vi.useFakeTimers();
      fireEvent.change(today, { target: { value: "Already in flight" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(900); });
      fireEvent.change(today, { target: { value: "Do not publish after leaving" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(900); });
      expect(writes).toEqual(["Already in flight"]);
      fireEvent.click(screen.getByRole("button", { name: "Leave room" }));
      await act(async () => releaseSave!());
      const writesWhileDeleting = [...writes];
      await act(async () => finishDelete!());
      expect(writesWhileDeleting).toEqual(["Already in flight"]);
      expect(writes).toEqual(["Already in flight"]);
      expect(screen.getByText(/you've left this room/i)).toBeTruthy();
      expect(screen.queryByTestId("link-guest-banner")).toBeNull();
      expect(sessionStorage.getItem("parley.link-guest")).toBeNull();
      expect(localStorage.getItem("parley:last-name")).toBe("Earlier open-mode seat");
    } finally {
      vi.useRealTimers();
      vi.mocked(api).mockImplementation(defaultApi);
      vi.mocked(action).mockImplementation(async () => undefined);
      window.dispatchEvent(new Event("parley:session-cleared"));
    }
  });
});

/**
 * Local storage is a cache, not the identity. A guest in a private window, on a
 * second device, or after clearing site data holds a live cookie and nothing
 * else — and used to be dropped into the name gate, whose POST the server then
 * refuses to a link principal. That was a screen with no way out.
 */
describe("SessionPage for a link guest whose storage was cleared", () => {
  const linkMe: Me = {
    id: "guest-1",
    name: "Priya Raman",
    avatarHue: 200,
    linkSessionId: "sess-1",
    linkExpiresAt: "2099-01-01T10:00:00.000Z",
  };

  beforeEach(() => {
    // Nothing remembered — exactly what a cleared browser looks like.
    localStorage.clear();
    sessionStorage.clear();
    apiMeResponse = linkMe;
    // Same pin as the primary guest suite: reinjecting orgSlug/spaceSlug (or
    // leaving an absent member on the roster) must fail here, not only in UI
    // asserts that still pass with a non-redacted fixture.
    mockData = redactForGuest(
      {
        ...envelope,
        presence: ["guest-1", "dana"],
        participants: [
          { userId: "dana", name: "Dana Whitfield", avatarHue: 120, spectator: false },
          { userId: "guest-1", name: linkMe.name, avatarHue: linkMe.avatarHue, spectator: false },
          { userId: "absent", name: "Absent Member", avatarHue: 10, spectator: false },
        ],
      } as Envelope,
      linkMe.id,
    );
    expect(mockData.orgSlug).toBe("");
    expect(mockData.spaceSlug).toBe("");
    expect(mockData.participants.map((p) => p.userId).sort()).toEqual(["dana", "guest-1"]);
  });

  it("lands in the room rather than the name gate", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    expect(await screen.findByTestId("link-guest-banner")).toBeTruthy();
    expect(screen.queryByText(/What should we call you\?/i)).toBe(null);
  });

  // The shared-machine story, pinned as it actually behaves rather than as the
  // seat guarantee was once written. Session storage is tab-scoped, so a closed
  // tab does take the cached name and hue with it — but the HttpOnly cookie is
  // scoped to the *browsing session*, not the tab, so it survives as long as
  // any window of that browser stays open. The next person to open the room URL
  // is recovered into the same seat from the cookie alone. Only closing the
  // whole browser, or clicking Leave room, actually ends it.
  //
  // Limitation named, per the issue: real cookie lifetime is a browser
  // behavior neither jsdom nor Go's httptest can evaluate. What this pins is
  // the half that is ours — an empty session storage is not by itself enough to
  // unseat a guest.
  it("is reseated from the cookie alone when the tab's storage is gone", async () => {
    expect(sessionStorage.getItem("parley.link-guest")).toBe(null);
    const before = vi.mocked(api).mock.calls.length;
    renderApp(routed, { route: "/session/sess-1" });

    await screen.findByTestId("link-guest-banner");
    // It asked the server who it is, and was seated as the same guest.
    const paths = vi.mocked(api).mock.calls.slice(before).map((c) => c[1]);
    expect(paths).toContain("/api/me");
    expect(screen.queryByText(/What should we call you\?/i)).toBe(null);
  });

  // The recovery guard checks that the cookie's linkSessionId matches *this*
  // room, not merely that some linkSessionId is present. Without this case
  // every fixture in the file sets linkSessionId to the room's own id, so a
  // regression that dropped the room comparison would ship silently — a
  // guest holding a cookie for room A reseated into room B.
  it("is not seated when the cookie belongs to a different room", async () => {
    apiMeResponse = { ...linkMe, linkSessionId: "sess-2" };
    renderApp(routed, { route: "/session/sess-1" });
    await waitFor(() => expect(screen.queryByText(/Pulling up a chair/i)).toBe(null));
    expect(screen.queryByTestId("link-guest-banner")).toBe(null);
    // Still a link principal, just for another room: the dead end must not
    // send them to a landing page that is for accounts, nor tell them to ask
    // for a space link.
    expect(await screen.findByText(/no seat in this room/i)).toBeTruthy();
    expect(screen.queryByRole("link")).toBe(null);
    expect(screen.queryByText(/ask a teammate/i)).toBe(null);
    expect(screen.getByText(/ask whoever shared it/i)).toBeTruthy();
  });

  // A plain re-render (a poll landing, an unrelated state update elsewhere in
  // the tree) must not re-derive the guest and drop the seat.
  it("stays seated on a plain re-render", async () => {
    const { rerender } = renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    rerender(routed);
    expect(await screen.findByTestId("link-guest-banner")).toBeTruthy();
  });

  it("still shows no facilitator or space controls", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    expect(screen.queryByRole("button", { name: /account menu/i })).toBe(null);
    expect(screen.queryByRole("button", { name: /guest links/i })).toBe(null);
    expect(document.querySelector('a[href="/o/acme/s/platform-team"]')).toBe(null);
  });

  it("says when the seat runs out, from the server's own expiry", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    const banner = await screen.findByTestId("link-guest-banner");
    expect(banner.textContent).toMatch(
      new RegExp(new Date(linkMe.linkExpiresAt!).toLocaleString().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
  });

  // A guest link is aimed at someone on a borrowed or shared machine, so the
  // seat has to be droppable on purpose: closing the tab leaves the HttpOnly
  // cookie valid for the whole life of the link.
  it("can leave the room, which spends the credential and strands nothing", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    await userEvent.click(screen.getByRole("button", { name: /leave room/i }));

    await waitFor(() =>
      expect(
        vi.mocked(api).mock.calls.some((c) => c[0] === "DELETE" && c[1] === "/api/me"),
      ).toBe(true),
    );
    // A dead link, not a seat — and the cached identity goes with it, so a
    // reload cannot paint the room back from session storage.
    expect(await screen.findByText(/no seat in this room/i)).toBeTruthy();
    expect(screen.queryByTestId("link-guest-banner")).toBe(null);
    expect(sessionStorage.getItem("parley.link-guest")).toBe(null);
  });

  it("never asks the space route it is refused", async () => {
    const before = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByTestId("link-guest-banner");
    const paths = (api as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .slice(before)
      .map(([, path]) => path);
    expect(paths.filter((p) => String(p).includes("/spaces/"))).toEqual([]);
  });
});

describe("SessionPage guest-link panel", () => {
  it("is offered to the facilitator inside one Invite menu, beside the teammate link", async () => {
    mockFacilitatorId = "marcus";
    mockSpaceExtra = { protected: true, passcode: "TEAM49" };
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderApp(routed, { route: "/session/sess-1" });
    // The space has to load before the menu replaces the lone Guest links button.
    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    expect(screen.getByRole("button", { name: "Copy invite link for teammates" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Guest links for outsiders/ })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Copy invite link for teammates" }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/o/acme/s/platform-team?room=sess-1#c=TEAM49`);

    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await userEvent.click(screen.getByRole("button", { name: /Guest links for outsiders/ }));
    expect(await screen.findByRole("dialog", { name: "Guest links" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Guest links" })).toBeNull();
  });

  it("gives the facilitator no bare Guest links button once the space has loaded", async () => {
    mockFacilitatorId = "marcus";
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByRole("button", { name: "Invite" });
    expect(screen.queryByRole("button", { name: "Guest links" })).toBeNull();
  });

  it("lets members share the teammate link but never create guest links", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    expect(screen.getByRole("button", { name: "Copy invite link for teammates" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /guest links/i })).toBeNull();
  });

  it("offers a member no invite on a protected space that withheld its room code", async () => {
    // An embedded principal is never sent the code, so a copied link would
    // dead-end at the code gate.
    mockSpaceExtra = { protected: true };
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByRole("button", { name: /account menu/i });
    await waitFor(() => expect(vi.mocked(api).mock.calls.some(([, path]) => String(path).startsWith("/api/orgs/acme/spaces/"))).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("button", { name: "Copy invite link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
  });

  it("offers no invite in an ended room", async () => {
    mockFacilitatorId = "marcus";
    mockData = { ...envelope, facilitatorId: "marcus", endedAt: "2026-08-18T11:00:00.000Z" } as Envelope;
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByRole("button", { name: /account menu/i });
    expect(screen.queryByRole("button", { name: /invite|guest links/i })).toBeNull();
  });
});

describe("SessionPage phone actions", () => {
  let viewport: EventTarget & { matches: boolean };

  beforeEach(() => {
    viewport = Object.assign(new EventTarget(), { matches: false });
    const desktop = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) =>
      query.includes("min-width") ? viewport : desktop(query),
    );
  });

  it("puts Invite and the room options in the header, with no More menu", async () => {
    mockFacilitatorId = "marcus";
    mockSpaceExtra = { protected: true, passcode: "TEAM49" };
    renderApp(routed, { route: "/session/sess-1" });
    const invite = await screen.findByRole("button", { name: "Invite" });
    expect(invite.classList.contains("tt-room-invite")).toBe(true);
    expect(screen.queryByRole("button", { name: "More room actions" })).toBeNull();
    expect(document.querySelector("[data-room-actions]")!.contains(invite)).toBe(true);
    const options = screen.getByRole("button", { name: "Room options" });
    expect(document.querySelector("[data-room-actions]")!.contains(options)).toBe(true);
    await userEvent.click(options);
    expect(await screen.findByRole("menuitemcheckbox", { name: /Sounds/ })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(invite);
    expect(await screen.findByRole("button", { name: "Copy invite link for teammates" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /guest links/i }));
    const dialog = await screen.findByRole("dialog", { name: "Guest links" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(invite));
  });

  it("gives a room exactly one theme toggle, in the header", async () => {
    renderApp(routed, { route: "/session/sess-1" });
    await screen.findByRole("button", { name: "Room options" });
    const toggles = screen.getAllByRole("button", { name: /Switch to (dark|light|system) theme$/ });
    expect(toggles).toHaveLength(1);
    expect(document.querySelector("[data-top]")!.contains(toggles[0])).toBe(true);
  });

  it("keeps an in-flight sound preference change disabled", async () => {
    const callsBefore = vi.mocked(api).mock.calls.length;
    let save!: (value: Me) => void;
    const pending = new Promise<Me>((resolve) => { save = resolve; });
    const usual = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation((method, path, body) =>
      method === "PATCH" && path === "/api/me/settings" ? pending : usual(method, path, body),
    );
    renderApp(<SessionPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Unmute notification sounds" }));
    const sounds = screen.getByRole("button", { name: "Mute notification sounds" });
    expect(sounds.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(sounds);
    expect(vi.mocked(api).mock.calls.slice(callsBefore).filter(([method, path]) =>
      method === "PATCH" && path === "/api/me/settings",
    )).toHaveLength(1);
    apiMeResponse = { ...me, notificationSounds: true };
    await act(async () => save(apiMeResponse));
    await waitFor(() => {
      const savedSound = screen.getByRole("button", { name: "Mute notification sounds" });
      expect(savedSound.getAttribute("aria-pressed")).toBe("true");
      expect(savedSound.getAttribute("aria-disabled")).toBeNull();
    });
  });
});

describe("SessionPage expired-session overlay", () => {
  it.each(["cached", "pending"])("keeps the room mounted and clears member fields with a %s space lookup", async (initialLookup) => {
    rememberOpenSession("Marcus Okonjo");
    const spaceKey = ["space", "acme", "platform-team"];
    const otherSpaceKey = ["space", "other-org", "platform-team"];
    const publicSpace: SpaceView = { slug: "platform-team", name: "Platform Team", protected: true };
    const memberSpace: SpaceView = {
      ...publicSpace,
      passcode: "TEAM49",
      members: envelope.participants,
      sessions: [],
      visibility: "private",
      kinds: ["standup"],
    };
    const otherSpace: SpaceView = { ...memberSpace, name: "Other Platform Team", passcode: "TEAM50" };
    const remintedMe: Me = { ...me, id: "marcus-new" };
    let signedIn = true;
    let reminted = false;
    let resolveFirst!: (view: SpaceView) => void;
    const firstSpace = new Promise<SpaceView>((resolve) => {
      resolveFirst = resolve;
    });
    let remintedRequests = 0;
    let resolveReplacement!: (view: SpaceView) => void;
    const replacementSpace = new Promise<SpaceView>((resolve) => {
      resolveReplacement = resolve;
    });
    vi.mocked(api).mockImplementation(async (method: string, path: string) => {
      if (path === "/api/me") {
        if (method === "POST") {
          signedIn = true;
          reminted = true;
          return remintedMe;
        }
        if (!signedIn) throw new ApiError(401, "session ended");
        return reminted ? remintedMe : me;
      }
      if (path === "/api/auth") return { mode: "open" };
      if (method === "GET" && path === "/api/orgs/acme/spaces/platform-team") {
        if (reminted) {
          remintedRequests++;
          return replacementSpace;
        }
        return initialLookup === "cached" ? memberSpace : firstSpace;
      }
      if (path.endsWith("/links")) return { links: [] };
      if (path.includes("/plugins/panels")) return [];
      throw new Error(`unexpected api call: ${path}`);
    });

    const { queryClient } = renderApp(routed, { route: "/session/sess-1" });
    queryClient.setQueryData(otherSpaceKey, otherSpace);
    const otherSpaceState = queryClient.getQueryState(otherSpaceKey);
    // Room title from the envelope — must survive the overlay.
    expect(await screen.findByText("Daily")).toBeTruthy();
    await waitFor(() => {
      if (initialLookup === "cached") {
        expect(queryClient.getQueryData(spaceKey)).toEqual(memberSpace);
      } else {
        expect(queryClient.getQueryState(spaceKey)?.fetchStatus).toBe("fetching");
        expect(queryClient.getQueryData(spaceKey)).toBeUndefined();
      }
    });

    signedIn = false;
    await act(() => queryClient.resetQueries({ queryKey: ["me"] }));

    expect(await screen.findByRole("heading", { name: /your seat expired/i })).toBeTruthy();
    expect(screen.getByText("Daily")).toBeTruthy();

    try {
      await userEvent.click(screen.getByRole("button", { name: /take a seat as a new guest/i }));

      await waitFor(() => expect(remintedRequests).toBe(1));
      expect(queryClient.getQueryState(spaceKey)?.fetchStatus).toBe("fetching");
      await act(async () => {
        resolveFirst(memberSpace);
        await firstSpace;
      });
      expect(queryClient.getQueryData(spaceKey)).toEqual(initialLookup === "cached" ? publicSpace : undefined);
      expect(queryClient.getQueryState(otherSpaceKey)).toBe(otherSpaceState);
    } finally {
      resolveFirst(memberSpace);
      resolveReplacement(publicSpace);
    }
    await waitFor(() => expect(queryClient.getQueryState(spaceKey)?.fetchStatus).toBe("idle"));
  });
});

/**
 * useSession invalidates on every reconnect with retry:false. A single failed
 * background refetch used to flip SessionPage into "No seat" and unmount the
 * Room — which destroyed the standup draft living in useState inside
 * useOwnEntryDraft. Stale query data must keep the room mounted; only a miss
 * with no data is a genuine no-seat.
 */
describe("SessionPage transient session refetch failure", () => {
  beforeEach(() => {
    mockFacilitatorId = "dana";
    mockData = {
      ...envelope,
      participants: [
        { userId: "dana", name: "Dana Whitfield", avatarHue: 120, spectator: false },
        { userId: "marcus", name: "Marcus Okonjo", avatarHue: 40, spectator: false },
      ],
      state: {
        entries: [
          {
            userId: "marcus",
            yesterday: "",
            today: "",
            blockers: "",
            position: 1,
            skipped: false,
          },
        ],
        currentSpeakerId: "marcus",
        speakerStartedAt: "2026-08-18T10:00:00.000Z",
        secondsPerPerson: 90,
      },
    } as unknown as Envelope;
  });

  it("keeps the room mounted and the standup draft intact when a refetch fails", async () => {
    // react-query keeps prior data when a background refetch rejects — isError
    // with data still present. The old gate treated any isError as no-seat and
    // unmounted Room, wiping the draft. Mount under success, type into the
    // draft, then flip isError while data remains and re-render — proving the
    // room does not unmount across that transition.
    const { rerender } = renderApp(routed, { route: "/session/sess-1" });

    expect(await screen.findByText("Daily")).toBeTruthy();
    expect(screen.queryByText(/no seat in this room/i)).toBe(null);

    // Your own turn reads as prose until you choose to edit it.
    const editButton = screen.queryByRole("button", { name: "Edit my update" });
    if (editButton) fireEvent.click(editButton);
    const yesterday = screen.getAllByRole("textbox")[0] as HTMLTextAreaElement;
    fireEvent.change(yesterday, { target: { value: "half-typed blocker notes" } });
    expect(yesterday.value).toBe("half-typed blocker notes");

    mockSessionError = true;
    rerender(routed);

    expect(screen.getByText("Daily")).toBeTruthy();
    expect(screen.queryByText(/no seat in this room/i)).toBe(null);
    const yesterdayAfter = screen.getAllByRole("textbox")[0] as HTMLTextAreaElement;
    expect(yesterdayAfter.value).toBe("half-typed blocker notes");
  });

  it("starts a different session with its own update instead of the previous room's draft", async () => {
    const { rerender } = renderApp(routed, { route: "/session/sess-1" });
    fireEvent.click(await screen.findByRole("button", { name: "Edit my update" }));
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Only in the first room" } });
    mockData = {
      ...mockData!, id: "sess-2", title: "Another daily",
      state: { ...mockData!.state, entries: [{ userId: "marcus", yesterday: "", today: "Second room's update", blockers: "", position: 1, skipped: false }] },
    } as unknown as Envelope;
    rerender(routed);
    fireEvent.click(await screen.findByRole("button", { name: "Edit my update" }));
    expect((screen.getByLabelText("today") as HTMLTextAreaElement).value).toBe("Second room's update");
  });

  it("still shows no seat when the session query has no data", async () => {
    mockSessionError = true;
    mockSessionHasData = false;
    renderApp(routed, { route: "/session/sess-1" });
    expect(await screen.findByText(/no seat in this room/i)).toBeTruthy();
  });
});
