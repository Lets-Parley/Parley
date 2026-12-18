import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { CreateOrgDialog } from "./CreateOrgDialog";
import { DecksPanel } from "./DecksPanel";
import { LinkPanel } from "./LinkPanel";
import { Modal } from "./Modal";
import { NameGate } from "./NameGate";
import { SplitPublication } from "./SplitPublication";
import type { Envelope } from "../lib/api";
import { ToastProvider } from "../lib/ui";
import { KINDS } from "../lib/kinds";
import { InviteStrip, NewSessionModal, RoomManageModal } from "../pages/SpacePage";
import type { SessionSummary } from "../lib/api";
import { contrastOf, dialogLeads, edgedControls, oneEdge } from "../test/oneEdge";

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

/** Dialogs with no story of their own, each read for its one lead. */
const meta = { title: "Components/DialogLeads", decorators: [providers], parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const createOrg = dialogLeads(/^Create organization$/);
const createOrgRender = () => <CreateOrgDialog onClose={() => {}} />;
export const CreateOrgPhone: Story = { render: createOrgRender, ...createOrg[0] };
export const CreateOrgWide: Story = { render: createOrgRender, ...createOrg[1] };
const createOrgClaimRender = () => <CreateOrgDialog withClaim onClose={() => {}} />;
export const CreateOrgWithClaimPhone: Story = { render: createOrgClaimRender, ...createOrg[0] };
export const CreateOrgWithClaimWide: Story = { render: createOrgClaimRender, ...createOrg[1] };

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

/** Not yet connected: Verify and store connection is the dialog's one lead, waiting on the read consent. */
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

/** Connected: Review publication leads until the payload is shown, then Approve and publish takes over. One lead at each step. */
const binding = { Destination: "acme/web", IssueType: "Task", ParentID: "12", ParentDisposition: "native", ProjectID: "P1", FieldID: "F1", Mapping: { "3": "3" } };
const answer = (url: string, method = "GET") =>
  url.endsWith("/connection")
    ? { available: true, binding, writeConsent: true }
    : method === "POST" && url.endsWith("/preview")
      ? { ID: "r1", Fingerprint: "f", Binding: binding, Steps: [] }
      : [];
const connectedEnv = {
  id: "s1",
  endedAt: null,
  state: {
    stories: [
      { id: "p", title: "Checkout", planningRole: "context" },
      { id: "c", title: "Cart", parentId: "p", planningRole: "planning" },
    ],
    dependencies: [],
    deck: { name: "fibonacci", values: ["1", "2", "3"] },
  },
} as unknown as Envelope;
const steps = dialogLeads(/^Review publication for Checkout$/, async (body) => {
  window.fetch = (async (url: string, init?: RequestInit) =>
    new Response(JSON.stringify(answer(String(url), init?.method)), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  await userEvent.click(await within(body).findByRole("button", { name: /GitHub/ }));
  await within(body).findByRole("button", { name: /^Review publication/ });
}).map((s) => ({
  render: () => <SplitPublication env={connectedEnv} />,
  ...s,
  play: async (ctx: { canvasElement: HTMLElement }) => {
    await s.play(ctx);
    const body = ctx.canvasElement.ownerDocument.body;
    await userEvent.click(within(body).getByRole("button", { name: /^Review publication/ }));
    await within(body).findByRole("button", { name: /^Approve and publish/ });
    await oneEdge(body, /^Approve and publish Checkout$/);
    await userEvent.click(within(body).getByRole("checkbox", { name: /I approve this exact payload/ }));
    await expect(within(body).getByRole("button", { name: /^Approve and publish/ })).toBeEnabled();
    await oneEdge(body, /^Approve and publish Checkout$/);
  },
}));
export const PublicationStepsPhone: Story = steps[0];
export const PublicationStepsWide: Story = steps[1];

/** Before the connection answers, the dialog's lead already shows, waiting disabled. */
const connecting = dialogLeads(/^Checking the connection…$/, async (body) => {
  window.fetch = (() => new Promise<Response>(() => {})) as typeof fetch;
  await userEvent.click(await within(body).findByRole("button", { name: /GitHub/ }));
});
export const PublicationConnectingPhone: Story = { render: pubRender, ...connecting[0] };
export const PublicationConnectingWide: Story = { render: pubRender, ...connecting[1] };

const newRoom = dialogLeads(/^Start room$/);
const newRoomRender = () => <NewSessionModal org="acme" slug="platform-team" kinds={KINDS} onClose={() => {}} />;
export const NewRoomPhone: Story = { render: newRoomRender, ...newRoom[0] };
export const NewRoomWide: Story = { render: newRoomRender, ...newRoom[1] };

const room = { id: "s1", kind: "poker", title: "Sprint 34 planning" } as SessionSummary;
const manageRender = () => <RoomManageModal org="acme" slug="platform-team" room={room} busy={false} runWrite={(write) => write()} onClose={() => {}} onChanged={() => {}} onError={() => {}} />;
const manage = dialogLeads(/^Rename$/);
export const ManageRoomPhone: Story = { render: manageRender, ...manage[0] };
export const ManageRoomWide: Story = { render: manageRender, ...manage[1] };
const deleting = dialogLeads(/^Delete for everyone$/, async (body) => void (await userEvent.click(await within(body).findByRole("button", { name: "Delete this room…" }))));
export const DeleteRoomPhone: Story = { render: manageRender, ...deleting[0] };
export const DeleteRoomWide: Story = { render: manageRender, ...deleting[1] };

/** An open Invite popover beside a populated space's New room owns the one edge, on Copy invite link. */
export const InviteOpen: Story = {
  render: () => (
    <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 16, alignItems: "flex-start" }}>
      <button type="button" className="tt-btn tt-btn-piece" data-lead="">New room</button>
      <div data-menu="">
        <InviteStrip url="https://parley.example/s/acme/platform" passcode="" onCopyInvite={() => {}} copied={false} />
      </div>
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(edgedControls(canvasElement).map((b) => b.textContent)).toEqual(["Copy invite link"]);
  },
};

/** The popover's menu rules once repainted Copy invite link in the page ink, on the action fill: 1:1 at rest and focus, in both themes. Hover is not asserted: a synthetic hover never matches :hover in this runner. */
const inviteRender = (copied: boolean) => () => (
  <div data-menu="" style={{ margin: 24, width: "fit-content" }}>
    <InviteStrip url="https://parley.example/s/acme/platform" passcode="" onCopyInvite={() => {}} copied={copied} />
  </div>
);
const inviteReadable = (copied: boolean): Story => ({
  render: inviteRender(copied),
  play: async ({ canvasElement }) => {
    const root = canvasElement.ownerDocument.documentElement;
    const copy = within(canvasElement).getByRole("button", { name: copied ? "Copied" : "Copy invite link" });
    try {
      for (const theme of ["light", "dark"]) {
        root.setAttribute("data-theme", theme);
        await expect(contrastOf(copy)).toBeGreaterThanOrEqual(4.5);
        await userEvent.tab();
        await userEvent.tab();
        await expect(copy).toHaveFocus();
        await expect(contrastOf(copy)).toBeGreaterThanOrEqual(4.5);
        copy.blur();
      }
    } finally {
      root.removeAttribute("data-theme");
    }
  },
});
export const InviteCopyReadable: Story = inviteReadable(false);
export const InviteCopiedReadable: Story = inviteReadable(true);

/** While the connection loads, the waiting lead is disabled, and its own text still reads at AA. */
export const PublicationConnectingReadable: Story = {
  render: pubRender,
  play: async ({ canvasElement }) => {
    await connecting[1].play({ canvasElement });
    const waiting = within(canvasElement.ownerDocument.body).getByRole("button", { name: "Checking the connection…" });
    await expect(waiting).toBeDisabled();
    await expect(contrastOf(waiting)).toBeGreaterThanOrEqual(4.5);
  },
};

/** The connection never loads: the error row offers Try again, Close stays quiet, and nothing wears the edge. */
const refusedAt = (value: "phone" | "wide1440"): Story => ({
  render: pubRender,
  globals: { viewport: { value, isRotated: false } },
  play: async ({ canvasElement }) => {
    const body = canvasElement.ownerDocument.body;
    window.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
    await userEvent.click(await within(body).findByRole("button", { name: /GitHub/ }));
    const alert = await within(body).findByRole("alert");
    await expect(within(alert).getByRole("button", { name: "Try again" }).checkVisibility()).toBe(true);
    await expect(within(body).getByRole("button", { name: "Close publication review" }).hasAttribute("data-lead")).toBe(false);
    await expect(edgedControls(body).length).toBe(0);
  },
});
export const PublicationRefusedPhone: Story = refusedAt("phone");
export const PublicationRefusedWide: Story = refusedAt("wide1440");
