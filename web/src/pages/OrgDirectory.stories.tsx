import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { OrgDirectory } from "./OrgDirectory";
import { ToastProvider } from "../lib/ui";
import type { OrgSpace } from "../lib/api";

const people = [
  { userId: "carrie", name: "Carrie Lawson", avatarHue: 30, avatarIcon: "ada" },
  { userId: "kyle", name: "Kyle Brennan", avatarHue: 200, avatarIcon: "bo" },
  { userId: "yolanda", name: "Yolanda Pierce", avatarHue: 120, avatarIcon: "kit" },
  { userId: "derek", name: "Derek Holt", avatarHue: 280, avatarIcon: "otto" },
  { userId: "meghan", name: "Meghan Fischer", avatarHue: 340, avatarIcon: "mira" },
];
const rows: OrgSpace[] = [
  {
    slug: "platform", name: "Platform Team", visibility: "org", protected: false, member: true, role: "owner",
    liveSessions: [
      { id: "s1", kind: "standup", kindDisplay: "Standup", title: "Daily standup", status: "active", here: 4, progress: { kind: "standup", answered: 4, total: 6 } },
      { id: "s2", kind: "poker", kindDisplay: "Planning poker", title: "Sprint 34 planning", status: "active", here: 5, progress: { kind: "poker", settled: 3, total: 5 } },
    ],
    memberCount: 6, memberPreview: people.slice(0, 3), lastSession: null,
  },
  {
    slug: "long", name: "Quarterly cross-functional planning and retrospective space", visibility: "org", protected: true, member: true, role: "member",
    liveSessions: [], memberCount: 4, memberPreview: people.slice(3, 5),
    lastSession: { title: "Sprint 11 planning", endedAt: "2026-11-28T12:00:00Z" },
  },
  { slug: "security", name: "Security Guild", visibility: "org", protected: true, member: false },
  { slug: "support", name: "Support Rotation", visibility: "org", protected: false, member: false },
];

