import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, within } from "storybook/test";
import { AdminFrame } from "./AdminFrame";

/** Seeds who you are and your orgs, so a story makes no request. */
const providers: Decorator = (Story, { globals }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["me"], { id: "carrie", name: "Carrie Lawson", avatarHue: 200, avatarIcon: "bo" });
  qc.setQueryData(["my-orgs"], [
    { slug: "acme", name: "Acme", role: "admin" },
    { slug: "guild", name: "Platform Guild", role: "member" },
  ]);
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/"]}>
        <Story />
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: AdminFrame,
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
  args: {
    current: "admin",
    org: "acme",
    crumbs: [{ label: "Home", to: "/" }, { label: "Acme", to: "/o/acme" }, { label: "Admin" }],
    children: <h1 style={{ padding: "var(--tt-s6)", color: "var(--tt-ink)" }}>Admin</h1>,
  },
} satisfies Meta<typeof AdminFrame>;
export default meta;
type Story = StoryObj<typeof meta>;

const phone = { viewport: { value: "phone", isRotated: false } };
const wide = { viewport: { value: "wide", isRotated: false } };

/** The rail names the page you are on; the trail's parent is the way back. */
export const Admin: Story = {
  play: async ({ canvasElement }) => {
    const rail = within(canvasElement).getByRole("navigation", { name: "Main" });
    await expect(within(rail).getByRole("link", { name: "Admin" })).toHaveAttribute("aria-current", "page");
    await expect(within(canvasElement).getByRole("link", { name: "Back to Acme" })).toBeVisible();
  },
};
export const AdminDark: Story = { ...Admin, globals: { theme: "dark" } };
/** A phone swaps the rail for the tab bar the space shell has, pinned to the bottom. */
export const AdminPhone: Story = {
  globals: phone,
  play: async ({ canvasElement }) => {
    const bar = canvasElement.querySelector<HTMLElement>("[data-tabbar]")!;
    await expect(bar).toBeVisible();
    await expect(within(bar).getAllByRole("link").map((a) => a.textContent)).toEqual(["Spaces", "Catalog", "Admin", "You"]);
    await expect(within(bar).getByRole("link", { name: "Admin" })).toHaveAttribute("aria-current", "page");
    await expect(Math.round(bar.getBoundingClientRect().bottom)).toBe(window.innerHeight);
  },
};
export const AdminPhoneDark: Story = { ...AdminPhone, globals: { ...phone, theme: "dark" } };
export const AdminWide: Story = { globals: wide };
export const AdminWideDark: Story = { globals: { ...wide, theme: "dark" } };
/** The catalog is instance-wide: no org in the trail, and the rail reaches your first org. */
export const Catalog: Story = {
  args: { current: "catalog", org: undefined, crumbs: [{ label: "Home", to: "/" }, { label: "Catalog" }], children: <h1 style={{ padding: "var(--tt-s6)", color: "var(--tt-ink)" }}>Catalog</h1> },
  play: async ({ canvasElement }) => {
    const rail = within(canvasElement).getByRole("navigation", { name: "Main" });
    await expect(within(rail).getByRole("link", { name: "Catalog" })).toHaveAttribute("aria-current", "page");
  },
};
export const CatalogDark: Story = { ...Catalog, globals: { theme: "dark" } };
export const Profile: Story = {
  args: { current: "profile", org: undefined, crumbs: [{ label: "Home", to: "/" }, { label: "Profile" }], children: <h1 style={{ padding: "var(--tt-s6)", color: "var(--tt-ink)" }}>Profile</h1> },
};
export const ProfileDark: Story = { ...Profile, globals: { theme: "dark" } };
