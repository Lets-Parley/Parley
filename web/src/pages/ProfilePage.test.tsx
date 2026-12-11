import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { renderApp } from "../test/render";
import { ProfilePage } from "./ProfilePage";

type Server = { icon: string; name: string; failFace?: number; failName?: number; mode?: "open" | "oidc"; link?: string; calls: string[]; bodies?: unknown[]; hold?: Promise<void>; authHold?: Promise<void>; authFail?: boolean };

/** A stub server: keeps what the writes store, fails the next N writes on request. */
function serve(srv: Server) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const json = (v: unknown, status = 200) => ({ status, ok: status < 400, text: async () => JSON.stringify(v) }) as Response;
    const me = () => ({ id: "carrie", name: srv.name, avatarHue: 30, avatarIcon: srv.icon, linkSessionId: srv.link });
    if (method !== "GET") {
      srv.calls.push(`${method} ${path}`);
      (srv.bodies ??= []).push(JSON.parse(init!.body as string));
      if (srv.hold) await srv.hold;
    }
    if (path === "/api/auth") {
      if (srv.authHold) await srv.authHold;
      return srv.authFail ? json({ error: "down" }, 500) : json({ mode: srv.mode ?? "open" });
    }
    if (path === "/api/orgs") return json([]);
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

  it("shows no save bar until something changes, then Not saved yet", async () => {
    open({ icon: BO, name: "Carrie Whitfield", calls: [] });
    await screen.findByRole("radio", { name: "Wren" });
    expect(bar()).toBeUndefined();
    await userEvent.click(screen.getByRole("radio", { name: "Wren" }));
    expect(bar()).toBe("Not saved yet");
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
  /** jira: the status body per org, or a status code the routes answer instead. */
  function openJira(jira: Record<string, unknown>, orgs = [{ slug: "acme", name: "Acme", role: "member" }]) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const path = String(input);
      const json = (v: unknown, status = 200) => ({ status, ok: status < 400, text: async () => JSON.stringify(v) }) as Response;
      if (path === "/api/auth") return json({ mode: "oidc" });
      if (path === "/api/orgs") return json(orgs);
      if (path === "/api/me") return json({ id: "carrie", name: "Carrie Whitfield", avatarHue: 30, avatarIcon: BO });
      const m = path.match(/^\/api\/orgs\/([^/]+)\/jira\/connection$/);
      if (m) {
        const v = jira[m[1]];
        return typeof v === "number" ? json({ error: "x" }, v) : json(v);
      }
      return json({});
    });
    return renderApp(
      <Routes>
        <Route path="/profile" element={<ProfilePage />} />
      </Routes>,
      { route: "/profile" },
    );
  }
  const section = async () => within(await screen.findByRole("region", { name: "Jira" }));

  it("offers Connect when not connected, with the blocked-apps hint", async () => {
    openJira({ acme: { connected: false, sites: [], needsReconnect: false } });
    const s = await section();
    expect(s.getByRole("button", { name: "Connect Jira" })).toBeTruthy();
    expect(s.getByText(/Jira admin may block apps/)).toBeTruthy();
    expect(s.queryByRole("combobox", { name: "Organization" })).toBeNull();
  });

  it("shows the connected site and Disconnect", async () => {
    openJira({ acme: { connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false } });
    const s = await section();
    expect(s.getByText("Connected to acme")).toBeTruthy();
    expect(s.getByRole("button", { name: "Disconnect" })).toBeTruthy();
    expect(s.queryByRole("combobox", { name: "Jira site" })).toBeNull();
  });

  it("shows the site picker when there are several sites", async () => {
    openJira({ acme: { connected: true, sites, needsReconnect: false } });
    const s = await section();
    const pick = s.getByRole("combobox", { name: "Jira site" });
    expect(within(pick).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose a site", "acme", "beta"]);
  });

  it("asks to reconnect when the connection needs it", async () => {
    openJira({ acme: { connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: true } });
    const s = await section();
    expect(s.getByRole("button", { name: "Reconnect Jira" })).toBeTruthy();
    expect(s.queryByRole("button", { name: "Disconnect" })).toBeNull();
  });

  it("hides the section entirely while Jira is off", async () => {
    openJira({ acme: 404 });
    await screen.findByRole("heading", { name: "Preferences" });
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes("/jira/"))).toBe(true));
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Jira" })).toBeNull();
  });

  it("lists orgs only when there are several, and reads the chosen one", async () => {
    openJira(
      { acme: { connected: false, sites: [], needsReconnect: false }, beta: { connected: true, siteName: "beta", cloudId: "c2", sites: [sites[1]], needsReconnect: false } },
      [
        { slug: "acme", name: "Acme", role: "member" },
        { slug: "beta", name: "Beta", role: "admin" },
      ],
    );
    const s = await section();
    await userEvent.selectOptions(s.getByRole("combobox", { name: "Organization" }), "beta");
    expect(await s.findByText("Connected to beta")).toBeTruthy();
  });
});
