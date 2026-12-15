import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import type { Story as Row } from "../lib/api";
import { edgedControls } from "../test/oneEdge";
import { JiraWrite, type JiraWriteResult } from "./JiraWrite";

const row = (id: string, ref: string, estimate: string): Row =>
  ({ id, ref, title: ref, notes: "", position: 1, estimate, status: "estimated", votedUserIds: [] }) as Row;
const stories = [row("s1", "PLAT-412", "8"), row("s2", "PLAT-413", "?")];

/** Seeds a connected status and answers the write with the story's outcome. */
const providers: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["jira", "acme"], { connected: parameters.connected ?? true, sites: [], needsReconnect: false });
  const result = parameters.result as Omit<JiraWriteResult, "storyId">;
  const status = (parameters.status as number | undefined) ?? 200;
  const answer = status === 200 ? { results: [{ storyId: "s1", ...result }] } : result;
  window.fetch = (() => Promise.resolve(new Response(JSON.stringify(answer), { status }))) as typeof fetch;
  return (
    <QueryClientProvider client={qc}><MemoryRouter>
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s4)" }}>
        <Story />
      </div>
    </MemoryRouter></QueryClientProvider>
  );
};

const meta = {
  component: JiraWrite,
  decorators: [providers],
  args: { sessionId: "sess-1", orgSlug: "acme", spaceSlug: "team", stories },
} satisfies Meta<typeof JiraWrite>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the disclosure, writes PLAT-412, and finds the outcome's text. */
const outcome = (text: string): Story["play"] => async ({ canvasElement }) => {
  const page = within(canvasElement);
  await userEvent.click(page.getByText("Write to Jira", { selector: "summary" }));
  await userEvent.click(page.getByRole("button", { name: "Write to Jira: 8 for PLAT-412" }));
  await expect(await page.findByText(text)).toBeTruthy();
  // Quiet: no control here wears the lead's edge.
  await expect(edgedControls(canvasElement)).toHaveLength(0);
};

export const Closed: Story = {
  parameters: { result: { outcome: "written" } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("Write to Jira", { selector: "summary" }).closest("details")).not.toHaveAttribute("open");
    await expect(edgedControls(canvasElement)).toHaveLength(0);
  },
};
export const Written: Story = { parameters: { result: { outcome: "written", key: "PLAT-412" } }, play: outcome("Written to PLAT-412") };
export const Replaced: Story = { parameters: { result: { outcome: "replaced", key: "PLAT-412" } }, play: outcome("Replaced in PLAT-412") };
export const Conflict: Story = { parameters: { result: { outcome: "conflict", current: 5, key: "PLAT-412" } }, play: outcome("Replace Jira's 5 with 8?") };
export const NeedsConfirm: Story = {
  parameters: { result: { outcome: "needs_confirm", key: "PLAT-412", summary: "Rate-limit the join endpoint" } },
  play: outcome("Write 8 to PLAT-412 'Rate-limit the join endpoint'?"),
};
export const Refused: Story = { parameters: { result: { outcome: "refused", reason: "not a number" } }, play: outcome("Not written: not a number") };
export const TryAgain: Story = { parameters: { result: { outcome: "try_again" } }, play: outcome("Jira is busy. Try again shortly.") };
export const NotApplied: Story = { parameters: { result: { outcome: "not_applied", current: 3 } }, play: outcome("Jira kept 3, not 8") };
export const Later: Story = {
  parameters: { result: { outcome: "later", reason: "time" } },
  play: async (ctx) => {
    await outcome("Not written yet")!(ctx as never);
    await expect(within(ctx.canvasElement).getByRole("button", { name: "Write the rest" })).toBeTruthy();
  },
};
export const NoField: Story = {
  parameters: { status: 409, result: { error: "x", reason: "noField" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary" }));
    await userEvent.click(page.getByRole("button", { name: "Write saved estimates" }));
    await expect(await page.findByRole("link", { name: "Space settings › Integrations" })).toHaveAttribute("href", "/o/acme/s/team/settings#integrations");
  },
};
export const NotConnected: Story = {
  parameters: { connected: false, result: { outcome: "written" } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("link", { name: "Connect Jira" })).toHaveAttribute("href", "/profile");
  },
};
