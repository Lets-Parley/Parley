import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { PluginsPage } from "./PluginsPage";
import { ToastProvider } from "../lib/ui";
import { uninstallThemePack, useThemePack } from "../lib/theme";
import beacon from "../themes/beacon.theme.json";

/** App.tsx keeps the applied pack in step with the page; a story has no App. */
function PackHost() {
  useThemePack();
  return null;
}

const providers: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["plugins", "acme"], { hostRunning: true, installs: parameters.installs ?? [], changes: [] });
  qc.setQueryData(["plugin-settings", "/api/orgs/acme/admin/plugins/reporter/settings", "1.0.0"], { schema: null, values: {}, secrets: {} });
  return (
    <QueryClientProvider client={qc}>
      <PackHost />
      <MemoryRouter initialEntries={["/o/acme/admin/plugins"]}>
        <ToastProvider>
          <Routes>
            <Route path="/o/:org/admin/plugins" element={<Story />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: PluginsPage,
  decorators: [providers],
  parameters: { layout: "fullscreen" },
  beforeEach: () => {
    uninstallThemePack();
    return uninstallThemePack;
  },
} satisfies Meta<typeof PluginsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };

const root = () => document.querySelector<HTMLElement>('[data-world="tabletop"][data-admin]')!;
const token = (name: string, el: Element = root()) => getComputedStyle(el).getPropertyValue(name).trim().toUpperCase();

/** Applies Beacon through the panel, reads what the page resolves to, resets, and applies it again for the axe pass. */
async function applyAndReset(canvasElement: HTMLElement, mode: "light" | "dark", builtInGround: string) {
  const c = within(canvasElement);
  const palette = beacon.modes[mode];
  const apply = async () => {
    const file = new File([JSON.stringify(beacon)], "beacon.theme.json", { type: "application/json" });
    await userEvent.upload(await c.findByLabelText(/Theme pack file/), file);
    await userEvent.click(await c.findByRole("button", { name: "Apply in this browser" }));
  };
  await expect(token("--tt-ground")).toBe(builtInGround);
  const ring = token("--tt-focus-ring");

  await apply();
  await waitFor(() => expect(token("--tt-ground")).toBe(palette.ground));
  await expect(token("--tt-felt")).toBe(palette.felt);
  await expect(token("--color-felt", document.documentElement)).toBe(palette.ground);
  // A token built from others follows, and so does a root mounted after the pack.
  await expect(token("--tt-focus-ring")).toContain(palette.focus);
  const late = document.createElement("div");
  late.dataset.world = "tabletop";
  late.style.background = "var(--tt-ground)";
  document.body.append(late);
  const probe = document.createElement("div");
  probe.style.background = palette.ground;
  document.body.append(probe);
  await expect(getComputedStyle(late).backgroundColor).toBe(getComputedStyle(probe).backgroundColor);
  late.remove();
  probe.remove();

  await userEvent.click(c.getByRole("button", { name: "Reset" }));
  await waitFor(() => expect(token("--tt-ground")).toBe(builtInGround));
  await expect(token("--tt-focus-ring")).toBe(ring);
  await apply();
}

/** Applying a pack restyles the page and Reset restores it, in the pinned light and dark themes. */
export const PackApplied: Story = {
  play: ({ canvasElement, globals }) =>
    globals.theme === "dark" ? applyAndReset(canvasElement, "dark", "#101216") : applyAndReset(canvasElement, "light", "#F3F4F6"),
};

const choose = async (canvasElement: HTMLElement, pack: object) =>
  userEvent.upload(
    await within(canvasElement).findByLabelText(/Theme pack file/),
    new File([JSON.stringify(pack)], "my.theme.json", { type: "application/json" }),
  );

/** A pack with gray text: what is hard to see is listed, and Apply waits for the checkbox. */
export const PackFailsGate: Story = {
  play: async ({ canvasElement }) => {
    const gray = { "ink-soft": "#808080", "line-strong": "#808080" };
    const modes = { light: { ...beacon.modes.light, ...gray }, dark: { ...beacon.modes.dark, ...gray } };
    await choose(canvasElement, { ...beacon, modes });
    const c = within(canvasElement);
    await expect(await c.findByRole("alert")).toHaveTextContent(/too close together in \d+ places/);
    await expect(c.getByRole("button", { name: "Apply in this browser" })).toBeDisabled();
  },
};

/** A pack written for the first manifest version. */
export const PackVersionOne: Story = {
  play: async ({ canvasElement }) => {
    await choose(canvasElement, { ...beacon, manifest: 1 });
    await expect(await within(canvasElement).findByRole("alert")).toHaveTextContent(/older version of Parley/);
  },
};

/** White for every color: the reset, its words and its focus ring still show. The rest is unreadable on purpose, so axe is off. */
export const HostilePack: Story = {
  parameters: { a11y: { test: "off" } },
  play: async ({ canvasElement }) => {
    const white = Object.fromEntries(Object.keys(beacon.modes.light).map((t) => [t, "#FFFFFF"]));
    await choose(canvasElement, { ...beacon, name: "Blank", modes: { light: white, dark: white } });
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("checkbox"));
    await userEvent.click(c.getByRole("button", { name: "Apply in this browser" }));
    // Focus is on the panel's heading; the guide link comes before the reset.
    await userEvent.tab();
    await userEvent.tab();
    const reset = c.getByRole("button", { name: "Reset" });
    await expect(reset).toHaveFocus();
    const ring = getComputedStyle(reset);
    await expect([ring.outlineStyle, ring.outlineWidth, ring.outlineColor, ring.boxShadow]).toEqual(["solid", "3px", "rgb(17, 17, 17)", "none"]);
  },
};

/** Every `prefers-color-scheme: dark` block in the page's stylesheets. */
function darkBlocks(rules: CSSRuleList): CSSMediaRule[] {
  return [...rules].flatMap((r) =>
    r instanceof CSSMediaRule && r.conditionText === "(prefers-color-scheme: dark)" ? [r] : r instanceof CSSGroupingRule ? darkBlocks(r.cssRules) : [],
  );
}

/** The other dark path: nothing pinned, and the system asking for dark. */
export const PackAppliedSystemDark: Story = {
  beforeEach: () => {
    const real = window.matchMedia;
    window.matchMedia = (q) => real.call(window, q === "(prefers-color-scheme: dark)" ? "all" : q);
    const blocks = [...document.styleSheets].flatMap((s) => darkBlocks(s.cssRules));
    for (const b of blocks) b.media.mediaText = "all";
    return () => {
      window.matchMedia = real;
      for (const b of blocks) b.media.mediaText = "(prefers-color-scheme: dark)";
    };
  },
  play: async ({ canvasElement }) => {
    document.documentElement.removeAttribute("data-theme");
    await applyAndReset(canvasElement, "dark", "#101216");
  },
};

export const OpenPlugin: Story = {
  parameters: {
    installs: [{
      id: "reporter", name: "reporter", version: "1.0.0", enabled: false, provides: [], grants: [],
      health: { state: "disabled", reason: "" },
      pending: { revision: "pending", version: "1.1.0", added: [], removed: [], grants: [] },
    }],
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const badge = page.getByText("Disabled");
    await userEvent.click(page.getByRole("button", { name: "Manage reporter" }));
    const dialog = await within(document.body).findByRole("dialog", { name: "reporter" });
    await expect(getComputedStyle(badge).backgroundColor).not.toBe(getComputedStyle(badge.closest("td")!).backgroundColor);
    await expect(within(dialog).getByRole("heading", { level: 3, name: /Version 1.1.0/ })).toBeVisible();
  },
};
