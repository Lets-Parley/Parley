import { describe, expect, it, vi, beforeEach } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import type { Me, SpaceView } from "../lib/api";
import { SpaceSettingsPage } from "./SpaceSettingsPage";
import { devVersion, noOrgMemberships, noPluginPanels } from "../test/queryFixtures";
import { guardUndefinedQueries } from "../test/queryDiagnostics";

guardUndefinedQueries();

const me: Me = { id: "ada", name: "Ada", avatarHue: 40 };

const base = {
  slug: "platform-team",
  name: "Platform Team",
  protected: true,
  passcode: "ABC123",
  sessions: [],
} as unknown as SpaceView;

let view: SpaceView = base;
const calls: Array<[string, string, unknown]> = [];

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me") return me;
      if (path === "/api/auth") return { mode: "open" };
      if (method === "GET" && path === "/api/orgs") return noOrgMemberships;
      if (method === "GET" && path === "/version") return devVersion;
      if (method === "GET" && path === "/api/orgs/acme/plugins/panels") return noPluginPanels;
      if (method === "GET" && path.endsWith("/decks")) return [];
      if (method === "GET" && path.startsWith("/api/orgs/acme/spaces/")) return view;
      calls.push([method, path, body]);
      return undefined;
    }),
  };
});

beforeEach(() => {
  calls.length = 0;
});

describe("Space settings member management", () => {
  it("offers a plain member no management buttons at all", async () => {
    view = {
      ...base,
      members: [
        { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "member" },
        { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "owner" },
      ],
    } as unknown as SpaceView;
    renderApp(<SpaceSettingsPage />, { route: "/o/acme/s/platform-team/settings", path: "/o/:org/s/:slug/settings" });

    // Roles are still readable — the sidebar roster names them — but nothing
    // on this page is actionable.
    expect(await screen.findByText(/Only an owner can manage this space/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Manage / })).toBe(null);
    expect(screen.queryByRole("button", { name: /Make owner/ })).toBe(null);
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBe(null);
  });

  it("lets an owner promote, demote and remove", async () => {
    view = {
      ...base,
      members: [
        { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "owner" },
        { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "owner" },
      ],
    } as unknown as SpaceView;
    renderApp(<SpaceSettingsPage />, { route: "/o/acme/s/platform-team/settings", path: "/o/:org/s/:slug/settings" });

    const main = within(await screen.findByRole("main"));
    await userEvent.click(main.getByRole("button", { name: "Actions for Bob" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Make member" }));
    expect(calls).toContainEqual([
      "POST",
      "/api/orgs/acme/spaces/platform-team/members/bob/role",
      { role: "member" },
    ]);

    await userEvent.click(main.getByRole("button", { name: "Actions for Bob" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove from space…" }));
    expect(calls.some(([method, path]) => method === "DELETE" && path.endsWith("/members/bob"))).toBe(false);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove Bob" }));
    expect(calls).toContainEqual(["DELETE", "/api/orgs/acme/spaces/platform-team/members/bob", undefined]);
  });

  it("does not offer to strand the space without an owner", async () => {
    view = {
      ...base,
      members: [
        { userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "owner" },
        { userId: "bob", name: "Bob", avatarHue: 2, spectator: false, role: "member" },
      ],
    } as unknown as SpaceView;
    renderApp(<SpaceSettingsPage />, { route: "/o/acme/s/platform-team/settings", path: "/o/:org/s/:slug/settings" });

    // Ada is the only owner: neither demoting nor removing her is on offer.
    const main = within(await screen.findByRole("main"));
    await userEvent.click(main.getByRole("button", { name: "Actions for Ada" }));
    expect(screen.getByRole("menuitem", { name: "Make member" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("menuitem", { name: "Remove from space…" }).hasAttribute("disabled")).toBe(true);
    await userEvent.keyboard("{Escape}");
    // Bob is a plain member, so both of his controls stay live.
    await userEvent.click(main.getByRole("button", { name: "Actions for Bob" }));
    expect(screen.getByRole("menuitem", { name: "Make owner" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("menuitem", { name: "Remove from space…" }).hasAttribute("disabled")).toBe(false);
    expect(calls.filter(([, path]) => path.includes("/members/"))).toEqual([]);
  });

  it("says 'Only you, for now' instead of disabled buttons for a sole owner", async () => {
    view = {
      ...base,
      members: [{ userId: "ada", name: "Ada", avatarHue: 1, spectator: false, role: "owner" }],
    } as unknown as SpaceView;
    renderApp(<SpaceSettingsPage />, { route: "/o/acme/s/platform-team/settings", path: "/o/:org/s/:slug/settings" });

    const main = within(await screen.findByRole("main"));
    expect(await main.findByText(/Only you, for now/)).toBeTruthy();
    expect(main.queryByRole("button", { name: /Actions for/ })).toBe(null);
  });

  it("puts Access before People", async () => {
    renderApp(<SpaceSettingsPage />, { route: "/o/acme/s/platform-team/settings", path: "/o/:org/s/:slug/settings" });
    const access = await screen.findByRole("heading", { name: "Access" });
    const members = screen.getByRole("heading", { name: "People" });
    expect(access.compareDocumentPosition(members) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
