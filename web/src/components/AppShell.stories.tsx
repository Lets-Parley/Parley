import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { AccountMenu, AppShell } from "./AppShell";
import { ToastProvider } from "../lib/ui";
import type { OrgMembership, Person, SessionSummary } from "../lib/api";
import { dialogLeads, paintedNow } from "../test/oneEdge";
import { ActionMenu } from "./ActionMenu";
import { InviteStrip } from "../pages/SpacePage";

/** Seeds the org list the shell asks for, so a story makes no request. */
const providers: Decorator = (Story, { parameters, globals }) => {
    // The shell's theme hook reads the stored choice on mount; seed it so a
    // Dark story is dark without emulating the OS.
    localStorage.setItem("parley:theme", globals.theme === "dark" ? "dark" : "light");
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
  { userId: "carrie", name: "Carrie Lawson", avatarHue: 200, spectator: false, role: "owner" },
  { userId: "kyle", name: "Kyle Brennan", avatarHue: 30, spectator: false },
];
const sessions = [
  { id: "s1", kind: "poker", title: "Sprint 34 planning" },
  { id: "s2", kind: "standup", title: "Daily standup" },
] as SessionSummary[];

const meta = {
  component: AppShell,
  decorators: [providers],
  parameters: {
    layout: "fullscreen",
    viewport: { options: { phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } },
  },
  args: {
    orgSlug: "acme",
    spaceSlug: "platform-team",
    spaceName: "Platform Team",
    title: "Sprint 34 planning",
    me: { id: "carrie", name: "Carrie Lawson", avatarHue: 200, avatarIcon: "a-5400021" },
    members,
    presence: ["carrie"],
    sessions,
    activeSessionId: "s1",
    canManage: true,
    children: <p style={{ padding: 24 }}>The table</p>,
  },
} satisfies Meta<typeof AppShell>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Owner: Story = {};
export const OwnerDark: Story = { globals: { theme: "dark" } };

export const OwnerInteraction: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await expect(page.getByRole("link", { name: "Back to Platform Team" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Acme, switch organization" }));
    await expect(await body.findByRole("link", { name: "Org admin" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    // The rail chip is the face: its disc and ring fill the 44px hit box
    // (a 28px face inside a 44px hairline read as a shrunken avatar).
    const chip = canvasElement.querySelector("[data-rail-me] button")!.getBoundingClientRect();
    const disc = canvasElement.querySelector("[data-rail-me] [data-avatar-disc]")!.getBoundingClientRect();
    await expect(disc.width + 6).toBeGreaterThanOrEqual(chip.width);
    await expect(canvasElement.querySelector("[data-rail-me] [data-avatar-disc] img")!.getBoundingClientRect().width).toBe(disc.width);
    // The rail's account panel opens beside the chip, inside the viewport.
    await userEvent.click(page.getByRole("button", { name: "Carrie Lawson — account menu" }));
    const panel = (await page.findByRole("region", { name: "Account" })).getBoundingClientRect();
    const view = canvasElement.ownerDocument.documentElement;
    await expect(panel.left).toBeGreaterThanOrEqual(0);
    await expect(panel.top).toBeGreaterThanOrEqual(0);
    await expect(panel.right).toBeLessThanOrEqual(view.clientWidth);
    await expect(panel.bottom).toBeLessThanOrEqual(view.clientHeight);
  },
};

export const Member: Story = {
  parameters: { orgRole: "member" },
  args: { me: { id: "kyle", name: "Kyle Brennan", avatarHue: 30 }, canManage: false },
};
export const MemberDark: Story = { ...Member, globals: { theme: "dark" } };

/** A link holder: no rail, no space nav, plain-text crumbs and the banner. */
export const Guest: Story = {
  args: { guest: true, me: { id: "sam", name: "Levi", avatarHue: 120 }, canManage: false },
};
export const GuestDark: Story = { ...Guest, globals: { theme: "dark" } };
export const GuestInteraction: Story = {
  ...Guest,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByText("Guest link")).toBeVisible();
    await expect(page.queryByRole("link", { name: /Platform Team/ })).toBeNull();
  },
};

/** 390px: the tab bar, the back crumb, and the drawer behind "Rooms and people". */
export const Phone: Story = { globals: { viewport: { value: "phone", isRotated: false } } };
export const PhoneDark: Story = { globals: { viewport: { value: "phone", isRotated: false }, theme: "dark" } };
export const PhoneInteraction: Story = {
  ...Phone,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(canvasElement.ownerDocument.defaultView!.innerWidth).toBeLessThanOrEqual(760);
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    const nav = canvasElement.querySelector("#space-nav")!;
    const trigger = page.getByRole("button", { name: "Rooms and people" });
    const h1 = page.getByRole("heading", { level: 1, name: "Sprint 34 planning" });
    await expect(h1.scrollWidth).toBeLessThanOrEqual(h1.clientWidth);
    await expect(page.getByRole("link", { name: "Back to Platform Team" })).toBeVisible();
    await expect(nav).toHaveAttribute("inert");
    await userEvent.click(trigger);
    await expect(nav).not.toHaveAttribute("inert");
    await expect(canvasElement.querySelector("main")).toHaveAttribute("inert");
    await userEvent.keyboard("{Escape}");
    await expect(nav).toHaveAttribute("inert");
    await expect(trigger).toHaveFocus();
  },
};

/** The Rooms "+" for a caller that can open a room, with its tooltip. */
export const NewRoom: Story = { args: { onNewRoom: fn() } };
export const NewRoomInteraction: Story = {
  ...NewRoom,
  play: async ({ canvasElement, args }) => {
    const plus = within(canvasElement).getByRole("button", { name: "New room" });
    await userEvent.hover(plus);
    await expect(plus).toHaveAttribute("data-tip", "New room");
    await userEvent.click(plus);
    await expect(args.onNewRoom).toHaveBeenCalledOnce();
  },
};

/** The org menu open inside the crumb. */
export const OrgMenuInteraction: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Acme, switch organization" }));
    await expect(await within(canvasElement.ownerDocument.body).findByRole("link", { name: "Platform Guild" })).toBeVisible();
  },
};

