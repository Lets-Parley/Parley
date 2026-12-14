import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { SpaceSettingsPage } from "./SpaceSettingsPage";
import { edgedControls, edgesAfterDismiss, pressEscape, oneEdge } from "../test/oneEdge";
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
  qc.setQueryData(["jira-estimate-field", "acme", "platform"], { cloudId: null, fieldId: null, siteId: "", fields: [] });
  // "fetch" leaves the webhook unseeded, so the story's stubbed fetch answers it.
  if (parameters.webhook !== "fetch") qc.setQueryData(["standup-webhook", "acme", "platform"], { url: parameters.webhook ?? null });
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
        wide1440: { name: "Desktop 1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
        wide: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
        huge: { name: "Wide 2560", styles: { width: "2560px", height: "1440px" }, type: "desktop" },
      },
    },
  },
} satisfies Meta<typeof SpaceSettingsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const wide = { viewport: { value: "wide", isRotated: false } };
const desktop = { viewport: { value: "wide1440", isRotated: false } };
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

const hookPath = "/api/orgs/acme/spaces/platform/standup-webhook";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** Answers the webhook and guest-link calls a story makes; anything else is a 404. */
const stubFetch = (hook: (method: string) => Response) => () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path === hookPath) return hook(method);
    if (method === "POST" && path.endsWith("/links")) return json(200, { id: "l9", token: "tok123", expiresAt: "2099-01-01T15:00:00.000Z" });
    if (method === "GET" && path.endsWith("/links")) return json(200, { links: [] });
    return json(404, { error: "not stubbed" });
  };
  return () => { globalThis.fetch = real; };
};
const integrations = (canvasElement: HTMLElement) => {
  canvasElement.querySelector("#integrations")!.scrollIntoView();
  return within(canvasElement.querySelector<HTMLElement>("#integrations")!);
};
const setHook = async (canvasElement: HTMLElement, url: string) => {
  const row = integrations(canvasElement);
  await userEvent.type(await row.findByRole("textbox", { name: "Webhook URL" }), url);
  await userEvent.click(row.getByRole("button", { name: "Set webhook" }));
  return row;
};

/** Integrations, nothing set yet: a URL field and Set webhook. */
export const IntegrationsEmpty: Story = {
  play: async ({ canvasElement }) => {
    await expect(integrations(canvasElement).getByRole("textbox", { name: "Webhook URL" })).toBeVisible();
  },
};
/** The secret is shown once; it outranks a newly minted guest link for the piece edge. */
export const IntegrationsSecret: Story = {
  beforeEach: stubFetch((m) => (m === "PUT" ? json(200, { url: "https://hooks.example.com/standup", secret: "9f2c4e7a1b3d5f6080a2c4e6f8b0d2e4" }) : json(200, { url: null }))),
  play: async ({ canvasElement }) => {
    const row = await setHook(canvasElement, "https://hooks.example.com/standup");
    await expect(await row.findByRole("textbox", { name: "Signing secret" })).toBeVisible();
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Create link" }));
    await within(canvasElement).findByRole("textbox", { name: /Guest link for/ });
    // The refetched list comes from the stub: no live links.
    await expect(await within(canvasElement).findByText("No guest links yet")).toBeVisible();
    // Walks every control too: a focused Copy secret keeps its edge under the ring.
    await oneEdge(canvasElement, /Copy secret/);
  },
};
export const IntegrationsSecretPhone: Story = { ...IntegrationsSecret, globals: phone };
/** No PLUGIN_SECRET_KEY on the instance: the server answers 503 and there is no form. */
export const IntegrationsOff: Story = {
  parameters: { webhook: "fetch" },
  beforeEach: stubFetch(() => json(503, { error: "standup webhooks need PLUGIN_SECRET_KEY set on this instance, so the signing secret can be stored encrypted" })),
  play: async ({ canvasElement }) => {
    const row = integrations(canvasElement);
    await expect(await row.findByText(/Webhooks are off on this instance/)).toBeVisible();
    await expect(row.queryByRole("textbox", { name: "Webhook URL" })).toBeNull();
  },
};
/** A host off the operator's allowlist: the refusal shows inline and no secret is minted. */
export const IntegrationsRefused: Story = {
  beforeEach: stubFetch((m) => (m === "PUT" ? json(400, { error: "that host is not on this instance's webhook allowlist; the operator sets STANDUP_WEBHOOK_HOSTS" }) : json(200, { url: null }))),
  play: async ({ canvasElement }) => {
    const row = await setHook(canvasElement, "https://hooks.elsewhere.net/x");
    await expect(await row.findByRole("alert")).toHaveTextContent(/STANDUP_WEBHOOK_HOSTS/);
  },
};

