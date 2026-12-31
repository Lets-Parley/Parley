import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import type { Story as Row } from "../lib/api";
import { edgedControls } from "../test/oneEdge";
import { useJiraWrite, type JiraWriteResult } from "./JiraWrite";

function JiraWrite(props: Parameters<typeof useJiraWrite>[0]) {
  return useJiraWrite(props);
}

const row = (id: string, ref: string, estimate: string): Row =>
  ({ id, ref, title: ref, notes: "", position: 1, estimate, status: "estimated", votedUserIds: [] }) as Row;
const stories = [row("s1", "PLAT-412", "8"), row("s2", "PLAT-413", "5"), row("s3", "PLAT-414", "?")];

/** Seeds a connected status and answers the write with the story's outcome. */
const providers: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["jira", "acme"], { connected: parameters.connected ?? true, sites: [], needsReconnect: false });
  const result = parameters.result as Omit<JiraWriteResult, "storyId">;
  const status = (parameters.status as number | undefined) ?? 200;
  // `results` answers several rows at once; `result` answers PLAT-412 alone.
  const answer = status === 200 ? { results: (parameters.results as JiraWriteResult[] | undefined) ?? [{ storyId: "s1", ...result }] } : result;
  window.fetch = (() => Promise.resolve(new Response(JSON.stringify(answer), { status }))) as typeof fetch;
  return (
    <QueryClientProvider client={qc}><MemoryRouter>
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s4)" }}>
        {/* The queue's card, at the queue's width: where the facilitator meets it. */}
        <div className="tt-card flex flex-col gap-2 p-3.5" style={{ maxWidth: (parameters.cardWidth as number | undefined) ?? 340 }}>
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
    // Nothing written yet: no tally.
    await expect(page.queryByText(/written/i)).toBeNull();
  },
};
export const Open: Story = {
  parameters: { result: { outcome: "written" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await expect(page.getByRole("button", { name: "Write all 2" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Write 8 to PLAT-412" })).toBeVisible();
    // ? has no number for Jira: a word, and no button.
    await expect(page.getByText("Not a number")).toBeVisible();
    await expect(page.queryByRole("button", { name: /PLAT-414/ })).toBeNull();
    await expect(edgedControls(canvasElement)).toHaveLength(0);
  },
};
export const OpenNarrow: Story = { ...Open, globals: phone };
export const OpenDark: Story = { ...Open, globals: dark };
export const LongReference: Story = {
  args: { stories: [row("s1", "EXTRAORDINARILYLONGPROJECTREFERENCE-2026", "8"), stories[1]] },
  parameters: { cardWidth: 256, result: { outcome: "written" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const summary = page.getByText("Write to Jira", { selector: "summary *" }).closest("summary")!;
    await userEvent.click(summary);
    const write = page.getByRole("button", { name: "Write 8 to EXTRAORDINARILYLONGPROJECTREFERENCE-2026" });
    const disclosure = summary.getBoundingClientRect();
    const button = write.getBoundingClientRect();
    await expect(button.right).toBeLessThanOrEqual(disclosure.right);
    await expect(disclosure.height).toBeGreaterThanOrEqual(44);
    await userEvent.click(write);
    await expect(await page.findByText("Written")).toBeTruthy();
  },
};
const longKey = "EXTRAORDINARILYLONGPROJECTREFERENCE-2026";
const longSummary = "UnbrokenJiraIssueSummary".repeat(8);
const destination = { key: longKey, site: "cloud-1", field: "customfield_1" };
export const LongRecoveryLabels: Story = {
  args: { stories: [stories[0], row("s2", longKey, "5"), row("s3", "PLAT-414", "3")] },
  parameters: {
    cardWidth: 256,
    results: [
      { storyId: "s1", outcome: "needs_confirm", ...destination, summary: longSummary },
      { storyId: "s2", outcome: "conflict", ...destination, current: 8 },
      { storyId: "s3", outcome: "written", key: longKey },
    ],
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(page.getByRole("button", { name: "Write all 3" }));
    const confirm = await page.findByRole("button", { name: `Write 8 to ${longKey}` });
    const disclosure = confirm.closest("details")!;
    const fits = async (element: HTMLElement) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      const textRect = text.getBoundingClientRect();
      const elementRect = element.getBoundingClientRect();
      await expect(textRect.right).toBeLessThanOrEqual(disclosure.getBoundingClientRect().right);
      await expect(textRect.bottom).toBeLessThanOrEqual(elementRect.bottom);
      await expect(elementRect.right).toBeLessThanOrEqual(disclosure.getBoundingClientRect().right);
    };
    await fits(confirm);
    await fits(page.getByText(longSummary));
    await fits(page.getByText(`Written to ${longKey}`));
    const original = window.fetch;
    window.fetch = async () => new Response(JSON.stringify({ results: [
      { storyId: "s1", outcome: "written", ...destination, field: "customfield_2" },
    ] }));
    try {
      await userEvent.click(confirm);
      await fits(await page.findByRole("button", { name: `Clear retry for ${longKey}` }));
    } finally {
      window.fetch = original;
    }
  },
};
export const SlowWriteKeepsFocus: Story = {
  parameters: { result: { outcome: "written" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const original = window.fetch;
    let respond!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => { respond = resolve; });
    window.fetch = () => response;
    try {
      await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
      await userEvent.tab();
      const write = page.getByRole("button", { name: "Write 8 to PLAT-412" });
      await expect(write).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect(write).toHaveAttribute("aria-disabled", "true");
      await userEvent.tab();
      const next = page.getByRole("button", { name: "Write 5 to PLAT-413" });
      await expect(next).toHaveFocus();
      respond(new Response(JSON.stringify({ results: [{ storyId: "s1", outcome: "written" }] })));
      await expect(await page.findByText("Written")).toBeTruthy();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await expect(next).toHaveFocus();
    } finally {
      window.fetch = original;
    }
  },
};
/** One story: the batch button names it, and the row has no second button. */
export const OneStory: Story = {
  args: { stories: [row("s1", "PLAT-412", "8")] },
  parameters: { result: { outcome: "written", key: "PLAT-412" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await expect(page.getAllByRole("button")).toHaveLength(1);
    await userEvent.click(page.getByRole("button", { name: "Write PLAT-412" }));
    await expect(await page.findByText("All written")).toBeTruthy();
    await expect(page.getByRole("button")).toHaveAccessibleName("Clear completed results");
  },
};
/** Jira busy for a lone story: one button to retry, not two. */
export const OneStoryTryAgain: Story = {
  args: { stories: [row("s1", "PLAT-412", "8")] },
  parameters: { result: { outcome: "try_again" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(page.getByRole("button", { name: "Write PLAT-412" }));
    await expect(await page.findByText("Jira was busy")).toBeTruthy();
    await expect(page.getAllByRole("button")).toHaveLength(1);
    await expect(page.getByRole("button", { name: "Write PLAT-412" })).toBeTruthy();
  },
};
export const Written: Story = {
  parameters: { result: { outcome: "written", key: "PLAT-412" } },
  play: async (ctx) => {
    await outcome("Written")!(ctx as never);
    const page = within(ctx.canvasElement);
    await expect(page.getByText("1 of 2 written")).toBeTruthy();
    // One left with its own Write: no second button for it.
    await expect(page.getByRole("button", { name: "Write 5 to PLAT-413" })).toBeTruthy();
    await expect(page.queryByRole("button", { name: /^Write (all|the other)/ })).toBeNull();
  },
};
export const WrittenDark: Story = { ...Written, globals: dark };
export const WrittenMoved: Story = { parameters: { result: { outcome: "written", key: "PLAT-500" } }, play: outcome("Written to PLAT-500") };
/** Stopped partway: the row left behind keeps a button. */
export const LaterAfterWritten: Story = {
  parameters: { results: [{ storyId: "s1", outcome: "written", key: "PLAT-412" }, { storyId: "s2", outcome: "later", reason: "limit" }] },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(page.getByRole("button", { name: "Write all 2" }));
    await expect(await page.findByText("1 of 2 written")).toBeTruthy();
    await expect(page.getByRole("button", { name: "Write 5 to PLAT-413" })).toBeTruthy();
  },
};
export const AllWritten: Story = {
  parameters: { results: [{ storyId: "s1", outcome: "written", key: "PLAT-412" }, { storyId: "s2", outcome: "written", key: "PLAT-413" }] },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(page.getByRole("button", { name: "Write all 2" }));
    await expect(await page.findByText("All written")).toBeTruthy();
    await expect(page.getByRole("button")).toHaveAccessibleName("Clear completed results");
  },
};
export const Replaced: Story = { parameters: { result: { outcome: "replaced", key: "PLAT-412" } }, play: outcome("Replaced") };
export const Conflict: Story = {
  parameters: { result: { outcome: "conflict", current: 5, key: "PLAT-412", site: "cloud-1", field: "customfield_1" } },
  play: async (ctx) => {
    await outcome("Jira has 5")!(ctx as never);
    await expect(within(ctx.canvasElement).getByRole("button", { name: "Replace with 8" })).toBeTruthy();
  },
};
export const ConflictNarrow: Story = { ...Conflict, globals: phone };
export const ConflictDark: Story = { ...Conflict, globals: dark };
export const ReviewUncertain: Story = {
  parameters: { result: { outcome: "uncertain", reviewId: "review-one", key: "PLAT-415", site: "cloud-1", field: "customfield_1" } },
  play: async (ctx) => {
    await outcome("Review required")!(ctx as never);
    const page = within(ctx.canvasElement);
    await expect(page.getByRole("button", { name: "Write 8 after review" })).toHaveAccessibleDescription(/earlier write may still arrive/);
  },
};
export const NeedsConfirm: Story = {
  parameters: { result: { outcome: "needs_confirm", key: "PLAT-412", site: "cloud-1", field: "customfield_1", summary: "Rate-limit the join endpoint" } },
  play: async (ctx) => {
    await outcome("Rate-limit the join endpoint")!(ctx as never);
    await expect(within(ctx.canvasElement).getByText("Confirm")).toBeTruthy();
    await expect(within(ctx.canvasElement).getByRole("button", { name: "Write 8 to PLAT-412" })).toBeTruthy();
  },
};
export const NeedsConfirmNarrow: Story = { ...NeedsConfirm, globals: phone };
export const NeedsConfirmDark: Story = { ...NeedsConfirm, globals: dark };
export const Refused: Story = { parameters: { result: { outcome: "refused", reason: "not a number" } }, play: outcome("Not written: not a number") };
export const TryAgain: Story = {
  parameters: { result: { outcome: "try_again" } },
  play: async (ctx) => {
    await outcome("Jira was busy")!(ctx as never);
    await expect(within(ctx.canvasElement).getByRole("button", { name: "Try again" })).toBeTruthy();
  },
};
export const NotApplied: Story = { parameters: { result: { outcome: "not_applied", current: 3 } }, play: outcome("Jira kept 3") };
export const AlreadyMatches: Story = {
  parameters: { result: { outcome: "matched", key: "PLAT-412" } },
  play: outcome("Already matches"),
};
export const Paused: Story = {
  args: { paused: true },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await expect(page.getByText("Reconnecting…")).toBeVisible();
    await expect(page.getByRole("button", { name: "Write all 2" })).toHaveAttribute("aria-disabled", "true");
  },
};
export const Later: Story = {
  parameters: { result: { outcome: "later", reason: "time" } },
  play: async (ctx) => {
    const page = within(ctx.canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(page.getByRole("button", { name: "Write 8 to PLAT-412" }));
    // Told to come back: the row's button returns, and the batch still covers both.
    await expect(await page.findByRole("button", { name: "Write all 2" })).toBeTruthy();
    await expect(page.getByRole("button", { name: "Write 8 to PLAT-412" })).toBeTruthy();
  },
};
export const NoField: Story = {
  parameters: { status: 409, result: { error: "x", reason: "noField" } },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(page.getByRole("button", { name: "Write all 2" }));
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
