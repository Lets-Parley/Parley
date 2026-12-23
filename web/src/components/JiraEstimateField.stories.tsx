import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, within } from "storybook/test";
import { JiraEstimateField, type JiraEstimateFieldView } from "./JiraEstimateField";

const fields = [
  { id: "customfield_10016", name: "Story point estimate" },
  { id: "customfield_10026", name: "Story Points" },
];
const site = "11111111-1111-4111-8111-111111111111";

/** Seeds the field query, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["jira-estimate-field", "acme", "platform"], parameters.view as JiraEstimateFieldView);
  return (
    <QueryClientProvider client={qc}>
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s4)" }}>
        <div className="tt-card"><Story /></div>
      </div>
    </QueryClientProvider>
  );
};

const meta = {
  component: JiraEstimateField,
  decorators: [providers],
  args: { org: "acme", slug: "platform" },
} satisfies Meta<typeof JiraEstimateField>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The owner has no Jira connection: nothing to pick from. */
export const NoConnection: Story = {
  parameters: { focusCheck: "no-controls", view: { cloudId: null, fieldId: null, siteId: "", fields: [] } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/Connect Jira from your profile/)).toBeInTheDocument();
  },
};

/** Connected, nothing chosen yet: each field shows its name and id. */
export const Choosing: Story = {
  parameters: { view: { cloudId: null, fieldId: null, siteId: site, fields } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("option", { name: "Story Points (customfield_10026)" })).toBeInTheDocument();
  },
};

/** A field is saved for this space. */
export const Saved: Story = {
  parameters: { view: { cloudId: site, fieldId: "customfield_10016", siteId: site, fields } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("combobox")).toHaveValue("customfield_10016");
  },
};

export const LongFieldAndSiteNames: Story = {
  parameters: {
    view: {
      cloudId: site,
      fieldId: fields[0].id,
      siteId: site,
      savedSiteName: "acme-platform-engineering-portfolio-production.atlassian.net",
      fields: [{ ...fields[0], name: "PlatformEngineeringPortfolioTeamStoryPointEstimate" }],
    },
  },
};

/** Saved for a site other than the one the owner's connection uses now. */
export const OtherSite: Story = {
  parameters: { view: { cloudId: "22222222-2222-4222-8222-222222222222", fieldId: "customfield_10099", siteId: site, fields } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/saved for another Jira site/)).toBeInTheDocument();
  },
};

/** Saved, but the owner has no Jira connection now. */
export const DisconnectedWithSaved: Story = {
  parameters: { view: { cloudId: site, fieldId: "customfield_10016", siteId: "", savedSiteName: "", fields: [] } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/no longer connected/)).toBeInTheDocument();
    await expect(within(canvasElement).getByRole("button", { name: "Clear" })).toBeEnabled();
  },
};

/** Jira asks the owner to reconnect: the saved field and Clear stay. */
export const NeedsReconnect: Story = {
  parameters: { view: { cloudId: site, fieldId: "customfield_10016", siteId: site, jiraError: "reconnect", fields: [] } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/Reconnect Jira from your profile/)).toBeInTheDocument();
    await expect(within(canvasElement).getByRole("button", { name: "Clear" })).toBeEnabled();
  },
};
