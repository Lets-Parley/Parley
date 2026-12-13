import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { CatalogPage } from "./CatalogPage";
import { userEvent, within } from "storybook/test";
import { dialogLeads } from "../test/oneEdge";
import { ToastProvider } from "../lib/ui";

const log = { capability: "log", scope: "", permits: "Can write to the server log." };
const kv = { capability: "kv", scope: "", permits: "Keeps its own notes for this org." };
const plugins = [
  {
    name: "retro",
    versions: [
      { version: "1.1.0", digest: "b".repeat(64), key_id: "k1a2b3c4d5", grants: [log], provides: ["Retrospective"], published_at: "2026-11-02T00:00:00Z" },
      { version: "1.2.0", digest: "c".repeat(64), key_id: "k1a2b3c4d5", grants: [log, kv], provides: ["Retrospective"], published_at: "2026-12-01T00:00:00Z" },
    ],
  },
  {
    name: "lean-coffee",
    versions: [{ version: "0.4.0", digest: "d".repeat(64), key_id: "k1a2b3c4d5", grants: [], provides: ["Lean coffee"], published_at: "2026-10-15T00:00:00Z" }],
  },
];

/** Seeds every query the catalog asks for, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["catalog"], { can_upload: true, plugins: parameters.empty ? [] : plugins });
  qc.setQueryData(["my-orgs"], [
    { slug: "acme", name: "Acme", role: "admin" },
    { slug: "guild", name: "Platform Guild", role: "admin" },
  ]);
  qc.setQueryData(["catalog-installs", "acme"], { installs: [{ id: "p1", name: "retro", version: "1.1.0", bundle: { digest: "b".repeat(64), key_id: "k1a2b3c4d5" } }] });
  qc.setQueryData(["catalog-installs", "guild"], { installs: [] });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/catalog"]}>
        <ToastProvider>
          <Story />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: CatalogPage,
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
} satisfies Meta<typeof CatalogPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Empty: Story = { parameters: { empty: true } };
export const Wide: Story = { globals: { viewport: { value: "wide", isRotated: false } } };
export const Phone: Story = { globals: { viewport: { value: "phone", isRotated: false } } };

/** Each catalog dialog has one lead carrying the only edge (#1310): Done once a bundle is added, Close on details, the action on install. */
const opens = (name: RegExp) => async (body: HTMLElement) => void (await userEvent.click(await within(body).findByRole("button", { name })));
const [bundlePhone, bundleWide] = dialogLeads(/^Done$/, opens(/^Add a bundle$/));
export const LeadBundlePhone: Story = bundlePhone;
export const LeadBundleWide: Story = bundleWide;
const [detailsPhone, detailsWide] = dialogLeads(/^Close$/, opens(/^Details for lean-coffee$/), false);
export const LeadDetailsPhone: Story = detailsPhone;
export const LeadDetailsWide: Story = detailsWide;
const [installPhone, installWide] = dialogLeads(/^Install in Acme$/, opens(/^Install lean-coffee$/));
export const LeadInstallPhone: Story = installPhone;
export const LeadInstallWide: Story = installWide;
