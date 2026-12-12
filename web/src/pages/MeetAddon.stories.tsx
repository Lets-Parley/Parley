import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { MeetSidePanel } from "./MeetAddon";
import { ToastProvider } from "../lib/ui";

const SID = "0b6f3e2a-8c1d-4f5e-9a7b-2c3d4e5f6a7b";
const room = {
  id: SID, kind: "poker", title: "Sprint 12", phase: "voting", revealed: false, version: 1,
  facilitatorId: "kyle", facilitatorConnected: true, endedAt: null, presence: ["carrie"], orgSlug: "acme", spaceSlug: "platform",
  participants: [{ userId: "carrie", name: "Carrie Lawson", avatarHue: 30, spectator: false }],
  serverTime: "2026-12-11T10:00:00Z",
  state: {
    deck: { name: "fib", values: ["1", "2", "3", "5", "8", "13", "?", "coffee"], ordinal: false },
    autoReveal: false, openVoting: false, currentStoryId: "st1",
    stories: [{ id: "st1", ref: "PLAT-412", title: "Rotate ingest credentials", notes: "", position: 1, estimate: null, status: "voting", votedUserIds: ["carrie"], votes: [] }],
  },
};

function answer(url: string): unknown {
  if (url === "/api/auth") return { mode: "open", embedProviders: [] };
  if (url === "/api/me") return { id: "carrie", name: "Carrie Lawson", avatarHue: 30 };
  if (url === "/api/spaces") return [{ slug: "platform", name: "Platform Team", orgSlug: "acme", protected: false }, { slug: "guild", name: "Security Guild", orgSlug: "acme", protected: true }];
  if (url === "/api/orgs/acme/spaces/platform") return { slug: "platform", name: "Platform Team", protected: false, members: [], sessions: [{ id: SID, kind: "poker", title: "Sprint 12", createdAt: "", endedAt: null, here: 1 }] };
  if (url === "/api/orgs/acme/spaces/guild") return { slug: "guild", name: "Security Guild", protected: true };
  if (url === `/api/sessions/${SID}`) return room;
  if (url === "/api/embed/handoff") return { displayCode: "ABC-123", signinPath: "/embed/signin?c=xyz", expiresIn: 300 };
  if (url === "/api/embed/session") return { pending: true };
  return undefined;
}

/** Stubs fetch and the socket, so the panel makes no request. */
const sockets: { onclose?: (ev: { code: number }) => void }[] = [];
const panel: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  if (parameters.signedIn) sessionStorage.setItem("parley.embed.token", "tok");
  else sessionStorage.removeItem("parley.embed.token");
  window.fetch = async (input: RequestInfo | URL) => {
    const body = answer(String(input));
    return new Response(body === undefined ? null : JSON.stringify(body), { status: body === undefined ? 204 : 200 });
  };
  window.WebSocket = class {
    constructor() {
      sockets.push(this);
    }
    onclose?: (ev: { code: number }) => void;
    close() {}
    send() {}
  } as unknown as typeof WebSocket;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ToastProvider>
          <div style={{ width: 360 }}>
            <Story />
          </div>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: MeetSidePanel,
  decorators: [panel],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof MeetSidePanel>;
export default meta;
type Story = StoryObj<typeof meta>;
const dark = { globals: { theme: "dark" } };

export const SignIn: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(await c.findByText("ABC-123")).toBeTruthy();
    await expect(c.getByRole("heading", { name: "Sign in to Parley" }).closest('[data-world="tabletop"]')).toBeTruthy();
  },
};
export const SignInDark: Story = { ...SignIn, ...dark };

export const Spaces: Story = {
  parameters: { signedIn: true },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole("button", { name: "Platform Team" })).toBeTruthy();
  },
};
export const SpacesDark: Story = { ...Spaces, ...dark };

export const Passcode: Story = {
  parameters: { signedIn: true },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "Security Guild" }));
    await expect(await c.findByLabelText("Room code")).toBeTruthy();
  },
};
export const PasscodeDark: Story = { ...Passcode, ...dark };

/** A picked card, then the socket drops: the pad disables and the note appears. */
export const RoomReconnecting: Story = {
  parameters: { signedIn: true },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "Platform Team" }));
    await userEvent.click(await c.findByRole("button", { name: /Sprint 12/ }));
    await userEvent.click(await c.findByRole("button", { name: "3" }));
    await expect(await c.findByText(/Vote saved/)).toBeTruthy();
    sockets.at(-1)?.onclose?.({ code: 1006 });
    await expect(await c.findByText(/Reconnecting/)).toBeTruthy();
    await expect(c.getByRole("button", { name: "3" }).getAttribute("aria-pressed")).toBe("true");
  },
};
export const RoomReconnectingDark: Story = { ...RoomReconnecting, ...dark };
