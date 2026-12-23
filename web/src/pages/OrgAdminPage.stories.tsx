import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { OrgAdminPage } from "./OrgAdminPage";
import { PluginsPage } from "./PluginsPage";
import { ToastProvider } from "../lib/ui";
import { oneEdge } from "../test/oneEdge";

const members = [
  { userId: "carrie", name: "Carrie Lawson", role: "admin", revokedAt: null, spaceCount: 3, lastSeenAt: "2026-12-09T10:00:00Z" },
  { userId: "kyle", name: "Kyle Brennan", role: "member", revokedAt: null, spaceCount: 2, lastSeenAt: "2026-12-08T15:00:00Z" },
  { userId: "yolanda", name: "Yolanda Pierce", role: "admin", revokedAt: null, spaceCount: 2, lastSeenAt: "2026-12-07T09:00:00Z" },
  { userId: "derek", name: "Derek Holt", role: "member", revokedAt: "2026-11-02T00:00:00Z", spaceCount: 1, lastSeenAt: "2026-11-01T09:00:00Z" },
  { userId: "meghan", name: "Meghan Fischer", role: "member", revokedAt: null, spaceCount: 1, lastSeenAt: "2026-12-02T09:00:00Z" },
  { userId: "rafael", name: "Rafael Ortiz", role: "member", revokedAt: null, spaceCount: 0, lastSeenAt: null },
];
const spaces = [
  { id: "1", slug: "platform", name: "Platform Team", ownerIds: ["carrie"], visibility: "org", memberCount: 6, archivedAt: null, protected: true },
  { id: "2", slug: "security", name: "Security Guild", ownerIds: ["yolanda", "kyle"], visibility: "private", memberCount: 4, archivedAt: null, protected: true },
  { id: "3", slug: "support", name: "Support Rotation", ownerIds: ["meghan"], visibility: "org", memberCount: 3, archivedAt: null, protected: false },
  { id: "4", slug: "q3", name: "Q3 planning", ownerIds: ["derek"], visibility: "private", memberCount: 1, archivedAt: "2026-10-01T00:00:00Z", protected: false },
];
const audit = [
  { id: "a1", createdAt: "2026-12-08T11:42:00Z", actorName: "Carrie Lawson", action: "plugin.install", spaceSlug: "", detail: "retro 1.2.0" },
  { id: "a2", createdAt: "2026-12-07T16:05:00Z", actorName: "Yolanda Pierce", action: "space.visibility", spaceSlug: "security", detail: "private" },
  { id: "a3", createdAt: "2026-12-05T09:30:00Z", actorName: "Carrie Lawson", action: "member.revoke", spaceSlug: "", detail: "derek" },
  { id: "a4", createdAt: "2026-12-01T14:12:00Z", actorName: "Kyle Brennan", action: "space.rename", spaceSlug: "support", detail: "Support Rotation" },
];

/** Seeds every query the hub asks for, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const empty = !!parameters.empty;
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["me"], { id: "carrie", name: "Carrie Lawson", avatarHue: 30 });
  qc.setQueryData(["my-orgs"], [{ slug: "acme", name: "Acme", role: "admin" }]);
  qc.setQueryData(["admin", "acme", "members"], empty ? members.slice(0, 1) : members);
  qc.setQueryData(["admin", "acme", "spaces"], empty ? [] : spaces);
  qc.setQueryData(["admin", "acme", "audit"], { pageParams: [null], pages: [empty ? [] : audit] });
  qc.setQueryData(["admin", "acme", "audit", "settings"], { retentionDays: 365 });
  qc.setQueryData(["admin", "acme", "invites", "settings"], parameters.invites ?? { invitesEnroll: false, selfService: false });
  qc.setQueryData(["admin", "acme", "invites", "link"], { link: parameters.link ?? null });
  qc.setQueryData(["auth-mode"], { mode: "oidc" });
  qc.setQueryData(["plugins", "acme"], { hostRunning: true, secretsAvailable: true, installs: parameters.installs ?? [] });
  qc.setQueryData(["catalog"], { can_upload: false, plugins: [] });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[parameters.route ?? "/o/acme/admin/members"]}>
        <ToastProvider>
          <Routes>
            <Route path="/o/:org/admin/plugins" element={<PluginsPage />} />
            <Route path="/o/:org/admin/:tab?" element={<Story />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: OrgAdminPage,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    viewport: {
      options: {
        phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        wide: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
      },
    },
  },
} satisfies Meta<typeof OrgAdminPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const phone = { viewport: { value: "phone", isRotated: false } };
const wide = { viewport: { value: "wide", isRotated: false } };

export const Members: Story = {};
export const Spaces: Story = { parameters: { route: "/o/acme/admin/spaces" } };
export const Audit: Story = { parameters: { route: "/o/acme/admin/audit" } };
export const Plugins: Story = { parameters: { route: "/o/acme/admin/plugins" } };

/** Nothing installed: the empty card's Browse catalog is the one lead and the one way in, no Install picker beside it (A17, #1376). */
const pluginsEmpty = (viewport: string): Story => ({
  parameters: { route: "/o/acme/admin/plugins" },
  globals: { viewport: { value: viewport, isRotated: false } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await c.findByRole("heading", { name: "Nothing is installed" });
    await expect(c.queryByRole("button", { name: "Install" })).toBeNull();
    await expect(c.getAllByRole("link", { name: /Browse catalog/ })).toHaveLength(1);
    await oneEdge(canvasElement, /Browse catalog/);
  },
});
export const PluginsEmptyOneEdge = pluginsEmpty("wide1440");
export const PluginsEmptyOneEdgePhone = pluginsEmpty("phone");

