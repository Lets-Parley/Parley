import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useRef } from "react";
import { expect, userEvent, within } from "storybook/test";
import { ActionMenu, MenuDivider, menuItem } from "./ActionMenu";
import { buttonQuiet } from "./Modal";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

const meta = {
  component: ActionMenu,
  decorators: [tabletop],
  args: {
    label: "Room options",
    trigger: "Room options",
    triggerClassName: buttonQuiet,
    menu: true,
    children: (close) => (
      <>
        <button type="button" className={menuItem} onClick={close}>Hand off the room…</button>
        <button type="button" className={menuItem} onClick={close}>Full celebrations</button>
        <MenuDivider />
        <button type="button" className={menuItem + " text-(color:--tt-stop) hover:text-(color:--tt-stop)"} onClick={close}>End room</button>
      </>
    ),
  },
} satisfies Meta<typeof ActionMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Menu: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = page.getByRole("button", { name: "Room options" });
    await userEvent.click(trigger);
    await expect(await page.findByRole("menuitem", { name: "Hand off the room…" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect(page.getByRole("menuitem", { name: "End room" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(page.getByRole("menuitem", { name: "Hand off the room…" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(trigger).toHaveFocus();
  },
};
export const MenuDark: Story = { globals: { theme: "dark" } };
/** Links stay a disclosure: ordinary links in the tab order, no menu roles. */
export const LinkList: Story = {
  args: {
    menu: false,
    label: "Session tools",
    trigger: "Session tools",
    children: (close) => (
      <>
        <a href="#present" className={menuItem} onClick={close}>Present</a>
        <a href="#export" className={menuItem} onClick={close}>Export CSV</a>
      </>
    ),
  },
};
export const LinkListDark: Story = { ...LinkList, globals: { theme: "dark" } };

/** Heading and footer slots: what the list is for, and a note under it. Left open. */
export const HeadingAndFooter: Story = {
  args: {
    label: "Estimate",
    trigger: "Estimate",
    heading: "Pick an estimate",
    footer: "Saved to the story when you pick.",
    children: (close) => (
      <>
        <button type="button" className={menuItem} onClick={close}>3 points</button>
        <button type="button" className={menuItem} onClick={close}>5 points</button>
        <button type="button" className={menuItem + " tt-menu-item-danger"} onClick={close}>Clear the estimate</button>
      </>
    ),
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(page.getByRole("button", { name: "Estimate" }));
    await expect(await page.findByText("Pick an estimate")).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "3 points" })).toHaveFocus();
  },
};
export const HeadingAndFooterDark: Story = { ...HeadingAndFooter, globals: { theme: "dark" } };

function OnACard(props: Parameters<typeof ActionMenu>[0]) {
  const card = useRef<HTMLDivElement>(null);
  return (
    <div ref={card} className="tt-card tt-pad" style={{ width: 280, marginLeft: 120, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
      <span>PLAT-412</span>
      <ActionMenu {...props} anchorRef={card} />
    </div>
  );
}
/** Card-anchored: the list hangs off the card's edge, not the small trigger. Left open. */
export const CardAnchored: Story = {
  args: { label: "Story options", trigger: "Story options", triggerClassName: "tt-btn tt-btn-ghost tt-btn-sm" },
  render: (args) => <OnACard {...args} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(page.getByRole("button", { name: "Story options" }));
    const list = await page.findByRole("menu", { name: "Story options" });
    const card = canvasElement.querySelector(".tt-card")!.getBoundingClientRect();
    await expect(Math.round(list.getBoundingClientRect().top)).toBe(Math.round(card.bottom + 6));
  },
};
export const CardAnchoredDark: Story = { ...CardAnchored, globals: { theme: "dark" } };
