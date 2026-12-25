import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { renderApp } from "../test/render";
import { ProfilePage } from "./ProfilePage";
import { waitingSaves } from "../lib/notificationSettings";

type Server = { icon: string; name: string; failFace?: number; failName?: number; mode?: "open" | "oidc"; link?: string; calls: string[]; bodies?: unknown[]; hold?: Promise<void>; authHold?: Promise<void>; authFail?: boolean; sounds?: boolean; orgs?: unknown[] };

/** A stub server: keeps what the writes store, fails the next N writes on request. */
function serve(srv: Server) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const json = (v: unknown, status = 200) => ({ status, ok: status < 400, text: async () => JSON.stringify(v) }) as Response;
    const me = () => ({ id: "carrie", name: srv.name, avatarHue: 30, avatarIcon: srv.icon, linkSessionId: srv.link, announceThrows: false, notificationSounds: srv.sounds ?? false });
    if (method !== "GET") {
      srv.calls.push(`${method} ${path}`);
      (srv.bodies ??= []).push(JSON.parse(init!.body as string));
      if (srv.hold) await srv.hold;
    }
    if (path === "/api/auth") {
      if (srv.authHold) await srv.authHold;
      return srv.authFail ? json({ error: "down" }, 500) : json({ mode: srv.mode ?? "open" });
    }
    if (path === "/api/orgs") return json(srv.orgs ?? []);
    if (path === "/api/me/avatar") {
      if (srv.failFace && srv.failFace-- > 0) return json({ error: "boom" }, 500);
      srv.icon = JSON.parse(init!.body as string).icon;
      return json(me());
    }
    if (path === "/api/me" && method === "POST") {
      if (srv.failName && srv.failName-- > 0) return json({ error: "boom" }, 500);
      srv.name = JSON.parse(init!.body as string).name;
      return json(me());
    }
    if (path === "/api/me/settings") {
      srv.sounds = JSON.parse(init!.body as string).notificationSounds;
      return json(me());
    }
    if (path === "/api/me") return json(me());
    return json({});
  });
}

function open(srv: Server) {
  serve(srv);
  return renderApp(
    <Routes>
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="/session/:id" element={<p>the room</p>} />
      <Route path="/" element={<p>the front door</p>} />
    </Routes>,
    { route: "/profile" },
  );
}

const BO = "a-3310111";
const WREN = "a-0052030";
const live = () => document.querySelector("[data-profile-live]")?.textContent;
const bar = () => document.querySelector("[data-savebar] [data-tx]")?.textContent;
const railSrc = () =>
  decodeURIComponent(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }).querySelector("img")!.getAttribute("src")!);
// Wren's hand-computed parts: skin #6D4229 (Deep brown), shirt #5199e4 (Blue). Bo wears #EFBF94.
const wearsWren = () => railSrc().includes("#6D4229");

afterEach(() => vi.restoreAllMocks());

