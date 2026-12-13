import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { userEvent, within } from "storybook/test";
import { CreateOrgDialog } from "./CreateOrgDialog";
import { DecksPanel } from "./DecksPanel";
import { LinkPanel } from "./LinkPanel";
import { Modal } from "./Modal";
import { NameGate } from "./NameGate";
import { SplitPublication } from "./SplitPublication";
import type { Envelope } from "../lib/api";
import { ToastProvider } from "../lib/ui";
import { dialogLeads } from "../test/oneEdge";

/** Seeds what each dialog asks for, so a story makes no request. */
const providers: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["auth-mode"], { mode: parameters.authMode ?? "open" });
  qc.setQueryData(["decks", "acme", "platform-team"], []);
  qc.setQueryData(["links", "s1"], []);
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ToastProvider>
          <div data-world="tabletop" style={{ minHeight: "100dvh", background: "var(--tt-ground)" }}>
            <Story />
          </div>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

/** Dialogs with no story of their own, each read for its one lead (#1310). */
const meta = { title: "Components/DialogLeads", decorators: [providers], parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const createOrg = dialogLeads(/^Create organization$/);
const createOrgRender = () => <CreateOrgDialog onClose={() => {}} />;
export const CreateOrgPhone: Story = { render: createOrgRender, ...createOrg[0] };
export const CreateOrgWide: Story = { render: createOrgRender, ...createOrg[1] };

const nameGate = dialogLeads(/^Take a seat$/);
const gateRender = () => <NameGate onCancel={() => {}} />;
export const NameGatePhone: Story = { render: gateRender, ...nameGate[0] };
export const NameGateWide: Story = { render: gateRender, ...nameGate[1] };

const signIn = dialogLeads(/^Continue to sign in$/);
export const SignInGatePhone: Story = { render: gateRender, parameters: { authMode: "oidc" }, ...signIn[0] };
export const SignInGateWide: Story = { render: gateRender, parameters: { authMode: "oidc" }, ...signIn[1] };

const newDeck = dialogLeads(/^Save deck$/, async (body) => void (await userEvent.click(await within(body).findByRole("button", { name: "New deck" }))));
const decksRender = () => <DecksPanel org="acme" slug="platform-team" canManage onError={() => {}} />;
export const NewDeckPhone: Story = { render: decksRender, ...newDeck[0] };
export const NewDeckWide: Story = { render: decksRender, ...newDeck[1] };

const guestLinks = dialogLeads(/^Create a guest link$/);
const linksRender = () => (
  <Modal title="Guest links" onClose={() => {}} width="34rem">
    <LinkPanel sessionId="s1" ended={false} />
  </Modal>
);
export const GuestLinksPhone: Story = { render: linksRender, ...guestLinks[0] };
export const GuestLinksWide: Story = { render: linksRender, ...guestLinks[1] };

/** Not yet connected: Verify and store connection is the dialog's one lead, waiting on the read consent (#1310). */
const publication = dialogLeads(/^Verify and store connection$/, async (body) => {
  window.fetch = (async (url: string) =>
    new Response(JSON.stringify(String(url).endsWith("/connection") ? { available: true, binding: null, writeConsent: false } : []), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  await userEvent.click(await within(body).findByRole("button", { name: /GitHub/ }));
  await within(body).findByRole("button", { name: "Verify and store connection" });
});
const pubEnv = { id: "s1", endedAt: null, state: { stories: [], dependencies: [] } } as unknown as Envelope;
const pubRender = () => <SplitPublication env={pubEnv} />;
export const PublicationPhone: Story = { render: pubRender, ...publication[0] };
export const PublicationWide: Story = { render: pubRender, ...publication[1] };
