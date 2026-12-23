import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import { api } from "../lib/api";
import { OrgAdminPage } from "./OrgAdminPage";
import { seenWhen } from "../lib/seenWhen";
import { actionText, familyOf } from "../lib/auditActions";
import { noOrgMemberships } from "../test/queryFixtures";
import { guardUndefinedQueries } from "../test/queryDiagnostics";

guardUndefinedQueries();

/**
 * Page-level: both tables arrive from the custody API the way they really do,
 * and every request the page makes is recorded, so a screen that reached for
 * anything space-scoped fails here.
 */

let refuse: number | null;
const calls: string[] = [];
const bodies: unknown[] = [];
// A mutation answer to throw, keyed "METHOD path".
let fail: Record<string, [number, string, unknown?]> = {};
// Extra member rows, and a gate holding /api/me unresolved, for one case at a time.
let extra: unknown[] = [];
let meGate: Promise<void> | null = null;
// Replaces the audit log's first page for one case.
let auditRows: unknown[] | null = null;
// The org's saved audit retention, in days; null is forever.
let retention: number | null = null;
let selfService = false;
// The claimed org's invite switch, and its one invite link as the server reports it.
let invitesEnroll = false;
let link: { createdAt: string; createdBy: string | null } | null = null;
let authMode = "oidc";
// A GET status to throw, keyed by path.
let failGet: Record<string, number> = {};
let spacesGate: Promise<void> | null = null;
let linkGate: Promise<void> | null = null;
const said = (dialog: HTMLElement) => within(dialog).getByRole("status").textContent;
const toast = () => document.querySelector("[data-toast]")!.textContent;

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (method: string, path: string, body?: unknown) => {
      if (path === "/api/me") await meGate;
      if (path === "/api/orgs/acme/admin/spaces") await spacesGate;
      if (path === "/api/me") return { id: "u1", name: "Dana Whitfield", avatarHue: 1 };
      calls.push(`${method} ${path}`);
      if (method !== "GET") bodies.push(body);
      const f = fail[`${method} ${path}`];
      if (f) throw new actual.ApiError(f[0], f[1], undefined, undefined, f[2]);
      if (refuse) throw new actual.ApiError(refuse, "forbidden");
      if (failGet[path]) throw new actual.ApiError(failGet[path], "broken");
      if (method === "GET" && path === "/api/orgs") return noOrgMemberships;
      if (path === "/api/orgs/acme/admin/spaces")
        return [
          { id: "s1", slug: "design", name: "Design crit", ownerIds: ["u1", "u2"], visibility: "org", memberCount: 4, archivedAt: null, protected: false },
          { id: "s3", slug: "gone", name: "Orphaned", ownerIds: ["u9"], visibility: "private", memberCount: 2, archivedAt: null, protected: true },
          { id: "s5", slug: "retro", name: "Retro", ownerIds: ["u4"], visibility: "private", memberCount: 3, archivedAt: null, protected: false },
          { id: "s6", slug: "standup", name: "Standup", ownerIds: ["u3", "u4"], visibility: "private", memberCount: 3, archivedAt: null, protected: false },
          { id: "s4", slug: "empty", name: "Empty room", ownerIds: [], visibility: "private", memberCount: 0, archivedAt: null, protected: false },
          { id: "s2", slug: "old", name: "Old planning", ownerIds: ["u2"], visibility: "private", memberCount: 1, archivedAt: "2026-01-02T00:00:00Z", protected: false },
        ];
      if (path === "/api/orgs/acme/admin/members")
        return [
          { userId: "u1", name: "Dana Whitfield", role: "admin", revokedAt: null, spaceCount: 3, lastSeenAt: "2026-05-06T12:00:00Z" },
          { userId: "u2", name: "Marcus Okonjo", role: "member", revokedAt: "2026-03-04T12:00:00Z", spaceCount: 2, lastSeenAt: "2026-03-01T12:00:00Z" },
          { userId: "u3", name: "Priya Raman", role: "member", revokedAt: null, spaceCount: 0, lastSeenAt: null },
          { userId: "u4", name: "Leo Fischer", role: "member", revokedAt: null, spaceCount: 1, lastSeenAt: "2026-04-20T12:00:00Z" },
          ...extra,
        ];
      if (path === "/api/auth") return { mode: authMode };
      if (path === "/api/orgs/acme/admin/invites/link") {
        await linkGate;
        if (method === "GET") return { link };
        link = method === "POST" ? { createdAt: `2026-05-0${calls.filter((c) => c.startsWith("POST")).length}T10:00:00Z`, createdBy: "Dana Whitfield" } : null;
        return method === "POST" ? { token: `tok-${link!.createdAt.slice(9, 10)}`, createdAt: link!.createdAt } : undefined;
      }
      if (path === "/api/orgs/acme/admin/invites/settings")
        return method === "GET" ? { invitesEnroll, selfService } : { ...(body as object), selfService };
      if (path === "/api/orgs/acme/admin/audit/settings") return method === "GET" ? { retentionDays: retention } : body;
      if (path === "/api/orgs/acme/admin/audit" && auditRows) return auditRows;
      if (path === "/api/orgs/acme/admin/audit")
        return [
          { id: "a1", createdAt: "2026-05-02T10:00:00Z", actorName: "Dana Whitfield", action: "space.delete", spaceSlug: "old", detail: "" },
          { id: "a2", createdAt: "2026-05-01T10:00:00Z", actorName: null, action: "plugin.install", spaceSlug: "", detail: "retro 1.0.0" },
          { id: "a3", createdAt: "2026-04-30T10:00:00Z", actorName: "Leo Fischer", action: "theme.reset", spaceSlug: "", detail: "" },
          { id: "a4", createdAt: "2026-04-29T10:00:00Z", actorName: "Dana Whitfield", action: "org.create", spaceSlug: "", detail: "created org ops" },
          ...Array.from({ length: 46 }, (_, i) => ({
            id: `f${i}`, createdAt: "2026-04-01T10:00:00Z", actorName: "Leo Fischer", action: "space.mystery", spaceSlug: "", detail: "",
          })),
        ];
      if (path.startsWith("/api/orgs/acme/admin/audit?before="))
        return [{ id: "z1", createdAt: "2026-03-01T10:00:00Z", actorName: "Priya Raman", action: "space.claim", spaceSlug: "empty", detail: "" }];
      return undefined;
    }),
  };
});

const render = (route: string) => renderApp(<OrgAdminPage />, { route, path: "/o/:org/admin/:tab?" });

beforeEach(() => {
  refuse = null;
  calls.length = 0;
  bodies.length = 0;
  fail = {};
  extra = [];
  meGate = null;
  auditRows = null;
  retention = null;
  selfService = false;
  invitesEnroll = false;
  link = null;
  linkGate = null;
  authMode = "oidc";
  failGet = {};
  spacesGate = null;
  vi.mocked(api).mockClear();
});