describe("/profile", () => {
  it("sends a link guest back to their room", async () => {
    open({ icon: "", name: "Priya", link: "sess-9", calls: [] });
    expect(await screen.findByText("the room")).toBeTruthy();
  });

  it("shows no save bar until something changes, then names what it holds", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    await screen.findByRole("radio", { name: "Wren" });
    expect(bar()).toBeUndefined();
    await userEvent.click(screen.getByRole("radio", { name: "Wren" }));
    expect(bar()).toBe("Name and face not saved yet");
    expect(live()).toBe("Wren portrait selected");
  });

  it("moves the rail to the new face only after Save succeeds", async () => {
    const srv = { icon: BO, name: "Carrie Whitfield", calls: [] as string[] };
    open(srv);
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    expect(wearsWren()).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Profile saved"));
    expect(live()).toBe("Profile saved");
    expect(srv.icon).toBe(WREN);
    await waitFor(() => expect(wearsWren()).toBe(true));
  });

  it("says only the face failed, keeps the choice, and Try again retries the face", async () => {
    const srv = { icon: BO, name: "Carrie Whitfield", failFace: 1, calls: [] as string[] };
    open(srv);
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    const text = "Your face did not save. Your choice is still here.";
    await waitFor(() => expect(bar()).toBe(text));
    expect(live()).toBe(text);
    expect(wearsWren()).toBe(false);
    expect(screen.getByRole("radio", { name: "Wren" }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(bar()).toBe("Profile saved"));
    expect(srv.calls).toEqual(["PATCH /api/me/avatar", "PATCH /api/me/avatar"]);
  });

  it("says only the name failed when the face saved, and retries only the name", async () => {
    const srv = { icon: BO, name: "Carrie Whitfield", failName: 1, calls: [] as string[] };
    open(srv);
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    const field = screen.getByLabelText("Display name");
    await userEvent.clear(field);
    await userEvent.type(field, "Carrie W.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Your face saved. Your name did not. Your edit is still here."));
    await waitFor(() => expect(wearsWren()).toBe(true));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(bar()).toBe("Profile saved"));
    expect(srv.calls).toEqual(["PATCH /api/me/avatar", "POST /api/me", "POST /api/me"]);
  });

  it("says the face failed when the name saved", async () => {
    open({ icon: BO, name: "Carrie Whitfield", failFace: 1, calls: [] });
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.type(screen.getByLabelText("Display name"), "!");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Your name saved. Your face did not. Your choice is still here."));
  });

  it("says nothing saved when both fail", async () => {
    open({ icon: BO, name: "Carrie Whitfield", failFace: 1, failName: 1, calls: [] });
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.type(screen.getByLabelText("Display name"), "!");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Nothing saved. Your name and face are still here."));
  });

  it("says only the name failed when only the name changed", async () => {
    open({ icon: BO, name: "Carrie Whitfield", failName: 1, calls: [] });
    await userEvent.type(await screen.findByLabelText("Display name"), "!");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Your name did not save. Your edit is still here."));
  });

  it("drops the error and Try again when the failed name is put back", async () => {
    const srv: Server = { icon: BO, name: "Carrie Whitfield", failName: 1, calls: [] };
    open(srv);
    const input = await screen.findByLabelText("Display name");
    await userEvent.type(input, "!");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Your name did not save. Your edit is still here."));
    await userEvent.type(input, "{Backspace}");
    expect(bar()).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(srv.calls).toEqual(["POST /api/me"]);
  });

  it("keeps the name read-only until open mode is confirmed", async () => {
    let release!: () => void;
    open({ icon: BO, name: "Carrie Whitfield", calls: [], authHold: new Promise((r) => (release = r)) });
    expect(await screen.findByText("Carrie Whitfield", { selector: "[data-ro]" })).toBeTruthy();
    expect(screen.queryByLabelText("Display name")).toBeNull();
    await act(async () => release());
    expect(await screen.findByLabelText("Display name")).toBeTruthy();
  });

  it("keeps the name read-only when the mode request fails", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [], authFail: true });
    expect(await screen.findByText("Carrie Whitfield", { selector: "[data-ro]" })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByLabelText("Display name")).toBeNull();
  });

  it("discards builder edits back to the starting face", async () => {
    open({ icon: "", name: "Carrie Whitfield", calls: [] });
    await userEvent.click(await screen.findByRole("tab", { name: "Customize" }));
    const startOn = (n: string) => screen.getByRole("radio", { name: n }).getAttribute("aria-checked");
    const pick = ["Beaming", "Friendly", "Smirk"].find((n) => screen.queryByRole("radio", { name: n }) && startOn(n) === "false")!;
    await userEvent.click(screen.getByRole("radio", { name: pick }));
    expect(startOn(pick)).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(startOn(pick)).toBe("false");
  });

  it("discards back to the stored face and focuses its cell", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    const bo = screen.getByRole("radio", { name: "Bo" });
    expect(bo.getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(bo));
    expect(bar()).toBeUndefined();
  });

  it("starts Customize from the current face", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    await userEvent.click(await screen.findByRole("tab", { name: "Customize" }));
    // Bo: short curls, light brown hair, light skin, thin frames, slate shirt, friendly.
    expect(screen.getByRole("radio", { name: "Short curls" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Light" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Thin frames" }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(screen.getByRole("radio", { name: "Beaming" }));
    expect(live()).toBe("Your own face: light brown short curls hair, light skin, thin frames, beaming selected");
  });

  it("shows the name read-only under an identity provider", async () => {
    open({ icon: BO, name: "Carrie Whitfield", mode: "oidc", calls: [] });
    expect(await screen.findByText("Set by your organization's sign-in.")).toBeTruthy();
    expect(screen.queryByLabelText("Display name")).toBeNull();
  });

  it("sends one request when Save is pressed twice before the first returns", async () => {
    let release!: () => void;
    const srv: Server = { icon: BO, name: "Carrie Whitfield", calls: [], hold: new Promise((r) => (release = r)) };
    open(srv);
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    const save = screen.getByRole("button", { name: "Save" });
    // One act: no re-render between the presses, so only the in-flight guard stops the second.
    act(() => {
      save.click();
      save.click();
    });
    release();
    await waitFor(() => expect(bar()).toBe("Profile saved"));
    expect(srv.calls).toEqual(["PATCH /api/me/avatar"]);
  });

  it("sends the name trimmed", async () => {
    const srv: Server = { icon: BO, name: "Carrie Whitfield", calls: [] };
    open(srv);
    const field = await screen.findByLabelText("Display name");
    await userEvent.clear(field);
    await userEvent.type(field, "  Carrie W.  ");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Profile saved"));
    expect(srv.bodies).toEqual([{ name: "Carrie W." }]);
  });

  it("never posts a name under an identity provider", async () => {
    const srv: Server = { icon: BO, name: "Carrie Whitfield", mode: "oidc", calls: [] };
    open(srv);
    await screen.findByText("Set by your organization's sign-in.");
    await userEvent.click(screen.getByRole("radio", { name: "Wren" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Profile saved"));
    expect(srv.calls).toEqual(["PATCH /api/me/avatar"]);
  });

  it("applies a theme at once, outside the save bar", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    const theme = await screen.findByRole("group", { name: "Theme" });
    await userEvent.click(within(theme).getByRole("button", { name: "Dark" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    await userEvent.click(within(theme).getByRole("button", { name: "System" }));
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(bar()).toBeUndefined();
  });

  it("says Preferences save instantly and sit outside Save and Discard", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    const prefs = within(await screen.findByRole("region", { name: "Preferences" }));
    expect(prefs.getByText("Saves instantly. Save and Discard cover only your name and face.")).toBeTruthy();
  });

  it("toasts a sound change once it is saved, since it applies at once", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    const toggle = await screen.findByRole("switch", { name: "Notification sounds" });
    await userEvent.click(toggle);
    expect(await screen.findAllByText("Notification sounds on")).toHaveLength(1);
    await userEvent.click(toggle);
    await waitFor(() => expect(document.querySelector("[data-toast]")!.textContent).toBe("Notification sounds off"), { timeout: 3000 });
    expect(bar()).toBeUndefined();
  });

  it("asks before a full-page leave only while name or face is unsaved", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    const leave = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    expect(leave()).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Profile saved"));
    expect(leave()).toBe(false);
  });

  it("asks before a link drops an unsaved name or face", async () => {
    const homeLink = () => screen.getByRole("link", { name: "Back to Home" });
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.click(homeLink());
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Stay" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("radio", { name: "Wren" }).getAttribute("aria-checked")).toBe("true");
    expect(bar()).toBe("Name and face not saved yet");
    await userEvent.click(homeLink());
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Discard and leave" }));
    expect(await screen.findByText("the front door")).toBeTruthy();
  });

  it("lets a link go at once when nothing is unsaved", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    await userEvent.click(screen.getByRole("link", { name: "Back to Home" }));
    expect(await screen.findByText("the front door")).toBeTruthy();
  });

  it("follows a link clicked during a save once the save lands, without asking", async () => {
    let release!: () => void;
    const srv: Server = { icon: BO, name: "Carrie Whitfield", calls: [], hold: new Promise((r) => (release = r)) };
    open(srv);
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await userEvent.click(screen.getByRole("link", { name: "Back to Home" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("the front door")).toBeNull();
    await act(async () => release());
    expect(await screen.findByText("the front door")).toBeTruthy();
    expect(srv.icon).toBe(WREN);
  });

  it("asks about a link clicked during a save when the choice was changed back meanwhile", async () => {
    let release!: () => void;
    const srv: Server = { icon: BO, name: "Carrie Whitfield", calls: [], hold: new Promise((r) => (release = r)) };
    open(srv);
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await userEvent.click(screen.getByRole("link", { name: "Back to Home" }));
    await userEvent.click(screen.getByRole("radio", { name: "Bo" }));
    expect(screen.queryByText("the front door")).toBeNull();
    // The bar still holds the page: a second click waits too.
    await userEvent.click(screen.getByRole("link", { name: "Back to Home" }));
    expect(screen.queryByText("the front door")).toBeNull();
    await act(async () => release());
    expect(await screen.findByRole("dialog", { name: "Leave without saving?" })).toBeTruthy();
    expect(srv.icon).toBe(WREN);
  });

  it("asks about a link clicked during a save that then fails", async () => {
    let release!: () => void;
    open({ icon: BO, name: "Carrie Whitfield", calls: [], failFace: 1, hold: new Promise((r) => (release = r)) });
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await userEvent.click(screen.getByRole("link", { name: "Back to Home" }));
    await act(async () => release());
    expect(await screen.findByRole("dialog", { name: "Leave without saving?" })).toBeTruthy();
    expect(bar()).toBe("Your face did not save. Your choice is still here.");
    expect(screen.queryByText("the front door")).toBeNull();
  });

  it("puts focus on Save when you stay and the menu that held the link has closed", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [], orgs: [{ slug: "acme", name: "Acme", role: "admin" }] });
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    await userEvent.click(screen.getByRole("button", { name: "Carrie Whitfield — account menu" }));
    await userEvent.click(await screen.findByRole("link", { name: "Plugins" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save" })));
  });

  it("leaves a click that opens another tab alone", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    fireEvent.click(screen.getByRole("link", { name: "Back to Home" }), { ctrlKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bar()).toBe("Name and face not saved yet");
  });

  it("keeps a legacy portrait in its own Current face cell", async () => {
    open({ icon: "bo", name: "Carrie Whitfield", calls: [] });
    expect((await screen.findByRole("radio", { name: "Current face" })).getAttribute("aria-checked")).toBe("true");
  });
});

describe("/profile Jira section", () => {
  const sites = [
    { id: "c1", name: "acme", url: "https://acme.atlassian.net" },
    { id: "c2", name: "beta", url: "https://beta.atlassian.net" },
  ];
  const off = { connected: false, sites: [], needsReconnect: false };
  type Answer = unknown | number;
  /** jira: the status body per org, or a status code; writes: a status code per "METHOD path-suffix". */
  function openJira(jira: Record<string, Answer>, opts: { orgs?: unknown[]; writes?: Record<string, number> } = {}) {
    const orgs = opts.orgs ?? [{ slug: "acme", name: "Acme", role: "member" }];
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const json = (v: unknown, status = 200) => ({ status, ok: status < 400, text: async () => (status === 204 ? "" : JSON.stringify(v)) }) as Response;
      if (path === "/api/auth") return json({ mode: "oidc" });
      if (path === "/api/orgs") return json(orgs);
      if (path === "/api/me") return json({ id: "carrie", name: "Carrie Whitfield", avatarHue: 30, avatarIcon: BO });
      const m = path.match(/^\/api\/orgs\/([^/]+)\/jira(\/.*)$/);
      if (!m) return json({});
      if (method !== "GET") {
        calls.push(`${method} ${m[1]}${m[2]}`);
        const code = opts.writes?.[`${method} ${m[2]}`] ?? (m[2] === "/connect" ? 200 : 204);
        if (code >= 400) return json({ error: "raw server text" }, code);
        if (m[2] === "/connect") return json({ url: "https://auth.atlassian.com/x" });
        if (method === "DELETE") jira[m[1]] = off;
        if (method === "PUT") {
          const st = jira[m[1]] as { sites: typeof sites };
          const id = JSON.parse(init!.body as string).cloudId;
          jira[m[1]] = { ...st, cloudId: id, siteName: st.sites.find((x) => x.id === id)!.name };
        }
        return json(null, 204);
      }
      const v = jira[m[1]];
      return typeof v === "number" ? json({ error: "x" }, v) : json(v);
    });
    renderApp(
      <Routes>
        <Route path="/profile" element={<ProfilePage />} />
      </Routes>,
      { route: "/profile" },
    );
    return calls;
  }
  const section = async () => within(await screen.findByRole("region", { name: "Jira" }));
  const jiraFetched = () => waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes("/jira/"))).toBe(true));
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it("offers Connect with what it does, and no admin copy up front", async () => {
    openJira({ acme: off });
    const s = await section();
    const btn = s.getByRole("button", { name: "Connect Jira" });
    expect(btn.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(btn.getAttribute("aria-describedby")!)!.textContent).toBe("Connect your own Jira Cloud account to this organization, so you can import Jira issues into a poker room as its facilitator.");
    expect(s.queryByText(/Jira admin/)).toBeNull();
    expect(s.queryByRole("combobox", { name: "Organization" })).toBeNull();
  });

  it("Connect stays busy once Atlassian's URL is back, and posts once", async () => {
    const go = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign: go });
    const calls = openJira({ acme: off });
    const s = await section();
    await userEvent.dblClick(s.getByRole("button", { name: "Connect Jira" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://auth.atlassian.com/x"));
    const btn = s.getByRole("button", { name: "Connecting…" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(calls).toEqual(["POST acme/connect"]);
    expect(JSON.parse(sessionStorage.getItem("parley:jira-connect-org")!).org).toBe("acme");
  });

  it("holds Connect while the face is unsaved, since Atlassian is a full-page leave", async () => {
    const go = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign: go });
    const calls = openJira({ acme: off });
    const s = await section();
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    const btn = s.getByRole("button", { name: "Connect Jira" }) as HTMLButtonElement;
    // Held, not disabled: it keeps focus and says both what it does and why it waits.
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(btn.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)!.textContent)).toEqual([
      "Connect your own Jira Cloud account to this organization, so you can import Jira issues into a poker room as its facilitator.",
      "Save or discard your name and face first. Connecting leaves this page.",
    ]);
    btn.focus();
    expect(document.activeElement).toBe(btn);
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    await userEvent.click(btn);
    expect(calls).toEqual([]);
    expect(go).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(btn.hasAttribute("aria-disabled")).toBe(false);
    // Discard moves focus to the restored face a frame later; let it land before taking focus back.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Bo" })));
    btn.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(["POST acme/connect"]);
  });

  it("releases a held Connect once the face is saved", async () => {
    openJira({ acme: off });
    const s = await section();
    await userEvent.click(await screen.findByRole("radio", { name: "Wren" }));
    const btn = s.getByRole("button", { name: "Connect Jira" });
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bar()).toBe("Profile saved"));
    expect(btn.hasAttribute("aria-disabled")).toBe(false);
    expect(s.queryByText("Save or discard your name and face first. Connecting leaves this page.")).toBeNull();
  });

  it("a failed Connect says so in client copy, without the admin copy", async () => {
    openJira({ acme: off }, { writes: { "POST /connect": 500 } });
    const s = await section();
    await userEvent.click(s.getByRole("button", { name: "Connect Jira" }));
    expect((await s.findByRole("alert")).textContent).toBe("Couldn't start the Jira connection. Try again.");
    expect(s.getByRole("button", { name: "Connect Jira" })).toBeTruthy();
  });

  it("back from Atlassian unconnected: restores the org and names the admin block", async () => {
    sessionStorage.setItem("parley:jira-connect-org", JSON.stringify({ org: "beta", at: Date.now() }));
    openJira({ acme: off, beta: off }, { orgs: [{ slug: "acme", name: "Acme", role: "member" }, { slug: "beta", name: "Beta", role: "member" }] });
    const s = await section();
    expect((s.getByRole("combobox", { name: "Organization" }) as HTMLSelectElement).value).toBe("beta");
    expect((await s.findByRole("alert")).textContent).toMatch(/Jira admin may block apps/);
    expect(sessionStorage.getItem("parley:jira-connect-org")).toBeNull();
  });

  it("back from Atlassian connected: announces the site", async () => {
    sessionStorage.setItem("parley:jira-connect-org", JSON.stringify({ org: "acme", at: Date.now() }));
    openJira({ acme: { connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false } });
    await section();
    await waitFor(() => expect(live()).toBe("Connected to Jira site acme"));
  });

  it("ignores a stale return marker and clears it", async () => {
    sessionStorage.setItem("parley:jira-connect-org", JSON.stringify({ org: "acme", at: Date.now() - 16 * 60_000 }));
    openJira({ acme: off });
    const s = await section();
    expect(s.queryByRole("alert")).toBeNull();
    expect(sessionStorage.getItem("parley:jira-connect-org")).toBeNull();
  });

  it("a cancelled Disconnect deletes nothing and returns focus", async () => {
    const calls = openJira({ acme: { connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false } });
    const s = await section();
    const btn = s.getByRole("button", { name: "Disconnect" });
    await userEvent.click(btn);
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(btn));
    expect(calls).toEqual([]);
  });

  it("a failed lone-site save leaves the picker to try again", async () => {
    const calls = openJira({ acme: { connected: true, sites: [sites[0]], needsReconnect: false } }, { writes: { "PUT /connection/site": 500 } });
    const s = await section();
    expect((await s.findByRole("alert")).textContent).toBe("Couldn't save the Jira site. Try again.");
    const pick = s.getByRole("combobox", { name: "Jira site" });
    expect(calls).toEqual(["PUT acme/connection/site"]);
    await userEvent.selectOptions(pick, "c1");
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it("shows the connected site, and Disconnect confirms first", async () => {
    const calls = openJira({ acme: { connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false } });
    const s = await section();
    expect(s.getByText("Connected to Jira site acme")).toBeTruthy();
    await userEvent.click(s.getByRole("button", { name: "Disconnect" }));
    const dlg = await screen.findByRole("dialog");
    expect(dlg.textContent).toMatch(/Atlassian account settings/);
    expect(calls).toEqual([]);
    await userEvent.click(within(dlg).getByRole("button", { name: "Disconnect" }));
    expect(await s.findByRole("button", { name: "Connect Jira" })).toBeTruthy();
    expect(calls).toEqual(["DELETE acme/connection"]);
    expect(live()).toBe("Jira disconnected");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Connect Jira"));
  });

  it("the site picker saves once, keeps focus and announces", async () => {
    const calls = openJira({ acme: { connected: true, sites, needsReconnect: false } });
    const s = await section();
    const pick = s.getByRole("combobox", { name: "Jira site" }) as HTMLSelectElement;
    expect((within(pick).getByRole("option", { name: "Choose a site" }) as HTMLOptionElement).disabled).toBe(true);
    pick.focus();
    await userEvent.selectOptions(pick, "c2");
    await waitFor(() => expect(live()).toBe("Jira site set to beta"));
    expect(calls).toEqual(["PUT acme/connection/site"]);
    expect(pick.disabled).toBe(false);
    expect(document.activeElement).toBe(pick);
    expect(await s.findByText("Connected to Jira site beta")).toBeTruthy();
  });

  it("one site and none chosen: chooses it with one request", async () => {
    const calls = openJira({ acme: { connected: true, sites: [sites[0]], needsReconnect: false } });
    const s = await section();
    expect(await s.findByText("Connected to Jira site acme")).toBeTruthy();
    expect(calls).toEqual(["PUT acme/connection/site"]);
    expect(s.queryByText(/Choose/)).toBeNull();
  });

  it("connected with no sites offers Reconnect and Disconnect", async () => {
    openJira({ acme: { connected: true, sites: [], needsReconnect: false } });
    const s = await section();
    expect(s.getByText("No Jira site found on that account")).toBeTruthy();
    expect(s.getByRole("button", { name: "Reconnect Jira" })).toBeTruthy();
    expect(s.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("needs reconnect: names the site, Reconnect goes to Atlassian, Disconnect stays", async () => {
    const go = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign: go });
    const calls = openJira({ acme: { connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: true } });
    const s = await section();
    expect(s.getByText("Reconnect to acme")).toBeTruthy();
    expect(s.getByRole("button", { name: "Disconnect" })).toBeTruthy();
    await userEvent.click(s.getByRole("button", { name: "Reconnect Jira" }));
    await waitFor(() => expect(go).toHaveBeenCalled());
    expect(calls).toEqual(["POST acme/connect"]);
  });

  it("503: says Jira is unavailable, and Try again asks again", async () => {
    const jira: Record<string, Answer> = { acme: 503 };
    openJira(jira);
    const s = await section();
    expect(s.getByRole("alert").textContent).toBe("Jira is not available right now.");
    jira.acme = off;
    await userEvent.click(s.getByRole("button", { name: "Try again" }));
    expect(await s.findByRole("button", { name: "Connect Jira" })).toBeTruthy();
  });

  it("hides the section entirely while Jira is off", async () => {
    openJira({ acme: 404 });
    await screen.findByRole("heading", { name: "Preferences" });
    await jiraFetched();
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Jira" })).toBeNull();
  });

  it("hides the section with no orgs", async () => {
    openJira({}, { orgs: [] });
    await screen.findByRole("heading", { name: "Preferences" });
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Jira" })).toBeNull();
  });

  it("an error stays with its org", async () => {
    openJira(
      { acme: off, beta: { connected: true, siteName: "beta", cloudId: "c2", sites: [sites[1]], needsReconnect: false } },
      { orgs: [{ slug: "acme", name: "Acme", role: "member" }, { slug: "beta", name: "Beta", role: "admin" }], writes: { "POST /connect": 500 } },
    );
    const s = await section();
    await userEvent.click(s.getByRole("button", { name: "Connect Jira" }));
    await s.findByRole("alert");
    await userEvent.selectOptions(s.getByRole("combobox", { name: "Organization" }), "beta");
    expect(await s.findByText("Connected to Jira site beta")).toBeTruthy();
    expect(s.queryByRole("alert")).toBeNull();
    await userEvent.selectOptions(s.getByRole("combobox", { name: "Organization" }), "acme");
    expect(await s.findByRole("alert")).toBeTruthy();
  });

  it("shows sounds On when the save committed but its answer was lost and the read-back says On", async () => {
    let sounds = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const json = (v: unknown, status = 200) => ({ status, ok: status < 400, text: async () => JSON.stringify(v) }) as Response;
      if (path === "/api/auth") return json({ mode: "open" });
      if (path === "/api/orgs") return json([]);
      if (path === "/api/me/settings") {
        sounds = JSON.parse(init!.body as string).notificationSounds;
        return json({ error: "boom" }, 500);
      }
      if (path === "/api/me" && method === "GET") return json({ id: "sound-carrie", name: "Carrie Whitfield", avatarHue: 30, notificationSounds: sounds, announceThrows: false });
      return json({});
    });
    renderApp(<Routes><Route path="/profile" element={<ProfilePage />} /></Routes>, { route: "/profile" });
    const toggle = await screen.findByRole("switch", { name: "Notification sounds" });
    await userEvent.click(toggle);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([u]) => String(u) === "/api/me").length).toBeGreaterThan(1));
    await act(async () => {});
    expect((screen.getByRole("switch", { name: "Notification sounds" }) as HTMLInputElement).checked).toBe(true);
  });

  for (const via of ["avatar", "name"] as const) {
    /** Sounds start Off; the settings PATCH and the profile write each answer when released. */
    const profileServer = (id: string) => {
      const gate = () => { let release!: () => void; const p = new Promise<void>((r) => (release = r)); return { p, open: release }; };
      const settings = gate();
      const profile = gate();
      let sounds = false;
      let version = 0;
      const who = { id };
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const path = String(input);
        const method = init?.method ?? "GET";
        const json = (v: unknown, status = 200) => ({ status, ok: status < 400, text: async () => JSON.stringify(v) }) as Response;
        const me = () => ({ id: who.id, name: "Carrie Whitfield", avatarHue: 30, avatarIcon: BO, notificationSounds: sounds, announceThrows: false, settingsVersion: version });
        if (path === "/api/auth") return json({ mode: "open" });
        if (path === "/api/orgs") return json([]);
        if (path === "/api/me/settings") {
          await settings.p;
          sounds = true;
          version++;
          return json(me());
        }
        if (path === "/api/me/avatar" || (path === "/api/me" && method === "POST")) {
          // Read before the settings write commits, answered whenever released.
          const before = me();
          await profile.p;
          return json(path === "/api/me/avatar" ? { ...before, avatarIcon: WREN } : { ...before, name: "Carrie W." });
        }
        if (path === "/api/me" && method === "GET") return json(me());
        return json({});
      });
      const { queryClient } = renderApp(<Routes><Route path="/profile" element={<ProfilePage />} /></Routes>, { route: "/profile" });
      return { settings, profile, who, queryClient };
    };
    const edit = async () => {
      if (via === "avatar") await userEvent.click(screen.getByRole("radio", { name: "Wren" }));
      else await userEvent.type(await screen.findByLabelText("Display name"), "!");
      await userEvent.click(screen.getByRole("button", { name: /^Save/ }));
    };
    const soundsOn = () => (screen.getByRole("switch", { name: "Notification sounds" }) as HTMLInputElement).checked;

    it(`keeps a sound choice in flight when ${via === "avatar" ? "an" : "a"} ${via} save answers with the old value`, async () => {
      const { settings, profile } = profileServer(`${via}-carrie`);
      await userEvent.click(await screen.findByRole("switch", { name: "Notification sounds" }));
      await edit();
      profile.open();
      await waitFor(() => expect(live()).toBe("Profile saved"));
      expect(soundsOn()).toBe(true);
      settings.open();
    });

    it(`keeps a confirmed sound choice when ${via === "avatar" ? "an" : "a"} ${via} save read before it answers after it`, async () => {
      const { settings, profile } = profileServer(`late-${via}-carrie`);
      await userEvent.click(await screen.findByRole("switch", { name: "Notification sounds" }));
      await edit();
      settings.open();
      // The settings save has ended: its slot is gone, so only the answer's older version can mask it.
      await waitFor(() => expect(waitingSaves()).toBe(0));
      profile.open();
      await waitFor(() => expect(live()).toBe("Profile saved"));
      expect(soundsOn()).toBe(true);
    });

    it(`never writes ${via === "avatar" ? "an" : "a"} ${via} answer for someone the tab no longer shows`, async () => {
      const { settings, profile, who, queryClient } = profileServer(`gone-${via}-carrie`);
      const written: string[] = [];
      queryClient.getQueryCache().subscribe((e) => {
        if (e.type === "updated" && e.query.queryKey[0] === "me") written.push((e.query.state.data as { id?: string } | null)?.id ?? "nobody");
      });
      settings.open();
      await screen.findByRole("switch", { name: "Notification sounds" });
      await edit();
      // Another tab signs in as someone else; this tab's focus refetch shows them.
      who.id = `next-${via}-carrie`;
      const getsBefore = () => vi.mocked(fetch).mock.calls.filter(([u, i]) => String(u) === "/api/me" && (i?.method ?? "GET") === "GET").length;
      const before = getsBefore();
      act(() => void window.dispatchEvent(new Event("focus")));
      await waitFor(() => expect(getsBefore()).toBeGreaterThan(before));
      await act(async () => {});
      const afterFocus = getsBefore();
      expect(written.at(-1)).toBe(`next-${via}-carrie`);
      const from = written.length;
      // The held profile answer names the person it was sent for, not the one shown now: it is read again instead of written.
      profile.open();
      await waitFor(() => expect(getsBefore()).toBeGreaterThan(afterFocus));
      await act(async () => {});
      // While the cache held the next person, the old answer was never written.
      expect(written.slice(from)).not.toContain(`gone-${via}-carrie`);
    });
  }

  it("shows sounds On when a save outlives its deadline and then commits", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let committed = false;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const json = (v: unknown, status = 200) => ({ status, ok: status < 400, text: async () => JSON.stringify(v) }) as Response;
      const me = { id: "late-carrie", name: "Carrie Whitfield", avatarHue: 30, notificationSounds: committed, announceThrows: false };
      if (path === "/api/auth") return json({ mode: "open" });
      if (path === "/api/orgs") return json([]);
      if (path === "/api/me/settings") {
        await held;
        committed = true;
        return json({ ...me, notificationSounds: true });
      }
      if (path === "/api/me" && method === "GET") return json(me);
      return json({});
    });
    try {
      renderApp(<Routes><Route path="/profile" element={<ProfilePage />} /></Routes>, { route: "/profile" });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await screen.findByRole("switch", { name: "Notification sounds" }));
      // The caller gives up at the deadline; a local rollback would show Off from here on.
      await act(() => vi.advanceTimersByTimeAsync(10_001));
      release();
      await waitFor(() => expect((screen.getByRole("switch", { name: "Notification sounds" }) as HTMLInputElement).checked).toBe(true));
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect((screen.getByRole("switch", { name: "Notification sounds" }) as HTMLInputElement).checked).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