/** Labels of every piece edge in the whole document, dialogs included. */
const edged = () => edgedControls(document.body).map((b) => b.textContent);

/** At rest the page has one lead, Copy invite link; every control keeps it the only edge, focused or not. */
export const OneEdge: Story = {
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Copy invite link/);
  },
};
export const OneEdgePhone: Story = { ...OneEdge, globals: phone };
export const OneEdgeDesktop: Story = { ...OneEdge, globals: desktop };
export const OneEdgeWide: Story = { ...OneEdge, globals: wide };
/** A member who cannot manage the space only reads decks and the schedule: nothing there to lead with, so no edge. */
export const OneEdgeMember: Story = {
  parameters: { members: members!.map((m) => ({ ...m, role: m.userId === "yolanda" ? "owner" : "member" })) },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByText("Only an owner can manage this space.");
    await expect(edged()).toEqual([]);
  },
};
export const OneEdgeMemberPhone: Story = { ...OneEdgeMember, globals: phone };
export const OneEdgeMemberDesktop: Story = { ...OneEdgeMember, globals: desktop };
/** An unsaved schedule outranks Copy invite link: it drops its edge on the very first frame, and Save schedule is the one edge. */
export const OneEdgeDirtySchedule: Story = {
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement);
    await userEvent.click(await panel.findByRole("button", { name: /Sat/ }));
    await expect(await panel.findByRole("button", { name: "Save schedule" })).toBeEnabled();
    await expect(edged()).not.toContain("Copy invite link");
    await oneEdge(canvasElement, /Save schedule/);
  },
};
export const OneEdgeDirtySchedulePhone: Story = { ...OneEdgeDirtySchedule, globals: phone };
export const OneEdgeDirtyScheduleDesktop: Story = { ...OneEdgeDirtySchedule, globals: desktop };
export const OneEdgeDirtyScheduleWide: Story = { ...OneEdgeDirtySchedule, globals: wide };

const holdSave = () => {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => (init?.method === "PUT" ? new Promise<Response>(() => {}) : real(input, init));
  return () => { globalThis.fetch = real; };
};
/** A save in flight keeps the edge on Save schedule until it returns. */
export const OneEdgeSavingSchedule: Story = {
  beforeEach: holdSave,
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement);
    await userEvent.click(await panel.findByRole("button", { name: /Sat/ }));
    await userEvent.click(await panel.findByRole("button", { name: "Save schedule" }));
    await expect(await panel.findByRole("button", { name: "Saving schedule…" })).toHaveAttribute("aria-busy", "true");
    await oneEdge(canvasElement, /Saving schedule/, false);
  },
};
export const OneEdgeSavingSchedulePhone: Story = { ...OneEdgeSavingSchedule, globals: phone };
export const OneEdgeSavingScheduleDesktop: Story = { ...OneEdgeSavingSchedule, globals: desktop };

