import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, within } from "storybook/test";
import { PluginChrome } from "./PluginChrome";
import type { Panel } from "./PluginPanels";

const panels: Panel[] = [
  { name: "retro-notes", version: "1.2.0", grants: [], slots: ["panel"] },
  { name: "export-tools", version: "0.4.0", grants: [], slots: ["toolbar", "export-menu"] },
  { name: "org-links", version: "2.0.1", grants: [], slots: ["nav"] },
];

/** Seeds the org's chrome list, so a story makes no request. */
const providers: Decorator = (Story) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData<Panel[]>(["plugin-panels-org", "acme"], panels);
  qc.setQueryData<Panel[]>(["plugin-panels-org", "guild"], [{ name: "export-tools", version: "0.4.0", grants: [], slots: ["toolbar"] }]);
  return (
    <QueryClientProvider client={qc}>
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 390 }}>
        <Story />
      </div>
    </QueryClientProvider>
  );
};

const meta = {
  component: PluginChrome,
  decorators: [providers],
  parameters: { focusCheck: "no-controls" },
  args: { orgSlug: "acme", slot: "toolbar" },
} satisfies Meta<typeof PluginChrome>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each slot draws only the installs that declared it. */
export const Toolbar: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("region", { name: "export-tools toolbar" })).toBeVisible();
    await expect(within(canvasElement).queryByRole("region", { name: /org-links/ })).toBeNull();
  },
};
export const ToolbarDark: Story = { ...Toolbar, globals: { theme: "dark" } };
export const Nav: Story = {
  args: { slot: "nav" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("region", { name: "org-links nav" })).toBeVisible();
  },
};
export const NavDark: Story = { ...Nav, globals: { theme: "dark" } };
export const ExportMenu: Story = { args: { slot: "export-menu" } };
export const ExportMenuDark: Story = { ...ExportMenu, globals: { theme: "dark" } };
/** The guild's one install declares only the toolbar: asked for the nav, nothing renders. */
export const Empty: Story = {
  args: { orgSlug: "guild", slot: "nav" },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("iframe")).toBeNull();
  },
};
export const EmptyDark: Story = { ...Empty, globals: { theme: "dark" } };
