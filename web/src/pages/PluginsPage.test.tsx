import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import type { Catalog, DescribedGrant, PluginPreview, PluginRegistry, PluginSettings } from "../lib/plugins";
import { api, ApiError } from "../lib/api";
import { PluginsPage, ThemePanel } from "./PluginsPage";
import { THEME_TOKENS, installThemePack, uninstallThemePack, type ThemePack } from "../lib/theme";
import beacon from "../themes/beacon.theme.json";
import { noOrgMemberships } from "../test/queryFixtures";
import { guardUndefinedQueries } from "../test/queryDiagnostics";

guardUndefinedQueries();

/**
 * These are page-level: nothing is handed straight to a card. The registry and
 * the preview both arrive the way they really do — from the API — so a screen
 * that stopped asking for the preview, or stopped rendering what came back,
 * fails here rather than passing on a prop nobody could produce.
 */

const fetchGrant: DescribedGrant = {
  capability: "fetch",
  scope: "*.example.com",
  permits:
    "Can send anything it holds — including room data it has read — to any subdomain of example.com, however deep — but not example.com itself.",
  allows: ["api.example.com", "a.b.example.com"],
  refuses: ["example.com"],
};

const logGrant: DescribedGrant = {
  capability: "log",
  scope: "",
  permits: "Can write lines into this server's log, where they sit alongside Parley's own.",
};

let registry: PluginRegistry;
let preview: PluginPreview;
let catalog: Catalog;
let settingsReply: (method: string, body: unknown) => unknown;
const calls: Array<[string, string, unknown]> = [];

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (method: string, path: string, body?: unknown) => {
      calls.push([method, path, body]);
      if (method === "GET" && path === "/api/orgs") return noOrgMemberships;
      if (method === "GET" && path === "/api/orgs/acme/admin/plugins") return registry;
      if (method === "POST" && path.endsWith("/preview")) return preview;
      if (method === "GET" && path === "/api/catalog") return catalog;
      if (path.endsWith("/settings")) return settingsReply(method, body);
      return undefined;
    }),
  };
});

const routed = (
  <Routes>
    <Route path="/o/:org/admin/plugins" element={<PluginsPage />} />
  </Routes>
);

it("titles the tab with the org", () => {
  render();
  expect(document.title).toBe("Plugins - acme - Parley");
});

function render() {
  return renderApp(routed, { route: "/o/acme/admin/plugins" });
}

/** A version chip, opening the Install picker first when it is closed. */
async function chip(name: RegExp | string) {
  const found = screen.queryByRole("button", { name });
  if (found) return found;
  await userEvent.click(await screen.findByRole("button", { name: "Install" }));
  return screen.findByRole("button", { name });
}

/** Opens an installed plugin (the first, unless named) in the side panel. */
async function manage(name?: string) {
  await userEvent.click((await screen.findAllByRole("button", { name: name ? `Manage ${name}` : /^Manage / }))[0]);
}


beforeEach(() => {
  calls.length = 0;
  settingsReply = () => ({ schema: null, values: {}, secrets: {} });
  localStorage.clear();
  registry = { hostRunning: true, secretsAvailable: true, installs: [] };
  catalog = {
    can_upload: false,
    plugins: [{ name: "reporter", versions: [{ version: "1.0.0", digest: "d1", key_id: "k1", grants: [fetchGrant] }] }],
  };
  preview = {
    name: "reporter",
    version: "1.0.0",
    grants: [fetchGrant],
    upgrade: false,
    added: [],
    removed: [],
    widens: true,
    kinds: [],
  };
});

// With nothing installed the picker has no trigger (A17), so tests that drive it install one bystander first.
const bystander = { id: "bystander", name: "bystander", version: "1.0.0", enabled: true, provides: [], health: { state: "healthy", reason: "" }, grants: [] };
const withBystander = () => beforeEach(() => {
  registry = { ...registry, installs: [bystander] } as typeof registry;
});

describe("the empty state", () => {
  it("offers one install entry point: the empty card's Browse catalog lead (A17)", async () => {
    render();
    await screen.findByRole("heading", { name: "Nothing is installed" });
    expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
    const ways = screen.getAllByRole("link", { name: /Browse catalog/ });
    expect(ways).toHaveLength(1);
    expect(ways[0].hasAttribute("data-lead")).toBe(true);
  });

  it("still opens the install flow from a catalog ?install= link with nothing installed", async () => {
    renderApp(routed, { route: "/o/acme/admin/plugins?install=d1/k1" });
    expect(await screen.findByText(/Can send anything it holds/)).toBeTruthy();
  });
});

describe("plugin registry recovery", () => {
  it("retries a failed registry load", async () => {
    const original = vi.mocked(api).getMockImplementation()!;
    let failing = true;
    vi.mocked(api).mockImplementation((async (method: string, path: string, body?: unknown) => {
      if (path === "/api/orgs/acme/admin/plugins" && failing) throw new ApiError(503, "temporarily unavailable");
      return original(method, path, body);
    }) as typeof api);
    try {
      render();
      await screen.findByRole("alert");
      failing = false;
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("heading", { name: "Nothing is installed" })).toBeTruthy();
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });
});

