import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, within } from "storybook/test";
import { PluginPanels, type Panel } from "./PluginPanels";
import type { Envelope } from "../lib/api";

const env = { id: "s1", orgSlug: "acme", spaceSlug: "platform-team" } as Envelope;

/** Seeds the room's panel list, so a story makes no request. */
const providers: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData<Panel[]>(["plugin-panels", "s1"], parameters.panels);
  return (
    <QueryClientProvider client={qc}>
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 560 }}>
        <Story />
      </div>
    </QueryClientProvider>
  );
};

const meta = {
  component: PluginPanels,
  decorators: [providers],
  parameters: { focusCheck: "no-controls" },
  args: { env },
} satisfies Meta<typeof PluginPanels>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Only an install that asked for the panel slot is framed here; a toolbar-only one is not. */
export const Nested: Story = {
  parameters: {
    panels: [
      { name: "retro-notes", version: "1.2.0", grants: [] },
      { name: "export-tools", version: "0.4.0", grants: [], slots: ["toolbar"] },
    ],
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByRole("region")).toHaveLength(1);
    await expect(within(canvasElement).getByRole("region", { name: "retro-notes panel" })).toBeVisible();
  },
};
export const NestedDark: Story = { ...Nested, globals: { theme: "dark" } };
/** No plugins: nothing renders, so the sandbox stays off the page. */
export const NoPlugins: Story = {
  parameters: { panels: [] },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("iframe")).toBeNull();
  },
};
export const NoPluginsDark: Story = { ...NoPlugins, globals: { theme: "dark" } };
