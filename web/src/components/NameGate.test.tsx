import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NameGate, useMe } from "./NameGate";
import { renderApp } from "../test/render";
import type { Me } from "../lib/api";
import { keepPendingSettings } from "../lib/notificationSettings";
import {
  clearSessionMemory,
  rememberOpenSession,
} from "../lib/sessionMemory";

const minted: Me = { id: "u-new", name: "Ada", avatarHue: 40 };

function mockAuth(mode: "open" | "oidc" = "open") {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === "/api/auth") {
      return new Response(JSON.stringify({ mode }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (path === "/api/me" && (init?.method ?? "GET") === "POST") {
      return new Response(JSON.stringify(minted), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "not signed in" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("NameGate", () => {
  // A direct session link renders the gate with no shell around it.
  it("brings its own Tabletop scope", async () => {
    mockAuth("open");
    renderApp(<NameGate onDone={() => {}} />);
    const heading = await screen.findByRole("heading", { name: /what should we call you/i });
    expect(heading.closest('[data-world="tabletop"]')).not.toBe(null);
  });

  it("asks a first-time open-mode visitor for a name", async () => {
    mockAuth("open");
    renderApp(<NameGate onDone={() => {}} />);

    expect(
      await screen.findByRole("heading", { name: /what should we call you/i }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /seat expired/i })).toBeNull();
    expect(screen.getByText(/no account, no email/i)).toBeTruthy();
  });

  // The silent-stranger bug: a 401 used to reopen the first-visit gate, so
  // posting a name minted a brand-new anonymous user with no memberships and
  // never said why. When this browser already held a seat, the copy has to
  // say the seat is gone and that continuing is a new guest identity.
  it("shows a distinct expired-session state when this browser had a seat", async () => {
    rememberOpenSession("Ada Lovelace");
    mockAuth("open");
    renderApp(<NameGate onDone={() => {}} />);

    expect(await screen.findByRole("heading", { name: /your seat expired/i })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /what should we call you/i })).toBeNull();
    expect(screen.getByText(/makes a/i).textContent).toMatch(/new guest/i);
    expect(screen.getByRole("button", { name: /take a seat as a new guest/i })).toBeTruthy();
    const field = screen.getByLabelText(/your name/i) as HTMLInputElement;
    expect(field.value).toBe("Ada Lovelace");
  });

  it("keeps the reason in its own line and the lapse copy short and free of dead ends", async () => {
    rememberOpenSession("Ada Lovelace");
    mockAuth("open");
    renderApp(<NameGate onDone={() => {}} because="Opening Review Bot" />);

    await screen.findByRole("heading", { name: /your seat expired/i });
    const reason = screen.getByText("Opening Review Bot");
    expect(reason.tagName).toBe("P");
    expect(document.body.textContent).not.toMatch(/no way back/i);
    expect(document.body.textContent).not.toMatch(/Review Bot: This/);
  });

  it("puts focus in the name field, not the close button", async () => {
    mockAuth("open");
    renderApp(<NameGate onDone={() => {}} />);
    const field = await screen.findByLabelText(/your name/i);
    expect(document.activeElement).toBe(field);
  });

  it("puts focus on the sign-in link in the OIDC gate", async () => {
    mockAuth("oidc");
    renderApp(<NameGate onDone={() => {}} />);
    const link = await screen.findByRole("link", { name: /continue to sign in/i });
    expect(document.activeElement).toBe(link);
  });

  it("never lets a delayed sign-in answer publish settings older than a read already shown", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
      if (String(input) === "/api/auth") return json({ mode: "open" });
      if (String(input) === "/api/me" && init?.method === "POST") {
        await held;
        return json({ ...minted, notificationSounds: false, announceThrows: false, settingsVersion: 0 }, 201);
      }
      return json({ error: "not signed in" }, 401);
    }));
    const { queryClient } = renderApp(<NameGate />);
    await userEvent.type(await screen.findByLabelText(/your name/i), "Ada");
    await userEvent.click(screen.getByRole("button", { name: /take a seat/i }));
    // A read of the same person at v1 was shown before the POST answered.
    queryClient.setQueryData(["me"], keepPendingSettings({ ...minted, notificationSounds: false, announceThrows: true, settingsVersion: 1 }));
    release();
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === "POST")).toBe(true));
    await waitFor(() => expect(queryClient.getQueryData<Me>(["me"])?.name).toBe("Ada"));
    await new Promise((r) => setTimeout(r, 0));
    expect(queryClient.getQueryData<Me>(["me"])).toMatchObject({ announceThrows: true, settingsVersion: 1 });
  });

  it("still mints a new open-mode identity from the expired state", async () => {
    rememberOpenSession("Ada Lovelace");
    const fetchMock = mockAuth("open");
    const onDone = vi.fn();
    renderApp(<NameGate onDone={onDone} />);

    await screen.findByRole("heading", { name: /your seat expired/i });
    await userEvent.clear(screen.getByLabelText(/your name/i));
    await userEvent.type(screen.getByLabelText(/your name/i), "Ada");
    await userEvent.click(screen.getByRole("button", { name: /take a seat as a new guest/i }));

    // The fake server answers the avatar save 401, so the face is reported unsaved.
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(minted, false));
    const posts = fetchMock.mock.calls.filter(
      ([path, init]) => String(path) === "/api/me" && (init as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(1);
  });

  it("keeps the OIDC sign-in gate when the session has lapsed", async () => {
    rememberOpenSession("Ada Lovelace");
    mockAuth("oidc");
    renderApp(<NameGate onDone={() => {}} />);

    expect(await screen.findByRole("heading", { name: /sign in to take a seat/i })).toBeTruthy();
    const link = screen.getByRole("link", { name: /continue to sign in/i });
    expect(link.getAttribute("href")).toMatch(/^\/auth\/login\?next=/);
    expect(screen.queryByRole("heading", { name: /your seat expired/i })).toBeNull();
  });
});