describe("the consent conversation", () => {
  withBystander();
  it("names what a capability permits in consequence and expands the wildcard in full", async () => {
    render();
    const user = userEvent.setup();
    await user.click(await chip(/^reporter 1\.0\.0,/));

    // The sentence, not the identifier.
    expect(await screen.findByText(/Can send anything it holds/)).toBeTruthy();
    // Every wildcard, expanded — the examples the server produced from its own
    // matching, including the near-miss it refuses.
    expect(screen.getByText(/api\.example\.com, a\.b\.example\.com/)).toBeTruthy();
    expect(screen.getAllByText(/but not example\.com/).length).toBeGreaterThan(0);
  });

  it("emphasizes the consequence and shows the separate limits returned by the server", async () => {
    preview.grants = [{
      capability: "session:act",
      scope: "",
      permits: "Room actions are performed as the person viewing the panel.",
      limits: "Only actions that viewer may take.",
    }];
    render();
    await userEvent.click(await chip(/^reporter 1\.0\.0,/));

    const consequence = await screen.findByText("Room actions are performed as the person viewing the panel.");
    expect(consequence.tagName).toBe("STRONG");
    expect(screen.getByText("Limits: Only actions that viewer may take.")).toBeTruthy();
  });

  it("cannot install a plugin without an explicit grant decision", async () => {
    render();
    const user = userEvent.setup();
    await user.click(await chip(/^reporter 1\.0\.0,/));

    const button = await screen.findByRole("button", { name: "Install reporter 1.0.0" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await user.click(button);
    expect(calls.some(([m, p]) => m === "POST" && p === "/api/orgs/acme/admin/plugins")).toBe(false);

    await user.click(screen.getByRole("checkbox", { name: /I grant it/i }));
    expect((button as HTMLButtonElement).disabled).toBe(false);
    await user.click(button);
    const install = calls.find(([m, p]) => m === "POST" && p === "/api/orgs/acme/admin/plugins");
    expect(install).toBeTruthy();
    expect((install![2] as { grantsAccepted: boolean }).grantsAccepted).toBe(true);
  });

  it("names the session kinds a package declares even when it asks for no capabilities", async () => {
    preview = {
      name: "retro",
      version: "1.0.0",
      grants: [],
      upgrade: false,
      added: [],
      removed: [],
      widens: false,
      kinds: [{ kind: "retro", display: "Retrospective" }],
    };
    render();
    const user = userEvent.setup();
    await user.click(await chip(/^reporter 1\.0\.0,/));

    expect((await screen.findByText(/asks for no capabilities at all/)).textContent).toBe("In acme, it asks for no capabilities at all.");
    expect(screen.getByText(/Provides:\s*Retrospective/)).toBeTruthy();
  });
});

describe("an upgrade asking for wider capabilities", () => {
  beforeEach(() => {
    registry = {
      hostRunning: true,
      secretsAvailable: true,
      installs: [
        {
          id: "p1",
          name: "reporter",
          version: "1.0.0",
          enabled: true,
          grants: [logGrant],
          provides: [],
          health: { state: "healthy", reason: "" },
          pending: {
            revision: "reviewed",
            version: "2.0.0",
            grants: [logGrant, fetchGrant],
            added: [fetchGrant],
            removed: [],
          },
        },
      ],
    };
  });

  it("renders as a diff and says the plugin keeps running on the old grants", async () => {
    render();
    await manage();
    expect(await screen.findByText(/Version 2\.0\.0 is waiting for you/)).toBeTruthy();
    expect(screen.getByText(/It would gain:/)).toBeTruthy();
    expect(
      screen.getByText(/keeps running on 1\.0\.0 under the capabilities\s+already in force/),
    ).toBeTruthy();
  });

  it("never makes approval the default action", async () => {
    render();
    await manage();
    const user = userEvent.setup();
    const approve = await screen.findByRole("button", { name: /approve the upgrade/i });
    const keep = screen.getByRole("button", { name: /dismiss for now/i });

    // Inert until the operator says so, and never the focused control.
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).not.toBe(approve);
    // Keeping the current grants comes first in the tab order.
    expect(keep.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(approve);
    expect(calls.some(([, p]) => p === "/api/orgs/acme/admin/plugins/p1/upgrade")).toBe(false);

    await user.click(screen.getByRole("checkbox", { name: /I grant the additional capabilities/i }));
    await user.click(approve);
    const call = calls.find(([, p]) => p === "/api/orgs/acme/admin/plugins/p1/upgrade");
    expect(call).toBeTruthy();
    expect(call![2]).toEqual({ approve: true, revision: "reviewed" });
  });

  it("dismisses the upgrade details for this visit without claiming to reject it", async () => {
    render();
    await manage();
    await userEvent.click(await screen.findByRole("button", { name: "Dismiss for now" }));
    expect(screen.queryByRole("button", { name: "Approve the upgrade" })).toBeNull();
    expect(screen.getByText(/Version 2.0.0 still awaits approval/)).toBeTruthy();
    expect(calls.some(([method]) => method !== "GET")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Review upgrade" }));
    expect(screen.getByRole("button", { name: "Approve the upgrade" })).toBeTruthy();
  });
});

describe("health", () => {
  it("says a degraded plugin is degraded, with its reason and last error", async () => {
    registry = {
      hostRunning: true,
      secretsAvailable: true,
      installs: [
        {
          id: "p1",
          name: "reporter",
          version: "1.0.0",
          enabled: true,
          grants: [logGrant],
          provides: [],
          health: {
            state: "degraded",
            reason: "it failed repeatedly, so calls to it are being refused",
            lastError: "coffee 1.0: the stored bundle for this name and version is not trusted by this instance",
          },
        },
      ],
    };
    render();
    await manage();
    const card = await screen.findByRole("dialog", { name: /reporter/i });
    expect(within(card).getByText("Degraded")).toBeTruthy();
    expect(within(card).getByText(/failed repeatedly/)).toBeTruthy();
    expect(within(card).getByText(/coffee 1.0: the stored bundle for this name and version is not trusted by this server/)).toBeTruthy();
  });

  it("does not call an install healthy when no host is running to have observed it", async () => {
    registry = {
      hostRunning: false,
      secretsAvailable: false,
      installs: [
        {
          id: "p1",
          name: "jira-sync",
          version: "1.0.0",
          enabled: true,
          grants: [logGrant],
          provides: [],
          health: { state: "unknown", reason: "no plugin host is running on this instance" },
        },
      ],
    };
    render();
    await manage();
    const card = await screen.findByRole("dialog", { name: /jira-sync/i });
    expect(within(card).queryByText("Running")).toBeNull();
    expect(within(card).queryByText("Disabled")).toBeNull();
    expect(within(card).getByText("Not observable")).toBeTruthy();
    expect(within(card).getByText(/no plugin host is running on this server/)).toBeTruthy();
  });

  it("explains which sessions block an uninstall rather than just refusing", async () => {
    registry = {
      hostRunning: true,
      secretsAvailable: true,
      installs: [
        {
          id: "p1",
          name: "retro",
          version: "1.0.0",
          enabled: true,
          grants: [],
          provides: ["Retrospective"],
          health: { state: "healthy", reason: "" },
        },
      ],
    };
    const mockApi = (await import("../lib/api")).api as unknown as {
      mockImplementationOnce: (f: unknown) => void;
    };
    render();
    await manage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /uninstall…/i }));
    // The irreversibility is stated before the second click, not after it.
    expect(screen.getByText(/cannot be recovered/i)).toBeTruthy();

    mockApi.mockImplementationOnce(async () => {
      throw new (await import("../lib/api")).ApiError(
        409,
        "this plugin cannot be uninstalled while sessions of the kinds it provides still exist: Retrospective (3). Delete or export those rooms first.",
      );
    });
    // The one destructive confirm: a dialog, focus on the safe action.
    const dialog = screen.getByRole("dialog", { name: "Uninstall retro?" });
    const confirm = within(dialog).getByRole("button", { name: /uninstall for good/i });
    expect(confirm.classList.contains("tt-btn-danger")).toBe(true);
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(confirm);
    expect(await screen.findByText(/Retrospective \(3\)/)).toBeTruthy();
  });

  it("disables and re-enables at the install's own enabled route", async () => {
    const one = (enabled: boolean) => ({
      id: "p9", name: "retro", version: "1.0.0", enabled, grants: [], provides: [], health: { state: "healthy" as const, reason: "" },
    });
    registry = { hostRunning: true, secretsAvailable: true, installs: [one(true)] };
    render();
    await manage();
    await userEvent.click(await screen.findByRole("button", { name: "Disable" }));
    await waitFor(() => expect(calls.filter(([m]) => m === "POST")).toEqual([["POST", "/api/orgs/acme/admin/plugins/p9/enabled", { enabled: false }]]));
  });

  it("re-enables a disabled install with enabled true", async () => {
    registry = { hostRunning: true, secretsAvailable: true, installs: [{
      id: "p9", name: "retro", version: "1.0.0", enabled: false, grants: [], provides: [], health: { state: "disabled", reason: "" },
    }] };
    render();
    await manage();
    await userEvent.click(await screen.findByRole("button", { name: "Re-enable" }));
    await waitFor(() => expect(calls.filter(([m]) => m === "POST")).toEqual([["POST", "/api/orgs/acme/admin/plugins/p9/enabled", { enabled: true }]]));
  });

  it("uninstalls with one DELETE to the install itself", async () => {
    registry = { hostRunning: true, secretsAvailable: true, installs: [{
      id: "p9", name: "retro", version: "1.0.0", enabled: true, grants: [], provides: [], health: { state: "healthy", reason: "" },
    }] };
    render();
    await manage();
    await userEvent.click(await screen.findByRole("button", { name: /uninstall…/i }));
    const confirm = screen.getByRole("button", { name: /uninstall for good/i }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    await userEvent.click(confirm);
    await waitFor(() => expect(calls.filter(([m]) => m === "DELETE")).toEqual([["DELETE", "/api/orgs/acme/admin/plugins/p9", undefined]]));
  });

  it("lets an armed uninstall be cancelled", async () => {
    registry = {
      hostRunning: true,
      secretsAvailable: true,
      installs: [
        { id: "p1", name: "retro", version: "1.0.0", enabled: true, grants: [], provides: [], health: { state: "healthy", reason: "" } },
      ],
    };
    render();
    await manage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /uninstall…/i }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: /uninstall for good/i })).toBeNull();
    expect(screen.getByRole("button", { name: /uninstall…/i })).toBeTruthy();
  });

  it("says whether an install is enabled, and shows every grant inline", async () => {
    const mk = (id: string, enabled: boolean, n: number) => ({
      id, name: id, version: "1.0.0", enabled, provides: [], health: { state: "healthy" as const, reason: "" },
      grants: Array.from({ length: n }, (_, i) => ({ capability: `cap${i}`, scope: "", permits: `permits ${id} ${i}` })),
    });
    registry = { hostRunning: true, secretsAvailable: true, installs: [mk("small", true, 3), mk("large", false, 4)] };
    render();
    await manage("small");
    const small = await screen.findByRole("dialog", { name: /small/ });
    // One status each: health when on, Disabled when off.
    expect(within(small).getByText("Running")).toBeTruthy();
    expect(within(small).queryByText("Enabled")).toBeNull();
    expect(within(small).getByText("permits small 2").closest("details")).toBeNull();
    await userEvent.click(within(small).getByRole("button", { name: /close/i }));
    await manage("large");
    const large = await screen.findByRole("dialog", { name: /large/ });
    expect(within(large).getByText("Disabled")).toBeTruthy();
    expect(within(large).queryByText("Running")).toBeNull();
    expect(within(large).getByText("permits large 3").closest("details")).toBeNull();
  });

  it("tells an operator switch-off from the breaker giving up, in the table and on the card", async () => {
    const off = (id: string, reason: string) => ({ id, name: id, version: "1.0.0", enabled: false, provides: [], health: { state: "disabled", reason }, grants: [] });
    registry = {
      hostRunning: true,
      secretsAvailable: true,
      installs: [off("calm", "an operator switched it off"), off("flaky", "it failed repeatedly, so calls to it are being refused until the cooldown expires")],
    } as unknown as PluginRegistry;
    render();
    const status = async (name: string) => (await screen.findByRole("cell", { name: new RegExp(`^${name}`) })).closest("tr")!.querySelectorAll("td")[2].textContent;
    expect(await status("calm")).toBe("Disabled — an operator switched it off");
    expect(await status("flaky")).toBe("Disabled — it failed repeatedly, so calls to it are being refused until the cooldown expires");
    await userEvent.click(screen.getByRole("button", { name: "Manage flaky" }));
    const card = await screen.findByRole("dialog", { name: /flaky/ });
    // The side panel the Spaces and Members tabs use, not an inline row (A22, A23).
    expect(card.getAttribute("data-anchor")).toBe("side");
    expect(card.textContent).toContain("Disabled — it failed repeatedly");
  });

  it("gives a switched-off plugin one quiet status in the table, not Disabled plus Off", async () => {
    registry = {
      hostRunning: true,
      secretsAvailable: true,
      installs: [{ id: "large", name: "large", version: "1.0.0", enabled: false, provides: [], health: { state: "disabled", reason: "" }, grants: [] }],
    } as unknown as PluginRegistry;
    render();
    const row = (await screen.findByRole("cell", { name: /^large/ })).closest("tr") as HTMLElement;
    expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["large1.0.0", "1.0.0", "Disabled", "Manage"]);
    expect(row.querySelector(".tt-badge-stop")).toBeNull();
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Plugin", "Version", "Status", "Actions"]);
  });

  it("keeps the approval checkbox in one group with the button it gates", async () => {
    registry = {
      hostRunning: true,
      secretsAvailable: true,
      installs: [
        {
          id: "p1", name: "retro", version: "1.0.0", enabled: true, grants: [], provides: [],
          health: { state: "healthy", reason: "" },
          pending: { revision: "reviewed", version: "1.1.0", grants: [fetchGrant], added: [fetchGrant], removed: [] },
        },
      ],
    };
    render();
    await manage();
    const approve = await screen.findByRole("button", { name: "Approve the upgrade" });
    const box = screen.getByRole("checkbox", { name: /I grant the additional capabilities/ });
    expect(approve.parentElement).toBe(box.closest("[data-approval]"));
    expect(approve.parentElement?.className).toContain("flex-col");
  });

  it("unticks the approval when the pending upgrade asks for more", async () => {
    const pending = (added: typeof fetchGrant[]) => ({
      hostRunning: true,
      secretsAvailable: true,
      installs: [
        {
          id: "p1", name: "retro", version: "1.0.0", enabled: true, grants: [], provides: [],
          health: { state: "healthy" as const, reason: "" },
          pending: { revision: String(added.length), version: "1.1.0", grants: added, added, removed: [] },
        },
      ],
    });
    registry = pending([fetchGrant]);
    const { queryClient } = render();
    await manage();
    const box = () => screen.getByRole("checkbox", { name: /I grant the additional capabilities/ }) as HTMLInputElement;
    await userEvent.click(await screen.findByRole("checkbox", { name: /I grant the additional capabilities/ }));
    expect(box().checked).toBe(true);
    registry = pending([fetchGrant, logGrant]);
    await queryClient.refetchQueries({ queryKey: ["plugins", "acme"] });
    await screen.findByText(/Can write lines into this server's log/);
    expect(box().checked).toBe(false);
  });
});

