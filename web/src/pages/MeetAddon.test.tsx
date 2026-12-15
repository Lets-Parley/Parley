import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import { api, type Envelope } from "../lib/api";
import { MeetMainStage, MeetSidePanel } from "./MeetAddon";

const SDK = "https://www.gstatic.com/meetjs/addons/1.1.0/meet.addons.js";
/** A session id as the server mints them: a UUID. */
const SID = "0b6f3e2a-8c1d-4f5e-9a7b-2c3d4e5f6a7b";
const meetRow = { name: "meet", label: "Google Meet", sdkScript: SDK, cloudProjectNumber: "123" };

function envelope(facilitatorId: string): Envelope {
  return {
    id: SID,
    kind: "poker",
    title: "Sprint 12",
    phase: "voting",
    revealed: false,
    version: 1,
    facilitatorId,
    facilitatorConnected: true,
    endedAt: null,
    presence: ["ada"],
    orgSlug: "acme",
    spaceSlug: "platform",
    participants: [{ userId: "ada", name: "Ada", avatarHue: 1, spectator: false }],
    serverTime: "2026-09-22T10:00:00Z",
    state: {
      deck: { name: "fib", values: ["1", "2", "3"], ordinal: false },
      autoReveal: false,
      openVoting: false,
      currentStoryId: "st1",
      stories: [
        {
          id: "st1",
          ref: "",
          title: "Rate-limit the join endpoint",
          notes: "",
          position: 1,
          estimate: null,
          status: "voting",
          votedUserIds: [],
        },
      ],
    },
  };
}

let calls: { url: string; init: RequestInit }[];
let sockets: { url: string; protocols?: string | string[] }[];
let wsInstances: { onmessage?: (ev: { data: string }) => void; onclose?: (ev: { code: number; reason?: string }) => void }[];
let startActivity: ReturnType<typeof vi.fn>;
let providers: (typeof meetRow)[];
let facilitator = "ada";
let startingData: string | undefined;
let roomKind: string;
/**
 * Queued answers for the next `/api/embed/session` polls, consumed one per
 * call. A test with nothing queued gets the default one-shot success below —
 * the poll-resilience tests are the only ones that need more than one shape
 * of answer across the life of a single poll.
 */
let sessionResponses: Array<"network" | { status: number; retryAfter?: number } | { token: string }>;

function respond(url: string, method: string): unknown {
  if (url === "/api/auth") return { mode: "open", embedProviders: providers };
  if (url === "/api/me") return { id: "ada", name: "Ada", avatarHue: 1 };
  if (url === "/api/spaces") return [{ slug: "platform", name: "Platform", orgSlug: "acme", protected: false }];
  if (url === "/api/orgs/acme/spaces/platform")
    return {
      slug: "platform",
      name: "Platform",
      protected: false,
      members: [],
      sessions: [{ id: SID, kind: "poker", title: "Sprint 12", createdAt: "", endedAt: null, here: 1 }],
    };
  if (url === `/api/sessions/${SID}`) return { ...envelope(facilitator), kind: roomKind };
  if (url === "/api/embed/handoff") return { displayCode: "ABC-123", signinPath: "/embed/signin?c=xyz", expiresIn: 300 };
  if (url === "/api/embed/session") return { token: "fresh" };
  if (url.endsWith("/actions/vote") && method === "POST") return undefined;
  throw new Error(`unexpected ${method} ${url}`);
}

beforeEach(() => {
  sessionStorage.clear();
  document.head.querySelectorAll("script").forEach((s) => s.remove());
  calls = [];
  sockets = [];
  wsInstances = [];
  sessionResponses = [];
  providers = [meetRow];
  facilitator = "ada";
  roomKind = "poker";
  startingData = JSON.stringify({ sessionId: SID });
  startActivity = vi.fn(() => Promise.resolve());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url === "/api/embed/session" && sessionResponses.length > 0) {
        const next = sessionResponses.shift()!;
        if (next === "network") throw new TypeError("network down");
        if ("status" in next) {
          const headers = next.retryAfter ? { "Retry-After": String(next.retryAfter) } : undefined;
          return new Response(JSON.stringify({ error: "boom" }), { status: next.status, headers });
        }
        return new Response(JSON.stringify(next), { status: 200 });
      }
      const body = respond(url, init.method ?? "GET");
      return new Response(body === undefined ? null : JSON.stringify(body), { status: body === undefined ? 204 : 200 });
    }),
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      onmessage?: (ev: { data: string }) => void;
      onclose?: (ev: { code: number; reason?: string }) => void;
      constructor(url: string, protocols?: string | string[]) {
        sockets.push({ url, protocols });
        wsInstances.push(this);
      }
      close() {}
    },
  );
  vi.stubGlobal("meet", {
    addon: {
      createAddonSession: vi.fn(async () => ({
        createSidePanelClient: async () => ({ startActivity }),
        createMainStageClient: async () => ({
          getActivityStartingState: async () => ({ additionalData: startingData }),
        }),
      })),
    },
  });
});

