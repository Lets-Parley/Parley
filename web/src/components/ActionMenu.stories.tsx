import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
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
        <button type="button" className={menuItem} onClick={close}>Calm celebrations</button>
        <MenuDivider />
        <button type="button" className={menuItem + " text-stop hover:text-stop"} onClick={close}>End room</button>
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
