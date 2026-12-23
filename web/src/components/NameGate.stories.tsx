import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NameGate } from "./NameGate";
import { dialogLeads } from "../test/oneEdge";

/** Seeds the sign-in mode the gate asks for, so a story makes no request. */
const providers: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["auth-mode"], { mode: parameters.authMode ?? "open" });
  return (
    <QueryClientProvider client={qc}>
      <div style={{ minHeight: "100dvh" }}>
        <Story />
      </div>
    </QueryClientProvider>
  );
};

const meta = { component: NameGate, decorators: [providers], parameters: { layout: "fullscreen" }, args: { onCancel: () => {} } } satisfies Meta<typeof NameGate>;
export default meta;
type Story = StoryObj<typeof meta>;

const [namePhone, nameWide] = dialogLeads(/^Take a seat$/);
export const OpenPhone: Story = namePhone;
export const OpenPhoneDark: Story = { ...namePhone, globals: { ...namePhone.globals, theme: "dark" } };
export const OpenWide: Story = nameWide;
export const OpenWideDark: Story = { ...nameWide, globals: { ...nameWide.globals, theme: "dark" } };
export const WithReason: Story = { ...nameWide, args: { because: "Pick a name to join Sprint 34 planning." } };
export const WithReasonDark: Story = { ...WithReason, globals: { ...nameWide.globals, theme: "dark" } };

const [signPhone, signWide] = dialogLeads(/^Continue to sign in$/);
export const SignInPhone: Story = { ...signPhone, parameters: { authMode: "oidc" } };
/** Someone opening an org invite is not taking a seat. */
export const SignInForInvite: Story = { ...SignInPhone, args: { signIn: { title: "Sign in to open your invite", body: "You'll come straight back here, and you'll be asked before you join anything." } } };
export const SignInPhoneDark: Story = { ...SignInPhone, globals: { ...signPhone.globals, theme: "dark" } };
export const SignInWide: Story = { ...signWide, parameters: { authMode: "oidc" } };
export const SignInWideDark: Story = { ...SignInWide, globals: { ...signWide.globals, theme: "dark" } };
