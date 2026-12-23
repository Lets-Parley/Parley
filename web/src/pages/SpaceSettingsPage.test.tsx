import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onlineManager } from "@tanstack/react-query";
import { Route, Routes, useNavigate } from "react-router-dom";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import { api, type Deck, type Me, type SpaceView } from "../lib/api";
import { SpacePage } from "./SpacePage";
import { SpaceSettingsPage } from "./SpaceSettingsPage";
import { devVersion, noOrgMemberships, noPluginPanels } from "../test/queryFixtures";
import { guardUndefinedQueries } from "../test/queryDiagnostics";

guardUndefinedQueries();

const me: Me = { id: "ada", name: "Ada", avatarHue: 40 };

const base = {
  slug: "platform-team",
  name: "Platform Team",
  protected: true,
  passcode: "TEAM49",
  sessions: [],
  members: [
    { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "owner" },
    { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "member" },
  ],
} as unknown as SpaceView;

let view: SpaceView = base;
let decks: Deck[] = [];
const calls: Array<[string, string, unknown]> = [];
let meBehavior: "ok" | "pending" | "error" = "ok";
// Guest links per session id, as GET /api/sessions/{id}/links answers.
let links: Record<string, unknown[]> = {};
let refuseLinks = false;
// "open" is an instance without accounts, where the server refuses a listing.
let authMode: "open" | "oidc" = "oidc";
let myOrgs = noOrgMemberships;
let refuseRename = "";
let refusePasscode = "";
// When set, a link POST waits on this promise before answering.
let holdMint: Promise<void> | null = null;
// The space's standup schedule as the server holds it; null is "none yet".
let schedule: unknown = null;
// When set, the next schedule PUT is refused with this 400 message.
let refuseSchedule = "";
const scheduleUrl = "/api/orgs/acme/spaces/platform-team/standup-schedule";
// The space's standup webhook as the server holds it; null is "none set".
let webhook: string | null = null;
// "off" answers every verb 503, as an instance without PLUGIN_SECRET_KEY does.
let webhookOff = false;
// When set, the next webhook PUT is refused with this 400 message.
let refuseWebhook = "";
// Webhook GETs to fail before answering again, and a GET held on a promise.
let failHookGets = 0;
let holdHookGet: Promise<void> | null = null;
const webhookUrl = "/api/orgs/acme/spaces/platform-team/standup-webhook";
// The Jira estimate field as GET answers it; null is Jira off (404).
let jiraField: { cloudId: string | null; fieldId: string | null; siteId: string; savedSiteName?: string; jiraError?: "" | "reconnect"; fields: { id: string; name: string }[] } | null = null;
let refuseJiraField = "";
const jiraFieldUrl = "/api/orgs/acme/spaces/platform-team/jira-estimate-field";

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me") {
        if (meBehavior === "pending") return new Promise<never>(() => {});
        if (meBehavior === "error") throw new Error("me blew up");
        return me;
      }
      if (path === "/api/auth") return { mode: authMode };
      if (path === "/api/orgs") return myOrgs;
      if (method === "GET" && path === "/version") return devVersion;
      if (method === "GET" && path === "/api/orgs/acme/plugins/panels") return noPluginPanels;
      if (method === "GET" && path.endsWith("/decks")) return decks;
      // Answered before the catch-all below, which would otherwise hand the
      // space view back as a "schedule" and make every assertion vacuous.
      if (path === scheduleUrl) {
        if (method === "GET") return { schedule };
        calls.push([method, path, body]);
        if (refuseSchedule) throw new actual.ApiError(400, refuseSchedule);
        schedule = body;
        return { schedule: body };
      }
      if (path === jiraFieldUrl) {
        if (!jiraField) throw new actual.ApiError(404, "not found");
        if (method === "GET") return jiraField;
        calls.push([method, path, body]);
        if (refuseJiraField) throw new actual.ApiError(400, refuseJiraField);
        const fieldId = (body as { fieldId: string }).fieldId;
        return fieldId ? { cloudId: "site-1", fieldId } : { cloudId: null, fieldId: null };
      }
      if (path.endsWith("/standup-webhook")) {
        calls.push([method, path, body]);
        if (webhookOff) throw new actual.ApiError(503, "standup webhooks need PLUGIN_SECRET_KEY set on this instance, so the signing secret can be stored encrypted");
        // A held read answers with what the server had when it was asked.
        const asked = webhook;
        if (method === "GET" && holdHookGet) {
          await holdHookGet;
          return { url: asked };
        }
        if (method === "GET" && failHookGets > 0) {
          failHookGets--;
          throw new actual.ApiError(500, "could not load the standup webhook");
        }
        if (method === "GET") return { url: webhook };
        if (method === "DELETE") return (webhook = null, undefined);
        if (refuseWebhook) throw new actual.ApiError(400, refuseWebhook);
        webhook = (body as { url: string }).url;
        return { url: webhook, secret: "s3cr3t-once" };
      }
      // The space page's kudos wall reads two lists, the wall and the letters
      // waiting for the viewer; answering either with the space view crashes
      // the wall if the read lands before the test unmounts.
      if (method === "GET" && /\/kudos(\?waiting=1)?$/.test(path)) return [];
      if (path.startsWith("/api/sessions/")) {
        if (method === "GET") return { links: links[path.split("/")[3]] ?? [] };
        calls.push([method, path, body]);
        if (refuseLinks) throw new actual.ApiError(403, "only the facilitator or a space owner can do that");
        if (method === "POST" && holdMint) {
          const hold = holdMint;
          holdMint = null;
          await hold;
          return { id: "l8", token: "stale1", expiresAt: "2026-12-10T15:00:00.000Z" };
        }
        if (method === "POST") return { id: "l9", token: "tok123", expiresAt: "2026-12-10T15:00:00.000Z" };
        return undefined;
      }
      // A second space for navigation tests: the same view under another slug.
      if (method === "GET" && path.startsWith("/api/orgs/acme/spaces/other")) {
        if (path.endsWith("/standup-schedule")) return { schedule: null };
        return { ...view, slug: "other", name: "Other Team" };
      }
      if (method === "GET" && path.startsWith("/api/orgs/acme/spaces/")) return view;
      if (method === "POST" && path.endsWith("/passcode") && refusePasscode) {
        calls.push([method, path, body]);
        throw new actual.ApiError(403, refusePasscode);
      }
      if (method === "PATCH" && path === "/api/orgs/acme/spaces/platform-team" && refuseRename) {
        calls.push([method, path, body]);
        throw new actual.ApiError(409, refuseRename);
      }
      calls.push([method, path, body]);
      return undefined;
    }),
  };
});

// Both routes are mounted so the redirect and the shared cache are testable
// against the real router rather than a component rendered on its own.
const routed = (
  <Routes>
    <Route path="/o/:org/s/:slug" element={<SpacePage />} />
    <Route path="/o/:org/s/:slug/settings" element={<SpaceSettingsPage />} />
  </Routes>
);

beforeEach(() => {
  calls.length = 0;
  view = base;
  decks = [
    { id: "d1", name: "House deck", cards: ["S", "M", "L"], ordinal: true, createdAt: "2026-08-18T10:00:00.000Z" },
  ];
  meBehavior = "ok";
  links = {};
  refuseLinks = false;
  authMode = "oidc";
  myOrgs = noOrgMemberships;
  refuseRename = "";
  refusePasscode = "";
  holdMint = null;
  schedule = null;
  refuseSchedule = "";
  webhook = null;
  webhookOff = false;
  refuseWebhook = "";
  failHookGets = 0;
  holdHookGet = null;
  jiraField = null;
  refuseJiraField = "";
});

afterEach(() => {
  view = base;
});

const on = (el: Element) => el.getAttribute("aria-pressed") === "true" || (el as HTMLInputElement).checked === true;
const writes = () => calls.filter(([method]) => method !== "GET");
const passcodeUrl = "/api/orgs/acme/spaces/platform-team/passcode";