/** jsdom never fetches a script, so the test plays the browser's part. */
async function loadSDK() {
  const script = await waitFor(() => {
    const s = document.head.querySelector<HTMLScriptElement>(`script[src="${SDK}"]`);
    if (!s) throw new Error("the SDK was never added");
    return s;
  });
  script.dispatchEvent(new Event("load"));
}

async function openRoom() {
  fireEvent.click(await screen.findByRole("button", { name: "Platform" }));
  fireEvent.click(await screen.findByRole("button", { name: /Sprint 12/ }));
  await screen.findByRole("heading", { name: "Rate-limit the join endpoint" });
}

describe("Meet side panel", () => {
  beforeEach(() => sessionStorage.setItem("parley.embed.token", "tok"));

  it.each(["ended", "spectating"])("explains why voting is unavailable when %s", async (state) => {
    renderApp(<MeetSidePanel />);
    await openRoom();
    const next = envelope("ada");
    next.version = 2;
    if (state === "ended") next.endedAt = "2026-09-22T10:05:00Z";
    else next.participants[0].spectator = true;
    act(() => wsInstances.at(-1)?.onmessage?.({ data: JSON.stringify(next) }));
    expect(await screen.findByText(state === "ended" ? /session has ended/i : /watching this round/i)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Your vote" })).toBeNull();
  });

  it("announces a lost connection and blocks votes until it reconnects", async () => {
    renderApp(<MeetSidePanel />);
    await openRoom();
    act(() => wsInstances.at(-1)?.onclose?.({ code: 1006 }));
    expect(await screen.findByText(/Reconnecting/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "2" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    expect(calls.filter((call) => call.url.endsWith("/actions/vote"))).toHaveLength(0);
  });

  it("does not talk about voting when a standup loses its connection", async () => {
    roomKind = "standup";
    renderApp(<MeetSidePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Platform" }));
    fireEvent.click(await screen.findByRole("button", { name: /Sprint 12/ }));
    await screen.findByRole("link", { name: "Open this room in Parley" });
    act(() => wsInstances.at(-1)?.onclose?.({ code: 1006 }));
    const note = await screen.findByText(/Reconnecting/);
    expect(note.textContent).toBe("Reconnecting — what you already saved is kept.");
  });

  it("replaces a removed room with the facilitator's explanation", async () => {
    renderApp(<MeetSidePanel />);
    await openRoom();
    act(() => wsInstances.at(-1)?.onclose?.({ code: 4001, reason: "Wrong room — join the other session" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("Wrong room"));
    expect(screen.queryByRole("group", { name: "Your vote" })).toBeNull();
  });

  it("keeps one vote in flight and confirms it after the server accepts it", async () => {
    const original = globalThis.fetch;
    let accept: (response: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => {
      if (url.endsWith("/actions/vote")) {
        calls.push({ url, init });
        return new Promise<Response>((resolve) => { accept = resolve; });
      }
      return original(url, init);
    }));
    renderApp(<MeetSidePanel />);
    await openRoom();
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    fireEvent.click(screen.getByRole("button", { name: "3" }));
    expect(calls.filter((call) => call.url.endsWith("/actions/vote"))).toHaveLength(1);
    expect(screen.getByText(/Sending vote/)).toBeTruthy();
    await act(async () => accept(new Response(null, { status: 204 })));
    expect(await screen.findByText(/Vote saved/)).toBeTruthy();
  });

  it("does not show an old round's delayed vote as saved in the next round", async () => {
    const original = globalThis.fetch;
    let accept: (response: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => {
      if (url.endsWith("/actions/vote")) return new Promise<Response>((resolve) => { accept = resolve; });
      return original(url, init);
    }));
    renderApp(<MeetSidePanel />);
    await openRoom();
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    const next = envelope("ada");
    next.version = 2;
    next.state.roundVersion = 2;
    act(() => wsInstances.at(-1)?.onmessage?.({ data: JSON.stringify(next) }));
    await waitFor(() => expect((screen.getByRole("button", { name: "2" }) as HTMLButtonElement).disabled).toBe(false));
    await act(async () => accept(new Response(null, { status: 204 })));
    expect(screen.queryByText(/Vote saved/)).toBeNull();
    expect((screen.getByRole("button", { name: "2" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(["/api/me", "/api/spaces", "/api/orgs/acme/spaces/platform"])("recovers a failed %s load without losing the sign-in", async (failedPath) => {
    const original = globalThis.fetch;
    let failing = true;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (url === failedPath && failing) return new Response(JSON.stringify({ error: "temporarily unavailable" }), { status: 503 });
      return original(url, init);
    }));
    renderApp(<MeetSidePanel />);
    if (failedPath.includes("/orgs/")) fireEvent.click(await screen.findByRole("button", { name: "Platform" }));
    expect((await screen.findByRole("alert")).textContent).toContain("temporarily unavailable");
    expect(sessionStorage.getItem("parley.embed.token")).toBe("tok");
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: failedPath.includes("/orgs/") ? /Sprint 12/ : "Platform" })).toBeTruthy();
  });

  it.each(["/api/me", "/api/orgs/acme/spaces/platform"])("keeps the current view when a cached %s refetch fails", async (failedPath) => {
    const original = globalThis.fetch;
    let failing = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (url === failedPath && failing) return new Response(JSON.stringify({ error: "temporarily unavailable" }), { status: 503 });
      return original(url, init);
    }));
    const page = renderApp(<MeetSidePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Platform" }));
    await screen.findByRole("button", { name: /Sprint 12/ });
    if (failedPath === "/api/me") {
      fireEvent.click(screen.getByRole("button", { name: /Sprint 12/ }));
      await screen.findByRole("heading", { name: "Rate-limit the join endpoint" });
    }
    failing = true;
    await act(async () => {
      await page.queryClient.refetchQueries({ queryKey: failedPath === "/api/me" ? ["me"] : ["space", "acme", "platform"] });
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole(failedPath === "/api/me" ? "heading" : "button", { name: failedPath === "/api/me" ? "Rate-limit the join endpoint" : /Sprint 12/ })).toBeTruthy();
  });

  it("signs out when the identity token expires", async () => {
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) =>
      url === "/api/me" ? new Response(JSON.stringify({ error: "expired" }), { status: 401 }) : original(url, init)));
    renderApp(<MeetSidePanel />);
    expect(await screen.findByText("ABC-123")).toBeTruthy();
    expect(sessionStorage.getItem("parley.embed.token")).toBeNull();
  });

  it.each(["child", "parent"])("sends the observed round for a split %s vote", async (kind) => {
    renderApp(<MeetSidePanel />);
    await loadSDK();
    await openRoom();
    const split = envelope("ada");
    split.version=2; split.state.roundVersion=23;
    Object.assign(split.state.stories[0], kind === "child" ? {parentId:"parent"} : {splitRevision:2});
    wsInstances.at(-1)?.onmessage?.({data:JSON.stringify(split)});
    await waitFor(()=>expect(screen.getByRole("button",{name:"2"})).toBeTruthy());
    fireEvent.click(screen.getByRole("button",{name:"2"}));
    await waitFor(()=>expect(calls.some(c=>c.url.endsWith("/actions/vote"))).toBe(true));
    expect(JSON.parse(calls.find(c=>c.url.endsWith("/actions/vote"))!.init.body as string)).toEqual({storyId:"st1",value:"2",expectedRoundVersion:23});
  });

  it("uses the bearer, never the cookie, for every fetch and the socket", async () => {
    renderApp(<MeetSidePanel />);
    await loadSDK();
    await openRoom();
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/actions/vote"))).toBe(true));
    for (const c of calls) {
      expect(c.init.credentials, c.url).toBe("omit");
      expect((c.init.headers as Record<string, string>).Authorization, c.url).toBe("Bearer tok");
    }
    expect(sockets.length).toBeGreaterThan(0);
    for (const s of sockets) expect(s.protocols).toEqual(["parley.embed", "tok"]);
  });

  it("sends the bearer on its very first fetch and puts the cookie back when it unmounts", async () => {
    const page = renderApp(<MeetSidePanel />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    // Children's effects run before their parent's, so a bearer installed by
    // an ordinary effect in the page would let this first request go out
    // with the cookie instead.
    expect(calls[0].init.credentials, calls[0].url).toBe("omit");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    await screen.findByRole("button", { name: "Platform" });
    page.unmount();
    calls = [];
    await api("GET", "/api/me");
    expect(calls[0].init.credentials).toBe("same-origin");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("lets the facilitator start the main stage on this room", async () => {
    renderApp(<MeetSidePanel />);
    await loadSDK();
    await openRoom();
    fireEvent.click(await screen.findByRole("button", { name: "Show on main stage" }));
    expect(startActivity).toHaveBeenCalledWith({
      mainStageUrl: `${location.origin}/embed/meet/mainstage`,
      additionalData: JSON.stringify({ sessionId: SID }),
    });
  });

  it("clears a stale pick once the caller drops out of the story's votedUserIds", async () => {
    renderApp(<MeetSidePanel />);
    await loadSDK();
    await openRoom();

    fireEvent.click(screen.getByRole("button", { name: "2" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/actions/vote"))).toBe(true));

    // The server's own ack: a fresh frame naming ada as having voted.
    const voted = envelope("ada");
    voted.version = 2;
    voted.state.stories[0].votedUserIds = ["ada"];
    wsInstances.at(-1)?.onmessage?.({ data: JSON.stringify(voted) });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "2" }).getAttribute("aria-pressed")).toBe("true"),
    );

    // The facilitator resets the round on the SAME story: votedUserIds empties
    // out, but currentStoryId and revealed never change.
    const reset = envelope("ada");
    reset.version = 3;
    reset.state.stories[0].votedUserIds = [];
    wsInstances.at(-1)?.onmessage?.({ data: JSON.stringify(reset) });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "2" }).getAttribute("aria-pressed")).toBe("false"),
    );
  });

  it("gives a non-facilitator no start control", async () => {
    facilitator = "someone-else";
    renderApp(<MeetSidePanel />);
    await loadSDK();
    await openRoom();
    expect(screen.queryByRole("button", { name: "Show on main stage" })).toBeNull();
  });

  it("never references the SDK when Meet is not enabled", async () => {
    providers = [];
    renderApp(<MeetSidePanel />);
    await waitFor(() => expect(calls.some((c) => c.url === "/api/auth")).toBe(true));
    await screen.findByRole("button", { name: "Platform" });
    expect(document.head.querySelector("script[src*='gstatic']")).toBeNull();
  });
});

