import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { CreateOrgDialog } from "./CreateOrgDialog";
import { ToastProvider } from "../lib/ui";
import { dialogLeads } from "../test/oneEdge";

const providers: Decorator = (Story) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })}>
    <MemoryRouter>
      <ToastProvider>
        <div data-world="tabletop" style={{ minHeight: "100dvh", background: "var(--tt-ground)" }}>
          <Story />
        </div>
      </ToastProvider>
    </MemoryRouter>
  </QueryClientProvider>
);

const meta = { component: CreateOrgDialog, decorators: [providers], parameters: { layout: "fullscreen" }, args: { onClose: () => {} } } satisfies Meta<typeof CreateOrgDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

const [phone, wide] = dialogLeads(/^Create organization$/);
export const Phone: Story = phone;
export const PhoneDark: Story = { ...phone, globals: { ...phone.globals, theme: "dark" } };
export const Wide: Story = wide;
export const WideDark: Story = { ...wide, globals: { ...wide.globals, theme: "dark" } };
/** The instance operator also sets the org's claim value. */
export const WithClaim: Story = { ...wide, args: { withClaim: true } };
export const WithClaimDark: Story = { ...WithClaim, globals: { ...wide.globals, theme: "dark" } };
