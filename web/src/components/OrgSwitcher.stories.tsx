import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { OrgSwitcher } from "./OrgSwitcher";

const frame: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["auth-mode"], { mode: parameters.authMode ?? "oidc" });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <div data-world="tabletop" data-crumb-lead="" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s4)" }}>
          <Story />
        </div>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: OrgSwitcher,
  decorators: [frame],
  parameters: { layout: "fullscreen" },
  args: {
    current: "acme",
    orgs: [
      { slug: "acme", name: "Acme", role: "admin" },
      { slug: "guild", name: "Platform Guild", role: "member" },
    ],
  },
} satisfies Meta<typeof OrgSwitcher>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Owner: Story = {};
export const OwnerInteraction: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = page.getByRole("button", { name: "Acme, switch organization" });
    await userEvent.click(trigger);
    await expect(await page.findByRole("link", { name: "Org admin" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(trigger).toHaveFocus();
  },
};
export const OwnerDark: Story = { globals: { theme: "dark" } };
export const Member: Story = { args: { current: "guild" } };
export const MemberDark: Story = { ...Member, globals: { theme: "dark" } };

const operatorOrgs = [
  { slug: "default", name: "Parley", role: "admin" as const },
  { slug: "acme", name: "Acme", role: "admin" as const },
];
/** The instance operator: an admin of the default org, in OIDC mode. */
export const Operator: Story = { args: { orgs: operatorOrgs } };
export const OperatorCreate: Story = {
  args: { orgs: operatorOrgs },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(page.getByRole("button", { name: "Acme, switch organization" }));
    await userEvent.click(await page.findByRole("button", { name: "New organization…" }));
    await expect(await page.findByRole("textbox", { name: "Name" })).toHaveFocus();
    await userEvent.keyboard("Platform Guild");
    await expect(page.getByRole("textbox", { name: "Slug" })).toHaveValue("platform-guild");
  },
};
export const OperatorCreateDark: Story = { ...OperatorCreate, globals: { theme: "dark" } };
/** Open mode has no operator: no way to create an org. */
export const OpenMode: Story = { args: { orgs: operatorOrgs }, parameters: { authMode: "open" } };