/** A confirm dialog is the document's one lead: sampled on the first frame, so the page's lead has dropped at once, then walked. */
const confirmEdge = (open: (canvasElement: HTMLElement) => Promise<void>, title: string, label: RegExp, order: RegExp[] = [/Close/, /Cancel/, label]): Story["play"] => async ({ canvasElement }) => {
  await open(canvasElement);
  await within(document.body).findByRole("dialog", { name: title });
  await expect(edged()).toHaveLength(1);
  await oneEdge(document.body, label, order);
};
const hookSet = {
  parameters: { webhook: "https://hooks.example.com/standup" },
  beforeEach: stubFetch(() => json(200, { url: "https://hooks.example.com/standup" })),
};
export const RotateWebhookOneEdge: Story = {
  ...hookSet,
  play: confirmEdge(async (el) => {
    const row = integrations(el);
    const url = await row.findByRole("textbox", { name: "Webhook URL" });
    await userEvent.clear(url);
    await userEvent.type(url, "https://hooks.example.com/other");
    await userEvent.click(row.getByRole("button", { name: /Save, new secret/ }));
  }, "Make a new signing secret?", /Save, new secret/),
};
export const RemoveWebhookOneEdge: Story = {
  ...hookSet,
  play: confirmEdge(async (el) => {
    await userEvent.click(await integrations(el).findByRole("button", { name: /Remove/ }));
  }, "Remove the standup webhook?", /Remove webhook/),
};
export const RotateWebhookOneEdgePhone: Story = { ...RotateWebhookOneEdge, globals: phone };
export const RemoveWebhookOneEdgePhone: Story = { ...RemoveWebhookOneEdge, globals: phone };
export const RotateWebhookOneEdgeDesktop: Story = { ...RotateWebhookOneEdge, globals: desktop };
export const RemoveWebhookOneEdgeDesktop: Story = { ...RemoveWebhookOneEdge, globals: desktop };
/** The join-code dialogs share the page: each is one lead too. */
export const RotateCodeOneEdge: Story = {
  play: confirmEdge(async (el) => { await userEvent.click(within(el).getByRole("button", { name: "New code…" })); }, "Make a new join code?", /New join code/),
};
/** Dismissed, the dialog leaves the page's lead back at full strength on the first frame, by Cancel and by Escape. */
const dismissed = (how: "cancel" | "escape"): Story => ({
  play: async ({ canvasElement }) => {
    await expect(edged()).toEqual(["Copy invite link"]);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "New code…" }));
    await within(document.body).findByRole("dialog", { name: "Make a new join code?" });
    const dialog = within(document.body).getByRole("dialog");
    const back = await edgesAfterDismiss(() => (how === "cancel" ? userEvent.click(within(dialog).getByRole("button", { name: "Cancel" })) : pressEscape()));
    await expect(back).toEqual(["Copy invite link"]);
  },
});
export const DismissCancel: Story = dismissed("cancel");
export const DismissEscape: Story = dismissed("escape");
export const DismissCancelPhone: Story = { ...dismissed("cancel"), globals: phone };
export const DismissEscapeDesktop: Story = { ...dismissed("escape"), globals: desktop };
export const DeleteSpaceOneEdge: Story = {
  /* Untyped, the disabled Delete space reads disabled on the sunken fill but keeps the dialog's one edge; typed, it is the one edge, focused or not. */
  play: async ({ canvasElement }) => {
    canvasElement.querySelector("[data-band][data-danger]")!.scrollIntoView();
    await userEvent.click(within(canvasElement).getByRole("button", { name: /Delete space…/ }));
    const dialog = await within(document.body).findByRole("dialog", { name: "Delete Platform Team?" });
    await expect(within(dialog).getByRole("button", { name: "Delete space" })).toBeDisabled();
    await expect(edged()).toEqual(["Delete space"]);
    await userEvent.type(within(dialog).getByRole("textbox"), "Platform Team");
    await oneEdge(document.body, /Delete space/, [/Close/, /Type .*Platform Team.* to confirm/, /Cancel/, /Delete space/]);
  },
};
export const DeleteSpaceOneEdgePhone: Story = { ...DeleteSpaceOneEdge, globals: phone };
export const DeleteSpaceOneEdgeDesktop: Story = { ...DeleteSpaceOneEdge, globals: desktop };

/** A guest link outranked by a new signing secret drops its edge on the first frame the secret shows. */
export const OneEdgeSecretHandoff: Story = {
  beforeEach: stubFetch((m) => (m === "PUT" ? json(200, { url: "https://hooks.example.com/standup", secret: "9f2c4e7a1b3d5f6080a2c4e6f8b0d2e4" }) : json(200, { url: null }))),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Create link" }));
    await within(canvasElement).findByRole("textbox", { name: /Guest link for/ });
    await expect(edged()).toEqual(["Copy link"]);
    const firstFrame = new Promise<(string | null)[]>((resolve) => {
      const watch = new MutationObserver(() => {
        if (!canvasElement.querySelector("[data-secret-new]")) return;
        watch.disconnect();
        resolve(edged());
      });
      watch.observe(canvasElement, { childList: true, subtree: true });
    });
    await setHook(canvasElement, "https://hooks.example.com/standup");
    // The handoff paints exactly one edge, on Copy secret, from its first frame: never zero (#1315).
    const frame = await firstFrame;
    await expect(frame).toHaveLength(1);
    await expect(frame[0]).toMatch(/Copy secret/);
    await oneEdge(canvasElement, /Copy secret/, false);
  },
};
export const OneEdgeSecretHandoffDesktop: Story = { ...OneEdgeSecretHandoff, globals: desktop };