describe("SpaceSettingsPage", () => {
  it("confirms member removal in a dialog opened from the row menu", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await userEvent.click(await screen.findByRole("button", { name: "Actions for Bob" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove from space…" }));
    expect(calls.some(([method, path]) => method === "DELETE" && path.endsWith("/members/bob"))).toBe(false);
    const dialog = screen.getByRole("dialog", { name: "Remove Bob?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove Bob" }));
    await waitFor(() => expect(calls).toContainEqual(["DELETE", "/api/orgs/acme/spaces/platform-team/members/bob", undefined]));
  });

  it("explains the last-owner restriction and disables both of that owner's actions", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await screen.findByText("Promote another member before removing or demoting the last owner.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Actions for Ada" }));
    const demote = screen.getByRole("menuitem", { name: "Make member" }) as HTMLButtonElement;
    const remove = screen.getByRole("menuitem", { name: "Remove from space…" }) as HTMLButtonElement;
    expect(demote.disabled).toBe(true);
    expect(remove.disabled).toBe(true);
    // Each item prints its own reason, and a reader hears it as the description.
    expect(document.getElementById(demote.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Promote someone else first");
    expect(document.getElementById(remove.getAttribute("aria-describedby") ?? "")?.textContent).toBe("A space needs an owner");
  });

  // Visibility and the join code are two questions: listing never writes the
  // passcode, and the join code never writes the listing (refusal 25).
  it("lists and unlists the space without touching the passcode", async () => {
    view = { ...base, visibility: "private" } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    const card = await screen.findByRole("group", { name: "Who can find it" });
    expect(card.textContent).toMatch("Hidden from the directory.");
    expect(card.textContent).toMatch(/a space with a join code still asks for it/i);
    // An instant row says so, unlike the schedule beside it that waits for Save.
    expect(card.textContent).toMatch("Saves instantly.");
    expect(within(card).getByRole("button", { name: "Unlisted" }).getAttribute("aria-pressed")).toBe("true");

    await userEvent.click(within(card).getByRole("button", { name: "Listed" }));
    expect(await screen.findByText("Listed. Everyone in your org can find this space")).toBeTruthy();
    expect(writes()).toEqual([
      ["PATCH", "/api/orgs/acme/spaces/platform-team/visibility", { visibility: "org" }],
    ]);
  });

  it("offers the way back out once a space is listed", async () => {
    view = { ...base, visibility: "org" } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    const card = await screen.findByRole("group", { name: "Who can find it" });
    await userEvent.click(within(card).getByRole("button", { name: "Listed" }));
    expect(writes()).toEqual([]);
    await userEvent.click(within(card).getByRole("button", { name: "Unlisted" }));
    expect(writes()).toEqual([
      ["PATCH", "/api/orgs/acme/spaces/platform-team/visibility", { visibility: "private" }],
    ]);
  });

  it("titles the page with the space's name and links back to the space", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    expect(await screen.findByRole("heading", { name: "Platform Team", level: 1 })).toBeTruthy();
    // One h1: the breadcrumb's "Settings" is the trail, not a second heading.
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const back = within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Back to Platform Team" });
    expect(back.getAttribute("href")).toBe("/o/acme/s/platform-team");
  });

  it("does not lock out an owner while identity is still loading", async () => {
    meBehavior = "pending";
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/Only an owner can manage this space/)).toBe(null);
    expect(screen.getByText("Finding the space…")).toBeTruthy();
  });

  it("locks out the page rather than spinning forever when identity fails to load", async () => {
    meBehavior = "error";
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await screen.findByText(/Only an owner can manage this space/)).toBeTruthy();
  });

  it("is where the manageable roster lives, with its role controls", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    const main = within(await screen.findByRole("main"));
    const table = main.getByRole("table", { name: "Members of Platform Team" });
    expect(within(table).getAllByRole("row").map((r) => r.textContent)).toEqual([
      "MemberRoleActions", "ADAda (you)Owner", "BOBobMember",
    ]);
    await userEvent.click(main.getByRole("button", { name: "Actions for Bob" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Make owner" }));
    expect(calls).toContainEqual(["POST", "/api/orgs/acme/spaces/platform-team/members/bob/role", { role: "owner" }]);
  });

  it("shows the join code one character per tile and names it once for a reader", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const card = await screen.findByRole("group", { name: "Behind a join code, and unlisted" });
    expect(within(card).getByText("Join code TEAM49")).toBeTruthy();
    expect([...card.querySelectorAll("[data-code-show] > [aria-hidden]")].map((s) => s.textContent)).toEqual(["T", "E", "A", "M", "4", "9"]);
  });

  it("rotates the join code only after the dialog is confirmed", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    await userEvent.click(await screen.findByRole("button", { name: "New code…" }));
    expect(writes()).toEqual([]);
    const dialog = screen.getByRole("dialog", { name: "Make a new join code?" });
    expect(dialog.textContent).toMatch(/the old code stops working at once/i);
    // Not a loss, so not the stop wash that deleting the space wears.
    expect(dialog.querySelector("[data-impact] li")!.hasAttribute("data-tone")).toBe(false);
    // The safe choice takes focus, so a stray Enter backs out.
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "New join code" }));
    expect(writes()).toEqual([["POST", passcodeUrl, { open: false }]]);
    expect(await screen.findByText("New join code, the old one stops working")).toBeTruthy();
  });

  it("removes the join code only after the dialog is confirmed, and never writes the listing", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    await userEvent.click(await screen.findByRole("button", { name: "Remove join code…" }));
    const dialog = screen.getByRole("dialog", { name: "Remove the join code?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove join code" }));
    expect(writes()).toEqual([["POST", passcodeUrl, { open: true }]]);
  });

  it("backs out of removing the join code without a write", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    await userEvent.click(await screen.findByRole("button", { name: "Remove join code…" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(writes()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBe(null);
  });

  it("adds a join code to an open space in one step", async () => {
    view = { ...base, protected: false, passcode: undefined } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    const card = await screen.findByRole("group", { name: "Open, and unlisted" });
    expect(card.textContent).toMatch("Nobody finds it by browsing, but anyone holding the invite link can join.");
    expect(within(card).queryByRole("button", { name: "Copy code" })).toBe(null);
    await userEvent.click(within(card).getByRole("button", { name: "Add a join code" }));
    expect(writes()).toEqual([["POST", passcodeUrl, { open: false }]]);
  });

  it("copies just the join code from the secondary action", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    await userEvent.click(await screen.findByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith("TEAM49");
    expect(screen.getByText("Join code copied")).toBeTruthy();
  });

  it("indexes every section an owner has, in page order", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    const nav = within(await screen.findByRole("navigation", { name: "Space" }));
    await screen.findByRole("heading", { name: "Danger zone" });
    expect(nav.getAllByRole("link").filter((a) => a.getAttribute("href")?.startsWith("#")).map((a) => a.getAttribute("href"))).toEqual([
      "#access", "#guests", "#people", "#rooms", "#integrations", "#danger",
    ]);
    // Guest links are per room, so they sit in their own band, outside the Access card.
    const guests = document.getElementById("guests")!;
    expect(within(guests).getByRole("heading", { level: 2, name: "Guest links" })).toBeTruthy();
    expect(within(guests).getByRole("button", { name: "Create link" })).toBeTruthy();
    expect(within(document.getElementById("access")!).queryByRole("button", { name: "Create link" })).toBeNull();
    // The index replaces the rooms list, and drops the footer link to the page
    // you are already on.
    expect(nav.queryByRole("button", { name: "New room" })).toBeNull();
    expect(nav.queryByRole("link", { name: "Space settings" })).toBeNull();
    for (const id of ["access", "guests", "people", "rooms", "integrations", "danger"]) {
      expect(document.getElementById(id)).not.toBeNull();
    }
    const main = within(screen.getByRole("main"));
    expect(main.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Access", "Guest links", "People", "Rooms", "Integrations", "Danger zone",
    ]);
    expect(main.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Behind a join code, and unlisted", "Who can find it", "Decks", "Standup schedule", "Standup webhook", "Delete this space",
    ]);
  });

  it("explains the unavailable Rename action on its button and field", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    await userEvent.click(await screen.findByRole("button", { name: "Rename" }));
    const field = screen.getByRole("textbox", { name: "Space name" });
    const button = screen.getByRole("button", { name: "Rename" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const reason = () => document.getElementById(button.getAttribute("aria-describedby") ?? "");
    expect(reason()?.textContent).toBe("Enter a different name to rename this space.");
    expect(field.getAttribute("aria-describedby")).toBe(reason()?.id);
    await userEvent.clear(field);
    expect(reason()?.textContent).toBe("Enter a space name.");
    await userEvent.type(field, "A different name");
    expect(button.disabled).toBe(false);
    expect(field.getAttribute("aria-describedby")).toBeNull();
  });

  it("renames the space, keeps the slug and names an address that still resolves", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    expect(await screen.findByText("/o/acme/s/platform-team")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Space name" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    const field = screen.getByRole("textbox", { name: "Space name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Platform Guild");
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));

    expect(calls).toContainEqual(["PATCH", "/api/orgs/acme/spaces/platform-team", { name: "Platform Guild" }]);
    expect(await screen.findByText("Renamed — the link /o/acme/s/platform-team still works")).toBeTruthy();
  });

  // Nothing here is recoverable. The typed name is the whole guard.
  it("fences delete in a danger zone and asks for the name to be typed back", async () => {
    view = { ...base, sessions: [{ id: "s1" }, { id: "s2" }, { id: "s3" }] } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    const danger = (await screen.findByRole("heading", { name: "Danger zone" })).closest("section")!;
    expect(danger.textContent).toMatch("Removes its 3 rooms and every result, for 2 members. This cannot be undone.");
    await userEvent.click(within(danger).getByRole("button", { name: "Delete space…" }));

    const dialog = screen.getByRole("dialog", { name: "Delete Platform Team?" });
    const go = () => within(dialog).getByRole("button", { name: "Delete space" }) as HTMLButtonElement;
    expect(go().disabled).toBe(true);
    const confirm = within(dialog).getByRole("textbox", { name: "Type Platform Team to confirm" });
    await userEvent.type(confirm, "Platform Tea");
    expect(go().disabled).toBe(true);
    await userEvent.type(confirm, "m");
    await userEvent.click(go());
    expect(calls).toContainEqual(["DELETE", "/api/orgs/acme/spaces/platform-team", undefined]);
  });

  // Changing the join code is an owner's (#1343); the server answers a member 403.
  it("offers a member of an open space no way to add a join code", async () => {
    view = {
      ...base,
      passcode: "",
      members: [
        { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "member" },
        { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "owner" },
      ],
    } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    expect(await screen.findByText(/Only an owner can manage this space/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a join code" })).toBe(null);
  });

  it("shows a non-owner nothing it could act on", async () => {
    view = {
      ...base,
      members: [
        { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "member" },
        { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "owner" },
      ],
    } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    expect(await screen.findByText(/Only an owner can manage this space/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete space…" })).toBe(null);
    expect(screen.queryByRole("button", { name: "New code…" })).toBe(null);
    expect(screen.queryByRole("button", { name: "Remove join code…" })).toBe(null);
    expect(screen.queryByRole("button", { name: /Actions for/ })).toBe(null);
    expect(screen.queryByRole("textbox", { name: "Space name" })).toBe(null);
    expect(screen.queryByText("Join code TEAM49")).toBe(null);
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Back to Platform Team" })).toBeTruthy();
    expect(await screen.findByText("House deck")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New deck" })).toBe(null);
    expect(screen.queryByRole("button", { name: "Actions for House deck" })).toBe(null);
  });

  it("gives an owner the deck controls", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await screen.findByRole("heading", { name: "Decks" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New deck" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Actions for House deck" })).toBeTruthy();
  });

  it("sends a non-member to the space itself", async () => {
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    expect(await screen.findByLabelText("Join code")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Danger zone" })).toBe(null);
  });

  it("shares the space query key with the space page", async () => {
    const { queryClient } = renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await screen.findByRole("heading", { name: "Platform Team", level: 1 });
    expect(queryClient.getQueryData(["space", "acme", "platform-team"])).toBeTruthy();
  });

  it("has no axe violations in either theme", async () => {
    view = { ...base, visibility: "private" } as SpaceView;
    for (const theme of ["light", "dark"] as const) {
      document.documentElement.setAttribute("data-theme", theme);
      const { container, unmount } = renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
      await screen.findByRole("group", { name: "Who can find it" });
      await screen.findByText("House deck");
      await expectNoViolations(container);
      unmount();
    }
  });
  // Rects are hand-set: each section gets a top and bottom against the 160px line.
  const place = (boxes: Record<string, [number, number]>) => {
    for (const [id, [top, bottom]] of Object.entries(boxes)) {
      document.getElementById(id)!.getBoundingClientRect = () => ({ top, bottom } as DOMRect);
    }
  };
  const scrollMain = (top: number, client: number, height: number) => {
    const main = screen.getByRole("main");
    Object.defineProperty(main, "scrollTop", { value: top, configurable: true });
    Object.defineProperty(main, "clientHeight", { value: client, configurable: true });
    Object.defineProperty(main, "scrollHeight", { value: height, configurable: true });
    fireEvent.scroll(main);
  };
  const settingsNav = async () => {
    const nav = within(await screen.findByRole("navigation", { name: "Space" }));
    await screen.findByRole("heading", { name: "Danger zone" });
    return nav;
  };
  const current = (nav: ReturnType<typeof within>) =>
    nav.getAllByRole("link").filter((a: HTMLElement) => a.getAttribute("aria-current") === "true").map((a: HTMLElement) => a.textContent);

  it("marks the first section in reading order that spans the line", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const nav = await settingsNav();
    expect(current(nav)).toEqual(["Access"]);
    // Access has scrolled past; People spans the line.
    place({ access: [-900, -100], people: [-60, 600], rooms: [700, 1800], danger: [1900, 2000] });
    scrollMain(500, 800, 3000);
    await waitFor(() => expect(current(nav)).toEqual(["People"]));
  });

  it("marks the last section once scrolled to the bottom", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const nav = await settingsNav();
    // Danger never reaches the line, but the page can scroll no further.
    place({ access: [-2000, -1100], people: [-1000, -500], rooms: [-400, 400], danger: [500, 600] });
    scrollMain(2200, 800, 3000);
    await waitFor(() => expect(current(nav)).toEqual(["Danger zone"]));
  });

  it("holds a clicked entry until the reader scrolls by hand", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const nav = await settingsNav();
    await userEvent.click(nav.getByRole("link", { name: "Rooms" }));
    expect(current(nav)).toEqual(["Rooms"]);
    // The smooth scroll passes People on the way: the click still holds.
    place({ access: [-900, -100], people: [0, 400], rooms: [500, 1500], danger: [1900, 2000] });
    scrollMain(400, 800, 3000);
    expect(current(nav)).toEqual(["Rooms"]);
    // A wheel turn is the reader's own scroll: the spy takes over again.
    fireEvent.wheel(document);
    scrollMain(450, 800, 3000);
    await waitFor(() => expect(current(nav)).toEqual(["People"]));
  });

  it("copies the exact invite link, join code in the fragment", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

    await userEvent.click(await screen.findByRole("button", { name: "Copy invite link" }));
    expect(writeText).toHaveBeenCalledWith("http://localhost:3000/o/acme/s/platform-team#c=TEAM49");
  });

  it("goes home once the space is deleted", async () => {
    renderApp(
      <Routes>
        <Route path="/" element={<p>Home table</p>} />
        <Route path="/o/:org/s/:slug/settings" element={<SpaceSettingsPage />} />
      </Routes>,
      { route: "/o/acme/s/platform-team/settings" },
    );
    await userEvent.click(await screen.findByRole("button", { name: "Delete space…" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type Platform Team to confirm" }), "Platform Team");
    await userEvent.click(screen.getByRole("button", { name: "Delete space" }));
    expect(await screen.findByText("Home table")).toBeTruthy();
  });

  it("says at least 50 rooms when the room list is capped, and none when there are none", async () => {
    view = { ...base, sessions: Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, title: `Room ${i}`, endedAt: "2026-12-01T10:00:00.000Z" })) } as unknown as SpaceView;
    const { unmount } = renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await screen.findByText("Removes at least 50 rooms and every result, for 2 members. This cannot be undone.")).toBeTruthy();
    unmount();
    view = base;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await screen.findByText("Removes it for 2 members. It has no rooms or results yet. This cannot be undone.")).toBeTruthy();
  });
});

