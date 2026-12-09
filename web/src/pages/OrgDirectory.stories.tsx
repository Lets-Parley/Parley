import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, within } from "storybook/test";
import { OrgDirectory } from "./OrgDirectory";
import { ToastProvider } from "../lib/ui";
import type { OrgSpace } from "../lib/api";

const rows: OrgSpace[] = [
  { slug: "platform", name: "Platform Team", visibility: "org", protected: false, member: true },
  { slug: "long", name: "Quarterly cross-functional planning and retrospective space", visibility: "org", protected: true, member: true },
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
  qc.setQueryData(["me"], { id: "dana", name: "Dana Whitfield", avatarHue: 200 });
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
      },
    },
  },
} satisfies Meta<typeof OrgDirectory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Empty: Story = { parameters: { spaces: [] } };
export const Wide: Story = { globals: { viewport: { value: "wide", isRotated: false } } };
export const WideEmpty: Story = { ...Wide, parameters: { spaces: [] } };
export const Phone: Story = { globals: { viewport: { value: "phone", isRotated: false } } };

/** At 390 a long name clamps to two lines, the status wraps under it, and nothing scrolls sideways. */
export const PhoneRowInteraction: Story = {
  ...Phone,
  play: async ({ canvasElement }) => {
    const row = within(canvasElement).getByRole("link", { name: /Quarterly/ });
    const name = row.querySelector<HTMLElement>("[data-home-name]")!;
    const status = row.querySelector<HTMLElement>("[data-home-status]")!;
    const line = parseFloat(getComputedStyle(name).lineHeight);
    // Two lines shown, and the rest cut.
    await expect(Math.round(name.clientHeight / line)).toBe(2);
    await expect(name.scrollHeight).toBeGreaterThan(name.clientHeight);
    await expect(name.title).toBe(rows[1].name);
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
