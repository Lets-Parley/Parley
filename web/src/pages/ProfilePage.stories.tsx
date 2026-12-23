import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { ProfilePage } from "./ProfilePage";
import { edgedControls, edgesAfterDismiss, oneEdge } from "../test/oneEdge";
import { ToastProvider } from "../lib/ui";
import { JIRA_RETURN_KEY, type JiraStatus } from "../components/JiraConnection";

const sites = [{ id: "c1", name: "acme", url: "https://acme.atlassian.net" }];
const healthy: JiraStatus = { connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: false };
const reconnect: JiraStatus = { ...healthy, needsReconnect: true };

/** Seeds every query the page asks for, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  sessionStorage.removeItem(JIRA_RETURN_KEY);
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["me"], { id: "carrie", name: parameters.meName ?? "Carrie Lawson", avatarHue: 30, avatarIcon: "bo" });
  qc.setQueryData(["auth-mode"], { mode: "oidc" });
  qc.setQueryData(["my-orgs"], [{ slug: "acme", name: "Acme", role: "admin" }]);
  qc.setQueryData(["jira", "acme"], parameters.jira);
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/profile"]}>
        <ToastProvider>
          <Routes>
            <Route path="/profile" element={<Story />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: ProfilePage,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    jira: healthy,
    viewport: {
      options: {
        phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        desktop: { name: "Desktop 1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
        wide: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
      },
    },
  },
} satisfies Meta<typeof ProfilePage>;
export default meta;
type Story = StoryObj<typeof meta>;

const phone = { viewport: { value: "phone", isRotated: false } };
const desktop = { viewport: { value: "desktop", isRotated: false } };
const wide = { viewport: { value: "wide", isRotated: false } };
const edged = () => edgedControls(document.body).map((b) => b.textContent);
const dirty = (canvasElement: HTMLElement) => userEvent.click(within(canvasElement).getByRole("radio", { name: "Wren" }));
const cancelDisconnect = async (canvasElement: HTMLElement) => {
  await userEvent.click(await within(canvasElement).findByRole("button", { name: "Disconnect" }));
  const dialog = await within(document.body).findByRole("dialog", { name: "Disconnect Jira?" });
  await expect(edged()).toHaveLength(1);
  return edgesAfterDismiss(() => userEvent.click(within(dialog).getByRole("button", { name: "Cancel" })));
};

/** A healthy connection and a clean profile: nothing to lead with. */
const Clean: Story = {
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", { name: "Disconnect" });
    await expect(edged()).toEqual([]);
  },
};
/** Jira needs reconnecting and the profile is clean: Reconnect Jira leads; cancelling Disconnect gives it back at full strength. */
const ReconnectLeads: Story = {
  parameters: { jira: reconnect },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Reconnect Jira/, false);
    await expect(await cancelDisconnect(canvasElement)).toEqual(["Reconnect Jira"]);
  },
};
/** A pending change outranks Reconnect Jira: Save is the one lead, before and after cancelling Disconnect. */
const SaveLeads: Story = {
  parameters: { jira: reconnect },
  play: async ({ canvasElement }) => {
    await dirty(canvasElement);
    await oneEdge(canvasElement, /^Save$/, false);
    await expect(await cancelDisconnect(canvasElement)).toEqual(["Save"]);
  },
};
export const ProfileClean = Clean;
export const ProfileCleanPhone: Story = { ...Clean, globals: phone };
export const ProfileCleanDesktop: Story = { ...Clean, globals: desktop };
export const ProfileReconnectLeads = ReconnectLeads;
export const ProfileReconnectLeadsPhone: Story = { ...ReconnectLeads, globals: phone };
export const ProfileReconnectLeadsDesktop: Story = { ...ReconnectLeads, globals: desktop };
export const ProfileSaveLeads = SaveLeads;
export const ProfileSaveLeadsPhone: Story = { ...SaveLeads, globals: phone };
export const ProfileSaveLeadsDesktop: Story = { ...SaveLeads, globals: desktop };

/** A name of 8+ characters, far past a row (#1141): both previews keep it inside their own box, the box inside the page, and nothing scrolls sideways. */
const LongName = (width: number): Story => ({
  parameters: { jira: healthy, meName: "Bartholomew Featherstonehaugh-Cholmondeley" },
  play: async ({ canvasElement }) => {
    await expect(window.innerWidth).toBe(width);
    const group = await within(canvasElement).findByRole("group", { name: "How others see you" });
    const root = canvasElement.ownerDocument.documentElement;
    // Zero geometry satisfies any containment check, so every box is shown and has a size first.
    // The tag is found by its words: its padding alone gives an empty badge a size.
    const tag = within(group.querySelector<HTMLElement>('[data-slab="row"]')!).getByText("You", { exact: true });
    for (const el of [...group.querySelectorAll<HTMLElement>("[data-slab], [data-slab] [data-nm]"), tag]) {
      await expect(el).toBeVisible();
      await expect(el.getBoundingClientRect().width).toBeGreaterThan(0);
      await expect(el.getBoundingClientRect().height).toBeGreaterThan(0);
    }
    await expect(group.querySelectorAll("[data-slab]")).toHaveLength(2);
    await expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
    for (const slab of group.querySelectorAll<HTMLElement>("[data-slab]")) {
      const [box, name] = [slab, slab.querySelector<HTMLElement>("[data-nm]")!].map((el) => el.getBoundingClientRect());
      await expect(slab.scrollWidth).toBeLessThanOrEqual(slab.clientWidth);
      await expect(box.right).toBeLessThanOrEqual(root.clientWidth);
      await expect(name.right).toBeLessThanOrEqual(box.right);
    }
    // The row's name is cut with an ellipsis rather than pushed past its edge.
    const row = group.querySelector<HTMLElement>('[data-slab="row"]')!;
    const nm = row.querySelector<HTMLElement>("[data-nm]")!;
    await expect(nm.textContent).toBe("Bartholomew Featherstonehaugh-Cholmondeley");
    await expect(nm.scrollWidth).toBeGreaterThan(nm.clientWidth);
    await expect(getComputedStyle(nm).textOverflow).toBe("ellipsis");
    await expect(tag.getBoundingClientRect().right).toBeLessThanOrEqual(row.getBoundingClientRect().right);
  },
});
export const ProfileLongNamePhone: Story = { ...LongName(390), globals: phone };
export const ProfileLongNamePhoneDark: Story = { ...LongName(390), globals: { ...phone, theme: "dark" } };
export const ProfileLongNameDesktop: Story = { ...LongName(1440), globals: desktop };
export const ProfileLongNameDesktopDark: Story = { ...LongName(1440), globals: { ...desktop, theme: "dark" } };
export const ProfileLongNameWide: Story = { ...LongName(1920), globals: wide };
export const ProfileLongNameWideDark: Story = { ...LongName(1920), globals: { ...wide, theme: "dark" } };
