import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { SpaceSettingsPage } from "./SpaceSettingsPage";
import { ToastProvider } from "../lib/ui";
import type { SpaceView } from "../lib/api";

const members = [
  { userId: "carrie", name: "Carrie Lawson", avatarHue: 30, avatarIcon: "ada", spectator: false, role: "owner" },
  { userId: "kyle", name: "Kyle Brennan", avatarHue: 200, avatarIcon: "bo", spectator: false, role: "member" },
  { userId: "yolanda", name: "Yolanda Pierce", avatarHue: 120, avatarIcon: "kit", spectator: false, role: "owner" },
  { userId: "derek", name: "Derek Holt", avatarHue: 280, avatarIcon: "otto", spectator: false, role: "member" },
  { userId: "meghan", name: "Meghan Fischer", avatarHue: 340, avatarIcon: "mira", spectator: false, role: "member" },
  { userId: "rafael", name: "Rafael Ortiz", avatarHue: 60, avatarIcon: "wren", spectator: false, role: "member" },
  { userId: "levi", name: "Levi Hartmann", avatarHue: 160, avatarIcon: "gil", spectator: false, role: "member" },
] as SpaceView["members"];

const sessions = [
  { id: "s1", kind: "poker", title: "Sprint 34 planning", createdAt: "2026-12-08T15:00:00.000Z", endedAt: null, here: 2, lastActivityAt: "2026-12-09T15:00:00.000Z", present: [], progress: null },
  { id: "s2", kind: "standup", title: "Daily standup", createdAt: "2026-12-08T15:00:00.000Z", endedAt: null, here: 0, lastActivityAt: "2026-12-09T15:00:00.000Z", present: [], progress: null },
  { id: "s3", kind: "poker", title: "Sprint 33 planning", createdAt: "2026-12-01T15:00:00.000Z", endedAt: "2026-12-02T15:00:00.000Z", here: 0, lastActivityAt: "2026-12-02T15:00:00.000Z", present: [], progress: null },
];

/** Seeds every query the page asks for, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["me"], { id: "carrie", name: "Carrie Lawson", avatarHue: 30 });
  qc.setQueryData(["auth-mode"], { mode: parameters.authMode ?? "oidc" });
  qc.setQueryData(["my-orgs"], [{ slug: "acme", name: "Acme", role: "admin" }]);
  qc.setQueryData(["space", "acme", "platform"], {
    slug: "platform", name: "Platform Team", protected: true, passcode: "K7QM4P", visibility: "org",
    members: parameters.members ?? members, sessions, ...parameters.space,
  });
  qc.setQueryData(["decks", "acme", "platform"], parameters.decks ?? [
    { id: "d1", name: "Platform deck", cards: ["1", "2", "3", "5", "8", "13", "40"], ordinal: false, createdAt: "2026-11-02T10:00:00.000Z" },
    { id: "d2", name: "Effort", cards: ["Trivial", "Small", "Medium", "Big"], ordinal: true, createdAt: "2026-11-03T10:00:00.000Z" },
  ]);
  qc.setQueryData(["links", "s1"], { links: parameters.links ?? [
    { id: "l1", sessionId: "s1", createdBy: "carrie", expiresAt: "2099-01-01T15:00:00.000Z", revokedAt: null, redemptions: 3, createdAt: "2026-12-09T10:00:00.000Z" },
  ] });
  qc.setQueryData(["links", "s2"], { links: [] });
  qc.setQueryData(["standup-schedule", "acme", "platform"], {
    schedule: { weekdays: [1, 2, 3, 4, 5], openTime: "09:00", timezone: "America/New_York", windowMinutes: 240, enabled: true },
  });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/o/acme/s/platform/settings"]}>
        <ToastProvider>
          <Routes>
            <Route path="/o/:org/s/:slug/settings" element={<Story />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: SpaceSettingsPage,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    viewport: {
      options: {
        phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        wide: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
        huge: { name: "Wide 2560", styles: { width: "2560px", height: "1440px" }, type: "desktop" },
      },
    },
  },
} satisfies Meta<typeof SpaceSettingsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const wide = { viewport: { value: "wide", isRotated: false } };
const phone = { viewport: { value: "phone", isRotated: false } };

export const Default: Story = {};
/** Nothing scrolls sideways at either end of the range. */
const noSideScroll: Story["play"] = async () => {
  await expect(document.documentElement.scrollWidth).toBe(window.innerWidth);
  // The shell scrolls inside main, so main is where a sideways scroll would show.
  const main = document.querySelector("main")!;
  await expect(main.scrollWidth).toBe(main.clientWidth);
};
export const Wide: Story = { globals: wide, play: noSideScroll };
export const Wide2560: Story = { globals: { viewport: { value: "huge", isRotated: false } }, play: noSideScroll };
export const Phone: Story = { globals: phone, play: noSideScroll };
/** No join code, unlisted, and nobody else seated yet. */
export const OpenAndAlone: Story = {
  parameters: { space: { protected: false, passcode: undefined, visibility: "private", sessions: [] }, members: members!.slice(0, 1), decks: [], links: [] },
};
/** No join code and listed: the blunt case, said first. */
export const OpenAndListed: Story = {
  parameters: { space: { protected: false, passcode: undefined, visibility: "org" } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole("heading", { level: 3, name: "Anyone in Acme can walk in" })).toBeVisible();
  },
};
/** An instance without accounts: the server refuses a listing, so Listed is not offered. */
export const NoSignin: Story = {
  parameters: { authMode: "open", space: { visibility: "private" } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("button", { name: "Listed" })).toBeDisabled();
  },
};
export const Member: Story = {
  parameters: { members: members!.map((m) => ({ ...m, role: ["kyle", "derek", "meghan"].includes(m.userId) ? "owner" : "member" })) },
};
export const MemberPhone: Story = { ...Member, globals: phone, play: noSideScroll };

/** Rotating the code waits on the dialog, whose safe choice holds focus. */
export const RotateInteraction: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "New code…" }));
    const dialog = within(document.body).getByRole("dialog", { name: "Make a new join code?" });
    await expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
  },
};
