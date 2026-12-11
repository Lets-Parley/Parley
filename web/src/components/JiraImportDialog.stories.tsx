import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import { expect, fn, userEvent, within } from "storybook/test";
import { JiraImportDialog } from "./JiraImportDialog";

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers }));

const tabletop: Decorator = (Story, { parameters }) => {
  window.fetch = (parameters.fetch ?? answer(200, {
    issues: [
      { key: "PLAT-412", summary: "Rate-limit the join endpoint" },
      { key: "PLAT-413", summary: "Show who is still voting" },
    ],
    nextPageToken: "",
  })) as typeof fetch;
  return (
    <MemoryRouter>
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh" }}>
        <Story />
      </div>
    </MemoryRouter>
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
  await userEvent.type(page.getByLabelText("JQL search"), "project = PLAT");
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
export const Reconnect: Story = {
  parameters: { fetch: answer(401, { error: "reconnect Jira", reconnect: true }) },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await expect(await page.findByRole("link", { name: "Reconnect Jira" })).toBeVisible();
  },
};
export const RateLimited: Story = {
  parameters: { fetch: answer(429, { error: "Jira is busy, try again shortly" }, { "Retry-After": "7" }) },
  play: async ({ canvasElement }) => {
    const page = await search(canvasElement.ownerDocument.body);
    await expect(await page.findByText("Jira is busy. Try again in 7 seconds.")).toBeVisible();
  },
};
