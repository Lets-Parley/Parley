import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, userEvent, within } from "storybook/test";
import { contrastOf, edgedControls, edgesAfterDismiss, oneEdge, probe } from "../test/oneEdge";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { JIRA_RETURN_KEY, JiraConnection, type JiraStatus } from "./JiraConnection";
import { SaveBar, type SaveState } from "./SaveBar";

const sites = [
  { id: "c1", name: "acme", url: "https://acme.atlassian.net" },
  { id: "c2", name: "acme-labs", url: "https://acme-labs.atlassian.net" },
];
const off: JiraStatus = { connected: false, sites: [], needsReconnect: false };
const connected: JiraStatus = { connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false };
const reconnect: JiraStatus = { connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: true };

function ProfileSave({ save, editable }: { save?: SaveState; editable?: boolean }) {
  const [dirty, setDirty] = useState(save !== undefined);
  return (
    <>
      {editable && (
        <button type="button" className="tt-btn" onClick={() => setDirty(true)}>
          Edit portrait
        </button>
      )}
      <SaveBar state={save ?? "idle"} dirty={dirty} name="Carrie Lawson" face="a-0052030" onDiscard={() => setDirty(false)} onSave={() => {}} />
    </>
  );
}

/** Seeds the status query per org, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  if (parameters.returning) sessionStorage.setItem(JIRA_RETURN_KEY, JSON.stringify({ org: "acme", at: Date.now(), tier: parameters.returningTier }));
  else sessionStorage.removeItem(JIRA_RETURN_KEY);
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  for (const [org, st] of Object.entries((parameters.status ?? {}) as Record<string, JiraStatus>)) qc.setQueryData(["jira", org], st);
  return (
    <QueryClientProvider client={qc}>
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s4)" }}>
        <div data-profile-page="">
          <Story />
          {/* The profile's real save bar: a pending change's Save leads. */}
          <MemoryRouter>
            <ProfileSave save={parameters.save} editable={parameters.editable} />
          </MemoryRouter>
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
    const disconnect = await within(canvasElement).findByRole("button", { name: "Disconnect" });
    await userEvent.click(disconnect);
    const dialog = await within(document.body).findByRole("dialog", { name: "Disconnect Jira?" });
    await expect(await edgesAfterDismiss(() => userEvent.click(within(dialog).getByRole("button", { name: "Cancel" })))).toEqual(["Reconnect Jira"]);
    await expect(edgedControls(document.body)[0]).toHaveAttribute("data-lead");
    await expect(disconnect).toHaveFocus();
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
const statusDown = (save: SaveState | undefined, label: RegExp, globals?: Story["globals"]): Story => ({
  // An org with no seeded status, so the check goes out and fails.
  args: { orgs: [{ slug: "down", name: "Down", role: "member" }] },
  parameters: { save },
  globals,
  beforeEach: failing,
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", { name: "Try again" });
    await oneEdge(canvasElement, label);
  },
});
export const StatusDownLeads = statusDown(undefined, /^Try again$/);
export const StatusDownBesideSave = statusDown("idle", /^Save$/);
export const StatusDownBesideSavePhoneDark = statusDown("idle", /^Save$/, { ...phone, theme: "dark" });
/** While the profile saves, the pending Save keeps the one edge: the view never drops to none (#1325). */
export const StatusDownWhileSaving = statusDown("saving", /^Saving…$/);
export const StatusDownWhileSavingDark = statusDown("saving", /^Saving…$/, { theme: "dark" });
/** A clean, disconnected profile: Connect Jira is the one lead; a pending Save outranks it. */
const notConnected = (save: SaveState | undefined, label: RegExp, globals?: Story["globals"]): Story => ({
  parameters: { save },
  globals,
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, label);
  },
});
export const NotConnectedLeads = notConnected(undefined, /^Connect Jira$/);
export const NotConnectedLeadsPhoneDark = notConnected(undefined, /^Connect Jira$/, { ...phone, theme: "dark" });
export const NotConnectedBesideSave = notConnected("idle", /^Save$/);