/** Members the feed does not name: no dot and no claim. */
export const MemberNotNamed: Story = {
  args: { presence: ["carrie"] },
  play: async ({ canvasElement }) => {
    const dots = canvasElement.querySelectorAll("[data-presence]");
    await expect(dots.length).toBeGreaterThan(1);
    for (const dot of dots) await expect(getComputedStyle(dot).overflow).toBe("visible");
  },
};
export const MemberNotNamedDark: Story = { ...MemberNotNamed, globals: { theme: "dark" } };

/** A room: the nav stays behind its toggle, the status sits after the crumbs. */
export const Room: Story = { args: { room: true, status: "live" } };
export const RoomDark: Story = { ...Room, globals: { theme: "dark" } };
export const RoomWide: Story = {
  ...Room,
  globals: { viewport: { value: "wide", isRotated: false } },
  parameters: { viewport: { options: { wide: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" } } } },
};
/** A phone room keeps a way back to its space in the header, beside the nav toggle. */
export const RoomPhone: Story = {
  ...Room,
  globals: { viewport: { value: "phone", isRotated: false } },
  play: async ({ canvasElement }) => {
    const back = within(canvasElement).getByRole("link", { name: "Back to Platform Team" });
    await expect(back).toBeVisible();
    await expect(back.getBoundingClientRect().height).toBe(44);
  },
};
/** An ended room is never a live row, even before the room list has heard: History is where you are. */
export const RoomEnded: Story = {
  args: { room: true, status: "live", ended: true },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Rooms and people" }));
    const nav = within(canvasElement.querySelector<HTMLElement>("#space-nav")!);
    await expect(nav.queryByRole("link", { name: /Sprint 34 planning/ })).toBeNull();
    await expect(nav.getByRole("link", { current: "page" })).toHaveTextContent(/^History/);
  },
};
export const RoomInteraction: Story = {
  ...Room,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByText("Live")).toBeVisible();
    const nav = canvasElement.querySelector("#space-nav")!;
    await expect(nav).toHaveAttribute("inert");
    await userEvent.click(page.getByRole("button", { name: "Rooms and people" }));
    await expect(nav).not.toHaveAttribute("inert");
    await expect(within(nav as HTMLElement).getByRole("link", { name: /Sprint 34 planning/ })).toHaveAttribute("aria-current", "page");
    await expect(within(nav as HTMLElement).getByText("In this room · 2")).toBeVisible();
  },
};

