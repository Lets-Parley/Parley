import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, within } from "storybook/test";
import { JiraConnection, type JiraStatus } from "./JiraConnection";

const sites = [
  { id: "c1", name: "acme", url: "https://acme.atlassian.net" },
  { id: "c2", name: "acme-labs", url: "https://acme-labs.atlassian.net" },
];

/** Seeds the status query, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["jira", "acme"], parameters.status as JiraStatus);
  return (
    <QueryClientProvider client={qc}>
      <div data-world="tabletop" data-profile-page="" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s4)" }}>
        <Story />
      </div>
    </QueryClientProvider>
  );
};

const meta = {
  component: JiraConnection,
  decorators: [providers],
  parameters: { layout: "fullscreen", status: { connected: false, sites: [], needsReconnect: false } },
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
export const Connected: Story = { parameters: { status: { connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false } } };
export const ChooseSite: Story = { parameters: { status: { connected: true, sites, needsReconnect: false } } };
export const NeedsReconnect: Story = { parameters: { status: { connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: true } } };