/** Seeds every query the page asks for, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["my-orgs"], [
    { slug: "acme", name: "Acme", role: "admin" },
    { slug: "guild", name: "Platform Guild", role: "member" },
  ]);
  qc.setQueryData(["me"], { id: "carrie", name: "Carrie Lawson", avatarHue: 30 });
  qc.setQueryData(["auth-mode"], { mode: "open" });
  qc.setQueryData(["org-spaces", "acme"], { pageParams: [""], pages: [{ spaces: parameters.spaces ?? rows }] });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/o/acme"]}>
        <ToastProvider>
          <Routes>
            <Route path="/o/:org" element={<Story />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: OrgDirectory,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    viewport: {
      options: {
        phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        wide: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
        w320: { name: "320", styles: { width: "320px", height: "900px" }, type: "mobile" },
        w768: { name: "768", styles: { width: "768px", height: "1000px" }, type: "tablet" },
        w1280: { name: "1280", styles: { width: "1280px", height: "1000px" }, type: "desktop" },
        w1970: { name: "1970", styles: { width: "1970px", height: "1100px" }, type: "desktop" },
      },
    },
  },
} satisfies Meta<typeof OrgDirectory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = { parameters: { spaces: [] } };
// One rendered piece edge on Home, Start a space, at every width (#1183).
const oneEdge: Story["play"] = async ({ canvasElement }) => {
  const c = within(canvasElement);
  await c.findAllByText("Join");
  const edged = [...canvasElement.querySelectorAll<HTMLElement>("button, a, .tt-btn")].filter((b) => / 0px 2px 0px 0px/.test(getComputedStyle(b).boxShadow));
  await expect(edged.map((b) => b.textContent?.trim())).toEqual(["Start a space"]);
  // A room card shows its own "N here", never the space's members as if seated.
  await expect(canvasElement.querySelectorAll("[data-home-live] [data-avatar-disc]")).toHaveLength(0);
};
export const Default: Story = { play: oneEdge };
// Live rooms take the same left-aligned card track as the spaces under them (#1183).
export const Wide: Story = {
  globals: { viewport: { value: "wide", isRotated: false } },
  play: async (ctx) => {
    await oneEdge(ctx);
    const width = (sel: string) => ctx.canvasElement.querySelector<HTMLElement>(sel)!.getBoundingClientRect().width;
    await expect(Math.round(width('[aria-label="Live now"] > li'))).toBe(Math.round(width('[aria-label^="Spaces in"] > li')));
  },
};
export const WideEmpty: Story = { globals: Wide.globals, parameters: { spaces: [] } };
/** The empty directory's chairs and heading sit inside the felt with padding, at every width and theme (#1358). */
const feltHolds = (width: number, theme: "light" | "dark"): Story => ({
  parameters: { spaces: [] },
  globals: { theme, viewport: { value: `w${width}`, isRotated: false } },
  play: async ({ canvasElement }) => {
    await expect(window.innerWidth).toBe(width);
    const felt = (await within(canvasElement).findByRole("heading", { name: "No spaces yet" })).closest<HTMLElement>("[data-home-empty-felt]")!;
    const box = felt.getBoundingClientRect();
    for (const el of [felt.querySelector<HTMLElement>("[data-home-chairs]")!, felt.querySelector<HTMLElement>("h2")!]) {
      const r = el.getBoundingClientRect();
      await expect(r.height).toBeGreaterThan(0);
      await expect(r.top - box.top).toBeGreaterThanOrEqual(8);
      await expect(box.bottom - r.bottom).toBeGreaterThanOrEqual(8);
      await expect(r.left).toBeGreaterThanOrEqual(box.left);
      await expect(r.right).toBeLessThanOrEqual(box.right);
    }
  },
});
export const EmptyFelt320: Story = feltHolds(320, "light");
export const EmptyFelt320Dark: Story = feltHolds(320, "dark");
export const EmptyFelt768: Story = feltHolds(768, "light");
export const EmptyFelt768Dark: Story = feltHolds(768, "dark");
export const EmptyFelt1280: Story = feltHolds(1280, "light");
export const EmptyFelt1280Dark: Story = feltHolds(1280, "dark");
export const EmptyFelt1970: Story = feltHolds(1970, "light");
export const EmptyFelt1970Dark: Story = feltHolds(1970, "dark");
export const Phone: Story = { globals: { viewport: { value: "phone", isRotated: false } } };

/** At 390 a long name wraps in full, the status wraps under it, and nothing scrolls sideways. */
export const PhoneRowInteraction: Story = {
  ...Phone,
  play: async ({ canvasElement }) => {
    const row = within(canvasElement).getByRole("link", { name: /Quarterly/ });
    const name = row.querySelector<HTMLElement>("[data-home-name]")!;
    const status = row.querySelector<HTMLElement>("[data-home-status]")!;
    // The whole name shows: it wraps as far as it needs, inside the row (#1183).
    await expect(name.scrollHeight).toBeLessThanOrEqual(name.clientHeight);
    await expect(name.textContent).toBe(rows[1].name);
    await expect(name.getBoundingClientRect().bottom).toBeLessThanOrEqual(row.getBoundingClientRect().bottom);
    // Below the name, its badges on two lines inside its own width.
    await expect(status.getBoundingClientRect().top).toBeGreaterThanOrEqual(name.getBoundingClientRect().bottom);
    const [joined, locked] = status.children;
    await expect(locked.getBoundingClientRect().top).toBeGreaterThan(joined.getBoundingClientRect().top);
    await expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth);
    await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    const doc = canvasElement.ownerDocument.documentElement;
    await expect(doc.scrollWidth).toBeLessThanOrEqual(doc.clientWidth);
  },
};

/** The Browse tab: every listed space, the unjoined ones without people or rooms. */
export const BrowseInteraction: Story = {
  ...Wide,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("tab", { name: /Browse/ }));
    const list = within(canvasElement).getByRole("list", { name: /spaces in acme/i });
    await expect(within(list).getAllByRole("link")).toHaveLength(4);
  },
};