const install = (id: string, enabled: boolean, health: { state: string; reason: string }) => ({ id, name: id, version: "1.2.0", enabled, provides: [], health, grants: [] });
/** One status column: a running plugin, one an operator switched off, one the breaker gave up on. */
const pluginsDisabled = (globals?: Story["globals"]): Story => ({
  parameters: {
    route: "/o/acme/admin/plugins",
    installs: [
      install("retro-board", true, { state: "healthy", reason: "" }),
      install("sprint-digest", false, { state: "disabled", reason: "an operator switched it off" }),
      install("jira-sync", false, { state: "disabled", reason: "it failed repeatedly, so calls to it are being refused until the cooldown expires" }),
    ],
  },
  globals,
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const status = async (name: string) => (await c.findByRole("cell", { name: new RegExp(`^${name}`) })).closest("tr")!.querySelectorAll("td")[2];
    await expect(await status("sprint-digest")).toHaveTextContent("Disabled — an operator switched it off");
    await expect(await status("jira-sync")).toHaveTextContent(/^Disabled — it failed repeatedly/);
  },
});
export const PluginsDisabled = pluginsDisabled();
export const PluginsDisabledDark = pluginsDisabled({ theme: "dark" });
export const PluginsDisabledPhone = pluginsDisabled(phone);
export const PluginsDisabledPhoneDark = pluginsDisabled({ ...phone, theme: "dark" });

export const Empty: Story = { parameters: { route: "/o/acme/admin/spaces", empty: true } };
export const WideAudit: Story = { ...Audit, globals: wide };
export const PhoneSpaces: Story = { ...Spaces, globals: phone };
export const PhoneMembers: Story = { globals: phone };
/** A claimed org that lets invites add people. */
export const InvitesAddToOrg: Story = {
  parameters: { invites: { invitesEnroll: true, selfService: false } },
  play: async ({ canvasElement }) => {
    // Org policy sits in its own row, never among the member filters.
    const select = await within(canvasElement).findByLabelText("Invite links add people to");
    await expect(select.closest(".tt-toolbar")).toBeNull();
    await expect(select.closest("[data-invite-policy]")).not.toBeNull();
  },
};
/** A claimed org whose invites seat people in their space only. */
export const InvitesSpaceOnly: Story = { parameters: { invites: { invitesEnroll: false, selfService: false } } };
/** A self-service org: invites always add people, so there is nothing to choose. */
export const InvitesSelfService: Story = { parameters: { invites: { invitesEnroll: false, selfService: true } } };
export const PhoneInvitesAddToOrg: Story = { ...InvitesAddToOrg, globals: phone };

const madeLink = { createdAt: "2026-12-07T09:00:00Z", createdBy: "Yolanda Pierce" };
/** A live org invite link: its age and maker, never the link itself. */
export const InviteLinkLive: Story = {
  parameters: { invites: { invitesEnroll: false, selfService: true }, link: madeLink },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(await c.findByRole("button", { name: "Replace link…" })).toBeTruthy();
    await expect(c.queryByRole("button", { name: "Make an org invite link" })).toBeNull();
  },
};
export const InviteLinkLivePhoneDark: Story = { ...InviteLinkLive, globals: { ...phone, theme: "dark" } };
/** The org stopped taking invites: the link is paused and can only be revoked. */
export const InviteLinkPaused: Story = { parameters: { link: madeLink } };

/** When starts newest first and flips on a press; the header says which way it runs. */
export const AuditSort: Story = {
  ...Audit,
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const when = await c.findByRole("columnheader", { name: /When/ });
    await expect(when.getAttribute("aria-sort")).toBe("descending");
    await userEvent.click(within(when).getByRole("button"));
    await expect(when.getAttribute("aria-sort")).toBe("ascending");
  },
};
