import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Modal, buttonPrimary, buttonQuiet, inputClass, labelClass } from "./Modal";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh" }}>
    <Story />
  </div>
);

/** The computed corner and border prove which look applied: outside the
 *  Tabletop scope a 20px panel with a 1px line, inside it a 16px dialog with none. */
const looks = (radius: string, border: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const dialog = canvasElement.ownerDocument.querySelector("dialog")!;
  const s = getComputedStyle(dialog);
  await expect(s.borderTopLeftRadius).toBe(radius);
  await expect(s.borderTopWidth).toBe(border);
};

const meta = {
  component: Modal,
  args: {
    title: "Rename room",
    onClose: () => {},
    children: (
      <>
        <label htmlFor="room-name" className={labelClass} data-label="">Room name</label>
        <input id="room-name" className={inputClass} defaultValue="Sprint 34 planning" />
        <div className="mt-5 flex justify-end gap-2.5">
          <button className={buttonQuiet}>Cancel</button>
          <button className={buttonPrimary}>Save</button>
        </div>
      </>
    ),
  },
} satisfies Meta<typeof Modal>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { play: looks("20px", "1px") };
export const Dark: Story = { globals: { theme: "dark" } };
export const Opaque: Story = { args: { opaque: true } };
export const Tabletop: Story = { decorators: [tabletop], play: looks("16px", "0px") };
export const TabletopDark: Story = { ...Tabletop, globals: { theme: "dark" } };
/** The side panel keeps its own edge, with the Tabletop dialog radius. */
export const TabletopSide: Story = {
  args: { anchor: "side", title: "Platform Team" },
  decorators: [tabletop],
  play: async ({ canvasElement }) => {
    const s = getComputedStyle(canvasElement.ownerDocument.querySelector("dialog")!);
    await expect(s.borderTopWidth).toBe("1px");
    await expect(s.borderTopLeftRadius).toBe("16px");
    const head = canvasElement.ownerDocument.querySelector<HTMLElement>("[data-dialog-head]")!;
    await expect(getComputedStyle(head).backgroundColor).toBe(s.backgroundColor);
  },
};
export const TabletopSideDark: Story = { ...TabletopSide, globals: { theme: "dark" } };
/** No onClose: Escape never dismisses it, however often it is pressed. Chromium
 *  ignores preventDefault on a second cancel, so this needs trusted keys. */
export const UndismissableEscape: Story = {
  args: { onClose: undefined },
  play: async ({ canvasElement }) => {
    if (!("__vitest_browser__" in globalThis)) return;
    const { userEvent } = await import("vitest/browser");
    const dialog = canvasElement.ownerDocument.querySelector("dialog")!;
    for (let i = 0; i < 3; i++) await userEvent.keyboard("{Escape}");
    await expect(dialog.open).toBe(true);
  },
};