describe("Meet sign-in", () => {
  it("opens the sign-in page from the click itself and falls back to the URL", async () => {
    const open = vi.fn(() => null);
    vi.stubGlobal("open", open);
    renderApp(<MeetSidePanel />);
    await screen.findByText("ABC-123");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(open).toHaveBeenCalledWith("/embed/signin?c=xyz", "_blank");
    expect(screen.getByText(`${location.origin}/embed/signin?c=xyz`)).toBeTruthy();
    await waitFor(() => expect(sessionStorage.getItem("parley.embed.token")).toBe("fresh"), { timeout: 4000 });
    expect(localStorage.length).toBe(0);
  });

  it("cuts the sign-in tab's way back to the frame", async () => {
    const tab = { opener: window as unknown };
    vi.stubGlobal("open", vi.fn(() => tab));
    renderApp(<MeetSidePanel />);
    await screen.findByText("ABC-123");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(tab.opener).toBeNull();
    expect(screen.queryByText(/blocked the new tab/)).toBeNull();
  });

  it(
    "keeps polling through a dropped connection and a 503 (honoring Retry-After), then signs in",
    async () => {
      sessionResponses = ["network", { status: 503, retryAfter: 1 }, { token: "fresh" }];
      renderApp(<MeetSidePanel />);
      await screen.findByText("ABC-123");
      expect(sessionStorage.getItem("parley.embed.token")).toBeNull();
      // Neither a dropped connection nor a 503 is a terminal answer, so the
      // poll keeps going — through the 2s cadence, the backoff after the
      // network error, and the 503's own Retry-After — until it finally
      // signs in on the third attempt.
      await waitFor(() => expect(sessionStorage.getItem("parley.embed.token")).toBe("fresh"), {
        timeout: 10_000,
      });
      expect(screen.queryByRole("alert")).toBeNull();
    },
    15_000,
  );

  it(
    "stops polling on a 404 — the handoff expired, was used, or never existed",
    async () => {
      sessionResponses = [{ status: 404 }];
      renderApp(<MeetSidePanel />);
      await screen.findByText("ABC-123");
      await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("boom"), {
        timeout: 5_000,
      });
      // No further request goes out once the terminal answer has been shown.
      calls.length = 0;
      await new Promise((r) => setTimeout(r, 3_000));
      expect(calls.some((c) => c.url === "/api/embed/session")).toBe(false);
    },
    12_000,
  );

  it("has no axe violations at 320px", async () => {
    vi.stubGlobal("innerWidth", 320);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { container } = renderApp(<MeetSidePanel />);
    await screen.findByText("ABC-123");
    await expectNoViolations(container);
    sessionStorage.setItem("parley.embed.token", "tok");
    const signedIn = renderApp(<MeetSidePanel />);
    await loadSDK();
    fireEvent.click(await screen.findByRole("button", { name: "Platform" }));
    fireEvent.click(await screen.findByRole("button", { name: /Sprint 12/ }));
    await screen.findByRole("group", { name: "Your vote" });
    await expectNoViolations(signedIn.container);
  });
});