/** A long title wraps the phone header to two lines and stops; the open drawer starts below it (#1183). */
export const PhoneLongTitleDrawer: Story = {
  ...Phone,
  args: { title: "Quarterly roadmap negotiation with the platform, payments and growth teams" },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const head = canvasElement.querySelector<HTMLElement>("[data-top]")!;
    const name = page.getByRole("heading", { level: 1 });
    // Two 20px lines and 8px of padding, in a bar padded 4px above and below: no third line.
    await expect(name.getBoundingClientRect().height).toBe(48);
    await expect(name.scrollHeight).toBeGreaterThan(name.clientHeight);
    await expect(name).toHaveAttribute("title", "Quarterly roadmap negotiation with the platform, payments and growth teams");
    await expect(head.getBoundingClientRect().height).toBe(56);
    await userEvent.click(page.getByRole("button", { name: "Rooms and people" }));
    const nav = canvasElement.querySelector<HTMLElement>("#space-nav")!;
    await waitFor(() => expect(nav.getBoundingClientRect().top).toBeGreaterThanOrEqual(Math.floor(head.getBoundingClientRect().bottom)));
    await userEvent.keyboard("{Escape}");
  },
};

/** The member card over a page whose lead is showing: Join is the card's one lead, and the page's edge drops. */
const [goToPhone, goToWide] = dialogLeads(/^Join Daily standup$/, async (body) => {
  const row = [...body.querySelectorAll<HTMLElement>("[data-nav-row]")].find((r) => /Kyle Brennan/.test(r.textContent ?? "") && r.checkVisibility());
  if (!row) await userEvent.click(within(body).getByRole("button", { name: /menu|navigation/i }));
  await userEvent.click(row ?? (await within(body).findByRole("button", { name: /Kyle Brennan/ })));
});
const away = { args: { members: [members[0], { ...members[1], at: { sessionId: "s2", title: "Daily standup" } }], presence: ["carrie", "kyle"], children: <button type="button" className="tt-btn tt-btn-piece" data-lead="">Deal</button> } };
export const LeadGoToPhone: Story = { ...away, ...goToPhone };
export const LeadGoToWide: Story = { ...away, ...goToWide };

/** At 390 a populated space with Invite open: the popover from the real header trigger covers New room, so it owns the one edge, on Copy invite link. */
export const InviteOpenPhone: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  args: {
    title: undefined,
    actions: (
      <ActionMenu label="Invite" trigger={<span>Invite</span>} triggerClassName="tt-btn tt-btn-quiet touch-hit inline-flex items-center gap-1.5">
        {() => <InviteStrip url="https://parley.example/s/acme/platform-team" passcode="" onCopyInvite={() => {}} copied={false} />}
      </ActionMenu>
    ),
    children: (
      <div data-space="">
        <div data-space-col="">
          <div data-space-head="">
            <h1>Team</h1>
            <button type="button" className="tt-btn tt-btn-piece touch-hit" data-lead="">New room</button>
          </div>
        </div>
      </div>
    ),
  },
  play: async ({ canvasElement }) => {
    const body = canvasElement.ownerDocument.body;
    await userEvent.click(within(body).getByRole("button", { name: "Invite" }));
    await within(body).findByRole("button", { name: "Copy invite link" });
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})));
    const painted = paintedNow(body);
    await expect(painted.map((p) => p.name)).toEqual(["Copy invite link"]);
    await expect(painted[0]).toMatchObject({ lead: true, seen: true });
  },
};