function MeThenGate() {
  const me = useMe();
  if (me.isLoading) return <p>loading</p>;
  if (!me.data) return <NameGate onDone={() => {}} />;
  return <p>signed in as {me.data.name}</p>;
}

function MeSounds() {
  const me = useMe();
  return <p>{me.data?.notificationSounds ? "sounds on" : "sounds off"}</p>;
}

describe("useMe session-memory wiring", () => {
  it("refreshes the identity on focus and a cross-tab settings message", async () => {
    const channels: Array<{ onmessage: (() => void) | null }> = [];
    vi.stubGlobal("BroadcastChannel", class {
      onmessage: (() => void) | null = null;
      constructor() { channels.push(this); }
      close() {}
    });
    let enabled = false;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      id: "u1", name: "Ada", avatarHue: 20, notificationSounds: enabled,
    }), { status: 200 })));
    renderApp(<MeSounds />);
    expect(await screen.findByText("sounds off")).toBeTruthy();

    enabled = true;
    window.dispatchEvent(new Event("focus"));
    expect(await screen.findByText("sounds on")).toBeTruthy();

    enabled = false;
    channels[0].onmessage?.();
    expect(await screen.findByText("sounds off")).toBeTruthy();
  });

  it('notes "session ended" from GET /api/me so NameGate shows the expired copy', async () => {
    // Empty localStorage: only the 401 body can mark the seat as ended.
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/auth") {
        return new Response(JSON.stringify({ mode: "open" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (path === "/api/me" && (init?.method ?? "GET") === "GET") {
        return new Response(JSON.stringify({ error: "session ended" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "not signed in" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderApp(<MeThenGate />);

    expect(await screen.findByRole("heading", { name: /your seat expired/i })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /what should we call you/i })).toBeNull();
  });

  it('keeps the first-visit gate for a plain "not signed in" 401 with empty memory', async () => {
    mockAuth("open");
    renderApp(<MeThenGate />);

    expect(
      await screen.findByRole("heading", { name: /what should we call you/i }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /your seat expired/i })).toBeNull();
  });

  it("does not remember a link-guest seat as an open-mode session", async () => {
    const linkMe: Me = {
      id: "guest-1",
      name: "Priya",
      avatarHue: 200,
      linkSessionId: "sess-1",
      linkExpiresAt: "2099-01-01T00:00:00.000Z",
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/auth") {
        return new Response(JSON.stringify({ mode: "open" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (path === "/api/me") {
        return new Response(JSON.stringify(linkMe), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderApp(<MeThenGate />);

    expect(await screen.findByText(/signed in as Priya/i)).toBeTruthy();
    expect(localStorage.getItem("parley:last-name")).toBeNull();
    expect(localStorage.getItem("parley:session-ended")).toBeNull();
  });
});

describe("clearSessionMemory", () => {
  it("clears the expired-session marker so the next gate is a first visit", async () => {
    rememberOpenSession("Ada Lovelace");
    clearSessionMemory();
    mockAuth("open");
    renderApp(<NameGate onDone={() => {}} />);

    expect(
      await screen.findByRole("heading", { name: /what should we call you/i }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /your seat expired/i })).toBeNull();
  });
});

describe("NameGate, a remembered seat", () => {
  it("lets someone who is not the remembered person start fresh", async () => {
    rememberOpenSession("Ada Lovelace");
    mockAuth("open");
    renderApp(<NameGate onDone={() => {}} />);

    await userEvent.click(await screen.findByRole("button", { name: "Not you? Start fresh" }));

    expect(screen.getByRole("heading", { name: /what should we call you/i })).toBeTruthy();
    expect((screen.getByLabelText(/your name/i) as HTMLInputElement).value).toBe("");
    expect(localStorage.getItem("parley:last-name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Not you? Start fresh" })).toBeNull();
  });

  it("does not offer it to a first-time visitor", async () => {
    mockAuth("open");
    renderApp(<NameGate onDone={() => {}} />);

    await screen.findByRole("heading", { name: /what should we call you/i });
    expect(screen.queryByRole("button", { name: "Not you? Start fresh" })).toBeNull();
  });
});