/** Unsaved name or face: Connect leaves the page for Atlassian, so it waits and says why. */
const blockedBySave = (globals?: Story["globals"]): Story => ({
  args: { blocked: "Save or discard your name and face first. Connecting leaves this page." },
  parameters: { save: "idle" },
  globals,
  play: async ({ canvasElement }) => {
    const connect = within(canvasElement).getByRole("button", { name: "Connect Jira" });
    await expect(connect).toHaveAttribute("aria-disabled", "true");
    await expect(connect).toHaveAccessibleDescription(/Connecting leaves this page\.$/);
    await oneEdge(canvasElement, /^Save$/);
  },
});
export const BlockedBySave = blockedBySave();
export const BlockedBySavePhoneDark = blockedBySave({ ...phone, theme: "dark" });

/** Connect Jira handing its lead to Save goes quiet in one step: fill and text snap together from rest to quiet, never a
 *  frame between, AA on every frame (#1325). */
const quietHandoff = (globals?: Story["globals"]): Story => ({
  parameters: { editable: true },
  globals,
  play: async ({ canvasElement }) => {
    const connect = within(canvasElement).getByRole("button", { name: "Connect Jira" });
    const look = () => ({ fill: getComputedStyle(connect).backgroundColor, ink: getComputedStyle(connect).color, ratio: contrastOf(connect) });
    const rest = look();
    const frames = new Promise<ReturnType<typeof look>[]>((resolve) =>
      document.addEventListener(
        "click",
        () => {
          const seen: ReturnType<typeof look>[] = [];
          const tick = () => (seen.push(look()), seen.length < 20 ? requestAnimationFrame(tick) : resolve(seen));
          requestAnimationFrame(tick);
        },
        { capture: true, once: true },
      ),
    );
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Edit portrait" }));
    const seen = await frames;
    // Quiet is the theme's own sunken fill and ink, not whatever the last frame happened to show.
    const quiet = { fill: probe(canvasElement, "backgroundColor", "var(--tt-sunken)"), ink: probe(canvasElement, "color", "var(--tt-ink)") };
    await expect(quiet.fill).not.toBe(rest.fill);
    // From the first frame that leaves rest, every frame is quiet: no frame between, no flicker back.
    const from = seen.findIndex((f) => f.fill !== rest.fill || f.ink !== rest.ink);
    for (const [i, f] of seen.entries()) {
      const want = i < from ? rest : quiet;
      await expect(want.fill === f.fill && want.ink === f.ink, `frame ${i} is ${i < from ? "at rest" : "quiet"}: ${f.fill} ${f.ink}`).toBe(true);
      await expect(f.ratio, `frame ${i}`).toBeGreaterThanOrEqual(4.5);
    }
    await oneEdge(canvasElement, /^Save$/, false);
  },
});
export const QuietHandoff = quietHandoff();
export const QuietHandoffDark = quietHandoff({ theme: "dark" });

/** Read-only grant: the write offer sits under the connected row. */
export const AllowWriting: Story = {
  parameters: { status: { acme: connected } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getByRole("button", { name: "Allow writing estimates" })).toHaveAccessibleDescription(/edit issues as you.*chooses Write to Jira.*may notify issue watchers/);
    await expect(c.getByText("Connected to Jira site acme")).toBeTruthy();
  },
};
export const AllowWritingNarrow: Story = { ...AllowWriting, globals: phone };
export const NeedsWriteReconnect: Story = {
  parameters: { status: { acme: { ...reconnect, canWrite: true } } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getByRole("button", { name: "Reconnect Jira" })).toHaveAccessibleDescription(/edit issues as you.*chooses Write to Jira.*may notify issue watchers/);
  },
};
export const WriteUpgradeDeclined: Story = {
  parameters: { status: { acme: connected }, returning: true, returningTier: "write" },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole("alert")).toHaveTextContent(/Writing estimates is still off/);
  },
};
/** Write-capable grant: no second offer. */
export const WritesEstimates: Story = {
  parameters: { status: { acme: { ...connected, canWrite: true } } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getByText("Parley can set the estimate field on Jira issues as you.")).toBeTruthy();
    await expect(c.queryByRole("button", { name: "Allow writing estimates" })).toBeNull();
  },
};
export const WritesEstimatesDark: Story = { ...WritesEstimates, globals: { theme: "dark" } };