describe("themes", () => {
  const mode = Object.fromEntries(THEME_TOKENS.map((t) => [t, "#808080"]));
  const failing = { manifest: 2, kind: "theme", id: "murk", name: "Murk", version: "1.0.0", modes: { light: mode } };
  const store = (pack: unknown) => localStorage.setItem("parley:theme-pack", JSON.stringify(pack));
  const choose = async (pack: unknown) =>
    userEvent.setup().upload(
      await screen.findByLabelText(/theme pack file/i),
      new File([typeof pack === "string" ? pack : JSON.stringify(pack)], "theme.json", { type: "application/json" }),
    );
  const said: string[] = [];
  const renderPanel = () => renderApp(<ThemePanel org="acme" onSay={(m) => said.push(m)} />);
  beforeEach(() => {
    said.length = 0;
    uninstallThemePack();
  });
  afterEach(() => {
    document.documentElement.removeAttribute("data-theme");
    uninstallThemePack();
  });

  it("is on the plugins page, says it is for this browser only, and with no pack applied has no reset", async () => {
    render();
    const panel = (await screen.findByRole("heading", { name: "Theme packs" })).closest("section")!;
    expect(panel.textContent).toContain("this browser only");
    expect(within(panel).getByLabelText(/theme pack file/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });

  it("shows exactly one reset while a pack is applied, drawn in literal colors a hostile pack cannot hide", async () => {
    store(failing);
    render();
    expect(await screen.findByText("Murk 1.0.0 is saved in this browser.")).toBeTruthy();
    // getByRole throws on a second match, so this is also the "only one" check.
    const reset = screen.getByRole("button", { name: /reset/i });
    for (const el of [reset, reset.parentElement!]) {
      const style = (el.getAttribute("style") ?? "").toLowerCase();
      expect(style).not.toContain("var(");
      expect(style).toMatch(/background:\s*rgb\(255, 255, 255\)/);
      expect(style).toMatch(/color:\s*rgb\(17, 17, 17\)/);
      expect(el.className).toBe("");
    }
    await userEvent.setup().click(reset);
    expect(localStorage.getItem("parley:theme-pack")).toBe(null);
    expect(calls.some(([m, p]) => m === "DELETE" && p === "/api/orgs/acme/admin/plugins/themes")).toBe(true);
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Theme packs" }));
  });

  it("draws the file input as a plain field, since it takes no drops, and says where to get a pack", async () => {
    renderPanel();
    const input = (await screen.findByLabelText(/Theme pack file/)) as HTMLInputElement;
    expect(input.closest(".tt-drop")).toBeNull();
    expect(input.accept).toBe("application/json,.json");
    expect(screen.getByRole("link", { name: "theme packs guide" }).getAttribute("href")).toBe(
      "https://www.letsparley.io/features/themes/#theme-packs",
    );
  });

  it("keeps the preview when canceled and ignores a slower earlier pick", async () => {
    renderPanel();
    const user = userEvent.setup();
    const input = await screen.findByLabelText(/Theme pack file/);
    const slow = new File([], "slow.json", { type: "application/json" });
    let finish!: (value: string) => void;
    const text = new Promise<string>((resolve) => { finish = resolve; });
    vi.spyOn(slow, "text").mockReturnValue(text);
    await user.upload(input, slow);
    await choose(beacon);
    await act(async () => finish(JSON.stringify(failing)));
    expect(screen.queryByRole("checkbox")).toBeNull();
    await user.click(input);
    input.dispatchEvent(new Event("cancel"));
    expect(screen.getByText("Beacon")).toBeTruthy();
  });

  it("reports a blocked stylesheet without claiming the saved pack is applied", async () => {
    const sheet = vi.spyOn(HTMLStyleElement.prototype, "sheet", "get").mockReturnValue(null);
    onTestFinished(() => sheet.mockRestore());
    renderPanel();
    await choose(beacon);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Apply in this browser" }));
    expect(said[0]).toMatch(/browser blocked/i);
    expect(screen.queryByText(/is applied in this browser/)).toBeNull();
    expect(screen.getByRole("button", { name: "Reset" })).toBeTruthy();
  });

  it("keeps the chosen file's name on the input, and reads the same file again when it is picked again", async () => {
    renderPanel();
    const input = (await screen.findByLabelText(/Theme pack file/)) as HTMLInputElement;
    const user = userEvent.setup();
    const pick = async (content: string) => {
      const file = new File([content], "theme.json", { type: "application/json" });
      await user.upload(input, file);
      return file;
    };
    await pick(JSON.stringify(beacon));
    await screen.findByRole("button", { name: "Apply in this browser" });
    expect(input.files?.[0]?.name).toBe("theme.json");
    await pick(JSON.stringify(failing));
    await screen.findByRole("checkbox");
    expect(input.files?.[0]?.name).toBe("theme.json");
    const broken = await pick("{");
    expect((await screen.findByRole("alert")).textContent).toBe("This file isn't a theme pack Parley can use. It is not valid JSON.");
    expect(input.files?.[0]?.name).toBe("theme.json");
    // The browser fires no change event for a file the input already holds.
    const read = vi.spyOn(broken, "text");
    await user.upload(input, broken);
    await screen.findByRole("alert");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("describes the reset, and follows a light or dark switch made while it shows", async () => {
    store(failing);
    document.documentElement.setAttribute("data-theme", "light");
    render();
    const reset = await screen.findByRole("button", { name: "Reset" });
    const described = () => document.getElementById(reset.getAttribute("aria-describedby")!)?.textContent;
    expect(described()).toBe("Murk 1.0.0 is saved in this browser.");
    await act(async () => document.documentElement.setAttribute("data-theme", "dark"));
    expect(described()).toBe("Murk 1.0.0 is saved in this browser. It has no dark colors, so it is not showing now.");
  });

  it("refuses a pack that fails the contrast gate until it is acknowledged", async () => {
    renderPanel();
    const user = userEvent.setup();
    await choose(failing);
    const apply = await screen.findByRole("button", { name: "Apply in this browser" });
    expect((apply as HTMLButtonElement).disabled).toBe(true);
    // 101 pairs, all gray on gray but the few that meet a fixed color it can be told from.
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Some colors in this pack are too close together in \d+ places\. Text, borders or focus rings there may be hard to see\.$/,
    );
    expect(screen.getByText("(ink on ground)").parentElement?.textContent).toBe("Light mode, body text: 1.0:1, needs 4.5:1 (ink on ground)");

    await user.click(screen.getByRole("checkbox", { name: /apply it anyway/i }));
    expect((apply as HTMLButtonElement).disabled).toBe(false);
    await user.click(apply);
    expect(localStorage.getItem("parley:theme-pack")).toContain("Murk");
    expect(said).toEqual(["Applied Murk in this browser."]);
    // The tier that executes nothing is still accountable to the same log.
    const audit = calls.find(([m, p]) => m === "POST" && p.endsWith("/themes"));
    expect(audit).toBeTruthy();
    expect((audit![2] as { contrastAcknowledged: boolean }).contrastAcknowledged).toBe(true);
  });

  it("counts one weak place as one, and never rounds a failing ratio up to the one it needs", async () => {
    renderPanel();
    // #777777 on white is 4.478:1, which rounds to 4.5.
    const light = { ...beacon.modes.light, "dim-ink": "#777777", "dim-bg": "#FFFFFF" };
    await choose({ ...beacon, modes: { light } });
    expect((await screen.findByRole("alert")).textContent).toContain("too close together in 1 place. Text");
    expect(screen.getByText("(dim-ink on dim-bg)").parentElement?.textContent).toBe("Light mode, offline initials: 4.4:1, needs 4.5:1 (dim-ink on dim-bg)");
  });

  it("does not claim a pack is applied when it has no colors for the mode on screen", async () => {
    document.documentElement.setAttribute("data-theme", "dark");
    renderPanel();
    const user = userEvent.setup();
    await choose(failing);
    await user.click(await screen.findByRole("checkbox", { name: /apply it anyway/i }));
    await user.click(screen.getByRole("button", { name: "Apply in this browser" }));
    expect(said).toEqual(["Saved Murk in this browser. It has no dark colors, so it shows only in light mode."]);
    expect(screen.getByText(/It has no dark colors, so it is not showing now/)).toBeTruthy();
  });

  it("explains a version 1 pack in one line and caps a long list of problems", async () => {
    renderPanel();
    await choose({ ...failing, manifest: 1 });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This pack was made for an older version of Parley and no longer works. Ask its author for a version 2 pack.",
    );
    await choose({ ...failing, modes: { light: {} } });
    expect(await screen.findByText("This file isn't a theme pack Parley can use. Ask its author to fix these:")).toBeTruthy();
    expect(screen.getAllByText(/is missing/)).toHaveLength(6);
    // 33 missing tokens: six listed, the rest counted.
    expect(await screen.findByText("And 27 more.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apply in this browser" })).toBeNull();
  });
});

describe("a payload shaped like the real API response", () => {
  withBystander();
  // The type says provides/added/removed are string[]/DescribedGrant[], so a
  // fixture built by hand from the type is free to lie about what the server
  // actually sends. The Go handler used to marshal an unset slice as JSON
  // `null`, which `TestPluginJSONNeverSendsNullForADeclaredArray` (Go) now
  // pins against the wire bytes — but the frontend needs its own guard, since
  // nothing stops the two drifting apart again. This fixture is therefore
  // built from a literal JSON string with `null` in exactly those fields,
  // parsed with JSON.parse rather than constructed as a typed object, so
  // TypeScript's `string[]` cannot quietly disallow the value the server
  // really produced. mockRawResponse is what the fetch layer would decode,
  // not what the component's props claim it receives.
  function mockRawResponse(json: string) {
    return JSON.parse(json) as unknown;
  }

  it("renders an install whose provides/grants arrived as null instead of an empty array", async () => {
    registry = mockRawResponse(`{
      "hostRunning": true,
      "secretsAvailable": true,
      "installs": [{
        "id": "p1",
        "name": "reporter",
        "version": "1.0.0",
        "enabled": true,
        "grants": null,
        "provides": null,
        "health": { "state": "healthy", "reason": "" }
      }]
    }`) as PluginRegistry;

    render();

    await manage();
    // Before the fix this throws inside render: "Cannot read properties of
    // null (reading 'length')" on install.provides.length, white-screening
    // the whole page rather than showing this one card.
    expect(await screen.findByRole("heading", { name: /reporter/i })).toBeTruthy();
  });

  it("renders an upgrade preview whose added/removed arrived as null", async () => {
    preview = mockRawResponse(`{
      "name": "reporter",
      "version": "2.0.0",
      "grants": [{ "capability": "log", "scope": "", "permits": "logs." }],
      "upgrade": true,
      "current": [],
      "added": null,
      "removed": null,
      "widens": false
    }`) as PluginPreview;

    render();
    const user = userEvent.setup();
    await user.click(await chip(/^reporter 1\.0\.0,/));

    // Before the fix this throws on preview.added.length while rendering the
    // upgrade branch of the consent screen.
    expect(
      await screen.findByText(/This version asks for nothing beyond what you have already granted/i),
    ).toBeTruthy();
  });
});

describe("a viewer the server has refused", () => {
  it("does not render the install controls when the register comes back 403", async () => {
    const original = vi.mocked(api).getMockImplementation()!;
    onTestFinished(() => void vi.mocked(api).mockImplementation(original));
    vi.mocked(api).mockImplementation(async (m: string, p: string, b?: unknown) => {
      if (p === "/api/orgs/acme/admin/plugins") throw new ApiError(403, "only an org admin can do that");
      return original(m, p, b);
    });

    // A pack this browser already holds can still be undone here.
    installThemePack(beacon as ThemePack);
    onTestFinished(uninstallThemePack);
    render();

    expect(await screen.findByText(/you are not an administrator of acme/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Plugins");
    expect(screen.queryByText("Install from the catalog")).toBeNull();
    expect(screen.queryByText(/theme/i, { selector: "h2" })).toBeNull();
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("link", { name: /go back to acme/i })).toBeTruthy();

    await userEvent.setup().click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("still offers a retry when the register fails for any other reason", async () => {
    const original = vi.mocked(api).getMockImplementation()!;
    onTestFinished(() => void vi.mocked(api).mockImplementation(original));
    vi.mocked(api).mockImplementation(async (m: string, p: string, b?: unknown) => {
      if (p === "/api/orgs/acme/admin/plugins") throw new ApiError(500, "boom");
      return original(m, p, b);
    });

    render();

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
    expect(screen.queryByText(/you are not an administrator/i)).toBeNull();
  });
});

it("has no accessibility violations", async () => {
  registry = {
    hostRunning: true,
    secretsAvailable: true,
    installs: [
      {
        id: "p1",
        name: "reporter",
        version: "1.0.0",
        enabled: true,
        grants: [fetchGrant],
        provides: ["Retrospective"],
        health: { state: "disabled", reason: "an operator switched it off" },
      },
    ],
  };
  const { container } = render();
  await manage();
  await screen.findByRole("heading", { name: /reporter/i });
  await expectNoViolations(container);
});

describe("installing by digest", () => {
  withBystander();
  it("installs a catalog version by its digest and key id", async () => {
    render();
    const user = userEvent.setup();
    await user.click(await chip(/^reporter 1\.0\.0,/));
    expect(await screen.findByText(/Can send anything it holds/)).toBeTruthy();
    expect(calls.find(([m, p]) => m === "POST" && p.endsWith("/preview"))?.[2]).toEqual({ digest: "d1", key_id: "k1" });
    await user.click(screen.getByRole("checkbox", { name: /I grant it/i }));
    await user.click(screen.getByRole("button", { name: "Install reporter 1.0.0" }));
    const install = calls.find(([m, p]) => m === "POST" && p === "/api/orgs/acme/admin/plugins");
    expect(install?.[2]).toEqual({ digest: "d1", key_id: "k1", grantsAccepted: true });
  });

  it("shows the pin, says when an install is not in the catalog, and rolls back", async () => {
    registry.installs = [
      {
        id: "p1", name: "reporter", version: "2.0.0", enabled: true, grants: [logGrant], provides: [],
        health: { state: "healthy", reason: "" },
        bundle: { digest: "d2abcdef0123456789", key_id: "k1" }, inCatalog: true,
        history: [
          { digest: "d2abcdef0123456789", key_id: "k1", version: "2.0.0" },
          { digest: "d2abcdef0123456789", key_id: "", version: "2.0.0" },
          { digest: "d1", key_id: "", version: "1.0.0" },
          { digest: "d1", key_id: "k1", version: "1.0.0" },
        ],
      },
      {
        id: "p2", name: "legacy", version: "1.0.0", enabled: true, grants: [], provides: [],
        health: { state: "healthy", reason: "" }, bundle: null, inCatalog: false, history: [],
      },
    ];
    const { container } = render();
    const user = userEvent.setup();
    await manage("legacy");
    expect(await screen.findByText(/Not in the catalog/)).toBeTruthy();
    await user.click(within(screen.getByRole("dialog", { name: "legacy" })).getByRole("button", { name: /close/i }));
    await manage("reporter");
    expect(await screen.findByText(/d2abcdef0123/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /2.0.0.*unsigned/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Roll back to 1.0.0.*k1/ }));
    expect(calls.some(([, p]) => p.endsWith("/rollback"))).toBe(false);
    // The one confirm dialog: focus on the safe choice, red on the action.
    let dialog = screen.getByRole("dialog", { name: "Move reporter to 1.0.0?" });
    expect(dialog.textContent).toMatch(/moves from 2\.0\.0 to 1\.0\.0/);
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(within(dialog).getByRole("button", { name: "Confirm rollback to 1.0.0" }).classList.contains("tt-btn-danger")).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Move reporter to 1.0.0?" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Roll back to 1.0.0.*k1/ }));
    await expectNoViolations(container);
    dialog = screen.getByRole("dialog", { name: "Move reporter to 1.0.0?" });
    await user.click(within(dialog).getByRole("button", { name: "Confirm rollback to 1.0.0" }));
    const rollback = calls.find(([m, p]) => m === "POST" && p === "/api/orgs/acme/admin/plugins/p1/rollback");
    expect(rollback?.[2]).toEqual({ digest: "d1", key_id: "k1" });
    await expectNoViolations(container);
  });

  it("says so when the catalog cannot be read", async () => {
    const mockApi = (await import("../lib/api")).api as unknown as {
      getMockImplementation: () => unknown;
      mockImplementation: (f: unknown) => void;
    };
    const original = mockApi.getMockImplementation();
    const real = registry;
    mockApi.mockImplementation(async (method: string, path: string) => {
      if (path === "/api/catalog") throw new ApiError(500, "could not load the catalog");
      return method === "GET" ? real : undefined;
    });
    try {
      render();
      await userEvent.click(await screen.findByRole("button", { name: "Install" }));
      expect((await screen.findByRole("alert")).textContent).toContain("could not load the catalog");
    } finally {
      mockApi.mockImplementation(original);
    }
  });


  it("shows the catalog loading", async () => {
    const mockApi = (await import("../lib/api")).api as unknown as {
      getMockImplementation: () => unknown;
      mockImplementation: (f: unknown) => void;
    };
    const original = mockApi.getMockImplementation();
    mockApi.mockImplementation(async (method: string, path: string) =>
      path === "/api/catalog" ? new Promise(() => {}) : method === "GET" ? registry : undefined,
    );
    try {
      render();
      await userEvent.click(await screen.findByRole("button", { name: "Install" }));
      expect(await screen.findByText("Reading the catalog…")).toBeTruthy();
    } finally {
      mockApi.mockImplementation(original);
    }
  });

  it("never lets a late preview overwrite a newer pick", async () => {
    catalog.plugins[0].versions.push({ version: "2.0.0", digest: "d2", key_id: "k1", grants: [logGrant] });
    let answerOld: (p: PluginPreview) => void = () => {};
    const mockApi = (await import("../lib/api")).api as unknown as {
      getMockImplementation: () => unknown;
      mockImplementation: (f: unknown) => void;
    };
    const original = mockApi.getMockImplementation();
    mockApi.mockImplementation(async (method: string, path: string, body?: { digest?: string }) => {
      if (path === "/api/catalog") return catalog;
      if (path.endsWith("/preview"))
        return body?.digest === "d1"
          ? new Promise<PluginPreview>((res) => (answerOld = res))
          : { ...preview, version: "2.0.0", grants: [logGrant] };
      return method === "GET" ? registry : undefined;
    });
    try {
      render();
      const user = userEvent.setup();
      await user.click(await chip(/^reporter 1\.0\.0,/));
      await user.click((await screen.findAllByRole("button", { name: "Close" })).at(-1)!);
      await user.click(await chip(/^reporter 2\.0\.0,/));
      expect(await screen.findByRole("heading", { name: /reporter 2\.0\.0/ })).toBeTruthy();
      answerOld(preview);
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.queryByText(/Can send anything it holds/)).toBeNull();
    } finally {
      mockApi.mockImplementation(original);
    }
  });

  it("labels a newer entry in the history as an upgrade, not a rollback", async () => {
    registry.installs = [
      {
        id: "p1", name: "reporter", version: "0.1.0", enabled: true, grants: [], provides: [],
        health: { state: "healthy", reason: "" }, bundle: { digest: "a0", key_id: "k1" }, inCatalog: true,
        history: [
          { digest: "a0", key_id: "k1", version: "0.1.0" },
          { digest: "a1", key_id: "k1", version: "0.1.1" },
        ],
      },
    ];
    render();
    await manage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Upgrade to 0.1.1.*k1/ }));
    expect(screen.queryByRole("button", { name: /Roll back/ })).toBeNull();
    // An upgrade is not destruction: no stop fill (A26).
    expect(screen.getByRole("button", { name: "Confirm upgrade to 0.1.1" }).classList.contains("tt-btn-danger")).toBe(false);
    expect(screen.getByRole("dialog", { name: "Move reporter to 0.1.1?" }).textContent).toMatch(/moves from 0\.1\.0 to 0\.1\.1/);
  });

  it("points an empty catalog at the page where bundles are added", async () => {
    catalog.plugins = [];
    render();
    await userEvent.click(await screen.findByRole("button", { name: "Install" }));
    const link = await screen.findByRole("link", { name: "plugin catalog" });
    expect(link.getAttribute("href")).toBe("/catalog");
    expect(document.body.textContent).not.toMatch(/default-org|bundles/);
  });

  it("preselects the version a catalog link names", async () => {
    renderApp(routed, { route: "/o/acme/admin/plugins?install=d1/k1" });
    expect(await screen.findByText(/Can send anything it holds/)).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: /I grant it/i }) as HTMLInputElement).checked).toBe(false);
  });

  it("spends a catalog link on close, so the consent does not reopen by itself", async () => {
    const { queryClient } = renderApp(routed, { route: "/o/acme/admin/plugins?install=d1/k1" });
    expect(await screen.findByText(/Can send anything it holds/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByText(/Can send anything it holds/)).toBeNull();
    // A catalog refetch must not resurrect the linked version.
    await queryClient.invalidateQueries({ queryKey: ["catalog"] });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("the chooser's direction and toggle", () => {
    const running = (version: string) => {
      registry.installs = [
        {
          id: "p1", name: "reporter", version, enabled: true, grants: [], provides: [],
          health: { state: "healthy", reason: "" }, bundle: { digest: `r${version}`, key_id: "k1" }, inCatalog: true, history: [],
        },
      ];
      catalog.plugins = [
        {
          name: "reporter",
          versions: ["0.1.0", "0.1.1", "0.2.0"].map((v) => ({ version: v, digest: `r${v}`, key_id: "k1", grants: [] })),
        },
      ];
    };

    it("names an older version a rollback and posts it to the rollback route", async () => {
      running("0.1.1");
      preview = { ...preview, name: "reporter", version: "0.1.0", upgrade: true, grants: [], added: [], widens: false };
      render();
      const user = userEvent.setup();
      await user.click(await chip(/^reporter 0\.1\.0,/));
      expect(await screen.findByRole("dialog", { name: "Roll reporter back to 0.1.0?" })).toBeTruthy();
      await user.click(screen.getByRole("checkbox", { name: /I grant it/i }));
      await user.click(screen.getByRole("button", { name: "Roll back to reporter 0.1.0" }));
      expect(calls.find(([m, p]) => m === "POST" && p === "/api/orgs/acme/admin/plugins/p1/rollback")?.[2]).toEqual({
        digest: "r0.1.0",
        key_id: "k1",
      });
    });

    it("names a newer version an upgrade", async () => {
      running("0.1.1");
      preview = { ...preview, name: "reporter", version: "0.2.0", upgrade: true, grants: [], added: [], widens: false };
      render();
      const user = userEvent.setup();
      await user.click(await chip(/^reporter 0\.2\.0,/));
      expect(await screen.findByRole("dialog", { name: "Upgrade reporter to 0.2.0?" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Upgrade to reporter 0.2.0" })).toBeTruthy();
    });

    it("offers no action for the version already running", async () => {
      running("0.1.1");
      preview = { ...preview, name: "reporter", version: "0.1.1", upgrade: true, grants: [], added: [], widens: false };
      render();
      const user = userEvent.setup();
      await user.click(await chip(/^reporter 0\.1\.1,/));
      expect(await screen.findByText(/already running/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^(Install|Upgrade to|Roll back to) reporter/ })).toBeNull();
    });

    it("closes the picker on a pick and returns to the picker on Not now", async () => {
      const { container } = render();
      const user = userEvent.setup();
      expect(container.querySelector("[data-consent]")).toBeNull();
      await user.click(await chip(/^reporter 1\.0\.0,/));
      expect(screen.queryByRole("dialog", { name: "Install from the catalog" })).toBeNull();
      expect(await screen.findByText(/Can send anything it holds/)).toBeTruthy();
      // The consent is modal, so the way out is Not now, and it leads back to the versions.
      await user.click(screen.getByRole("button", { name: "Not now" }));
      expect(screen.queryByText(/Can send anything it holds/)).toBeNull();
      expect(container.querySelector("[data-consent]")).toBeNull();
      const picker = await screen.findByRole("dialog", { name: "Install from the catalog" });
      // Its Cancel still hands focus back to Install, not to the page body.
      await user.click(within(picker).getByRole("button", { name: "Cancel" }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Install" }));
      await user.click(screen.getByRole("button", { name: "Install" }));
      // Picking again by keyboard reopens it.
      screen.getByRole("button", { name: /^reporter 1\.0\.0,/ }).focus();
      await user.keyboard(" ");
      expect(await screen.findByText(/Can send anything it holds/)).toBeTruthy();
    });

    it("holds four plugins of several versions each", async () => {
      catalog.plugins = ["alpha", "beta", "gamma", "delta"].map((name, i) => ({
        name,
        versions: Array.from({ length: 3 + (i % 3) }, (_, j) => ({
          version: `1.${j}.0`, digest: `${name}${j}`.padEnd(64, "0"), key_id: j % 2 ? "" : "k1", grants: [],
        })),
      }));
      const { container } = render();
      expect(await chip(/^gamma 1\.4\.0,/)).toBeTruthy();
      expect(screen.getAllByRole("button", { name: /^(alpha|beta|gamma|delta) 1\.\d\.0,/ })).toHaveLength(3 + 4 + 5 + 3);
      for (const group of container.querySelectorAll("[data-versions]")) expect(group.className).toContain("flex-wrap");
      await expectNoViolations(container);
    });
  });

  it("opens the consent as a dialog for the version chosen, with focus on Not now", async () => {
    catalog.plugins.push({ name: "other", versions: [{ version: "3.0.0", digest: "o3", key_id: "k1", grants: [] }] });
    render();
    const user = userEvent.setup();
    await user.click(await chip(/^reporter 1\.0\.0,/));
    const dialog = await screen.findByRole("dialog", { name: "Install reporter 1.0.0?" });
    expect(within(dialog).getByText(/Can send anything it holds/)).toBeTruthy();
    // Approving is never the default.
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Not now" }));
  });

  it("puts a refused install's error beside its action, not above the title", async () => {
    const mockApi = (await import("../lib/api")).api as unknown as {
      getMockImplementation: () => unknown;
      mockImplementation: (f: unknown) => void;
    };
    const original = mockApi.getMockImplementation() as (...a: unknown[]) => unknown;
    mockApi.mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (method === "POST" && path === "/api/orgs/acme/admin/plugins") throw new ApiError(409, "the server said no");
      return original(method, path, body);
    });
    try {
      render();
      const user = userEvent.setup();
      await user.click(await chip(/^reporter 1\.0\.0,/));
      await user.click(await screen.findByRole("checkbox", { name: /I grant it/i }));
      const action = screen.getByRole("button", { name: "Install reporter 1.0.0" });
      await user.click(action);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe("the server said no");
      const title = screen.getByRole("heading", { name: "Install reporter 1.0.0?" });
      expect(title.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(action.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      mockApi.mockImplementation(original);
    }
  });

  it("names a chip with its signer and whether it runs, and announces the opened consent", async () => {
    registry.installs = [
      {
        id: "p1", name: "reporter", version: "1.0.0", enabled: true, grants: [], provides: [],
        health: { state: "healthy", reason: "" }, bundle: { digest: "d1", key_id: "k1" }, inCatalog: true, history: [],
      },
    ];
    render();
    const user = userEvent.setup();
    // The signing key is on the chip itself, not only in a tooltip.
    expect((await chip("reporter 1.0.0, running, signed by key k1, bundle d1")).textContent).toContain("Signed by key k1");
    await user.click(await chip("reporter 1.0.0, running, signed by key k1, bundle d1"));
    expect(await screen.findByRole("dialog", { name: "reporter 1.0.0" })).toBeTruthy();
  });

  it("warns before switching from a signed to an unsigned bundle", async () => {
    registry.installs = [
      {
        id: "p1", name: "reporter", version: "1.0.0", enabled: true, grants: [], provides: [],
        health: { state: "healthy", reason: "" }, bundle: { digest: "other", key_id: "k1" }, inCatalog: true, history: [],
      },
    ];
    catalog.plugins[0].versions[0].key_id = "";
    render();
    const user = userEvent.setup();
    await user.click(await chip(/^reporter 1\.0\.0, unsigned/));
    await screen.findByRole("checkbox", { name: /I grant it/i });
    expect(screen.getByText(/replace a signed bundle with an unsigned bundle/i)).toBeTruthy();
  });

  it("offers a bundle switch for the running version from another bundle, and for an unpinned install", async () => {
    registry.installs = [
      {
        id: "p1", name: "reporter", version: "1.0.0", enabled: true, grants: [], provides: [],
        health: { state: "healthy", reason: "" }, bundle: { digest: "other", key_id: "" }, inCatalog: true, history: [],
      },
    ];
    preview = { ...preview, upgrade: true, grants: [], added: [], widens: false };
    render();
    const user = userEvent.setup();
    await user.click(await chip(/^reporter 1\.0\.0,/));
    await user.click(await screen.findByRole("checkbox", { name: /I grant it/i }));
    await user.click(screen.getByRole("button", { name: "Switch reporter 1.0.0 to this bundle" }));
    expect(calls.find(([m, p]) => m === "POST" && p === "/api/orgs/acme/admin/plugins/p1/rollback")?.[2]).toEqual({
      digest: "d1",
      key_id: "k1",
    });
  });

  it("says a move waiting on approval is waiting, and on what", async () => {
    const mockApi = (await import("../lib/api")).api as unknown as {
      getMockImplementation: () => unknown;
      mockImplementation: (f: unknown) => void;
    };
    const original = mockApi.getMockImplementation() as (...a: unknown[]) => unknown;
    mockApi.mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (method === "POST" && path === "/api/orgs/acme/admin/plugins")
        return { id: "p1", pending: { revision: "reviewed", version: "1.0.0", grants: [fetchGrant], added: [fetchGrant], removed: [] } };
      return original(method, path, body);
    });
    try {
      render();
      const user = userEvent.setup();
      await user.click(await chip(/^reporter 1\.0\.0,/));
      await user.click(await screen.findByRole("checkbox", { name: /I grant it/i }));
      await user.click(screen.getByRole("button", { name: "Install reporter 1.0.0" }));
      expect(await screen.findByText("Waiting for approval: fetch *.example.com")).toBeTruthy();
    } finally {
      mockApi.mockImplementation(original);
    }
  });
});

describe("plugin settings", () => {
  const settings: PluginSettings = {
    revision: "v1",
    schema: {
      properties: {
        channel: { type: "string", title: "Channel", description: "Where reports go." },
        mode: { type: "string", title: "Mode", enum: ["fast", "slow"] },
        size: { type: "integer", title: "Size", minimum: 1 },
        loud: { type: "boolean", title: "Loud", default: true },
        token: { type: "string", title: "API token", format: "secret" },
      },
      required: ["mode"],
    },
    values: { channel: "#dev", mode: "slow" },
    secrets: { token: { set: true, undecryptable: false } },
  };

  beforeEach(() => {
    registry.installs = [
      {
        id: "p1", name: "reporter", version: "1.0.0", enabled: true, grants: [logGrant], provides: [],
        health: { state: "healthy", reason: "" },
      },
    ];
    settingsReply = (method) => (method === "GET" ? settings : settings);
  });

  const refuse = () => {
    settingsReply = (method) => {
      if (method === "GET") return settings;
      throw new ApiError(400, "some settings are not valid: channel, mode", undefined, {
        channel: "does not match the required format",
        mode: "must be one of the listed choices",
      });
    };
  };

  async function open() {
    render();
    await manage();
    const user = userEvent.setup();
    await screen.findByLabelText("Channel");
    return user;
  }

  it("replaces the schema and draft when a different bundle takes over the open install", async () => {
    const install = registry.installs[0];
    registry.installs = [{ ...install, bundle: { digest: "first", key_id: "key" } }];
    const { queryClient } = render();
    await manage();
    await userEvent.type(await screen.findByLabelText("Channel"), "-draft");
    await userEvent.type(screen.getByLabelText(/API token/), "replacement");

    settingsReply = () => ({
      ...settings,
      schema: { properties: { channel: { type: "string", title: "Destination" }, token: settings.schema!.properties!.token } },
      values: { channel: "#new" },
    });
    registry = { ...registry, installs: [{ ...install, bundle: { digest: "second", key_id: "key" } }] };
    await queryClient.invalidateQueries({ queryKey: ["plugins", "acme"] });
    expect((await screen.findByLabelText<HTMLInputElement>("Destination")).value).toBe("#new");
    expect(screen.getByLabelText<HTMLInputElement>(/API token/).value).toBe("");
  });

  it("drops a password draft if a refresh changes the field to plain text", async () => {
    const { queryClient } = render();
    await manage();
    await userEvent.type(await screen.findByLabelText(/API token/), "private");
    settingsReply = () => ({
      ...settings, revision: "v2",
      schema: { properties: { token: { type: "string", title: "Public token" } } },
    });
    await queryClient.refetchQueries({ queryKey: ["plugin-settings"] });
    expect((await screen.findByLabelText<HTMLInputElement>("Public token")).value).toBe("");
  });

  it("refreshes pristine settings before saving an unrelated change", async () => {
    let latest = settings;
    settingsReply = () => latest;
    const { queryClient } = render();
    await manage();
    await screen.findByLabelText("Channel");

    latest = { ...settings, values: { channel: "#remote", mode: "fast" } };
    await queryClient.refetchQueries({ queryKey: ["plugin-settings"] });
    await waitFor(() => expect((screen.getByLabelText("Channel") as HTMLInputElement).value).toBe("#remote"));
    expect((screen.getByLabelText("Mode") as HTMLSelectElement).value).toBe("fast");
    await userEvent.click(screen.getByLabelText("Loud"));
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(calls.find(([method, path]) => method === "PUT" && path.endsWith("/p1/settings"))?.[2]).toEqual({
      channel: "#remote", mode: "fast", loud: false,
    });
  });

  it("refreshes clean fields and defaults while retaining dirty fields and write-only secrets", async () => {
    let latest = settings;
    settingsReply = (method, body) => {
      if (method === "PUT") latest = { ...latest, values: body as PluginSettings["values"] };
      return latest;
    };
    const { queryClient } = render();
    await manage();
    await userEvent.clear(await screen.findByLabelText("Channel"));
    await userEvent.type(screen.getByLabelText("Channel"), "#draft");
    await userEvent.type(screen.getByLabelText(/API token/), "replacement");

    latest = {
      ...settings,
      values: { channel: "#remote", mode: "fast", loud: false },
      schema: { ...settings.schema, properties: { ...settings.schema!.properties, size: { type: "integer", title: "Size", default: 7 } } },
    };
    await queryClient.refetchQueries({ queryKey: ["plugin-settings"] });
    await waitFor(() => expect((screen.getByLabelText("Mode") as HTMLSelectElement).value).toBe("fast"));
    expect((screen.getByLabelText("Channel") as HTMLInputElement).value).toBe("#draft");
    expect((screen.getByLabelText(/API token/) as HTMLInputElement).value).toBe("replacement");
    expect((screen.getByLabelText("Size") as HTMLInputElement).value).toBe("7");
    expect((screen.getByLabelText("Loud") as HTMLInputElement).checked).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await screen.findByText("Settings saved.");
    expect(calls.find(([method, path]) => method === "PUT" && path.endsWith("/p1/settings"))?.[2]).toEqual({
      channel: "#draft", mode: "fast", size: 7, loud: false, token: "replacement",
    });
    expect((screen.getByLabelText(/API token/) as HTMLInputElement).value).toBe("");

    latest = { ...latest, values: { ...latest.values, channel: "#after-save" } };
    await queryClient.refetchQueries({ queryKey: ["plugin-settings"] });
    await waitFor(() => expect((screen.getByLabelText("Channel") as HTMLInputElement).value).toBe("#after-save"));
    expect((screen.getByLabelText(/API token/) as HTMLInputElement).value).toBe("");
  });

  it("builds the form from the schema, and says whether a secret is set without showing it", async () => {
    await open();
    expect((screen.getByLabelText("Channel") as HTMLInputElement).value).toBe("#dev");
    expect((screen.getByLabelText("Mode") as HTMLSelectElement).value).toBe("slow");
    expect((screen.getByLabelText("Size") as HTMLInputElement).type).toBe("number");
    expect((screen.getByRole("switch", { name: "Loud" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("switch", { name: "Loud" }).className).toContain("tt-switch");
    expect(screen.getByLabelText("Mode").getAttribute("aria-required")).toBe("true");
    const describedBy = screen.getByLabelText("Mode").getAttribute("aria-describedby")!.split(" ");
    expect(describedBy.map((id) => document.getElementById(id)?.textContent)).toContain("Required");
    expect(screen.getByLabelText("Channel").getAttribute("aria-required")).toBeNull();
    const secret = screen.getByLabelText(/API token/) as HTMLInputElement;
    expect(secret.type).toBe("password");
    expect(secret.value).toBe("");
    expect(screen.getByText("Set")).toBeTruthy();
  });

  it("sends a replaced secret as a string and a cleared one as null, leaving an untouched one out", async () => {
    const user = await open();
    await user.type(screen.getByLabelText(/API token/), "new-token");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    let put = calls.find(([m, p]) => m === "PUT" && p.endsWith("/p1/settings"));
    expect(put?.[2]).toEqual({ channel: "#dev", mode: "slow", loud: true, token: "new-token" });

    calls.length = 0;
    await user.clear(screen.getByLabelText(/API token/));
    await user.click(screen.getByRole("button", { name: "Clear API token" }));
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    put = calls.find(([m, p]) => m === "PUT" && p.endsWith("/p1/settings"));
    expect((put![2] as Record<string, unknown>).token).toBeNull();
  });

  it("loads settings only when managing the install and shows fields inline", async () => {
    render();
    await screen.findByText("reporter");
    expect(calls.some(([, p]) => p.endsWith("/settings"))).toBe(false);
    await manage();
    expect((await screen.findByLabelText("Channel")).closest("details")).toBeNull();
  });

  it.each([null, { properties: {} }])("hides an empty settings schema (%j)", async (schema) => {
    settingsReply = () => ({ schema, values: {}, secrets: {} });
    const { queryClient } = render();
    await manage();
    await waitFor(() => expect(queryClient.getQueriesData({ queryKey: ["plugin-settings"] })[0]?.[1]).toBeTruthy());
    expect(screen.queryByText("Settings")).toBeNull();
  });

  it("saves, says so as a status, and reads the settings back", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("Size"), "3");
    await user.click(screen.getByLabelText("Loud"));
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    const put = calls.find(([m, p]) => m === "PUT" && p.endsWith("/p1/settings"));
    expect(put?.[2]).toEqual({ channel: "#dev", mode: "slow", size: 3, loud: false });
    await screen.findByText("Settings saved.");
    expect(screen.getAllByRole("status").some((el) => el.textContent?.includes("Settings saved."))).toBe(true);
    const gets = calls.filter(([m, p]) => m === "GET" && p.endsWith("/p1/settings"));
    expect(gets.length).toBe(2);
  });

  it.each(["hanging", "rejected"])("keeps confirmed settings editable after a %s readback", async (refresh) => {
    const path = "/api/orgs/acme/admin/plugins/p1/settings";
    let saved: PluginSettings | undefined;
    let refreshed = false;
    settingsReply = (method, body) => {
      if (method === "PUT") {
        saved = { ...settings, values: body as PluginSettings["values"] };
        return saved;
      }
      if (saved && !refreshed) {
        refreshed = true;
        if (refresh === "rejected") throw new Error("Could not refresh settings");
        return new Promise<never>(() => {});
      }
      return saved ?? settings;
    };

    const user = await open();
    await user.clear(screen.getByLabelText("Channel"));
    await user.type(screen.getByLabelText("Channel"), "#reports");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await screen.findByText("Settings saved.");
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Save settings" })).disabled).toBe(false);
    const channel = screen.getByLabelText<HTMLInputElement>("Channel");
    expect(channel.disabled).toBe(false);
    expect(channel.value).toBe("#reports");

    if (refresh === "rejected") {
      expect((await screen.findByRole("alert")).textContent).toContain("Could not refresh settings");
      await user.click(screen.getByRole("button", { name: "Retry settings" }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(calls.filter(([m, p]) => m === "GET" && p === path)).toHaveLength(3);
    } else {
      expect(refreshed).toBe(true);
    }
    expect(calls.filter(([m, p]) => m === "PUT" && p === path)).toHaveLength(1);
  });

  it("shows the server's refusal beside each field it names", async () => {
    refuse();
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    const alerts = await screen.findAllByRole("alert");
    const text = alerts.map((a) => a.textContent).join(" | ");
    expect(text).toContain("does not match the required format");
    expect(text).toContain("must be one of the listed choices");
    expect(screen.getByLabelText("Channel").getAttribute("aria-invalid")).toBe("true");
    // The summary is the polite status, not another alert.
    expect(text).not.toContain("some settings are not valid");

    await user.type(screen.getByLabelText("Channel"), "x");
    expect(screen.getByLabelText("Channel").getAttribute("aria-invalid")).toBeNull();
    expect(screen.queryByText(/does not match the required format/)).toBeNull();
  });

  it("has no accessibility violations", async () => {
    refuse();
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await screen.findAllByRole("alert");
    await expectNoViolations(document.body);
  });
});

describe("the upgrade consent", () => {
  it("lists every grant once and flags only the new ones, in a word", async () => {
    registry.installs = [
      {
        id: "p1", name: "reporter", version: "0.9.0", enabled: true, grants: [logGrant], provides: [],
        health: { state: "healthy", reason: "" }, bundle: { digest: "old", key_id: "k1" }, inCatalog: true, history: [],
      },
    ];
    preview = { ...preview, upgrade: true, grants: [logGrant, fetchGrant], added: [fetchGrant], removed: [], widens: true };
    render();
    await manage();
    await userEvent.click(await chip(/^reporter 1\.0\.0,/));
    const dialog = await screen.findByRole("dialog", { name: "Upgrade reporter to 1.0.0?" });
    // Two labeled lists: what is new, then what was already granted, each grant once.
    const list = (h: string) => within(dialog).getByRole("heading", { name: new RegExp(`^${h}`) }).nextElementSibling as HTMLElement;
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list("New in 1\\.0\\.0")).getByText(/Can send anything it holds/)).toBeTruthy();
    expect(within(list("New in 1\\.0\\.0")).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list("Already granted")).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list("Already granted")).getByText(/Can write lines into this server's log/)).toBeTruthy();
    expect(within(dialog).getByText("Until you accept, acme keeps running 0.9.0.")).toBeTruthy();
  });
});

describe("navigation", () => {
  it("offers a way back to the org and home, so the page is not a dead end", async () => {
    render();
    await screen.findByRole("heading", { name: "Nothing is installed" });
    // The same hub header as the other admin tabs.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Admin");
    expect(screen.getAllByRole("link", { name: "Parley home" })[0].getAttribute("href")).toBe("/");
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Spaces" }).getAttribute("href")).toBe("/o/acme");
    expect(screen.getByRole("link", { name: "Back to Admin" }).getAttribute("href")).toBe("/o/acme/admin/spaces");
  });
});
