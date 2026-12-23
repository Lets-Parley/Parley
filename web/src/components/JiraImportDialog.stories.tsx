import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { JiraImportDialog } from "./JiraImportDialog";
import { dialogLeads } from "../test/oneEdge";

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers }));

const tabletop: Decorator = (Story, { parameters }) => {
  window.fetch = (parameters.fetch ?? answer(200, {
    issues: [
      { key: "PLAT-412", summary: "Rate-limit the join endpoint" },
      { key: "PLAT-413", summary: "Show who is still voting" },
    ],
    nextPageToken: "", siteBinding: "first-site",
  })) as typeof fetch;
  return (
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh" }}>
      <Story />
    </div>
  );
};

const meta = {
  component: JiraImportDialog,
  decorators: [tabletop],
  args: { sessionId: "sess-1", onClose: fn(), onImported: fn() },
} satisfies Meta<typeof JiraImportDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

const search = async (body: HTMLElement) => {
  const page = within(body);
  await userEvent.type(page.getByLabelText("Find issues"), "project = PLAT");
  await userEvent.click(page.getByRole("button", { name: "Search" }));
  return page;
};

export const Empty: Story = {};
export const Results: Story = {
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole("checkbox", { name: /PLAT-412/ }));
    await expect(page.getByRole("button", { name: "Import 1" })).toBeEnabled();
  },
};
export const ResultsDark: Story = { ...Results, globals: { theme: "dark" } };
/** The header box: one row chosen of several shows the mixed mark; a press completes the list. */
export const SelectAllPartial: Story = {
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole("checkbox", { name: /PLAT-412/ }));
    const all = page.getByRole("checkbox", { name: "Select all" }) as HTMLInputElement;
    await expect(all.indeterminate).toBe(true);
    await expect(all).not.toBeChecked();
    await userEvent.click(all);
    await expect(all).toBeChecked();
    await expect(page.getByRole("button", { name: /^Import \d+$/ })).toHaveTextContent(`Import ${page.getAllByRole("checkbox", { name: /PLAT-/ }).length}`);
  },
};
export const SelectAllPartialDark: Story = { ...SelectAllPartial, globals: { theme: "dark" } };
export const Reconnect: Story = {
  parameters: { fetch: answer(401, { error: "reconnect Jira", reconnect: true }) },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await expect(await page.findByRole("link", { name: "profile (opens a new tab)" })).toBeVisible();
  },
};
export const RateLimited: Story = {
  parameters: { fetch: answer(429, { error: "Jira is busy, try again shortly" }, { "Retry-After": "7" }) },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await expect(await page.findByText("Jira is busy. Try again in 7 seconds.")).toBeVisible();
  },
};

const many = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `PLAT-${i + 1}`, summary: `Story number ${i + 1}` }));
/** Search answers with `found`; import answers with `imported`. */
const route = (found: unknown, imported: [number, unknown]) => (input: RequestInfo | URL) =>
  String(input).endsWith("/import") ? answer(imported[0], imported[1])() : answer(200, found)();
const chooseAll = async (page: ReturnType<typeof within>) => {
  for (const b of await page.findAllByRole("checkbox", { name: /PLAT-/ })) if (!(b as HTMLInputElement).disabled) await userEvent.click(b);
};

export const NoResults: Story = {
  parameters: { fetch: answer(200, { issues: [], nextPageToken: "", siteBinding: "first-site", missing: [] }) },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await expect(await page.findByText("No issues found")).toBeVisible();
  },
};
export const Searching: Story = {
  parameters: { fetch: () => new Promise(() => {}), focusCheck: "no-controls" },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await expect(await page.findByRole("button", { name: "Searching…" })).toBeDisabled();
  },
};
export const AtCap: Story = {
  parameters: { fetch: answer(200, { issues: many(52), nextPageToken: "", siteBinding: "first-site" }) },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await chooseAll(page);
    await expect(page.getByText(/50 selected \(max 50\)/)).toBeVisible();
  },
};
export const LimitExceeded: Story = {
  parameters: { fetch: route({ issues: many(3), nextPageToken: "", siteBinding: "first-site" }, [409, { error: "only 1 more stories fit", fit: 1 }]) },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await chooseAll(page);
    await userEvent.click(page.getByRole("button", { name: "Import 3" }));
    await expect(await page.findByText("Only 1 more story fits in this room. Choose fewer issues.")).toBeVisible();
  },
};
export const PartialSkipMissing: Story = {
  parameters: { fetch: route({ issues: many(3), nextPageToken: "", siteBinding: "first-site" }, [200, { imported: 1, skipped: ["PLAT-2"], missing: ["PLAT-3"] }]) },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await chooseAll(page);
    await userEvent.click(page.getByRole("button", { name: "Import 3" }));
    await expect(await page.findByText("PLAT-3")).toBeVisible();
  },
};
export const Importing: Story = {
  parameters: { fetch: (input: RequestInfo | URL) => (String(input).endsWith("/import") ? new Promise(() => {}) : answer(200, { issues: many(2), nextPageToken: "", siteBinding: "first-site" })()), focusCheck: "no-controls" },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await chooseAll(page);
    await userEvent.click(page.getByRole("button", { name: "Import 2" }));
    await expect(await page.findByRole("button", { name: "Importing…" })).toBeDisabled();
  },
};
export const ErrorState: Story = {
  name: "Error",
  parameters: { fetch: answer(502, { error: "Jira did not answer" }) },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await expect(await page.findByRole("alert")).toBeVisible();
  },
};
export const Narrow: Story = {
  ...Results,
  globals: { viewport: { value: "phone" } },
  parameters: { viewport: { options: { phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } },
};

/** Import is the dialog's one lead, before and after anything is chosen. */
const [importPhone, importWide] = dialogLeads(/^Import/);
export const LeadImportPhone: Story = importPhone;
export const LeadImportWide: Story = importWide;
const [chosenPhone, chosenWide] = dialogLeads(/^Import 1$/, async (body) => {
  const page = await search(body);
  await userEvent.click(await page.findByRole("checkbox", { name: /PLAT-412/ }));
});
export const LeadImportChosenPhone: Story = chosenPhone;
export const LeadImportChosenWide: Story = chosenWide;

/** After an import, Done is the dialog's one lead. */
const imported = dialogLeads(/^Done$/, async (body) => {
  const page = await search(body);
  await userEvent.click(await page.findByRole("checkbox", { name: /PLAT-412/ }));
  window.fetch = (async () => new Response(JSON.stringify({ imported: 1, skipped: ["PLAT-413"], missing: [] }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  await userEvent.click(page.getByRole("button", { name: "Import 1" }));
  await page.findByText(/Imported 1 story/);
});
export const LeadDonePhone: Story = imported[0];
export const LeadDoneWide: Story = imported[1];

/** Words typed with no Search press: results appear after the pause. */
export const LiveResults: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.type(page.getByLabelText("Find issues"), "rate limit");
    await expect(await page.findByText("2 issues found", {}, { timeout: 3000 })).toBeVisible();
  },
};
