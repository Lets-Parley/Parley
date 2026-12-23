import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { within } from "storybook/test";
import { ConsentDialog } from "./ConsentDialog";
import { dialogLeads } from "../test/oneEdge";

const log = { capability: "log", scope: "", permits: "Can write to the server log." };
const fetchGrant = {
  capability: "fetch",
  scope: "*.example.com",
  permits: "Can send anything it holds — including room data it has read — to these addresses.",
  allows: ["api.example.com"],
  refuses: ["example.org"],
};
const bundle = { digest: "c".repeat(64), key_id: "k1" };

/** Seeds the server's preview, so the dialog makes no request. */
const seeded: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["plugin-preview", "acme", bundle.digest, bundle.key_id], parameters.preview);
  return (
    <QueryClientProvider client={qc}>
      <div data-world="tabletop" style={{ minHeight: "100dvh", background: "var(--tt-ground)" }}>
        <Story />
      </div>
    </QueryClientProvider>
  );
};

const meta = {
  component: ConsentDialog,
  decorators: [seeded],
  parameters: { layout: "fullscreen" },
  args: { org: "acme", orgName: "Acme", bundle, installs: [], onDone: () => {}, onClose: () => {} },
} satisfies Meta<typeof ConsentDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Install: Story = {
  parameters: {
    preview: { name: "retro", version: "1.2.0", grants: [log, fetchGrant], upgrade: false, added: [], removed: [], widens: false, kinds: [{ kind: "retro", display: "Retrospective" }] },
  },
};

/** One list, the new grant flagged in a word, and the version kept until accepted. */
export const Upgrade: Story = {
  args: {
    installs: [{ id: "p1", name: "retro", version: "1.1.0", enabled: true, grants: [log], provides: [], health: { state: "healthy", reason: "" } }],
  },
  parameters: {
    preview: { name: "retro", version: "1.2.0", grants: [log, fetchGrant], upgrade: true, added: [fetchGrant], removed: [], widens: true, kinds: [] },
  },
};

export const NoCapabilities: Story = {
  parameters: {
    preview: { name: "lean-coffee", version: "0.4.0", grants: [], upgrade: false, added: [], removed: [], widens: false, kinds: [] },
  },
};

/** Install is the dialog's one lead from the moment it opens, waiting on the sunken fill until the grant is read. */
const [installPhone, installWide] = dialogLeads(/Install$/);
export const LeadInstallPhone: Story = { ...Install, ...installPhone };
export const LeadInstallWide: Story = { ...Install, ...installWide };

/** Unseeded, the preview still loading: Install already holds the lead, waiting disabled. */
const waits = dialogLeads(/^Install$/);
const loading = { parameters: { preview: undefined }, beforeEach: () => void (window.fetch = (() => new Promise<Response>(() => {})) as typeof fetch) };
export const LeadLoadingPhone: Story = { ...loading, ...waits[0] };
export const LeadLoadingWide: Story = { ...loading, ...waits[1] };
/** A failed preview says why and leads with Try again; Close stays quiet. */
const fails = dialogLeads(/^Try again$/, async (body) => void (await within(body).findByRole("alert")));
const failing = { parameters: { preview: undefined }, beforeEach: () => void (window.fetch = (async () => new Response(JSON.stringify({ error: "preview refused" }), { status: 500, headers: { "Content-Type": "application/json" } })) as typeof fetch) };
export const LeadFailedPhone: Story = { ...failing, ...fails[0] };
export const LeadFailedWide: Story = { ...failing, ...fails[1] };
