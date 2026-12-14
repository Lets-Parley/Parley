import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, userEvent, within } from "storybook/test";
import { AwayDays, type AwayRange } from "./AwayDays";
import { ToastProvider } from "../lib/ui";

const ranges: AwayRange[] = [
  { id: "r1", startsOn: "2026-12-21", endsOn: "2026-12-31" },
  { id: "r2", startsOn: "2027-01-04", endsOn: "2027-01-04" },
];

/** Seeds the viewer's ranges, so a story makes no request. */
const providers: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["away"], { ranges: parameters.ranges ?? ranges });
  return (
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 390 }}>
          <Story />
        </div>
      </ToastProvider>
    </QueryClientProvider>
  );
};

const meta = { component: AwayDays, decorators: [providers], parameters: { ranges } } satisfies Meta<typeof AwayDays>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Folded, it is one disclosure. */
export const Folded: Story = {};
export const FoldedDark: Story = { globals: { theme: "dark" } };

const unfold: Story["play"] = async ({ canvasElement }) => {
  await userEvent.click(within(canvasElement).getByText("Away days"));
  await expect(within(canvasElement).getByText("Pick both the first and the last day to add them.")).toBeVisible();
};
export const Open: Story = {
  play: async (ctx) => {
    await unfold(ctx);
    await expect(within(ctx.canvasElement).getAllByRole("button", { name: /^Remove away days/ })).toHaveLength(2);
    await expect(within(ctx.canvasElement).getByRole("button", { name: "Add away days" })).toBeDisabled();
  },
};
export const OpenDark: Story = { ...Open, globals: { theme: "dark" } };
export const OpenEmpty: Story = {
  parameters: { ranges: [] },
  play: async (ctx) => {
    await unfold(ctx);
    await expect(within(ctx.canvasElement).queryAllByRole("button", { name: /^Remove away days/ })).toHaveLength(0);
  },
};
export const OpenEmptyDark: Story = { ...OpenEmpty, globals: { theme: "dark" } };