describe("Meet frame scope", () => {
  // The scope is what makes every tt-* class in the add-on draw.
  it("roots the signed-out side panel in the Tabletop world, titled in its display face", async () => {
    const { container } = renderApp(<MeetSidePanel />);
    const title = await screen.findByRole("heading", { name: "Sign in to Parley" });
    expect(container.querySelector('main[data-world="tabletop"]')).toBeTruthy();
    expect(title.className).toContain("font-(family-name:--tt-font-display)");
  });

  it("roots the signed-out main stage in the Tabletop world", async () => {
    const { container } = renderApp(<MeetMainStage />);
    await screen.findByRole("heading", { name: "Sign in to Parley" });
    expect(container.querySelector('main[data-world="tabletop"]')).toBeTruthy();
  });

  it("roots the main stage's no-room line in the Tabletop world", async () => {
    sessionStorage.setItem("parley.embed.token", "tok");
    startingData = JSON.stringify({});
    renderApp(<MeetMainStage />);
    await loadSDK();
    expect((await screen.findByText(/No room was shared/)).closest('[data-world="tabletop"]')).toBeTruthy();
  });
});

describe("Meet main stage", () => {
  it("renders the presenter view of the room the facilitator shared", async () => {
    sessionStorage.setItem("parley.embed.token", "tok");
    renderApp(<MeetMainStage />);
    await loadSDK();
    expect(await screen.findByRole("heading", { name: "Rate-limit the join endpoint" })).toBeTruthy();
    expect(calls.find((c) => c.url === `/api/sessions/${SID}`)?.init.credentials).toBe("omit");
  });

  for (const crafted of ["../me", "x?y", "../../api/me#", 42, { toString: () => SID }]) {
    it(`never turns a crafted sessionId (${JSON.stringify(crafted)}) into a request`, async () => {
      sessionStorage.setItem("parley.embed.token", "tok");
      startingData = JSON.stringify({ sessionId: crafted });
      renderApp(<MeetMainStage />);
      await loadSDK();
      await screen.findByText(/No room was shared/);
      await new Promise((r) => setTimeout(r, 50));
      for (const c of calls) expect(c.url, c.url).not.toMatch(/^\/api\/(sessions|me)/);
      expect(sockets).toEqual([]);
    });
  }
});

