import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, userEvent, within } from "storybook/test";
import { edgedControls, edgesAfterDismiss, oneEdge } from "../test/oneEdge";
import { JIRA_RETURN_KEY, JiraConnection, type JiraStatus } from "./JiraConnection";

const sites = [
  { id: "c1", name: "acme", url: "https://acme.atlassian.net" },
  { id: "c2", name: "acme-labs", url: "https://acme-labs.atlassian.net" },
];
const off: JiraStatus = { connected: false, sites: [], needsReconnect: false };
const connected: JiraStatus = { connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false };
const reconnect: JiraStatus = { connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: true };

/** Seeds the status query per org, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  if (parameters.returning) sessionStorage.setItem(JIRA_RETURN_KEY, JSON.stringify({ org: "acme", at: Date.now() }));
  else sessionStorage.removeItem(JIRA_RETURN_KEY);
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  for (const [org, st] of Object.entries((parameters.status ?? {}) as Record<string, JiraStatus>)) qc.setQueryData(["jira", org], st);
  return (
    <QueryClientProvider client={qc}>
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s4)" }}>
        <div data-profile-page="">
          <Story />
          {/* A pending profile change: the page's Save leads. */}
          {parameters.dirty && (
            <div data-savebar="">
              <button type="button" data-lead="" className="tt-btn tt-btn-piece">
                Save
              </button>
            </div>
          )}
        </div>
      </div>
    </QueryClientProvider>
  );
};

const meta = {
  component: JiraConnection,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    status: { acme: off },
    viewport: { options: { desktop: { name: "Desktop 1440", styles: { width: "1440px", height: "900px" }, type: "desktop" }, phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } },
  },
  args: { orgs: [{ slug: "acme", name: "Acme", role: "member" }] },
} satisfies Meta<typeof JiraConnection>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NotConnected: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("button", { name: "Connect Jira" })).toBeVisible();
  },
};
export const NotConnectedDark: Story = { globals: { theme: "dark" } };
export const Connecting: Story = {
  // Every control is disabled while the page leaves for Atlassian.
  parameters: { focusCheck: "no-controls" },
  play: async ({ canvasElement }) => {
    // The POST never answers, so the button stays in its leaving state.
    window.fetch = () => new Promise(() => {});
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Connect Jira" }));
    await expect(await within(canvasElement).findByRole("button", { name: "Connecting…" })).toBeDisabled();
  },
};
export const ConnectError: Story = {
  name: "Error",
  parameters: { returning: true },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole("alert")).toHaveTextContent(/Jira admin/);
  },
};
export const Connected: Story = { parameters: { status: { acme: connected } } };
export const ConnectedDark: Story = { ...Connected, globals: { theme: "dark" } };
export const ChooseSite: Story = { parameters: { status: { acme: { connected: true, sites, needsReconnect: false } } } };
export const NoSites: Story = { parameters: { status: { acme: { connected: true, sites: [], needsReconnect: false } } } };
export const NeedsReconnect: Story = { parameters: { status: { acme: reconnect } } };
export const NeedsReconnectDark: Story = { ...NeedsReconnect, globals: { theme: "dark" } };
export const MultiOrg: Story = {
  args: {
    orgs: [
      { slug: "acme", name: "Acme", role: "member" },
      { slug: "guild", name: "Platform Guild", role: "admin" },
    ],
  },
  parameters: { status: { acme: connected, guild: off } },
};
const desktop = { viewport: { value: "desktop", isRotated: false } };
const phone = { viewport: { value: "phone", isRotated: false } };
export const Narrow: Story = { ...NeedsReconnect, globals: phone };
export const NarrowMultiOrg: Story = { ...MultiOrg, globals: phone };
export const NarrowChooseSite: Story = { ...ChooseSite, globals: phone };
export const NarrowError: Story = { ...ConnectError, name: "Narrow error", globals: phone };

/** Disconnect asks first: Reconnect Jira's go edge drops at once, and the dialog's action is the one edge on the page. */
const confirmDisconnect = (globals: Story["globals"]): Story => ({
  ...NeedsReconnect,
  globals,
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Disconnect" }));
    const dialog = await within(document.body).findByRole("dialog", { name: "Disconnect Jira?" });
    await expect(edgedControls(document.body).map((b) => b.textContent)).toHaveLength(1);
    await expect(edgedControls(document.body)[0]).toHaveAttribute("data-lead");
    await expect(dialog.contains(edgedControls(document.body)[0])).toBe(true);
    await oneEdge(document.body, /^Disconnect$/, [/Close/, /Cancel/, /^Disconnect$/]);
  },
});
export const ConfirmDisconnect: Story = confirmDisconnect(undefined);
export const ConfirmDisconnectDark: Story = confirmDisconnect({ theme: "dark" });
export const ConfirmDisconnectPhone: Story = confirmDisconnect(phone);
export const ConfirmDisconnectPhoneDark: Story = confirmDisconnect({ ...phone, theme: "dark" });
export const ConfirmDisconnectDesktop: Story = confirmDisconnect(desktop);
export const ConfirmDisconnectDesktopDark: Story = confirmDisconnect({ ...desktop, theme: "dark" });

/** Cancel puts Reconnect Jira back as the one lead, at full strength on the first frame. */
const cancelDisconnect = (globals: Story["globals"]): Story => ({
  ...NeedsReconnect,
  globals,
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Disconnect" }));
    const dialog = await within(document.body).findByRole("dialog", { name: "Disconnect Jira?" });
    await expect(await edgesAfterDismiss(() => userEvent.click(within(dialog).getByRole("button", { name: "Cancel" })))).toEqual(["Reconnect Jira"]);
    await expect(edgedControls(document.body)[0]).toHaveAttribute("data-lead");
  },
});
export const CancelDisconnect: Story = cancelDisconnect(undefined);
export const CancelDisconnectDesktop: Story = cancelDisconnect(desktop);
export const CancelDisconnectPhoneDark: Story = cancelDisconnect({ ...phone, theme: "dark" });

/** The status check fails: Try again is the one lead on a clean profile, and goes quiet beside a pending Save (#1315). */
const failing: Story["beforeEach"] = () => {
  const real = window.fetch;
  window.fetch = async () => new Response("{}", { status: 500 });
  return () => void (window.fetch = real);
};
const statusDown = (dirty: boolean, label: RegExp, globals?: Story["globals"]): Story => ({
  // An org with no seeded status, so the check goes out and fails.
  args: { orgs: [{ slug: "down", name: "Down", role: "member" }] },
  parameters: { dirty },
  globals,
  beforeEach: failing,
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", { name: "Try again" });
    await oneEdge(canvasElement, label);
  },
});
export const StatusDownLeads = statusDown(false, /^Try again$/);
export const StatusDownBesideSave = statusDown(true, /^Save$/);
export const StatusDownBesideSavePhoneDark = statusDown(true, /^Save$/, { ...phone, theme: "dark" });
/** A clean, disconnected profile: Connect Jira is the one lead; a pending Save outranks it. */
const notConnected = (dirty: boolean, label: RegExp, globals?: Story["globals"]): Story => ({
  parameters: { dirty },
  globals,
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, label);
  },
});
export const NotConnectedLeads = notConnected(false, /^Connect Jira$/);
export const NotConnectedLeadsPhoneDark = notConnected(false, /^Connect Jira$/, { ...phone, theme: "dark" });
export const NotConnectedBesideSave = notConnected(true, /^Save$/);
