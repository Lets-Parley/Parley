import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { MenuSwitch, RoomToolbar } from "./RoomToolbar";
import { menuItem } from "./ActionMenu";
import { useState, type ComponentProps } from "react";
import { RoomHeaderContext } from "../lib/roomHeader";

const tabletop: Decorator = (Story, { globals, args }) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s6)" }}>
    <Story args={{ ...args, isDark: globals.theme === "dark" }} />
  </div>
);

const meta = {
  component: RoomToolbar,
  decorators: [tabletop],
  args: { kind: "poker", presentHref: "#present", soundOn: true, canManage: true, onAction: fn(), onInvite: fn(), onToggleTheme: fn() },
} satisfies Meta<typeof RoomToolbar>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Light --tt-sunken, #E6E8EC. */
const SUNKEN = "rgb(230, 232, 236)";

/** A viewport change lands as a late resize, which closes an open menu; let it pass first. */
const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

/** Behavior plays end with the menu closed and nothing focused. */
const rest = async (body: HTMLElement) => {
  if (within(body).queryByRole("menu")) await userEvent.keyboard("{Escape}");
  (body.ownerDocument.activeElement as HTMLElement | null)?.blur();
};

export const Poker: Story = {
  play: async ({ canvasElement }) => {
    const present = within(canvasElement).getByRole("link", { name: /Present/ });
    const label = within(present).getByText("Present").getBoundingClientRect();
    const pill = present.getBoundingClientRect();
    await expect(Math.abs(label.top + label.height / 2 - (pill.top + pill.height / 2))).toBeLessThanOrEqual(1);
  },
};
export const PokerDark: Story = { globals: { theme: "dark" } };
/** The Celebration animations switch is drawn from aria-checked: go when on, grey once calm. */
export const CalmSwitchInteraction: Story = {
  globals: { theme: "light" },
  play: async ({ canvasElement }) => {
    await settle();
    const body = canvasElement.ownerDocument.body;
    const page = within(body);
    await userEvent.click(page.getByRole("button", { name: "Room options" }));
    const calm = page.getByRole("menuitemcheckbox", { name: "Celebration animations" });
    const track = () => getComputedStyle(calm.querySelector(".tt-switch")!).backgroundColor;
    await expect(calm).toHaveAttribute("aria-checked", "true");
    const on = track();
    await userEvent.click(calm);
    await expect(calm).toHaveAttribute("aria-checked", "false");
    await waitFor(() => expect(track()).toBe("rgb(118, 126, 141)"));
    await expect(on).toBe("rgb(20, 89, 75)");
    await userEvent.click(calm);
    await rest(body);
  },
};
export const PokerInteraction: Story = {
  play: async ({ canvasElement, args }) => {
    await settle();
    const body = canvasElement.ownerDocument.body;
    const page = within(body);
    const trigger = page.getByRole("button", { name: "Room options" });
    await userEvent.click(trigger);
    await expect(page.getByRole("menuitem", { name: "Export CSV" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(page.getByRole("menuitemcheckbox", { name: "Celebration animations" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect(page.getByRole("menuitem", { name: "End room" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onAction).toHaveBeenCalledWith("end");
    await expect(trigger).toHaveFocus();
    await rest(body);
  },
};
export const Standup: Story = {
  args: { kind: "standup" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("link", { name: /Present/ })).toBeVisible();
  },
};
/** Retro has no shared-screen view, so no Present. */
export const Retro: Story = {
  args: { kind: "retro" },
  play: async ({ canvasElement, globals }) => {
    const dark = globals.theme === "dark";
    await expect(getComputedStyle(canvasElement.firstElementChild!).backgroundColor).toBe(dark ? "rgb(16, 18, 22)" : "rgb(243, 244, 246)");
    await expect(within(canvasElement).getByRole("button", { name: dark ? "Switch to light theme" : "Switch to dark theme" })).toBeVisible();
    await expect(within(canvasElement).queryByRole("link", { name: /Present/ })).toBeNull();
  },
};
export const RetroDark: Story = { ...Retro, globals: { theme: "dark" } };
/** Members and guests: no Invite, no Hand off or End. */
export const Member: Story = { args: { canManage: false, soundOn: false, onInvite: undefined } };
export const MemberInteraction: Story = {
  args: Member.args,
  play: async ({ canvasElement }) => {
    await settle();
    const body = canvasElement.ownerDocument.body;
    const page = within(body);
    await userEvent.click(page.getByRole("button", { name: "Room options" }));
    await expect(page.queryByRole("menuitem", { name: "End room" })).toBeNull();
    await rest(body);
  },
};

/** Icon tools carry names and a CSS tooltip; the open trigger keeps its sunken fill. */
export const ToolsInteraction: Story = {
  globals: { theme: "light" },
  play: async ({ canvasElement }) => {
    await settle();
    const body = canvasElement.ownerDocument.body;
    const page = within(body);
    await expect(page.getByRole("button", { name: "Sounds" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Switch to dark theme" })).toBeVisible();
    const trigger = page.getByRole("button", { name: "Room options" });
    const tip = () => getComputedStyle(trigger, "::after").content;
    await userEvent.tab();
    while (canvasElement.ownerDocument.activeElement !== trigger) await userEvent.tab();
    await expect(tip()).toBe('"Room options"');
    await userEvent.keyboard("{Enter}");
    await expect(page.getByRole("menu")).toBeVisible();
    await waitFor(() => expect(getComputedStyle(trigger).backgroundColor).toBe(SUNKEN));
    // Even with the trigger focused, the open menu hides its tip so it cannot cover the first row.
    trigger.focus({ focusVisible: true } as FocusOptions);
    await expect(trigger.matches(":focus-visible")).toBe(true);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(tip()).toBe("none");
    await userEvent.click(trigger);
    await rest(body);
    await waitFor(() => expect(getComputedStyle(trigger).backgroundColor).toBe("rgba(0, 0, 0, 0)"));
  },
};
/** At 390 Present, Sounds and Theme fold into Room options; nothing scrolls sideways. */
export const Phone: Story = {
  parameters: { viewport: { options: { phone: { name: "Phone", styles: { width: "390px", height: "844px" } } } } },
  globals: { viewport: { value: "phone" } },
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument.documentElement;
    await expect(doc.scrollWidth).toBeLessThanOrEqual(doc.clientWidth);
    await expect(within(canvasElement).queryByRole("link", { name: /Present/ })).toBeNull();
    await expect(within(canvasElement).getByRole("button", { name: "Invite" })).toBeVisible();
    // The options tooltip on keyboard focus must not widen the page either.
    const trigger = within(canvasElement).getByRole("button", { name: "Room options" });
    trigger.focus({ focusVisible: true } as FocusOptions);
    await expect(getComputedStyle(trigger, "::after").content).toBe('"Room options"');
    // Anchored to the trigger's right edge, not centered past it.
    await expect(getComputedStyle(trigger, "::after").right).toBe("0px");
    await expect(doc.scrollWidth).toBeLessThanOrEqual(doc.clientWidth);
    trigger.blur();
  },
};
export const PhoneInteraction: Story = {
  ...Phone,
  play: async ({ canvasElement }) => {
    await settle();
    const body = canvasElement.ownerDocument.body;
    const page = within(body);
    await userEvent.click(page.getByRole("button", { name: "Room options" }));
    await expect(page.getByRole("menuitem", { name: "Present" })).toHaveFocus();
    await expect(page.getByRole("menuitemcheckbox", { name: "Sounds" })).toBeVisible();
    await rest(body);
  },
};

/** Beside another menu: a visible label, a room setting listed with Celebration animations, no Sounds (the shell owns them), no export for a guest. */
export const LabeledWithSettingInteraction: Story = {
  args: {
    soundOn: undefined,
    canExport: false,
    menuLabel: "Room",
    settings: (
      <button type="button" role="menuitemcheckbox" aria-checked={false} className={menuItem}>
        Table effects
        <MenuSwitch />
      </button>
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole("button", { name: "Sounds" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Room options" }));
    const page = within(canvasElement.ownerDocument.body);
    await expect(page.getByRole("menuitemcheckbox", { name: "Table effects" })).toBeVisible();
    await expect(page.queryByRole("menuitem", { name: "Export CSV" })).toBeNull();
  },
};


/** In the shell's header, as a room shows it: the theme switch shows the theme in use, like the top bar's. */
function InHeaderToolbar(props: ComponentProps<typeof RoomToolbar>) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <header data-top="" ref={setSlot} style={{ justifyContent: "flex-end" }} />
      {slot && (
        <RoomHeaderContext.Provider value={{ slot }}>
          <RoomToolbar {...props} />
        </RoomHeaderContext.Provider>
      )}
    </>
  );
}
export const InHeader: Story = {
  render: (args) => <InHeaderToolbar {...args} />,
  play: async ({ canvasElement }) => {
    const theme = await within(canvasElement).findByRole("button", { name: /^Theme: (system|light|dark)\. Switch to (system|light|dark) theme$/ });
    const before = theme.getAttribute("aria-label");
    await userEvent.click(theme);
    await expect(theme.getAttribute("aria-label")).not.toBe(before);
  },
};
export const InHeaderDark: Story = { ...InHeader, globals: { theme: "dark" } };
