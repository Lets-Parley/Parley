import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, within } from "storybook/test";
import { Landing } from "./Landing";
import { ToastProvider } from "../lib/ui";
import { createSpacePath } from "../lib/paths";

/** Seeds every query the page asks for, so a story makes no request. */
const providers: Decorator = (Story, { globals }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["me"], { id: "carrie", name: "Carrie Lawson", avatarHue: 30 });
  qc.setQueryData(["auth-mode"], { mode: "open" });
  qc.setQueryData(["my-spaces"], []);
  qc.setQueryData(["my-orgs"], [{ slug: "acme", name: "Acme", role: "admin" }]);
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[createSpacePath("acme")]}>
        <ToastProvider>
          <Story />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: Landing,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    viewport: {
      options: {
        w360: { name: "360", styles: { width: "360px", height: "800px" }, type: "mobile" },
        w1280: { name: "1280", styles: { width: "1280px", height: "900px" }, type: "desktop" },
      },
    },
  },
} satisfies Meta<typeof Landing>;
export default meta;
type Story = StoryObj<typeof meta>;

/** "Start a space" from an org directory: the form is the page, focused, with a way back. */
const arrival = (width: 360 | 1280, theme: "light" | "dark"): Story => ({
  globals: { theme, viewport: { value: `w${width}`, isRotated: false } },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(await c.findByRole("heading", { name: "Start a space in Acme" })).toBeTruthy();
    await expect(document.activeElement).toBe(c.getByLabelText("Name your space"));
    await expect(c.getByRole("link", { name: "Back to Acme spaces" }).getAttribute("href")).toBe("/o/acme");
    await expect(canvasElement.querySelector("[data-demo]")).toBeNull();
  },
});
export const StartASpace1280: Story = arrival(1280, "light");
export const StartASpace1280Dark: Story = arrival(1280, "dark");
export const StartASpace360: Story = arrival(360, "light");
export const StartASpace360Dark: Story = arrival(360, "dark");