describe("org admin hub", () => {
  it("retains loaded audit rows when loading older records fails", async () => {
    failGet["/api/orgs/acme/admin/audit?before=2026-04-01T10%3A00%3A00Z&beforeId=f45"] = 400;
    render("/o/acme/admin/audit");
    await userEvent.click(await screen.findByRole("button", { name: "Load older" }));
    await screen.findByRole("alert");
    expect(screen.getByText("Deleted a space")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry older records" })).toBeTruthy();
  });
  it("lists the org's spaces, with owners named and no way into a space", async () => {
    const { container } = render("/o/acme/admin");
    const row = (await screen.findByText("Design crit")).closest("tr")!;
    expect(within(row).getByText("design")).toBeTruthy();
    expect(within(row).getAllByText("Listed")).toHaveLength(2);
    expect(within(row).getByText("4")).toBeTruthy();
    expect(within(row).getByText("Dana Whitfield, Marcus Okonjo")).toBeTruthy();
    expect(within(container.querySelector("table")!).queryAllByRole("link")).toHaveLength(0);
    // Archived spaces are hidden until asked for.
    expect(screen.queryByText("Old planning")).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Show"), "archived");
    expect(screen.getByText("Old planning")).toBeTruthy();
    expect(screen.queryByText("Design crit")).toBeNull();
    for (const c of calls) expect(c).toMatch(/^GET \/api\/orgs(\/acme\/admin\/(spaces|members))?$/);
    await expectNoViolations(container);
  });

  it("folds each table for a phone: secondary columns hide, the subline carries them, 44px targets", async () => {
    // jsdom has no layout, so this pins the markup and classes the phone layout hangs on.
    for (const [route, text] of [
      ["/o/acme/admin", "Design crit"],
      ["/o/acme/admin/members", "Priya Raman"],
      ["/o/acme/admin/audit", "retro 1.0.0"],
    ] as const) {
      const { unmount } = render(route);
      const table = (await screen.findAllByText(text))[0].closest("table")!;
      expect(table.className).toContain("tt-table");
      expect(table.closest(".tt-tcard")).not.toBeNull();
      expect(table.querySelectorAll("th.tt-hide-sm").length).toBeGreaterThan(0);
      for (const el of document.querySelectorAll("main select")) expect(el.className).toContain("tt-select");
      unmount();
    }
    render("/o/acme/admin");
    const manage = await screen.findByRole("button", { name: /Design crit/ });
    expect(manage.closest("tr")!.querySelector("[data-subline]")!.className).toContain("tt-only-sm");
    for (const name of ["Spaces", "Members", "Plugins", "Audit log"])
      expect(within(screen.getByRole("navigation", { name: "Org admin" })).getByRole("link", { name }).className).toContain("touch-hit");
    expect(screen.getByRole("navigation", { name: "Org admin" }).className).toContain("flex-wrap");
    expect(screen.getByRole("heading", { level: 1, name: "Admin" })).toBeTruthy();
  });

  it("makes a table's box a named tab stop only while it overflows", async () => {
    let wide = false;
    const sw = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(() => (wide ? 900 : 300));
    const cw = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => 300);
    const fire: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { fire.push(cb); } observe() { fire.at(-1)!(); } disconnect() {} });
    try {
      const { unmount } = render("/o/acme/admin/audit");
      await screen.findByText("retro 1.0.0");
      expect(screen.queryByRole("region", { name: "Audit log for this org" })).toBeNull();
      unmount();
      wide = true;
      render("/o/acme/admin/audit");
      await screen.findByText("retro 1.0.0");
      const region = await screen.findByRole("region", { name: "Audit log for this org" });
      expect(region.tabIndex).toBe(0);
    } finally {
      sw.mockRestore();
      cw.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("marks Spaces current on the bare hub route", async () => {
    render("/o/acme/admin");
    await screen.findByText("Design crit");
    expect(within(screen.getByRole("navigation", { name: "Org admin" })).getByRole("link", { name: "Spaces" }).getAttribute("aria-current")).toBe("page");
  });

  it("names an owner missing from the member list as Unknown", async () => {
    render("/o/acme/admin");
    const row = (await screen.findByText("Orphaned")).closest("tr")!;
    expect(within(row).getByText("Unknown")).toBeTruthy();
  });

  it("fetches nothing for an unknown tab", async () => {
    render("/o/acme/admin/bogus");
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
  });

  it("filters spaces by name", async () => {
    render("/o/acme/admin/spaces");
    await screen.findByText("Design crit");
    await userEvent.type(screen.getByRole("searchbox", { name: "Find a space" }), "nothing");
    expect(screen.queryByText("Design crit")).toBeNull();
  });

  it("lists members with role and status", async () => {
    const { container } = render("/o/acme/admin/members");
    const row = (await screen.findByText("Marcus Okonjo")).closest("tr")!;
    expect(row.querySelector('[data-label="Role"]')!.textContent).toBe("Member");
    expect(row.querySelector('[data-label="Status"]')!.textContent).toMatch(/^Revoked/);
    expect(within(screen.getByRole("navigation", { name: "Org admin" })).getByRole("link", { name: "Plugins" }).getAttribute("href")).toBe("/o/acme/admin/plugins");
    expect(within(screen.getByRole("navigation", { name: "Org admin" })).getByRole("link", { name: "Members" }).getAttribute("aria-current")).toBe("page");
    await expectNoViolations(container);
  });

  it.each([403, 404])("shows a non-admin the neutral notice on %i", async (status) => {
    refuse = status;
    render("/o/acme/admin");
    expect(await screen.findByText(/You are not an administrator of acme/)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never retries a 4xx, and offers Try again on the alert", async () => {
    failGet = { "/api/orgs/acme/admin/spaces": 500 };
    render("/o/acme/admin/spaces");
    expect((await screen.findByText("Loading…")).getAttribute("role")).toBe("status");
    const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
    // One retry on a 5xx, no more.
    expect(calls.filter((c) => c === "GET /api/orgs/acme/admin/spaces")).toHaveLength(2);
    failGet = {};
    let release!: () => void;
    spacesGate = new Promise((r) => (release = r));
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    // Refetching reads as loading, not as the stale error with a live button.
    expect((await screen.findByText("Loading…")).getAttribute("role")).toBe("status");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    release();
    expect(await screen.findByText("Design crit")).toBeTruthy();
  });

  it("does not retry a 400", async () => {
    failGet = { "/api/orgs/acme/admin/spaces": 400 };
    render("/o/acme/admin/spaces");
    await screen.findByRole("alert");
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c === "GET /api/orgs/acme/admin/spaces")).toHaveLength(1);
  });

  describe("audit log", () => {
    it("reads each record as a sentence, keeps the raw code, and names a departed actor plainly", async () => {
      const { container } = render("/o/acme/admin/audit");
      const row = (await screen.findByText("Deleted a space")).closest("tr")!;
      // The raw code stays on hand as a tooltip, not a column.
      expect(within(row).getByText("(code: space.delete)", { exact: false }).className).toContain("sr-only");
      expect(screen.queryByRole("columnheader", { name: "Code" })).toBeNull();
      expect(within(row).getByText("Dana Whitfield")).toBeTruthy();
      expect(within(row).getByText("old")).toBeTruthy();
      const plugin = screen.getByText("Installed a plugin").closest("tr")!;
      expect(within(plugin).getByText("Unknown or removed account")).toBeTruthy();
      expect(within(plugin).getByText("retro 1.0.0")).toBeTruthy();
      expect(within(screen.getByText("Created an org").closest("tr")!).getByText("created org ops")).toBeTruthy();
      // An unknown code falls back to itself.
      expect(screen.getAllByText("space.mystery").length).toBeGreaterThan(0);
      expect(within(screen.getByRole("navigation", { name: "Org admin" })).getByRole("link", { name: "Audit log" }).getAttribute("aria-current")).toBe("page");
      for (const c of calls) expect(c).toMatch(/^GET \/api\/orgs(\/acme\/admin\/(members|audit|audit\/settings))?$/);
      await expectNoViolations(container);
    });

    it("filters by family", async () => {
      render("/o/acme/admin/audit");
      await screen.findByText("Deleted a space");
      await userEvent.selectOptions(screen.getByLabelText("Show"), "plugins");
      expect(screen.getByText("Installed a plugin")).toBeTruthy();
      expect(screen.queryByText("Deleted a space")).toBeNull();
      expect(screen.getByText("Reset the theme")).toBeTruthy();
      await userEvent.selectOptions(screen.getByLabelText("Show"), "spaces");
      expect(screen.queryByText("Installed a plugin")).toBeNull();
      expect(screen.getByText("Deleted a space")).toBeTruthy();
    });

    it("says an empty filter covers only the records loaded so far", async () => {
      auditRows = Array.from({ length: 50 }, (_, i) => ({
        id: `p${i}`, createdAt: "2026-04-01T10:00:00Z", actorName: "Leo Fischer", action: "plugin.install", spaceSlug: "", detail: "",
      }));
      render("/o/acme/admin/audit");
      await screen.findAllByText("Installed a plugin");
      await userEvent.selectOptions(screen.getByLabelText("Show"), "spaces");
      expect(screen.getByText("No matches in the records loaded so far")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Load older" })).toBeTruthy();
    });

    it("pins the codes the server writes and their families", () => {
      // Hand-written: every code a server path writes to org_audit_log.
      expect(Object.keys(actionText).sort()).toEqual([
        "org.create", "org.purge", "plugin.action", "plugin.catalog.refused", "plugin.catalog.upload", "plugin.dev_register",
        "plugin.disable", "plugin.enable", "plugin.install", "plugin.rollback", "plugin.rollback_requested",
        "plugin.settings", "plugin.uninstall", "plugin.upgrade", "plugin.upgrade_approved", "plugin.upgrade_requested",
        "space.add_owner", "space.claim", "space.delete", "theme.install", "theme.reset",
        "space.rename", "space.visibility", "space.passcode.rotate", "space.passcode.remove", "space.passcode.protect", "space.archive", "space.unarchive",
        "member.role", "member.revoke", "member.restore", "member.enroll",
        "org.invites_enroll", "org.invite.create", "org.invite.rotate", "org.invite.revoke",
      ].concat("audit.retention_changed").sort());
      expect(familyOf("member.revoke")).toBe("members");
      expect(familyOf("space.archive")).toBe("spaces");
      expect(familyOf("theme.reset")).toBe("plugins");
      expect(familyOf("plugin.install")).toBe("plugins");
      expect(familyOf("space.claim")).toBe("spaces");
      expect(familyOf("org.purge")).toBe("all");
      expect(familyOf("org.create")).toBe("all");
    });

    it("loads older records from the last one shown", async () => {
      render("/o/acme/admin/audit");
      await userEvent.click(await screen.findByRole("button", { name: "Load older" }));
      expect(await screen.findByText("Claimed an abandoned space")).toBeTruthy();
      expect(calls).toContain("GET /api/orgs/acme/admin/audit?before=2026-04-01T10%3A00%3A00Z&beforeId=f45");
      // A short page is the end of the log.
      expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
    });

    it("turns on invites that add people to a claimed org", async () => {
      render("/o/acme/admin/members");
      const select = (await screen.findByLabelText("Invite links add people to")) as HTMLSelectElement;
      await vi.waitFor(() => expect(select.disabled).toBe(false));
      expect(select.value).toBe("space");
      await userEvent.selectOptions(select, "org");
      await vi.waitFor(() => expect(calls).toContain("PATCH /api/orgs/acme/admin/invites/settings"));
      expect(bodies).toEqual([{ invitesEnroll: true }]);
    });

    it("says what turning invites on does", async () => {
      render("/o/acme/admin/members");
      await screen.findByLabelText("Invite links add people to");
      expect(screen.getByText(/anyone signed in who has a space's join code or invite link becomes a member of this org/)).toBeTruthy();
    });

    it("keeps the Invites card in its own row, with its own spacing", async () => {
      render("/o/acme/admin/members");
      const select = await screen.findByLabelText("Invite links add people to");
      const row = screen.getByRole("region", { name: "Invites" });
      expect(row.contains(select)).toBe(true);
      expect(select.closest(".tt-toolbar")).toBeNull();
      // SpacePage's invite row hook forces a 6px gap over the card's own.
      expect(row.matches("[data-invite-row]")).toBe(false);
    });

    it("explains instead of offering a choice in a self-service org", async () => {
      selfService = true;
      render("/o/acme/admin/members");
      expect(await screen.findByText(/Invite links always add people to this org\. This can't be changed/)).toBeTruthy();
      expect(screen.queryByLabelText("Invite links add people to")).toBeNull();
    });

    describe("org invite link", () => {
      const card = async () => {
        render("/o/acme/admin/members");
        return within((await screen.findByRole("heading", { name: "Org invite link" })).closest<HTMLElement>("[data-org-invite]")!);
      };
      const linkCalls = () => calls.filter((c) => c.endsWith("/invites/link") && !c.startsWith("GET"));

      it("makes a link, shows it once to copy, and keeps it out of the caches", async () => {
        const user = userEvent.setup();
        invitesEnroll = true;
        const { queryClient } = render("/o/acme/admin/members");
        await user.click(await screen.findByRole("button", { name: "Make an org invite link" }));
        const field = (await screen.findByLabelText("New org invite link")) as HTMLInputElement;
        expect(field.value).toBe(`${window.location.origin}/invite#t=tok-1`);
        await user.click(screen.getByRole("button", { name: "Copy link" }));
        expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/invite#t=tok-1`);
        expect(screen.getByText(/It has no expiry/)).toBeTruthy();
        const cached = [
          ...queryClient.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]),
          ...queryClient.getMutationCache().getAll().map((m) => m.state),
        ];
        expect(JSON.stringify(cached)).not.toContain("tok-1");
      });

      it("shows an existing link's age and never the link", async () => {
        selfService = true;
        link = { createdAt: "2026-03-04T12:00:00Z", createdBy: "Leo Fischer" };
        const c = await card();
        expect(await c.findByText(new RegExp(`Made ${seenWhen(link.createdAt)} by Leo Fischer\\. .*It was shown once`))).toBeTruthy();
        expect(c.queryByRole("textbox")).toBeNull();
        expect(c.queryByRole("button", { name: "Make an org invite link" })).toBeNull();
      });

      it("replaces and revokes only after a confirm", async () => {
        selfService = true;
        link = { createdAt: "2026-03-04T12:00:00Z", createdBy: "Leo Fischer" };
        const c = await card();
        await userEvent.click(await c.findByRole("button", { name: "Replace link…" }));
        expect(screen.getByRole("dialog", { name: "Replace the org invite link?" }).textContent).toContain("Every copy already sent stops working right away.");
        expect(linkCalls()).toEqual([]);
        await userEvent.click(screen.getByRole("button", { name: "Replace link" }));
        const field = (await screen.findByLabelText("New org invite link")) as HTMLInputElement;
        const [before] = field.value.split("#");
        expect(document.activeElement).toBe(field);
        expect(toast()).toBe("Org invite link replaced. Copy the new one.");
        // A second replace shows another link in the same place, and says so too.
        await userEvent.click(c.getByRole("button", { name: "Replace link…" }));
        await userEvent.click(screen.getByRole("button", { name: "Replace link" }));
        await vi.waitFor(() => expect((screen.getByLabelText("New org invite link") as HTMLInputElement).value).toBe(`${before}#t=tok-2`));
        const again = screen.getByLabelText("New org invite link") as HTMLInputElement;
        await vi.waitFor(() => expect(document.activeElement).toBe(again));
        expect(again.selectionEnd).toBe(again.value.length);
        expect(again.getAttribute("aria-describedby")).toBe(screen.getByText(/switch Admin tabs/).id);
        await userEvent.click(c.getByRole("button", { name: "Revoke link…" }));
        expect(linkCalls()).toHaveLength(2);
        await userEvent.click(screen.getByRole("button", { name: "Revoke link" }));
        const makeButton = await c.findByRole("button", { name: "Make an org invite link" });
        await vi.waitFor(() => expect(document.activeElement).toBe(makeButton));
        expect(screen.queryByLabelText("New org invite link")).toBeNull();
        expect(linkCalls()).toEqual(["POST /api/orgs/acme/admin/invites/link", "POST /api/orgs/acme/admin/invites/link", "DELETE /api/orgs/acme/admin/invites/link"]);
      });

      it("explains instead of offering a link while the org takes no invites", async () => {
        const c = await card();
        expect(await c.findByText(/To make one, first set/)).toBeTruthy();
        expect(c.queryByRole("button")).toBeNull();
      });

      it("says a link is paused, and still lets it be revoked, once the org stops taking invites", async () => {
        link = { createdAt: "2026-03-04T12:00:00Z", createdBy: null };
        const c = await card();
        expect(await c.findByText(/^This link is paused and adds nobody\. To turn it back on, .* Made /)).toBeTruthy();
        expect(c.getByText("Paused")).toBeTruthy();
        expect(c.getAllByRole("button").map((b) => b.textContent)).toEqual(["Revoke link…"]);
        await userEvent.click(c.getByRole("button", { name: "Revoke link…" }));
        expect(screen.getByRole("dialog").textContent).toContain("Once revoked, this link can't be turned back on.");
        // Nothing can be made here, so the heading is where focus lands.
        await userEvent.click(screen.getByRole("button", { name: "Revoke link" }));
        await vi.waitFor(() => expect(document.activeElement).toBe(c.getByRole("heading")));
      });

      it("offers nothing on a server without a sign-in", async () => {
        authMode = "open";
        const c = await card();
        expect(await c.findByText(/This server has no sign-in/)).toBeTruthy();
        expect(c.queryByRole("button")).toBeNull();
      });

      it("returns focus to the button a failed write came from", async () => {
        selfService = true;
        link = { createdAt: "2026-03-04T12:00:00Z", createdBy: "Leo Fischer" };
        fail["POST /api/orgs/acme/admin/invites/link"] = [500, "broken"];
        fail["DELETE /api/orgs/acme/admin/invites/link"] = [500, "broken"];
        const c = await card();
        for (const what of ["Replace", "Revoke"]) {
          await userEvent.click(await c.findByRole("button", { name: `${what} link…` }));
          await userEvent.click(screen.getByRole("button", { name: `${what} link` }));
          expect((await c.findByRole("alert")).textContent).toBe("broken");
          expect(document.activeElement).toBe(c.getByRole("button", { name: `${what} link…` }));
        }
      });

      it("opens no dialog while a write is running", async () => {
        selfService = true;
        link = { createdAt: "2026-03-04T12:00:00Z", createdBy: "Leo Fischer" };
        let finish = () => {};
        const c = await card();
        await userEvent.click(await c.findByRole("button", { name: "Replace link…" }));
        linkGate = new Promise<void>((done) => (finish = done));
        await userEvent.click(screen.getByRole("button", { name: "Replace link" }));
        await userEvent.click(c.getByRole("button", { name: "Revoke link…" }));
        expect(screen.queryByRole("dialog")).toBeNull();
        finish();
        await screen.findByLabelText("New org invite link");
        await userEvent.click(c.getByRole("button", { name: "Revoke link…" }));
        expect(screen.getByRole("dialog", { name: "Revoke the org invite link?" })).toBeTruthy();
      });

      it("clears a copy error once a copy works", async () => {
        const user = userEvent.setup();
        selfService = true;
        const c = await card();
        await user.click(await c.findByRole("button", { name: "Make an org invite link" }));
        const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
        onTestFinished(() => write.mockRestore());
        await user.click(await c.findByRole("button", { name: "Copy link" }));
        expect((await c.findByRole("alert")).textContent).toContain("copy it by hand");
        await user.click(c.getByRole("button", { name: "Copy link" }));
        await vi.waitFor(() => expect(c.queryByRole("alert")).toBeNull());
      });

      it("never says there is no link when it could not look, and can look again", async () => {
        selfService = true;
        failGet["/api/orgs/acme/admin/invites/link"] = 500;
        const c = await card();
        expect((await c.findByRole("alert")).textContent).toBe("broken");
        expect(c.queryByText(/One link that adds people/)).toBeNull();
        expect(c.queryByRole("button", { name: "Make an org invite link" })).toBeNull();
        failGet = {};
        let load = () => {};
        linkGate = new Promise<void>((done) => (load = done));
        await userEvent.click(c.getByRole("button", { name: "Try again" }));
        expect((await c.findByRole("status")).textContent).toBe("Checking for a link…");
        expect(document.activeElement).toBe(c.getByRole("heading"));
        load();
        expect(await c.findByRole("button", { name: "Make an org invite link" })).toBeTruthy();
        expect(c.queryByRole("alert")).toBeNull();
      });

      it("shows the server's refusal", async () => {
        invitesEnroll = true;
        fail["POST /api/orgs/acme/admin/invites/link"] = [409, "this org does not take invites"];
        const c = await card();
        await userEvent.click(await c.findByRole("button", { name: "Make an org invite link" }));
        expect((await c.findByRole("alert")).textContent).toBe("this org does not take invites");
      });
    });

    it("shows how somebody joined in the audit log", async () => {
      auditRows = [{ id: "e1", createdAt: "2026-05-02T10:00:00Z", actorName: "Priya Raman", action: "member.enroll", spaceSlug: "", detail: "via org invite" }];
      render("/o/acme/admin/audit");
      expect(await screen.findByText("via org invite")).toBeTruthy();
    });

    it("shortens retention only after a confirm that is not focused", async () => {
      render("/o/acme/admin/audit");
      const select = (await screen.findByLabelText("Keep records for")) as HTMLSelectElement;
      await vi.waitFor(() => expect(select.disabled).toBe(false));
      expect(select.value).toBe("forever");
      // A setting that deletes data, in its own row, not beside the view filter.
      const row = screen.getByRole("region", { name: "Retention" });
      expect(row.contains(select)).toBe(true);
      expect(row.textContent).toMatch(/Shortening it deletes every older record/);
      expect(select.closest(".tt-toolbar")).toBeNull();
      await userEvent.selectOptions(select, "90");
      expect(calls.filter((c) => c.startsWith("PATCH"))).toEqual([]);
      expect(screen.getByText(/older than 90 days will be deleted and cannot be recovered/)).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
      await userEvent.click(screen.getByRole("button", { name: "Delete older records" }));
      await vi.waitFor(() => expect(calls).toContain("PATCH /api/orgs/acme/admin/audit/settings"));
      expect(bodies).toEqual([{ retentionDays: 90 }]);
      await vi.waitFor(() => expect(toast()).toBe("Keeping records for 90 days"));
    });

    it("lengthens retention without a confirm", async () => {
      retention = 30;
      render("/o/acme/admin/audit");
      const select = (await screen.findByLabelText("Keep records for")) as HTMLSelectElement;
      await vi.waitFor(() => expect(select.value).toBe("30"));
      await userEvent.selectOptions(select, "forever");
      await vi.waitFor(() => expect(bodies).toEqual([{ retentionDays: null }]));
      expect(screen.queryByText(/cannot be recovered/)).toBeNull();
    });

    it("shows a non-admin the neutral notice", async () => {
      refuse = 403;
      render("/o/acme/admin/audit");
      expect(await screen.findByText(/You are not an administrator of acme/)).toBeTruthy();
      expect(screen.queryByRole("table")).toBeNull();
    });
  });

  describe("space panel", () => {
    const open = async (name = "Design crit") => {
      const r = render("/o/acme/admin/spaces");
      await userEvent.click(await screen.findByRole("button", { name: `Manage ${name}` }));
      return { ...r, dialog: await screen.findByRole("dialog") };
    };
    const mutations = () => calls.filter((c) => !c.startsWith("GET"));
    const spaceGets = () => calls.filter((c) => c === "GET /api/orgs/acme/admin/spaces").length;

    it("opens with only the custody actions, starting on Close rather than the name field, and passes axe", async () => {
      const { container, dialog } = await open();
      const d = within(dialog);
      expect(document.activeElement).toBe(d.getByRole("button", { name: "Close" }));
      // A password manager must not take the space name for a login.
      const name = d.getByLabelText("Name");
      expect(name.getAttribute("autocomplete")).toBe("off");
      expect(name.hasAttribute("data-1p-ignore")).toBe(true);
      expect(name.hasAttribute("data-lpignore")).toBe(true);
      expect(d.getByRole("button", { name: "Make unlisted…" })).toBeTruthy();
      expect(d.queryByRole("button", { name: /claim/i })).toBeNull();
      expect(d.queryAllByRole("link")).toHaveLength(0);
      expect(d.getByRole("heading", { name: "Danger zone" })).toBeTruthy();
      await expectNoViolations(container);
      for (const c of calls) expect(c).toMatch(/^GET \/api\/orgs(\/acme\/admin\/(spaces|members))?$/);
    });

    it("renames and refetches the spaces", async () => {
      const { dialog } = await open();
      const before = spaceGets();
      const name = within(dialog).getByLabelText("Name");
      await userEvent.clear(name);
      await userEvent.type(name, "Design review");
      await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
      await vi.waitFor(() => expect(spaceGets()).toBeGreaterThan(before));
      expect(mutations()).toEqual(["PATCH /api/orgs/acme/admin/spaces/design"]);
      expect(bodies).toEqual([{ name: "Design review" }]);
    });

    it("makes an org-visible space private only after a confirm", async () => {
      const { dialog } = await open();
      await userEvent.click(within(dialog).getByRole("button", { name: "Make unlisted…" }));
      expect(mutations()).toEqual([]);
      await userEvent.click(within(dialog).getByRole("button", { name: "Make unlisted" }));
      await vi.waitFor(() => expect(mutations()).toEqual(["PATCH /api/orgs/acme/admin/spaces/design"]));
      expect(bodies).toEqual([{ visibility: "private" }]);
    });

    it("never offers a visibility change on a private space", async () => {
      const { dialog } = await open("Orphaned");
      expect(within(dialog).queryByRole("button", { name: /private|visible|org/i })).toBeNull();
    });

    it("offers as owners only active members who are not the admin or an owner already", async () => {
      // Dana is the admin, Marcus is revoked, Leo already owns Retro.
      const { dialog } = await open("Retro");
      const pick = within(dialog).getByLabelText("Add owner");
      const names = within(pick).getAllByRole("option").map((o) => o.textContent);
      expect(names).toEqual(["Choose a member", "Priya Raman"]);
      await userEvent.selectOptions(pick, "u3");
      await userEvent.click(within(dialog).getByRole("button", { name: "Add owner" }));
      await vi.waitFor(() => expect(mutations()).toEqual(["POST /api/orgs/acme/admin/spaces/retro/owners"]));
      expect(bodies).toEqual([{ userId: "u3" }]);
    });

    it("claims an empty space and shows the server's refusal in its words", async () => {
      fail = { "POST /api/orgs/acme/admin/spaces/empty/claim": [409, "this space still has members — claiming is only for a space nobody is left in"] };
      const { dialog } = await open("Empty room");
      await userEvent.click(within(dialog).getByRole("button", { name: "Claim this space…" }));
      await userEvent.click(within(dialog).getByRole("button", { name: "Claim this space" }));
      expect(await within(dialog).findByText(/this space still has members/)).toBeTruthy();
    });

    it("says a vanished space is not in this org", async () => {
      fail = { "PATCH /api/orgs/acme/admin/spaces/design": [404, "no such space"] };
      const { dialog } = await open();
      await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
      expect(await within(dialog).findByText(/not in this org/)).toBeTruthy();
    });

    it("archives after a one-step confirm", async () => {
      const { dialog } = await open();
      await userEvent.click(within(dialog).getByRole("button", { name: "Archive…" }));
      expect(mutations()).toEqual([]);
      await userEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
      await vi.waitFor(() => expect(bodies).toEqual([{ archived: true }]));
    });

    it("unarchives an archived space", async () => {
      render("/o/acme/admin/spaces");
      await userEvent.selectOptions(await screen.findByLabelText("Show"), "archived");
      await userEvent.click(await screen.findByRole("button", { name: "Manage Old planning" }));
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Unarchive…" }));
      await userEvent.click(within(dialog).getByRole("button", { name: "Unarchive" }));
      await vi.waitFor(() => expect(bodies).toEqual([{ archived: false }]));
    });

    it("deletes only once the exact space name is typed", async () => {
      const { dialog } = await open();
      const d = within(dialog);
      expect(d.getByText(/every room in this space and its history/i)).toBeTruthy();
      // A quiet entry point: red waits for the confirming step.
      const entry = d.getByRole("button", { name: "Delete this space…" });
      expect(entry.classList.contains("tt-btn-danger")).toBe(false);
      await userEvent.click(entry);
      const confirm = screen.getByRole("dialog", { name: "Delete Design crit?" });
      const c = within(confirm);
      const go = c.getByRole("button", { name: "Delete this space" }) as HTMLButtonElement;
      expect(go.classList.contains("tt-btn-danger")).toBe(true);
      const typed = c.getByLabelText(/Type Design crit to confirm/);
      // Shown in its real case, in mono, never uppercased by the label style.
      const shown = c.getByText("Design crit", { selector: "label code" });
      expect(shown.className).toMatch(/normal-case/);
      expect(shown.className).toMatch(/select-all/);
      expect(shown.className).toMatch(/whitespace-pre-wrap/);
      expect(go.disabled).toBe(true);
      await userEvent.type(typed, "design crit");
      expect(go.disabled).toBe(true);
      expect(c.getByText("Doesn't match yet")).toBeTruthy();
      await userEvent.click(go);
      expect(mutations()).toEqual([]);
      await userEvent.clear(typed);
      await userEvent.type(typed, "Design crit");
      expect(go.disabled).toBe(false);
      await userEvent.click(go);
      await vi.waitFor(() => expect(mutations()).toEqual(["DELETE /api/orgs/acme/admin/spaces/design"]));
      await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await vi.waitFor(() => expect(toast()).toBe("Design crit deleted"));
    });

    it("says the rename happened", async () => {
      const { dialog } = await open();
      const name = within(dialog).getByLabelText("Name");
      await userEvent.clear(name);
      await userEvent.type(name, "Design review");
      await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
      await vi.waitFor(() => expect(said(dialog)).toBe("Renamed to Design review"));
    });

    it("shows the current visibility and says making private is one-way for custody", async () => {
      const { dialog } = await open();
      expect(within(dialog).getByText("Listed to the org")).toBeTruthy();
      await userEvent.click(within(dialog).getByRole("button", { name: "Make unlisted…" }));
      expect(within(dialog).getByText(/Only a space owner can list it again/)).toBeTruthy();
    });

    it("labels a private space as private", async () => {
      const { dialog } = await open("Retro");
      expect(within(dialog).getByText("Unlisted")).toBeTruthy();
    });

    it("warns that claiming gives full access to rooms and history before claiming", async () => {
      const { dialog } = await open("Empty room");
      expect(within(dialog).getByText(/full access to its rooms/)).toBeTruthy();
      await userEvent.click(within(dialog).getByRole("button", { name: "Claim this space…" }));
      expect(mutations()).toEqual([]);
      await userEvent.click(within(dialog).getByRole("button", { name: "Claim this space" }));
      await vi.waitFor(() => expect(mutations()).toEqual(["POST /api/orgs/acme/admin/spaces/empty/claim"]));
    });

    it("hides the owner picker when every eligible person is the admin", async () => {
      // Standup: 3 members, Priya and Leo own it, the third is Dana herself.
      const { dialog } = await open("Standup");
      expect(within(dialog).queryByRole("combobox", { name: "Add owner" })).toBeNull();
      expect(within(dialog).getByText(/Owners are chosen from a space's existing members/)).toBeTruthy();
    });

    it("hides the owner picker when nobody in the space can be promoted", async () => {
      // Design crit: 4 members, 2 owners - pickable. Empty room: 0 members.
      const { dialog } = await open("Empty room");
      expect(within(dialog).queryByRole("combobox", { name: "Add owner" })).toBeNull();
      expect(within(dialog).getByText(/Owners are chosen from a space's existing members/)).toBeTruthy();
    });

    it("puts an add-owner refusal under the field in plain words, and clears it on change", async () => {
      fail = { "POST /api/orgs/acme/admin/spaces/retro/owners": [403, "some other wording"] };
      extra = [{ userId: "u6", name: "Eli Moreno", role: "member", revokedAt: null }];
      const { dialog } = await open("Retro");
      const pick = within(dialog).getByLabelText("Add owner");
      await userEvent.selectOptions(pick, "u3");
      await userEvent.click(within(dialog).getByRole("button", { name: "Add owner" }));
      const err = await within(dialog).findByText("They need to be a member of this space first.");
      expect(pick.getAttribute("aria-describedby")).toBe(err.id);
      expect(within(dialog).queryByText(/some other wording/)).toBeNull();
      await userEvent.selectOptions(pick, "u6");
      expect(within(dialog).queryByText("They need to be a member of this space first.")).toBeNull();
    });
  });
  describe("member panel", () => {
    const open = async (name: string) => {
      const r = render("/o/acme/admin/members");
      await userEvent.click(await screen.findByRole("button", { name: `Manage ${name}` }));
      return { ...r, dialog: await screen.findByRole("dialog") };
    };
    const mutations = () => calls.filter((c) => !c.startsWith("GET"));
    const gets = (what: string) => calls.filter((c) => c === `GET /api/orgs/acme/admin/${what}`).length;

    it("never lets the admin demote or revoke themself, and says why", async () => {
      const { container, dialog } = await open("Dana Whitfield");
      const d = within(dialog);
      expect(d.queryByRole("button", { name: /make|revoke|restore/i })).toBeNull();
      expect(d.getByText(/cannot change your own role or revoke yourself/)).toBeTruthy();
      await expectNoViolations(container);
    });

    it("Escape on the make-admin confirm keeps the member panel open", async () => {
      const { dialog } = await open("Priya Raman");
      await userEvent.click(within(dialog).getByRole("button", { name: "Make admin…" }));
      screen.getByRole("dialog", { name: "Make Priya Raman an admin?" }).dispatchEvent(new Event("cancel", { cancelable: true }));
      await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Make Priya Raman an admin?" })).toBeNull());
      expect(dialog.isConnected).toBe(true);
      expect(mutations()).toEqual([]);
    });

    it("promotes a member and refetches the members", async () => {
      const { container, dialog } = await open("Priya Raman");
      await expectNoViolations(container);
      expect(within(dialog).queryByRole("button", { name: "Restore" })).toBeNull();
      const before = gets("members");
      await userEvent.click(within(dialog).getByRole("button", { name: "Make admin…" }));
      // A privilege grant asks first, in a neutral tone: nothing is lost.
      expect(mutations()).toEqual([]);
      const ask = screen.getByRole("dialog", { name: "Make Priya Raman an admin?" });
      const grant = within(ask).getByRole("button", { name: "Make admin" });
      expect(grant.classList.contains("tt-btn-danger")).toBe(false);
      await userEvent.click(grant);
      await vi.waitFor(() => expect(mutations()).toEqual(["POST /api/orgs/acme/admin/members/u3/role"]));
      expect(bodies).toEqual([{ role: "admin" }]);
      await vi.waitFor(() => expect(gets("members")).toBeGreaterThan(before));
    });

    it("revokes only after a confirm that is not focused, then refetches spaces too", async () => {
      const { dialog, queryClient } = await open("Priya Raman");
      const d = within(dialog);
      await userEvent.click(d.getByRole("button", { name: "Revoke…" }));
      expect(mutations()).toEqual([]);
      expect(d.getByText(/every space in this org/)).toBeTruthy();
      expect(d.getByText(/disconnects them from any open room/)).toBeTruthy();
      expect(d.getByText(/uses a join code gets a new one, so links already sent for it stop working/)).toBeTruthy();
      expect(d.queryByText(/org invite link/)).toBeNull();
      const go = d.getByRole("button", { name: "Revoke" });
      expect(document.activeElement).toBe(d.getByRole("button", { name: "Cancel" }));
      await userEvent.click(go);
      await vi.waitFor(() => expect(mutations()).toEqual(["DELETE /api/orgs/acme/admin/members/u3"]));
      // A revoke can promote owners, so the (inactive) spaces table must refetch when next shown.
      await vi.waitFor(() =>
        expect(queryClient.getQueryState(["admin", "acme", "spaces"])?.isInvalidated).toBe(true),
      );
    });

    it("says a revoke takes the org invite link too, and hedges while it cannot tell", async () => {
      link = { createdAt: "2026-03-04T12:00:00Z", createdBy: null };
      const { dialog, unmount } = await open("Priya Raman");
      await userEvent.click(within(dialog).getByRole("button", { name: "Revoke…" }));
      expect(await within(dialog).findByText(/The org invite link stops working too, because they may still have it\. You can make a new one\./)).toBeTruthy();
      unmount();
      failGet["/api/orgs/acme/admin/invites/link"] = 500;
      const again = await open("Priya Raman");
      await userEvent.click(within(again.dialog).getByRole("button", { name: "Revoke…" }));
      expect(within(again.dialog).getByText(/If there is an org invite link, it stops working too, because/)).toBeTruthy();
    });

    it("offers only Restore on a revoked member", async () => {
      const { dialog } = await open("Marcus Okonjo");
      const d = within(dialog);
      expect(d.queryByRole("button", { name: /make|revoke/i })).toBeNull();
      expect(d.getByText(/Restoring returns them as a member/)).toBeTruthy();
      await userEvent.click(d.getByRole("button", { name: "Restore" }));
      await vi.waitFor(() => expect(mutations()).toEqual(["POST /api/orgs/acme/admin/members/u2/restore"]));
    });

    it("shows the last-admin refusal in the server's words and explains a stranded revoke", async () => {
      fail = {
        "POST /api/orgs/acme/admin/members/u3/role": [409, "this org would be left with no admin — promote somebody else first"],
        "DELETE /api/orgs/acme/admin/members/u3": [
          409,
          "these spaces would be left with no owner — promote somebody else in them first",
          { spaces: ["design", "retro"] },
        ],
      };
      const { dialog } = await open("Priya Raman");
      const d = within(dialog);
      await userEvent.click(d.getByRole("button", { name: "Make admin…" }));
      await userEvent.click(within(screen.getByRole("dialog", { name: "Make Priya Raman an admin?" })).getByRole("button", { name: "Make admin" }));
      expect((await d.findByRole("alert")).textContent).toMatch(/left with no admin/);
      await userEvent.click(d.getByRole("button", { name: "Revoke…" }));
      await userEvent.click(d.getByRole("button", { name: "Revoke" }));
      await vi.waitFor(() => expect(d.getByRole("alert").textContent).toMatch(/only owner of these spaces/));
      const alert = d.getByRole("alert");
      expect(await within(alert).findByText("Design crit")).toBeTruthy();
      expect(within(alert).getByText("Retro")).toBeTruthy();
      expect(alert.textContent).toMatch(/Admins cannot add people to a space/);
      expect(alert.textContent).toMatch(/promoted from its existing members/);
      // Archiving never unblocks a revoke; only a delete or a newcomer does.
      expect(alert.textContent).toMatch(/Archiving does not help/);
      expect(alert.textContent).toMatch(/destroys its rooms and history/);
      expect(alert.textContent).toMatch(/somebody joins/);
      expect(alert.textContent).not.toMatch(/Archive or/);
      expect(within(dialog).queryAllByRole("link")).toHaveLength(0);
      // The confirm closed so the refusal and its links are reachable.
      expect(d.queryByRole("button", { name: "Revoke" })).toBeNull();
      // The fix is one click away: the Spaces tab with that space's panel open.
      await userEvent.click(within(alert).getByRole("button", { name: "Open Retro on the Spaces tab" }));
      const panel = await screen.findByRole("dialog");
      expect(within(panel).getByRole("heading", { name: "Retro" })).toBeTruthy();
      expect(within(panel).getByRole("button", { name: "Archive…" })).toBeTruthy();
    });

    it("clears the stranded refusal when the revoke is canceled", async () => {
      fail = { "DELETE /api/orgs/acme/admin/members/u3": [409, "no owner", { spaces: ["retro"] }] };
      const { dialog } = await open("Priya Raman");
      const d = within(dialog);
      await userEvent.click(d.getByRole("button", { name: "Revoke…" }));
      await userEvent.click(d.getByRole("button", { name: "Revoke" }));
      await d.findByRole("alert");
      await userEvent.click(d.getByRole("button", { name: "Revoke…" }));
      // Retrying the same revoke cannot help until something changes, and the confirm says why.
      const blocked = d.getByRole("button", { name: "Revoke" }) as HTMLButtonElement;
      expect(blocked.disabled).toBe(true);
      expect(document.getElementById(blocked.getAttribute("aria-describedby")!)!.textContent).toMatch(/only owner of Retro/);
      await userEvent.click(d.getByRole("button", { name: "Cancel" }));
      expect(d.queryByRole("alert")).toBeNull();
      await userEvent.click(d.getByRole("button", { name: "Revoke…" }));
      expect((d.getByRole("button", { name: "Revoke" }) as HTMLButtonElement).disabled).toBe(false);
    });

    it("says a restore happened", async () => {
      extra = [{ userId: "u6", name: "Eli Moreno", role: "member", revokedAt: "2026-03-04T00:00:00Z" }];
      const { dialog } = await open("Eli Moreno");
      await userEvent.click(within(dialog).getByRole("button", { name: "Restore" }));
      await vi.waitFor(() => expect(said(dialog)).toBe("Eli Moreno restored"));
      expect(toast()).toBe("");
    });

    it("demotes another admin", async () => {
      extra = [{ userId: "u5", name: "Ada Kim", role: "admin", revokedAt: null }];
      const { dialog } = await open("Ada Kim");
      await userEvent.click(within(dialog).getByRole("button", { name: "Make member" }));
      await vi.waitFor(() => expect(mutations()).toEqual(["POST /api/orgs/acme/admin/members/u5/role"]));
      expect(bodies).toEqual([{ role: "member" }]);
    });

    it("offers nothing until it knows who the admin is", async () => {
      let release!: () => void;
      meGate = new Promise((r) => (release = r));
      const { dialog } = await open("Priya Raman");
      expect(within(dialog).queryByRole("button", { name: /make|revoke|restore/i })).toBeNull();
      release();
      expect(await within(dialog).findByRole("button", { name: "Make admin…" })).toBeTruthy();
    });

    it("says a vanished member is not in this org", async () => {
      fail = { "POST /api/orgs/acme/admin/members/u3/role": [404, "that person is not a member of this org"] };
      const { dialog } = await open("Priya Raman");
      await userEvent.click(within(dialog).getByRole("button", { name: "Make admin…" }));
      await userEvent.click(within(screen.getByRole("dialog", { name: "Make Priya Raman an admin?" })).getByRole("button", { name: "Make admin" }));
      expect(await within(dialog).findByText(/not in this org any more/)).toBeTruthy();
    });
  });

  describe("polish", () => {
    const uuid = "7d3c9a10-5b2e-4f61-9a7b-0c1d2e3f4a5b";
    it("names the person in a member record and never shows a raw id", async () => {
      auditRows = [
        { id: "m1", createdAt: "2026-05-02T10:00:00Z", actorName: "Dana Whitfield", action: "member.role", spaceSlug: "", detail: "u3 to admin" },
        { id: "m2", createdAt: "2026-05-02T09:00:00Z", actorName: "Dana Whitfield", action: "member.revoke", spaceSlug: "", detail: uuid },
        { id: "m3", createdAt: "2026-05-02T08:00:00Z", actorName: "Dana Whitfield", action: "member.restore", spaceSlug: "", detail: "u2" },
        { id: "m4", createdAt: "2026-05-02T07:00:00Z", actorName: "Dana Whitfield", action: "space.rename", spaceSlug: "design", detail: "" },
      ];
      const { container } = render("/o/acme/admin/audit");
      const role = (await screen.findByText("Changed a member's role")).closest("tr")!;
      expect(within(role).getByText("Priya Raman to admin")).toBeTruthy();
      const revoke = screen.getByText("Revoked a member").closest("tr")!;
      expect(within(revoke).getByText("Unknown or removed account")).toBeTruthy();
      expect(within(screen.getByText("Restored a member").closest("tr")!).getByText("Marcus Okonjo")).toBeTruthy();
      expect(screen.getByText("Renamed a space")).toBeTruthy();
      expect(container.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      await userEvent.selectOptions(screen.getByLabelText("Show"), "members");
      expect(screen.queryByText("Renamed a space")).toBeNull();
      expect(screen.getByText("Revoked a member")).toBeTruthy();
      await expectNoViolations(container);
    });

    it("refreshes the audit log after a custody action", async () => {
      const { queryClient } = render("/o/acme/admin/spaces");
      const spy = vi.spyOn(queryClient, "invalidateQueries");
      await userEvent.click(await screen.findByRole("button", { name: "Manage Design crit" }));
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
      await vi.waitFor(() =>
        expect(spy.mock.calls.map(([f]) => JSON.stringify(f?.queryKey))).toContain(JSON.stringify(["admin", "acme", "audit"])),
      );
    });

    it("switches panels with one click on another row, and marks the open row", async () => {
      render("/o/acme/admin/spaces");
      const design = await screen.findByRole("button", { name: "Manage Design crit" });
      await userEvent.click(design);
      const dialog = await screen.findByRole("dialog");
      expect(design.closest("tr")!.getAttribute("aria-current")).toBe("true");
      const retro = screen.getByRole("button", { name: "Manage Retro" });
      // jsdom has no layout: the row under the pointer is stubbed.
      const was = document.elementFromPoint;
      document.elementFromPoint = () => retro.querySelector("span:last-child");
      try {
        fireEvent.mouseDown(dialog, { clientX: 20, clientY: 20 });
        fireEvent.click(dialog, { clientX: 20, clientY: 20 });
        expect(await screen.findByRole("heading", { name: "Retro" })).toBeTruthy();
      } finally {
        document.elementFromPoint = was;
      }
      expect(retro.closest("tr")!.getAttribute("aria-current")).toBe("true");
      // The switched-to row was focused before its panel opened, so closing returns there.
      await userEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(document.activeElement).toBe(retro);
      expect(design.closest("tr")!.hasAttribute("aria-current")).toBe(false);
    });

    it("tags your own row, badges revoked rows and writes dates unambiguously", async () => {
      const { container } = render("/o/acme/admin/members");
      const mine = (await screen.findByRole("button", { name: /Manage Dana Whitfield/ })).closest("tr")!;
      expect(await within(mine).findByText("(you)")).toBeTruthy();
      expect(screen.getAllByText("(you)")).toHaveLength(1);
      const revoked = screen.getByText("Marcus Okonjo").closest("tr")!;
      // A sunken row band reads as hover or selection; revoked is a stop badge, as on phone.
      expect(revoked.hasAttribute("data-dim")).toBe(false);
      expect(revoked.querySelector('td[data-label="Status"] .tt-badge-stop')!.textContent).toMatch(/^Revoked/);
      await expectNoViolations(container);
    });

    it("counts each spaces filter and explains archiving apart from deleting", async () => {
      render("/o/acme/admin/spaces");
      await screen.findByText("Design crit");
      const opts = within(screen.getByLabelText("Show")).getAllByRole("option").map((o) => o.textContent);
      expect(opts).toEqual(["Active (5)", "Archived (1)"]);
      await userEvent.click(screen.getByRole("button", { name: "Manage Design crit" }));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("Hides it from the org's list; you can unarchive it here.")).toBeTruthy();
    });
  });

  describe("empty filters", () => {
    it("clears every members filter at once: search, role and status", async () => {
      render("/o/acme/admin/members");
      await screen.findByText("Priya Raman");
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Role" }), "admin");
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "revoked");
      await userEvent.type(screen.getByRole("searchbox", { name: "Find a member" }), "zzz");
      await userEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
      expect((screen.getByRole("combobox", { name: "Role" }) as HTMLSelectElement).value).toBe("");
      expect((screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement).value).toBe("all");
      expect((screen.getByRole("searchbox", { name: "Find a member" }) as HTMLInputElement).value).toBe("");
      expect(screen.getByText("Priya Raman")).toBeTruthy();
    });

    it("clears the audit family filter from its empty card", async () => {
      auditRows = [{ id: "a", createdAt: "2026-05-01T10:00:00Z", actorName: "Kyle", action: "space.rename", spaceSlug: "x", detail: "" }];
      render("/o/acme/admin/audit");
      await screen.findByText("Kyle");
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Show" }), "plugins");
      expect(screen.getByRole("heading", { name: "No records match" })).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
      expect((screen.getByRole("combobox", { name: "Show" }) as HTMLSelectElement).value).toBe("all");
      expect(screen.getByText("Kyle")).toBeTruthy();
    });
  });

  describe("one sort per table", () => {
    const whoColumn = () =>
      [...document.querySelectorAll("tbody tr")].map((r) => r.querySelector('[data-label="Who"]')!.textContent);

    it("orders the audit log newest first, flips on When, and keeps the order through a filter", async () => {
      // Deliberately out of order: the page, not the server, must sort.
      auditRows = [
        { id: "b", createdAt: "2026-05-01T10:00:00Z", actorName: "Kyle", action: "space.rename", spaceSlug: "x", detail: "" },
        { id: "c", createdAt: "2026-05-03T10:00:00Z", actorName: "Carrie", action: "plugin.install", spaceSlug: "", detail: "" },
        { id: "a", createdAt: "2026-04-29T10:00:00Z", actorName: "Yolanda", action: "space.archive", spaceSlug: "x", detail: "" },
      ];
      render("/o/acme/admin/audit");
      await screen.findByText("Carrie");
      const when = screen.getByRole("columnheader", { name: /When/ });
      expect(when.getAttribute("aria-sort")).toBe("descending");
      expect(whoColumn()).toEqual(["Carrie", "Kyle", "Yolanda"]);
      await userEvent.click(within(when).getByRole("button"));
      expect(when.getAttribute("aria-sort")).toBe("ascending");
      expect(whoColumn()).toEqual(["Yolanda", "Kyle", "Carrie"]);
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Show" }), "spaces");
      expect(whoColumn()).toEqual(["Yolanda", "Kyle"]);
      expect(when.getAttribute("aria-sort")).toBe("ascending");
    });

    it("sorts members by status on revoke date, and back by name", async () => {
      extra = [{ userId: "u7", name: "Derek", role: "member", revokedAt: "2026-02-01T00:00:00Z" }];
      render("/o/acme/admin/members");
      await screen.findByText("Marcus Okonjo");
      const names = () => [...document.querySelectorAll("tbody tr [data-row-open] span:last-child")].map((n) => n.textContent);
      expect(names()).toEqual(["Dana Whitfield", "Derek", "Leo Fischer", "Marcus Okonjo", "Priya Raman"]);
      await userEvent.click(within(screen.getByRole("columnheader", { name: /Status/ })).getByRole("button"));
      // Active (no date) first, ties in the server's order, then Derek revoked Feb 1, then Marcus Mar 4.
      expect(names()).toEqual(["Dana Whitfield", "Priya Raman", "Leo Fischer", "Derek", "Marcus Okonjo"]);
    });

    it("keeps the access badges on the phone subline", async () => {
      render("/o/acme/admin/spaces");
      const design = (await screen.findByText("Design crit")).closest("tr")!;
      expect(design.querySelector("[data-subline]")!.textContent).toBe("Listed");
      const orphan = screen.getByText("Orphaned").closest("tr")!;
      expect(orphan.querySelector("[data-subline]")!.textContent).toBe("UnlistedJoin code");
      // Listed wears an eye, Unlisted an eye with a slash, Join code a lock.
      expect(design.querySelectorAll("[data-subline] svg")).toHaveLength(1);
      expect(design.querySelector("[data-subline] svg circle")).not.toBeNull();
      expect(orphan.querySelectorAll("[data-subline] svg")).toHaveLength(2);
      expect(orphan.querySelector("[data-subline] svg rect")).not.toBeNull();
      // On desktop, Join code is its own badge beside Unlisted in Access.
      const access = orphan.querySelector('td[data-label="Access"]')!;
      expect([...access.querySelectorAll(".tt-badge")].map((b) => b.textContent)).toEqual(["Unlisted", "Join code"]);
    });

    it("says last seen as Today/Yesterday with 24-hour time, then the date, and the year only outside this one", () => {
      const now = new Date(2026, 11, 8, 12, 0);
      expect(seenWhen(new Date(2026, 11, 8, 11, 40).toISOString(), now)).toBe("Today 11:40");
      expect(seenWhen(new Date(2026, 11, 8, 9, 5).toISOString(), now)).toBe("Today 09:05");
      expect(seenWhen(new Date(2026, 11, 7, 15, 20).toISOString(), now)).toBe("Yesterday 15:20");
      expect(seenWhen(new Date(2026, 10, 30, 11, 0).toISOString(), now)).toBe("Nov 30");
      expect(seenWhen(new Date(2025, 10, 30, 11, 0).toISOString(), now)).toBe("Nov 30, 2025");
    });

    it("sorts members by their space count, most first", async () => {
      render("/o/acme/admin/members");
      await screen.findByText("Leo Fischer");
      const spaces = screen.getByRole("columnheader", { name: /Spaces/ });
      await userEvent.click(within(spaces).getByRole("button"));
      expect(spaces.getAttribute("aria-sort")).toBe("descending");
      const names = [...document.querySelectorAll("tbody tr [data-row-open] span:last-child")].map((n) => n.textContent);
      // Dana 3, Marcus 2, Leo 1, Priya 0.
      expect(names).toEqual(["Dana Whitfield", "Marcus Okonjo", "Leo Fischer", "Priya Raman"]);
    });

    it("shows spaces and last seen per member, and the actions button opens the same panel", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 4, 10, 12, 0));
      onTestFinished(() => {
        vi.useRealTimers();
      });
      render("/o/acme/admin/members");
      const leo = (await screen.findByText("Leo Fischer")).closest("tr")!;
      expect(leo.querySelector('td[data-label="Spaces"]')!.textContent).toBe("1");
      expect(leo.querySelector('td[data-label="Last seen"]')!.textContent).toBe("Apr 20");
      // Revoked this year drops the year, like Last seen.
      expect(screen.getByText("Marcus Okonjo").closest("tr")!.querySelector('td[data-label="Status"]')!.textContent).toBe("Revoked Mar 4");
      const priya = screen.getByText("Priya Raman").closest("tr")!;
      expect(priya.querySelector('td[data-label="Last seen"]')!.textContent).toBe("Never");
      expect(within(priya).getByText("0 spaces · Never seen")).toBeTruthy();
      expect((screen.getByRole("button", { name: "No actions on your own account" }) as HTMLButtonElement).disabled).toBe(true);
      await userEvent.click(screen.getByRole("button", { name: "Actions for Leo Fischer" }));
      expect(within(await screen.findByRole("dialog")).getByText("Leo Fischer")).toBeTruthy();
      // Most recent first on the first click: Dana May 6, Leo Apr 20, Marcus Mar 1, Priya never.
      await userEvent.keyboard("{Escape}");
      await userEvent.click(within(screen.getByRole("columnheader", { name: /Last seen/ })).getByRole("button"));
      const names = [...document.querySelectorAll("tbody tr [data-row-open] span:last-child")].map((n) => n.textContent);
      expect(names).toEqual(["Dana Whitfield", "Leo Fischer", "Marcus Okonjo", "Priya Raman"]);
    });
  });
});