describe("SpaceSettingsPage guest links", () => {
  const rooms = [
    { id: "s1", title: "Sprint 34 planning", endedAt: null },
    { id: "s2", title: "Daily standup", endedAt: null },
    { id: "s3", title: "Sprint 33 planning", endedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() },
    { id: "s4", title: "Sprint 32 planning", endedAt: "2026-12-01T10:00:00.000Z" },
  ];
  const live = { id: "l1", sessionId: "s1", createdBy: "ada", expiresAt: "2099-01-01T00:00:00.000Z", revokedAt: null, redemptions: 3, createdAt: "2026-12-09T10:00:00.000Z" };

  it("offers only open rooms and says when there are no links", async () => {
    view = { ...base, sessions: rooms } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const select = await screen.findByRole("combobox", { name: "Room" });
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Sprint 34 planning", "Daily standup"]);
    expect(await screen.findByText("No guest links yet")).toBeTruthy();
  });

  it("keeps a live link to an ended room listed and revocable, out of the picker", async () => {
    view = { ...base, sessions: rooms } as unknown as SpaceView;
    links = { s3: [{ ...live, id: "l7", sessionId: "s3" }] };
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const select = await screen.findByRole("combobox", { name: "Room" });
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Sprint 34 planning", "Daily standup"]);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke the Sprint 33 planning guest link" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revoke link" }));
    expect(writes()).toEqual([["DELETE", "/api/sessions/s3/links/l7", undefined]]);
  });

  it("skips rooms that ended longer ago than a link can live", async () => {
    view = { ...base, sessions: rooms } as unknown as SpaceView;
    links = { s3: [{ ...live, id: "l7", sessionId: "s3" }], s4: [{ ...live, id: "l8", sessionId: "s4" }] };
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await screen.findByRole("button", { name: "Revoke the Sprint 33 planning guest link" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Revoke the Sprint 32 planning guest link" })).toBeNull();
  });

  it("creates a link for the chosen room and shows it once", async () => {
    view = { ...base, sessions: rooms } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Room" }), "Daily standup");
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    expect(writes()).toEqual([["POST", "/api/sessions/s2/links", undefined]]);
    const url = (await screen.findByRole("textbox", { name: "Guest link for Daily standup" })) as HTMLInputElement;
    expect(url.value).toBe("http://localhost:3000/link#t=tok123");
  });

  it("lists live links and revokes one only through the dialog", async () => {
    view = { ...base, sessions: rooms } as unknown as SpaceView;
    links = { s1: [live, { ...live, id: "l2", revokedAt: "2026-12-09T11:00:00.000Z" }] };
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const table = await screen.findByRole("table", { name: "Live guest links" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByText("3 of 25")).toBeTruthy();
    await userEvent.click(within(table).getByRole("button", { name: "Revoke the Sprint 34 planning guest link" }));
    expect(writes()).toEqual([]);
    const dialog = screen.getByRole("dialog", { name: "Revoke the Sprint 34 planning guest link?" });
    expect(dialog.textContent).toBe("Revoke the Sprint 34 planning guest link?It stops working now, and anyone using it right now is removed from the room. It has been used 3 times.CancelRevoke link");
    await userEvent.click(within(dialog).getByRole("button", { name: "Revoke link" }));
    expect(writes()).toEqual([["DELETE", "/api/sessions/s1/links/l1", undefined]]);
  });

  it("clears the one-time URL once copied, on a room change, and when that link is revoked", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });
    view = { ...base, sessions: rooms } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const select = await screen.findByRole("combobox", { name: "Room" });
    const url = () => screen.queryByRole("textbox", { name: /Guest link for/ });

    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    await screen.findByRole("textbox", { name: "Guest link for Sprint 34 planning" });
    await userEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith("http://localhost:3000/link#t=tok123");
    await waitFor(() => expect(url()).toBeNull());

    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    await screen.findByRole("textbox", { name: "Guest link for Sprint 34 planning" });
    await userEvent.selectOptions(select, "Daily standup");
    expect(url()).toBeNull();

    links = { s2: [{ ...live, id: "l9", sessionId: "s2" }] };
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    await screen.findByRole("textbox", { name: "Guest link for Daily standup" });
    await userEvent.click(await screen.findByRole("button", { name: "Revoke the Daily standup guest link" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revoke link" }));
    await waitFor(() => expect(url()).toBeNull());
  });

  it("shows the server's refusal when the caller may not manage the room's links", async () => {
    view = { ...base, sessions: rooms } as unknown as SpaceView;
    refuseLinks = true;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await userEvent.click(await screen.findByRole("button", { name: "Create link" }));
    // Inline beside the control, and as the toast.
    expect((await screen.findByRole("alert")).textContent).toBe("only the facilitator or a space owner can do that");
    expect(await screen.findAllByText("only the facilitator or a space owner can do that")).toHaveLength(2);
    expect(screen.queryByRole("textbox", { name: /Guest link for/ })).toBeNull();
  });
});

describe("SpacePage after the split", () => {
  it("keeps a one-line invite strip and nothing that mutates", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    const main = within(await screen.findByRole("main"));
    // The passcode is still readable, and the invite still copyable.
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    expect(screen.getByText("TEAM49")).toBeTruthy();
    expect(within(screen.getByTestId("invite-strip")).getByRole("button", { name: "Copy invite link" })).toBeTruthy();
    // Nothing here may rotate the code out from under the people holding it.
    expect(main.queryByRole("button", { name: "New room code" })).toBe(null);
    expect(main.queryByRole("button", { name: "Make open" })).toBe(null);
    expect(main.queryByRole("button", { name: "Protect space" })).toBe(null);
    // The page-section roster is gone; the sidebar already lists everyone.
    expect(main.queryByRole("heading", { name: "Members" })).toBe(null);
    expect(main.queryByRole("textbox", { name: "Space name" })).toBe(null);
    expect(main.queryByRole("button", { name: "Delete Platform Team" })).toBe(null);
  });

  it("collapses the strip to one line for an open space, never an empty panel", async () => {
    view = { ...base, protected: false, passcode: undefined } as SpaceView;
    const { container } = renderApp(routed, { route: "/o/acme/s/platform-team" });

    const main = within(await screen.findByRole("main"));
    expect(main.getByRole("heading", { level: 1 })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    expect(screen.getByText(/Open: anyone with the link/)).toBeTruthy();
    expect(within(screen.getByTestId("invite-strip")).getByRole("button", { name: "Copy invite link" })).toBeTruthy();
    expect(container.querySelector('[data-testid="invite-strip"]')).toBeTruthy();
  });

  it("links an owner to the settings route from the sidebar", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    const link = await screen.findByRole("link", { name: "Space settings" });
    expect(link.getAttribute("href")).toBe("/o/acme/s/platform-team/settings");
  });

  it("offers no settings link to a plain member", async () => {
    view = {
      ...base,
      members: [
        { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "member" },
        { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "owner" },
      ],
    } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    await within(await screen.findByRole("main")).findByRole("heading", { level: 1 });
    expect(screen.queryByRole("link", { name: "Space settings" })).toBe(null);
  });

  // The one bit the page-section roster carried that the sidebar did not.
  // Only the owner is chipped: the row's other spans are all shrink-0, so a
  // chip on every row is paid for out of the names, and "Member" is what
  // appearing in this roster already means.
  it("moves the Owner chip onto the sidebar roster", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team" });

    const nav = within(await screen.findByRole("navigation", { name: "Space" }));
    const ada = nav.getByRole("button", { name: /^Ada/ });
    expect(within(ada).getByText("Owner")).toBeTruthy();
    const bob = nav.getByRole("button", { name: /^Bob/ });
    expect(within(bob).queryByText("Member")).toBe(null);
  });
});

describe("SpaceSettingsPage standup schedule", () => {
  it("freezes the submitted schedule until the save has completed", async () => {
    const original = vi.mocked(api).getMockImplementation()!;
    let release = () => {};
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (method === "PUT" && path === scheduleUrl) await pending;
      return original(method, path, body);
    }) as typeof api);
    try {
      renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
      await userEvent.click(await screen.findByRole("switch", { name: "Start an async standup on schedule" }));
      await userEvent.click(screen.getByRole("button", { name: "Save schedule" }));
      const monday = screen.getByRole("button", { name: "Mon" });
      await userEvent.click(monday);
      expect(on(monday)).toBe(true);
      expect(screen.getByRole("button", { name: "Saving schedule…" })).toBeTruthy();
      release();
      await screen.findByRole("button", { name: "Save schedule" });
    } finally {
      release();
      vi.mocked(api).mockImplementation(original);
    }
  });
  const saved = {
    weekdays: [1, 3, 5],
    openTime: "09:30",
    timezone: "Europe/Berlin",
    windowMinutes: 120,
    enabled: true,
  };
  const asMember = {
    ...base,
    members: [
      { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "member" },
      { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "owner" },
    ],
  } as unknown as SpaceView;

  async function panel() {
    const heading = await screen.findByRole("heading", { name: "Standup schedule" });
    return within(heading.closest("section")!);
  }
  const puts = () => calls.filter(([m, p]) => m === "PUT" && p === scheduleUrl);
  const checkbox = (p: Awaited<ReturnType<typeof panel>>, name: string) =>
    (p.queryByRole("switch", { name }) ?? p.getByRole("button", { name })) as HTMLElement;

  it("shows an unsaved schedule as inactive and saves only when edited", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();
    const save = await p.findByRole("button", { name: "Save schedule" }) as HTMLButtonElement;
    const enabled = checkbox(p, "Start an async standup on schedule");
    expect(p.getByText("Not saved")).toBeTruthy();
    expect(on(enabled)).toBe(false);
    expect(save.disabled).toBe(true);
    expect(p.queryByText("Unsaved changes")).toBeNull();
    await userEvent.click(enabled);
    expect(save.disabled).toBe(false);
    // The badge names the saved state; the draft says it is unsaved beside Save.
    expect(p.getByText("Not saved")).toBeTruthy();
    expect(p.getByText("Unsaved changes")).toBeTruthy();
    await userEvent.click(save);
    expect(await p.findByText("Saved: Active")).toBeTruthy();
    expect(p.queryByText("Unsaved changes")).toBeNull();
    expect(save.disabled).toBe(true);
    expect(puts()).toHaveLength(1);
  });

  it("updates saved fields after refresh while preserving only local edits", async () => {
    schedule = saved;
    const { queryClient } = renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();
    const save = await p.findByRole("button", { name: "Save schedule" }) as HTMLButtonElement;
    const key = ["standup-schedule", "acme", "platform-team"];
    queryClient.setQueryData(key, { schedule: { ...saved, enabled: false } });
    await p.findByText("Saved: Paused");
    expect(on(checkbox(p, "Start an async standup on schedule"))).toBe(false);
    expect(save.disabled).toBe(true);

    // Paused, the days are parked; the zone is still a local edit to keep.
    const zone = p.getByLabelText("Time zone") as HTMLInputElement;
    await userEvent.clear(zone);
    await userEvent.type(zone, "Asia/Tokyo");
    queryClient.setQueryData(key, { schedule: { ...saved, enabled: false, windowMinutes: 180 } });
    await waitFor(() => expect((p.getByLabelText("Window (minutes)") as HTMLInputElement).value).toBe("180"));
    expect(zone.value).toBe("Asia/Tokyo");
    await userEvent.click(save);
    expect(puts()[0][2]).toMatchObject({ weekdays: [1, 3, 5], timezone: "Asia/Tokyo", windowMinutes: 180, enabled: false });
  });

  it("round-trips every field for an owner", async () => {
    schedule = saved;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();

    // What was saved is what the form opens with.
    await waitFor(() => expect(on(checkbox(p, "Mon"))).toBe(true));
    expect(on(checkbox(p, "Tue"))).toBe(false);
    expect(on(checkbox(p, "Wed"))).toBe(true);
    expect(on(checkbox(p, "Fri"))).toBe(true);
    expect(on(checkbox(p, "Sun"))).toBe(false);
    expect((p.getByLabelText("Opens") as HTMLInputElement).value).toBe("09:30");
    expect((p.getByLabelText("Time zone") as HTMLInputElement).value).toBe("Europe/Berlin");
    expect((p.getByLabelText("Window (minutes)") as HTMLInputElement).value).toBe("120");
    expect(on(checkbox(p, "Start an async standup on schedule"))).toBe(true);

    await userEvent.click(checkbox(p, "Wed"));
    await userEvent.click(checkbox(p, "Tue"));
    await userEvent.click(checkbox(p, "Sun"));
    const time = p.getByLabelText("Opens");
    await userEvent.clear(time);
    await userEvent.type(time, "10:15");
    const zone = p.getByLabelText("Time zone");
    await userEvent.clear(zone);
    await userEvent.type(zone, "America/Chicago");
    const windowField = p.getByLabelText("Window (minutes)");
    await userEvent.clear(windowField);
    await userEvent.type(windowField, "90");
    await userEvent.click(checkbox(p, "Start an async standup on schedule"));
    await userEvent.click(p.getByRole("button", { name: "Save schedule" }));

    await waitFor(() =>
      expect(puts()).toEqual([
        [
          "PUT",
          scheduleUrl,
          { weekdays: [0, 1, 2, 5], openTime: "10:15", timezone: "America/Chicago", windowMinutes: 90, enabled: false },
        ],
      ]),
    );
  });

  it("normalizes a time the browser reports with seconds to HH:MM", async () => {
    schedule = saved;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();

    await waitFor(() => expect((p.getByLabelText("Opens") as HTMLInputElement).value).toBe("09:30"));
    const time = p.getByLabelText("Opens");
    fireEvent.change(time, { target: { value: "09:45:00" } });
    await userEvent.click(p.getByRole("button", { name: "Save schedule" }));

    await waitFor(() =>
      expect(puts()).toEqual([
        [
          "PUT",
          scheduleUrl,
          { weekdays: [1, 3, 5], openTime: "09:45", timezone: "Europe/Berlin", windowMinutes: 120, enabled: true },
        ],
      ]),
    );
  });

  it("starts a new schedule in the browser's own time zone", async () => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...real.call(this), timeZone: "Asia/Kolkata" };
    });
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();

    await waitFor(() => expect((p.getByLabelText("Time zone") as HTMLInputElement).value).toBe("Asia/Kolkata"));
    await userEvent.click(checkbox(p, "Start an async standup on schedule"));
    await userEvent.click(p.getByRole("button", { name: "Save schedule" }));
    await waitFor(() =>
      expect(puts()).toEqual([
        [
          "PUT",
          scheduleUrl,
          { weekdays: [1, 2, 3, 4, 5], openTime: "09:00", timezone: "Asia/Kolkata", windowMinutes: 240, enabled: true },
        ],
      ]),
    );
  });

  // Go and Postgres carry separate zone databases, so a zone the browser
  // offers can still be one the server refuses. Its words are what is shown.
  it("shows the server's refusal inline", async () => {
    schedule = saved;
    refuseSchedule = "timezone must be an IANA name such as America/New_York";
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();
    await waitFor(() => expect(on(checkbox(p, "Mon"))).toBe(true));
    await userEvent.click(checkbox(p, "Start an async standup on schedule"));
    await userEvent.click(p.getByRole("button", { name: "Save schedule" }));

    const alert = await p.findByRole("alert");
    expect(alert.textContent).toContain("timezone must be an IANA name such as America/New_York");
    // And the toast, word for word.
    expect(await screen.findAllByText("timezone must be an IANA name such as America/New_York")).toHaveLength(2);
    // Nothing typed is thrown away by the refusal.
    expect((p.getByLabelText("Time zone") as HTMLInputElement).value).toBe("Europe/Berlin");
  });

  // The server's own message for this refusal is "windowMinutes must be
  // between 1 and 1440"; the client check reads the same way rather than
  // parroting it, since the field is never sent as JSON here.
  it("refuses a fractional window and sends nothing", async () => {
    schedule = saved;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();
    await waitFor(() => expect(on(checkbox(p, "Mon"))).toBe(true));

    const windowField = p.getByLabelText("Window (minutes)");
    await userEvent.clear(windowField);
    await userEvent.type(windowField, "90.5");
    await userEvent.click(p.getByRole("button", { name: "Save schedule" }));

    const alert = await p.findByRole("alert");
    expect(alert.textContent).toBe("The window has to be a whole number of minutes from 1 to 1440.");
    expect(puts()).toEqual([]);
  });

  it("refuses a window outside 1-1440 and sends nothing", async () => {
    schedule = saved;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();
    await waitFor(() => expect(on(checkbox(p, "Mon"))).toBe(true));

    const windowField = p.getByLabelText("Window (minutes)");
    await userEvent.clear(windowField);
    await userEvent.type(windowField, "1441");
    await userEvent.click(p.getByRole("button", { name: "Save schedule" }));

    const alert = await p.findByRole("alert");
    expect(alert.textContent).toBe("The window has to be a whole number of minutes from 1 to 1440.");
    expect(puts()).toEqual([]);
  });

  it("has min, max and step set on the window field", async () => {
    schedule = saved;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();
    await waitFor(() => expect(on(checkbox(p, "Mon"))).toBe(true));
    const windowField = p.getByLabelText("Window (minutes)") as HTMLInputElement;
    expect(windowField.min).toBe("1");
    expect(windowField.max).toBe("1440");
    expect(windowField.step).toBe("1");
  });

  it("is operable from the keyboard alone", async () => {
    schedule = saved;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();
    await waitFor(() => expect(on(checkbox(p, "Mon"))).toBe(true));

    const tue = checkbox(p, "Tue");
    for (let i = 0; i < 60 && document.activeElement !== tue; i += 1) await userEvent.tab();
    expect(document.activeElement).toBe(tue);
    await userEvent.keyboard(" ");
    const save = p.getByRole("button", { name: "Save schedule" });
    for (let i = 0; i < 20 && document.activeElement !== save; i += 1) await userEvent.tab();
    expect(document.activeElement).toBe(save);
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect((puts()[0][2] as { weekdays: number[] }).weekdays).toEqual([1, 2, 3, 5]);
  });

  // A member sees when the standup opens; changing it is an owner's. The
  // server refuses a member's PUT with 403 as well
  // (TestOnlyTheSpaceOwnerEditsTheStandupSchedule), so this is the courtesy.
  it("shows a member the schedule and no control to change it", async () => {
    schedule = saved;
    view = asMember;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();

    expect(await p.findByText("Mon, Wed, Fri")).toBeTruthy();
    // The same clock the owner's form uses for Closes at.
    expect(p.getByText("9:30 AM Europe/Berlin")).toBeTruthy();
    expect(p.getByText(/120 minutes/)).toBeTruthy();
    expect(p.queryByRole("button", { name: "Save schedule" })).toBe(null);
    expect(p.queryAllByRole("switch")).toEqual([]);
    expect(p.queryByRole("button", { name: "Mon" })).toBeNull();
    expect(p.queryAllByRole("combobox")).toEqual([]);
    expect(puts()).toEqual([]);
  });

  it("tells a member when there is no schedule yet", async () => {
    view = asMember;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();
    expect(await p.findByText(/No schedule/)).toBeTruthy();
  });

  // A link guest is no member of the space: the settings route sends them to
  // the gate, and the schedule is never asked for on their behalf.
  it("never asks for the schedule for someone outside the space", async () => {
    vi.mocked(api).mockClear();
    view = { slug: "platform-team", name: "Platform Team", protected: true } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await screen.findByLabelText("Join code")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Standup schedule" })).toBe(null);
    expect(vi.mocked(api).mock.calls.some(([, path]) => path === scheduleUrl)).toBe(false);
  });

  it("has no axe violations for an owner or a member", async () => {
    schedule = saved;
    for (const who of [base, asMember]) {
      view = who;
      const { unmount } = renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
      const p = await panel();
      await waitFor(() => expect(p.queryByText("Checking the calendar…")).toBe(null));
      await expectNoViolations((await screen.findByRole("heading", { name: "Standup schedule" })).closest("section")!);
      unmount();
    }
  });

  // The fallback behavior of supportedZones() itself — including a browser
  // that lacks Intl.supportedValuesOf entirely — is unit-tested directly in
  // StandupSchedulePanel.test.ts, since ZONES is computed once at module
  // import and stubbing the API inside a test body here runs too late to
  // exercise it. This just confirms the input renders and is editable.
  it("renders an editable time zone input for an owner", async () => {
    schedule = saved;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const p = await panel();
    const zone = (await p.findByLabelText("Time zone")) as HTMLInputElement;
    expect(zone.value).toBe("Europe/Berlin");
    await userEvent.clear(zone);
    await userEvent.type(zone, "America/Chicago");
    expect(zone.value).toBe("America/Chicago");
  });

