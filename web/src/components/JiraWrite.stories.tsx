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
        {/* The queue's card, at the queue's width: where the facilitator meets it. */}
        <div className="tt-card flex flex-col gap-2 p-3.5" style={{ maxWidth: 340 }}>
          <Story />
        </div>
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

/** Opens the disclosure, writes PLAT-412 from its row, and finds the outcome's text. */
const outcome = (text: string | RegExp): Story["play"] => async ({ canvasElement }) => {
  const page = within(canvasElement);
  await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
  await userEvent.click(page.getByRole("button", { name: "Write 8 to PLAT-412" }));
  await expect(await page.findByText(text)).toBeTruthy();
  // Quiet: no control here wears the lead's edge.
  await expect(edgedControls(canvasElement)).toHaveLength(0);
};
const phone = { viewport: { value: "phone", isRotated: false } };
const dark = { theme: "dark" };

export const Closed: Story = {
  parameters: { result: { outcome: "written" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByText("Write to Jira", { selector: "summary *" }).closest("details")).not.toHaveAttribute("open");
    await expect(page.getByText("2 estimates")).toBeTruthy();
    await expect(edgedControls(canvasElement)).toHaveLength(0);
  },
};
export const Open: Story = {
  parameters: { result: { outcome: "written" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await expect(page.getByRole("button", { name: "Write 2 estimates" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Write 8 to PLAT-412" })).toBeVisible();
    await expect(edgedControls(canvasElement)).toHaveLength(0);
  },
};
export const OpenNarrow: Story = { ...Open, globals: phone };
export const OpenDark: Story = { ...Open, globals: dark };
export const Written: Story = {
  parameters: { result: { outcome: "written", key: "PLAT-412" } },
  play: async (ctx) => {
    await outcome("Written")!(ctx as never);
    // One left with its own Write: no second button for it.
    await expect(within(ctx.canvasElement).queryByRole("button", { name: /^Write the other/ })).toBeNull();
    await expect(within(ctx.canvasElement).getByText("1 of 2 written")).toBeTruthy();
  },
};
export const WrittenDark: Story = { ...Written, globals: dark };
export const WrittenMoved: Story = { parameters: { result: { outcome: "written", key: "PLAT-500" } }, play: outcome("Written to PLAT-500") };
export const Replaced: Story = { parameters: { result: { outcome: "replaced", key: "PLAT-412" } }, play: outcome("Replaced") };
export const Conflict: Story = { parameters: { result: { outcome: "conflict", current: 5, key: "PLAT-412" } }, play: outcome("Replace with 8") };
export const ConflictNarrow: Story = { ...Conflict, globals: phone };
export const ConflictDark: Story = { ...Conflict, globals: dark };
export const NeedsConfirm: Story = {
  parameters: { result: { outcome: "needs_confirm", key: "PLAT-412", summary: "Rate-limit the join endpoint" } },
  play: async (ctx) => {
    await outcome("Rate-limit the join endpoint")!(ctx as never);
    await expect(within(ctx.canvasElement).getByRole("button", { name: "Write 8 to PLAT-412" })).toBeTruthy();
  },
};
export const NeedsConfirmNarrow: Story = { ...NeedsConfirm, globals: phone };
export const NeedsConfirmDark: Story = { ...NeedsConfirm, globals: dark };
export const Refused: Story = { parameters: { result: { outcome: "refused", reason: "not a number" } }, play: outcome("not a number") };
export const TryAgain: Story = {
  parameters: { result: { outcome: "try_again" } },
  play: async (ctx) => {
    await outcome("Jira was busy")!(ctx as never);
    await expect(within(ctx.canvasElement).getByRole("button", { name: "Try again" })).toBeTruthy();
  },
};
export const NotApplied: Story = { parameters: { result: { outcome: "not_applied", current: 3 } }, play: outcome("Jira kept 3") };
export const Later: Story = {
  parameters: { result: { outcome: "later", reason: "time" } },
  play: async (ctx) => {
    await outcome("Not written yet")!(ctx as never);
    await expect(within(ctx.canvasElement).getByRole("button", { name: "Write 2 estimates" })).toBeTruthy();
  },
};
export const NoField: Story = {
  parameters: { status: 409, result: { error: "x", reason: "noField" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(page.getByRole("button", { name: "Write 2 estimates" }));
    await expect(await page.findByRole("link", { name: "Space settings › Integrations" })).toHaveAttribute("href", "/o/acme/s/team/settings#integrations");
  },
};
export const NoFieldDark: Story = { ...NoField, globals: dark };
export const NotConnected: Story = {
  parameters: { connected: false, result: { outcome: "written" } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("link", { name: "Connect Jira" })).toHaveAttribute("href", "/profile");
  },
};