/** A name of 8+ characters, far past anything a chip can spell out (#1141). */
const longName = "Bartholomew Featherstonehaugh-Cholmondeley";
const wide1920 = { viewport: { options: { wide1920: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" } } } };

/** The chip and its face stay inside the rail box, whatever the name. */
const chipInRail = async (nav: HTMLElement) => {
  const chip = nav.querySelector<HTMLElement>("[data-rail-me] button")!;
  await expect(chip).toHaveAccessibleName(`${longName} — account menu`);
  const disc = nav.querySelector<HTMLElement>("[data-rail-me] [data-avatar-disc]")!;
  // Zero geometry or no paint satisfies any containment check, so the chip and its face are shown first.
  for (const el of [chip, disc]) {
    await expect(el).toBeVisible();
    await expect(Number(getComputedStyle(el).opacity)).toBeGreaterThan(0);
    await expect(el.getBoundingClientRect().width).toBeGreaterThan(0);
    await expect(el.getBoundingClientRect().height).toBeGreaterThan(0);
  }
  const [r, c, d] = [nav, chip, disc].map((el) => el.getBoundingClientRect());
  await expect(nav.scrollWidth).toBeLessThanOrEqual(nav.clientWidth);
  for (const box of [c, d]) {
    await expect(box.left).toBeGreaterThanOrEqual(r.left);
    await expect(box.right).toBeLessThanOrEqual(r.right);
  }
  await expect(d.right).toBeLessThanOrEqual(c.right + 3);
};

/** The rail chip holds its face inside the rail. At 390 the shell hides the rail, so the page itself must not scroll sideways. */
const chipFitsRail = (width: number): NonNullable<Story["play"]> => async ({ canvasElement }) => {
  await expect(window.innerWidth).toBe(width);
  const rail = width > 760;
  const root = canvasElement.ownerDocument.documentElement;
  await expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
  const nav = canvasElement.querySelector<HTMLElement>("[data-rail]")!;
  await expect(getComputedStyle(nav).display !== "none").toBe(rail);
  if (rail) await chipInRail(nav);
};
const longMe = { id: "carrie", name: longName, avatarHue: 200 };
export const RailChipLongName390: Story = { args: { me: longMe }, globals: { viewport: { value: "phone", isRotated: false } }, play: chipFitsRail(390) };
export const RailChipLongName390Dark: Story = { ...RailChipLongName390, globals: { viewport: { value: "phone", isRotated: false }, theme: "dark" } };
export const RailChipLongName1440: Story = { args: { me: longMe }, globals: { viewport: { value: "wide1440", isRotated: false } }, play: chipFitsRail(1440) };
export const RailChipLongName1440Dark: Story = { ...RailChipLongName1440, globals: { viewport: { value: "wide1440", isRotated: false }, theme: "dark" } };
export const RailChipLongName1920: Story = { args: { me: longMe }, parameters: wide1920, globals: { viewport: { value: "wide1920", isRotated: false } }, play: chipFitsRail(1920) };
export const RailChipLongName1920Dark: Story = { ...RailChipLongName1920, globals: { viewport: { value: "wide1920", isRotated: false }, theme: "dark" } };

/** At 390 the shell shows no rail, so the real compact chip is read in a rail-width box of its own: same markup and CSS, long name. */
export const RailChipLongName390Box: Story = {
  globals: { viewport: { value: "phone", isRotated: false } },
  render: () => (
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
      <nav aria-label="Main" data-rail="" style={{ display: "flex", width: "var(--tt-rail-w)", height: 200 }}>
        <span data-rail-me="">
          <AccountMenu compact me={longMe} orgSlug="acme" />
        </span>
      </nav>
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(window.innerWidth).toBe(390);
    await chipInRail(canvasElement.querySelector<HTMLElement>("[data-rail]")!);
  },
};
export const RailChipLongName390BoxDark: Story = { ...RailChipLongName390Box, globals: { viewport: { value: "phone", isRotated: false }, theme: "dark" } };

export const PluginRoom: Story = {
  ...Phone,
  args: {
    room: true,
    status: "live",
    actions: <>
      <section data-plugin-slot="toolbar" className="w-12 shrink-0">A</section>
      <section data-plugin-slot="toolbar" className="w-12 shrink-0">B</section>
      <div data-room-tools="" className="flex items-center gap-1">
        <button className="tt-btn tt-room-invite" aria-label="Invite">+<span>Invite</span></button>
        <button className="tt-btn tt-btn-icon" aria-label="Room options">…</button>
      </div>
    </>,
    children: <>
      <div className="tt-throw-strip">People</div>
      <section data-plugin-slot="room" aria-label="Coffee room">
        <button className="mt-auto">Vote</button>
      </section>
    </>,
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const title = page.getByRole("heading", { level: 1 });
    await expect(title.clientHeight).toBeLessThanOrEqual(28);
    await expect(title.clientWidth).toBeGreaterThanOrEqual(70);
    const tabs = page.getByRole("navigation", { name: "Main" }).getBoundingClientRect();
    const vote = page.getByRole("button", { name: "Vote" }).getBoundingClientRect();
    await expect(vote.bottom).toBeCloseTo(tabs.top, 0);
  },
};
