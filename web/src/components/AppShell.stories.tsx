import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { AppShell } from "./AppShell";
import { ToastProvider } from "../lib/ui";
import type { OrgMembership, Person, SessionSummary } from "../lib/api";

/** Seeds the org list the shell asks for, so a story makes no request. */
const providers: Decorator = (Story, { parameters }) => {
    const role: OrgMembership["role"] = parameters.orgRole ?? "admin";
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    qc.setQueryData<OrgMembership[]>(["my-orgs"], [
      { slug: "acme", name: "Acme", role },
      { slug: "guild", name: "Platform Guild", role: "member" },
    ]);
    qc.setQueryData(["version"], { version: "0.23.0" });
    return (
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/session/s1"]}>
          <ToastProvider>
            <Story />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
};

const members: Person[] = [
  { userId: "dana", name: "Dana Whitfield", avatarHue: 200, spectator: false, role: "owner" },
  { userId: "ben", name: "Ben Alvarez", avatarHue: 30, spectator: false },
];
const sessions = [
  { id: "s1", kind: "poker", title: "Sprint 34 planning" },
  { id: "s2", kind: "standup", title: "Daily standup" },
] as SessionSummary[];

const meta = {
  component: AppShell,
  decorators: [providers],
  args: {
    tabletop: true,
    orgSlug: "acme",
    spaceSlug: "platform-team",
    spaceName: "Platform Team",
    title: "Sprint 34 planning",
    me: { id: "dana", name: "Dana Whitfield", avatarHue: 200 },
    members,
    presence: ["dana", "ben"],
    sessions,
    activeSessionId: "s1",
    canManage: true,
    children: <p style={{ padding: 24 }}>The table</p>,
  },
} satisfies Meta<typeof AppShell>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Owner: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByRole("link", { name: "Back to Platform Team" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Acme, switch organization" }));
    await expect(within(canvasElement.ownerDocument.body).getByRole("link", { name: "Org admin" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
  },
};
export const OwnerDark: Story = { globals: { theme: "dark" } };

export const Member: Story = {
  parameters: { orgRole: "member" },
  args: { me: { id: "ben", name: "Ben Alvarez", avatarHue: 30 }, canManage: false },
};
export const MemberDark: Story = { ...Member, globals: { theme: "dark" } };

/** A link holder: no rail, no space nav, plain-text crumbs and the banner. */
export const Guest: Story = {
  args: { guest: true, me: { id: "sam", name: "Sam", avatarHue: 120 }, canManage: false },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByText("Guest link")).toBeVisible();
    await expect(page.queryByRole("link", { name: /Platform Team/ })).toBeNull();
  },
};
export const GuestDark: Story = { ...Guest, globals: { theme: "dark" } };