describe("SpaceSettingsPage polish", () => {
  it("flips Copy invite link to Copied for a moment", async () => {
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText: vi.fn(async () => {}) },
      configurable: true,
    });
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await userEvent.click(await screen.findByRole("button", { name: "Copy invite link" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("reads out when the standup window closes", async () => {
    schedule = { weekdays: [1], openTime: "09:30", timezone: "Europe/Berlin", windowMinutes: 120, enabled: true };
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await screen.findByText("Closes at 11:30 AM Europe/Berlin")).toBeTruthy();
  });
});
});

describe("SpaceSettingsPage door, listing and member view", () => {
  const acme = { slug: "acme", name: "Acme", role: "member" } as const;
  const doorOf = async () => (await screen.findByRole("heading", { level: 3, name: /join code|walk in|Open, and/ })).closest("[role=group]")!;

  it.each([
    ["TEAM49", "org", "Behind a join code, and listed", "Everyone in Acme can find it, but joining takes the code."],
    ["TEAM49", "private", "Behind a join code, and unlisted", "Only an invite link finds it, and joining takes the code. Org admins can still see that it exists."],
    [undefined, "org", "Anyone in Acme can walk in", "Everyone in Acme can find it and join, with no code asked. Add a join code to change that."],
    [undefined, "private", "Open, and unlisted", "Nobody finds it by browsing, but anyone holding the invite link can join."],
  ])("says the door in one sentence: code %s, listing %s", async (passcode, visibility, title, line) => {
    myOrgs = [acme];
    view = { ...base, passcode, visibility } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const door = await screen.findByRole("group", { name: title });
    await waitFor(() => expect(door.querySelector("p")?.textContent).toBe(line));
  });

  it("adds the live guest-link count to the door", async () => {
    myOrgs = [acme];
    view = { ...base, visibility: "org", sessions: [{ id: "s1", title: "Sprint 34 planning", endedAt: null }] } as unknown as SpaceView;
    links = { s1: [{ id: "l1", sessionId: "s1", createdBy: "ada", expiresAt: "2099-01-01T00:00:00.000Z", revokedAt: null, redemptions: 0, createdAt: "2026-12-09T10:00:00.000Z" }] };
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const door = await doorOf();
    await waitFor(() => expect(door.querySelector("p")?.textContent).toBe(
      "Everyone in Acme can find it, but joining takes the code. One guest link is live, each for a single room.",
    ));
  });

  it("does not offer Listed on an instance without sign-in", async () => {
    authMode = "open";
    view = { ...base, visibility: "private" } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const card = await screen.findByRole("group", { name: "Who can find it" });
    const listedBtn = within(card).getByRole("button", { name: "Listed" }) as HTMLButtonElement;
    await waitFor(() => expect(listedBtn.disabled).toBe(true));
    expect(document.getElementById(listedBtn.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Listing needs sign-in. This server has no accounts, so every visitor would count as the org.",
    );
    expect((within(card).getByRole("button", { name: "Unlisted" }) as HTMLButtonElement).disabled).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("titles a member's page for what it holds, with no index, and names its owners", async () => {
    view = {
      ...base,
      members: [
        { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "member" },
        { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "owner" },
        { userId: "cy", name: "Cy", avatarHue: 3, spectator: false, role: "owner" },
        { userId: "di", name: "Di", avatarHue: 4, spectator: false, role: "owner" },
        { userId: "ed", name: "Ed", avatarHue: 5, spectator: false, role: "owner" },
      ],
    } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await screen.findByRole("heading", { level: 1, name: "Decks and schedule" })).toBeTruthy();
    expect(screen.getByText(/Only an owner can manage this space/).parentElement!.textContent).toBe(
      "Only an owner can manage this space. Ask Bob, Cy, Di, and Ed. You can see the decks and the standup schedule here.",
    );
    expect(screen.queryByRole("navigation", { name: "Space" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rooms and people" })).toBeNull();
  });

  it("points an org admin, and only an org admin, at the plugins", async () => {
    myOrgs = [{ ...acme, role: "admin" }];
    const { unmount } = renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const manage = await screen.findByRole("link", { name: "Manage plugins" });
    expect(manage.getAttribute("href")).toBe("/o/acme/admin/plugins");
    expect(screen.getByText("Ceremonies come from plugins.")).toBeTruthy();
    unmount();
    myOrgs = [acme];
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await screen.findByText("House deck");
    expect(screen.queryByRole("link", { name: "Manage plugins" })).toBeNull();
  });

  it("folds the built-in decks to one line until opened", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const built = (await screen.findByText("Fibonacci, Modified Fibonacci, T-shirt, Powers of 2")).closest("details")!;
    expect(built.open).toBe(false);
    await userEvent.click(within(built).getByText("Built in"));
    expect(built.open).toBe(true);
  });

  it("shows a refused rename inline and as a toast, and keeps the field open", async () => {
    refuseRename = "a space by that name already exists";
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await userEvent.click(await screen.findByRole("button", { name: "Rename" }));
    const field = screen.getByRole("textbox", { name: "Space name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Platform Guild");
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect((await screen.findByRole("alert")).textContent).toBe("a space by that name already exists");
    expect(await screen.findAllByText("a space by that name already exists")).toHaveLength(2);
    expect((screen.getByRole("textbox", { name: "Space name" }) as HTMLInputElement).value).toBe("Platform Guild");
  });
});

describe("SpaceSettingsPage round 2", () => {
  const person = (userId: string, name: string, role: string) => ({ userId, name, avatarHue: 1, spectator: false, role });

  it("tells an open-auth owner that every visitor can walk into a legacy listed open space", async () => {
    authMode = "open";
    view = { ...base, passcode: undefined, visibility: "org" } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const door = await screen.findByRole("group", { name: "Anyone who visits can walk in" });
    expect(door.querySelector("p")?.textContent).toBe(
      "This server has no sign-in, so every visitor can find it and join, with no code asked. Unlist it or add a join code.",
    );
    expect(screen.queryByText(/Anyone in/)).toBeNull();
  });

  it("lists owners first, then members in their own order", async () => {
    view = { ...base, members: [person("ada", "Ada", "owner"), person("bob", "Bob", "member"), person("cy", "Cy", "owner"), person("di", "Di", "member")] } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const table = await screen.findByRole("table", { name: "Members of Platform Team" });
    expect(within(table).getAllByRole("row").slice(1).map((r) => r.querySelector(".tt-nm")?.firstChild?.textContent)).toEqual(["Ada", "Cy", "Bob", "Di"]);
  });

  it("names five owners and counts the rest", async () => {
    view = { ...base, members: [person("ada", "Ada", "member"), ...["Bob", "Cy", "Di", "Ed", "Flo", "Gus", "Hal"].map((n) => person(n.toLowerCase(), n, "owner"))] } as unknown as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect((await screen.findByText(/Only an owner can manage this space/)).parentElement!.textContent).toBe(
      "Only an owner can manage this space. Ask Bob, Cy, Di, Ed, Flo, and 2 more. You can see the decks and the standup schedule here.",
    );
  });

  it("shows a refused join-code change inline beside the door, and as a toast", async () => {
    refusePasscode = "only an owner can change the join code";
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const door = await screen.findByRole("group", { name: "Behind a join code, and unlisted" });
    await userEvent.click(within(door).getByRole("button", { name: "Remove join code…" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove join code" }));
    expect((await within(door).findByRole("alert")).textContent).toBe("only an owner can change the join code");
    expect(await screen.findAllByText("only an owner can change the join code")).toHaveLength(2);
  });

  it("parks the weekday chips while the schedule is off", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const days = await screen.findByRole("group", { name: "Days" });
    const mon = within(days).getByRole("button", { name: "Mon" }) as HTMLButtonElement;
    expect(mon.disabled).toBe(true);
    await userEvent.click(screen.getByRole("switch", { name: "Start an async standup on schedule" }));
    expect(mon.disabled).toBe(false);
  });
});

describe("SpaceSettingsPage round 3", () => {
  const removeCodeText = async () => {
    await userEvent.click(await screen.findByRole("button", { name: "Remove join code…" }));
    return within(screen.getByRole("dialog", { name: "Remove the join code?" })).getByRole("listitem").textContent;
  };

  it("says only invite holders walk in once the code goes from an unlisted space", async () => {
    view = { ...base, visibility: "private" } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    expect(await removeCodeText()).toBe("Anyone with the invite link can join without a code. You can add one again any time.");
  });

  it("says the whole org walks in once the code goes from a listed space", async () => {
    myOrgs = [{ slug: "acme", name: "Acme", role: "member" }];
    view = { ...base, visibility: "org" } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await screen.findByRole("group", { name: "Behind a join code, and listed" });
    await waitFor(() => expect(screen.getByText("Shown in the Acme directory.")).toBeTruthy());
    expect(await removeCodeText()).toBe("Everyone in Acme can find it and join without a code. You can add one again any time.");
  });

  it("says every visitor walks in once the code goes from a listed space without sign-in", async () => {
    authMode = "open";
    view = { ...base, visibility: "org" } as SpaceView;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await screen.findByRole("group", { name: "Behind a join code, and listed" });
    await waitFor(() => expect(screen.getByText(/Every visitor to this server can find it/)).toBeTruthy());
    expect(await removeCodeText()).toBe("Every visitor to this server can find it and join without a code. You can add one again any time.");
  });

  it("shows a guest link minted on the default room when the rooms arrive after mount", async () => {
    view = { ...base, sessions: [] } as unknown as SpaceView;
    const { queryClient } = renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await screen.findByRole("combobox", { name: "Room" });
    view = { ...base, sessions: [{ id: "s1", title: "Sprint 34 planning", endedAt: null }] } as unknown as SpaceView;
    await queryClient.invalidateQueries();
    await waitFor(() => expect((screen.getByRole("button", { name: "Create link" }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    expect(await screen.findByDisplayValue(/tok123/)).toBeTruthy();
  });

  it("drops a guest link minted for a room the picker has since left", async () => {
    view = { ...base, sessions: [{ id: "s1", title: "Sprint 34 planning", endedAt: null }, { id: "s2", title: "Daily standup", endedAt: null }] } as unknown as SpaceView;
    let release = () => {};
    holdMint = new Promise<void>((r) => { release = r; });
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const select = await screen.findByRole("combobox", { name: "Room" });
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    await userEvent.selectOptions(select, "Daily standup");
    release();
    await waitFor(() => expect(writes()).toEqual([["POST", "/api/sessions/s1/links", undefined]]));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("textbox", { name: /Guest link for/ })).toBeNull();
    expect(screen.queryByDisplayValue(/stale1/)).toBeNull();
  });
});

describe("SpaceSettingsPage standup webhook", () => {
  const open = () => renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
  const hookWrites = () => calls.filter(([m, p]) => p === webhookUrl && m !== "GET");

  it("sets a webhook and shows the secret once, gone after copying", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });
    open();
    await userEvent.type(await screen.findByRole("textbox", { name: "Webhook URL" }), "https://hooks.example.com/a");
    await userEvent.click(screen.getByRole("button", { name: "Set webhook" }));
    expect(hookWrites()).toEqual([["PUT", webhookUrl, { url: "https://hooks.example.com/a" }]]);
    expect((await screen.findByRole("textbox", { name: "Signing secret" }) as HTMLInputElement).value).toBe("s3cr3t-once");
    await userEvent.click(screen.getByRole("button", { name: "Copy secret" }));
    expect(writeText).toHaveBeenCalledWith("s3cr3t-once");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Signing secret" })).toBeNull());
    expect(screen.queryByText("s3cr3t-once")).toBeNull();
  });

  it("rotates the secret only after the dialog is confirmed", async () => {
    webhook = "https://hooks.example.com/a";
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Save, new secret…" }));
    expect(hookWrites()).toEqual([]);
    await userEvent.click(within(screen.getByRole("dialog", { name: "Make a new signing secret?" })).getByRole("button", { name: "Save, new secret" }));
    await waitFor(() => expect(hookWrites()).toEqual([["PUT", webhookUrl, { url: "https://hooks.example.com/a" }]]));
    expect((await screen.findByRole("textbox", { name: "Signing secret" }) as HTMLInputElement).value).toBe("s3cr3t-once");
  });

  it("removes the webhook only after the dialog is confirmed", async () => {
    webhook = "https://hooks.example.com/a";
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Remove…" }));
    expect(hookWrites()).toEqual([]);
    await userEvent.click(within(screen.getByRole("dialog", { name: "Remove the standup webhook?" })).getByRole("button", { name: "Remove webhook" }));
    await waitFor(() => expect(hookWrites()).toEqual([["DELETE", webhookUrl, undefined]]));
    expect((await screen.findByRole("textbox", { name: "Webhook URL" }) as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Set webhook" })).toBeTruthy();
  });

  it("says webhooks are off when the instance is not configured, with no form", async () => {
    webhookOff = true;
    open();
    expect(await screen.findByText(/Webhooks are off on this server/)).toBeTruthy();
    // The server's sentence says "this instance"; the page says one word for it.
    expect(screen.getByText(/PLUGIN_SECRET_KEY/).textContent).toBe("Webhooks are off on this server. standup webhooks need PLUGIN_SECRET_KEY set on this server, so the signing secret can be stored encrypted");
    expect(screen.queryByRole("textbox", { name: "Webhook URL" })).toBeNull();
  });

  it("shows the allowlist refusal inline and no secret", async () => {
    refuseWebhook = "that host is not on this instance's webhook allowlist; the operator sets STANDUP_WEBHOOK_HOSTS";
    open();
    await userEvent.type(await screen.findByRole("textbox", { name: "Webhook URL" }), "https://evil.example.net/x");
    await userEvent.click(screen.getByRole("button", { name: "Set webhook" }));
    expect((await screen.findByRole("alert")).textContent).toContain("STANDUP_WEBHOOK_HOSTS");
    expect(screen.queryByRole("textbox", { name: "Signing secret" })).toBeNull();
  });

  it("hides the row from a non-owner and never asks the owner-only API", async () => {
    view = {
      ...base,
      members: [
        { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "member" },
        { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "owner" },
      ],
    } as unknown as SpaceView;
    open();
    expect(await screen.findByText(/Only an owner can manage this space/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Standup webhook" })).toBeNull();
    expect(calls.some(([, p]) => p === webhookUrl)).toBe(false);
  });
});

describe("SpaceSettingsPage standup webhook, round 2", () => {
  const hookWrites = () => calls.filter(([m, p]) => p.endsWith("/standup-webhook") && m !== "GET");

  function Go() {
    const go = useNavigate();
    return (
      <>
        <button type="button" onClick={() => void go("/o/acme/s/other/settings")}>to other</button>
        <button type="button" onClick={() => void go("/o/acme/s/platform-team/settings")}>to platform</button>
      </>
    );
  }

  it("leaves no secret, draft or dialog behind when the owner moves to another space", async () => {
    Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    renderApp(<>{routed}<Go /></>, { route: "/o/acme/s/platform-team/settings" });
    // Visit both once, so neither shows a loading screen on the way back.
    await screen.findByRole("textbox", { name: "Webhook URL" });
    await userEvent.click(screen.getByRole("button", { name: "to other" }));
    await screen.findByRole("heading", { name: "Other Team" });
    await userEvent.click(screen.getByRole("button", { name: "to platform" }));
    await userEvent.type(await screen.findByRole("textbox", { name: "Webhook URL" }), "https://hooks.example.com/a");
    await userEvent.click(screen.getByRole("button", { name: "Set webhook" }));
    await screen.findByRole("textbox", { name: "Signing secret" });
    // Saved, so the field is clean; type a draft and open the rotate dialog too.
    const field = screen.getByRole("textbox", { name: "Webhook URL" });
    await userEvent.clear(field);
    await userEvent.type(field, "https://hooks.example.com/draft");
    await userEvent.click(screen.getByRole("button", { name: "Save, new secret…" }));
    // Not a loss, so the neutral Impact row (A8).
    expect(screen.getByRole("dialog", { name: "Make a new signing secret?" }).querySelector("[data-impact] li")!.hasAttribute("data-tone")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "to other" }));
    await screen.findByRole("heading", { name: "Other Team" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("textbox", { name: "Signing secret" })).toBeNull();
    expect(screen.queryByText("s3cr3t-once")).toBeNull();
    expect(screen.queryByDisplayValue("https://hooks.example.com/draft")).toBeNull();
  });

  it("routes a set through the rotate confirm when the server already has a webhook", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await userEvent.type(await screen.findByRole("textbox", { name: "Webhook URL" }), "https://hooks.example.com/mine");
    // Another owner set one since the page loaded; the cache still says none.
    webhook = "https://hooks.example.com/theirs";
    await userEvent.click(screen.getByRole("button", { name: "Set webhook" }));
    expect(await screen.findByRole("dialog", { name: "Make a new signing secret?" })).toBeTruthy();
    expect(hookWrites()).toEqual([]);
  });
});

describe("SpaceSettingsPage standup webhook, round 3", () => {
  const puts = () => calls.filter(([m, p]) => p.endsWith("/standup-webhook") && m === "PUT");

  it("keeps the form and draft when the freshness check fails, and retries it", async () => {
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const field = await screen.findByRole("textbox", { name: "Webhook URL" });
    await userEvent.type(field, "https://hooks.example.com/mine");
    failHookGets = 1;
    await userEvent.click(screen.getByRole("button", { name: "Set webhook" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("could not load the standup webhook");
    expect(puts()).toEqual([]);
    expect((screen.getByRole("textbox", { name: "Webhook URL" }) as HTMLInputElement).value).toBe("https://hooks.example.com/mine");
    expect((screen.getByRole("button", { name: "Set webhook" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect((screen.getByRole("textbox", { name: "Webhook URL" }) as HTMLInputElement).value).toBe("https://hooks.example.com/mine");
    await userEvent.click(screen.getByRole("button", { name: "Set webhook" }));
    await waitFor(() => expect(puts()).toEqual([["PUT", webhookUrl, { url: "https://hooks.example.com/mine" }]]));
  });

  it("blocks Set webhook while a background read is in flight", async () => {
    const { queryClient } = renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await userEvent.type(await screen.findByRole("textbox", { name: "Webhook URL" }), "https://hooks.example.com/mine");
    let release!: () => void;
    holdHookGet = new Promise<void>((done) => { release = done; });
    void queryClient.invalidateQueries({ queryKey: ["standup-webhook"] });
    await waitFor(() => expect((screen.getByRole("button", { name: "Set webhook" }) as HTMLButtonElement).disabled).toBe(true));
    holdHookGet = null;
    release();
    await waitFor(() => expect((screen.getByRole("button", { name: "Set webhook" }) as HTMLButtonElement).disabled).toBe(false));
  });
});

describe("SpaceSettingsPage standup webhook, round 4", () => {
  const setBtn = () => screen.getByRole("button", { name: "Set webhook" }) as HTMLButtonElement;

  it("does not let a read started before a remove land after it", async () => {
    webhook = "https://hooks.example.com/old";
    const { queryClient } = renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    await userEvent.click(await screen.findByRole("button", { name: "Remove…" }));
    let release!: () => void;
    holdHookGet = new Promise<void>((done) => { release = done; });
    void queryClient.invalidateQueries({ queryKey: ["standup-webhook"] });
    holdHookGet = null;
    await userEvent.click(within(screen.getByRole("dialog", { name: "Remove the standup webhook?" })).getByRole("button", { name: "Remove webhook" }));
    await screen.findByRole("button", { name: "Set webhook" });
    release();
    await new Promise((done) => setTimeout(done, 50));
    expect((screen.getByRole("textbox", { name: "Webhook URL" }) as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Save, new secret…" })).toBeNull();
  });

  it("keeps Set disabled through an offline retry after a failed first load, then rotates once the read lands", async () => {
    failHookGets = 1;
    renderApp(routed, { route: "/o/acme/s/platform-team/settings" });
    const alert = await screen.findByRole("alert");
    await userEvent.type(screen.getByRole("textbox", { name: "Webhook URL" }), "https://hooks.example.com/mine");
    expect(setBtn().disabled).toBe(true);
    // Another owner already has a webhook set; the first read never saw it.
    webhook = "https://hooks.example.com/theirs";
    onlineManager.setOnline(false);
    try {
      await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      await new Promise((done) => setTimeout(done, 50));
      expect(setBtn().disabled).toBe(true);
      expect(calls.filter(([m, p]) => p === webhookUrl && m === "PUT")).toEqual([]);
    } finally {
      onlineManager.setOnline(true);
    }
    await userEvent.click(await screen.findByRole("button", { name: "Save, new secret…" }));
    expect(screen.getByRole("dialog", { name: "Make a new signing secret?" })).toBeTruthy();
    expect(calls.filter(([m, p]) => p === webhookUrl && m === "PUT")).toEqual([]);
  });
});

describe("SpaceSettingsPage Jira estimate field", () => {
  const open = () => renderApp(routed, { route: "/o/acme/s/platform-team/settings" });

  it("lets the owner pick a number field by name and id, and saves it", async () => {
    jiraField = { cloudId: null, fieldId: null, siteId: "site-1", fields: [{ id: "customfield_10016", name: "Story point estimate" }, { id: "customfield_10026", name: "Story Points" }] };
    open();
    expect(await screen.findByText(/Saving this field only sets the destination.*facilitator chooses Write to Jira/)).toBeTruthy();
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Number field" }), "Story Points (customfield_10026)");
    await userEvent.click(screen.getByRole("button", { name: "Save field" }));
    await waitFor(() => expect(calls.filter(([, p]) => p === jiraFieldUrl)).toEqual([["PUT", jiraFieldUrl, { fieldId: "customfield_10026" }]]));
  });

  it("says to connect Jira when the owner has no connection", async () => {
    jiraField = { cloudId: null, fieldId: null, siteId: "", fields: [] };
    open();
    expect(await screen.findByText(/Connect Jira from your profile/)).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Number field" })).toBeNull();
  });

  const fields = [{ id: "customfield_10016", name: "Story point estimate" }];
  const jiraWrites = () => calls.filter(([, p]) => p === jiraFieldUrl);

  it("shows the saved field by name and id, on its site, with no warning", async () => {
    jiraField = { cloudId: "site-1", fieldId: "customfield_10016", siteId: "site-1", savedSiteName: "acme", fields };
    open();
    expect((await screen.findByText("Story point estimate (customfield_10016)", { selector: "b" })).closest("p")?.textContent).toContain("on site acme");
    expect(screen.queryByText(/saved for another Jira site/)).toBeNull();
  });

  it("warns when the saved field belongs to another site", async () => {
    jiraField = { cloudId: "site-2", fieldId: "customfield_99", siteId: "site-1", fields };
    open();
    expect(await screen.findByText(/saved for another Jira site/)).toBeTruthy();
    expect(screen.getByText("customfield_99", { selector: "b" }).closest("p")?.textContent).toContain("on site site-2");
  });

  it("shows a saved field with no connection, warns, and clears it", async () => {
    jiraField = { cloudId: "site-2", fieldId: "customfield_99", siteId: "", fields: [] };
    open();
    expect(await screen.findByText(/no longer connected/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(jiraWrites()).toEqual([["PUT", jiraFieldUrl, { fieldId: "" }]]));
    await waitFor(() => expect(screen.queryByText("customfield_99", { selector: "b" })).toBeNull());
  });

  it("says why a save was refused", async () => {
    jiraField = { cloudId: null, fieldId: null, siteId: "site-1", fields };
    refuseJiraField = "not a number field on your Jira site";
    open();
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Number field" }), "Story point estimate (customfield_10016)");
    await userEvent.click(screen.getByRole("button", { name: "Save field" }));
    expect(await screen.findByText("not a number field on your Jira site")).toBeTruthy();
  });

  it("keeps the saved field and Clear when Jira asks to reconnect", async () => {
    jiraField = { cloudId: "site-1", fieldId: "customfield_10016", siteId: "site-1", jiraError: "reconnect", fields: [] };
    open();
    expect(await screen.findByText(/Reconnect Jira from your profile/)).toBeTruthy();
    expect(screen.getByText("customfield_10016", { selector: "b" })).toBeTruthy();
    expect(screen.queryByText(/Connect Jira from your profile, and choose/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(jiraWrites()).toEqual([["PUT", jiraFieldUrl, { fieldId: "" }]]));
  });
});