it("keeps active child and parent labels in Meet without exposing unrevealed values", async () => {
  sessionStorage.setItem("parley.embed.token", "tok");
  renderApp(<MeetSidePanel />);
  await loadSDK(); await openRoom();
  const split=envelope("ada"); split.version=2;
  const child=split.state.stories[0]; child.parentId="parent";
  child.votes=[{userId:"ada",value:"13"}];
  split.state.stories.push(
    {...child,id:"parent",parentId:null,title:"Original ticket",planningRole:"context",estimate:"13"},
    {...child,id:"sibling",title:"API slice",planningRole:"planning",estimate:"3",estimateProvenance:"facilitator-set"},
    {...child,id:"blank",title:"Remaining scope",planningRole:"planning",estimate:null},
  );
  wsInstances.at(-1)?.onmessage?.({data:JSON.stringify(split)});
  expect(await screen.findByText("Parent context: Original ticket")).toBeTruthy();
  expect(screen.getByText("API slice · 3 · Set by the facilitator")).toBeTruthy();
  expect(screen.getByText("Remaining scope · Unestimated")).toBeTruthy();
  expect(screen.queryByText("13")).toBeNull();
  expect(screen.getByRole("group",{name:"Your vote"})).toBeTruthy();
});

it.each(["", "Original ticket"])("preserves parent identity in Meet for title %j", async title => {
  sessionStorage.setItem("parley.embed.token", "tok");
  renderApp(<MeetSidePanel />);
  await loadSDK(); await openRoom();
  const split = envelope("ada"); split.version = 2;
  const child = split.state.stories[0]; child.parentId = "parent";
  split.state.stories.push({...child,id:"parent",parentId:null,title,ref:"PAR-142",planningRole:"context"});
  wsInstances.at(-1)?.onmessage?.({data:JSON.stringify(split)});
  expect(await screen.findByText(`Parent context: ${title || "PAR-142"}`)).toBeTruthy();
});
