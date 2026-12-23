import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, within } from "storybook/test";
import { SpacePage } from "./SpacePage";
import { ToastProvider } from "../lib/ui";
import { oneEdge } from "../test/oneEdge";
import type { SessionSummary, SpaceView } from "../lib/api";

const members = [
  { userId: "carrie", name: "Carrie Lawson", avatarHue: 30, avatarIcon: "ada", spectator: false, role: "owner" },
  { userId: "kyle", name: "Kyle Brennan", avatarHue: 200, avatarIcon: "bo", spectator: false, role: "member" },
  { userId: "yolanda", name: "Yolanda Pierce", avatarHue: 120, avatarIcon: "kit", spectator: false, role: "member", at: "s1" },
  { userId: "derek", name: "Derek Holt", avatarHue: 280, avatarIcon: "otto", spectator: false, role: "member" },
  { userId: "meghan", name: "Meghan Fischer", avatarHue: 340, avatarIcon: "mira", spectator: false, role: "member" },
] as SpaceView["members"];

const t = (d: string) => `2026-12-${d}T15:00:00.000Z`;
const room = (o: Partial<SessionSummary>): SessionSummary =>
  ({ kind: "poker", createdAt: t("01"), endedAt: null, here: 0, lastActivityAt: t("01"), present: [], progress: null, ...o }) as SessionSummary;
const sessions: SessionSummary[] = [
  room({ id: "s1", title: "Sprint 34 planning", here: 3, present: [{ id: "yolanda", name: "Yolanda Pierce", facilitator: true }], progress: { kind: "poker", settled: 3, total: 5 } }),
  room({ id: "s2", title: "Sprint 34 sizing" }),
  room({ id: "e1", title: "Sprint 33 planning", endedAt: t("02"), progress: { kind: "poker", settled: 11, total: 14 } }),
  room({ id: "e2", kind: "standup", title: "Daily standup", endedAt: t("03"), progress: { kind: "standup", answered: 5, total: 6 } }),
  room({ id: "e3", title: "Sprint 32 planning", endedAt: t("01"), progress: { kind: "poker", settled: 9, total: 9 } }),
];
// The same series as the standup room: 80, 80, 70, missing, 90, 100.
const weeks = [
  { weekStart: "2026-10-26", ratio: 0.8 }, { weekStart: "2026-11-02", ratio: 0.8 }, { weekStart: "2026-11-09", ratio: 0.7 },
  { weekStart: "2026-11-16", suppressed: true }, { weekStart: "2026-11-23", ratio: 0.9 }, { weekStart: "2026-11-30", ratio: 1 },
];

/** Seeds every query the page asks for, so a story makes no request. */
const providers: Decorator = (Story, { globals, parameters }) => {
  localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["me"], { id: "carrie", name: "Carrie Lawson", avatarHue: 30 });
  qc.setQueryData(["auth-mode"], { mode: "open" });
  qc.setQueryData(["my-orgs"], [{ slug: "acme", name: "Acme", role: "admin" }]);
  qc.setQueryData(["space", "acme", "platform"], {
    slug: "platform", name: "Platform Team", protected: true, passcode: "K7QM4P", members, sessions: parameters.sessions ?? sessions,
  });
  qc.setQueryData(["kudos", "acme", "platform"], { pageParams: [null], pages: [[]] });
  qc.setQueryData(["kudos", "acme", "platform", "waiting"], []);
  qc.setQueryData(["standup-trend", "acme", "platform"], { weeks });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[parameters.route ?? "/o/acme/s/platform"]}>
        <ToastProvider>
          <Routes>
            <Route path="/o/:org/s/:slug" element={<Story />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

const meta = {
  component: SpacePage,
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
} satisfies Meta<typeof SpacePage>;
export default meta;
type Story = StoryObj<typeof meta>;

const wide = { viewport: { value: "wide", isRotated: false } };
const phone = { viewport: { value: "phone", isRotated: false } };

export const Default: Story = {};
export const Empty: Story = { parameters: { sessions: [] } };

/** A live room's Join is the view's one lead; New room is quiet (E08, #1376). Without a live room, New room leads. */
const leads = (globals: Story["globals"], live: boolean): Story => ({
  globals,
  parameters: live ? {} : { sessions: sessions.map((s) => ({ ...s, here: 0 })) },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("button", { name: "New room" });
    // No tab walk: the page's own focus order is not under test here.
    await oneEdge(canvasElement, live ? /^Join/ : /New room/, false);
  },
});
export const LeadLiveJoin = leads({}, true);
export const LeadLiveJoinPhone = leads(phone, true);
export const LeadNewRoomNoLive = leads({}, false);
export const Wide: Story = { globals: wide };
export const Phone: Story = { globals: phone };
export const History: Story = { parameters: { route: "/o/acme/s/platform?state=history" } };
export const HistoryPhone: Story = { ...History, globals: phone };

/** Agreement reads as a labeled count with its bar: 11 of 14 is 79%. */
export const AgreementInteraction: Story = {
  ...History,
  play: async ({ canvasElement }) => {
    const cell = within(canvasElement).getAllByText("11 of 14 settled")[0].closest<HTMLElement>("[data-agree]")!;
    await expect(cell.querySelector<HTMLElement>("[data-ratio] i")!.style.width).toBe("79%");
  },
};
