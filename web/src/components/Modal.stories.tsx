import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Modal, buttonPrimary } from "./Modal";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh" }}>
    <Story />
  </div>
);

/** The computed corner and border prove which look applied: Maritime is a
 *  20px panel with a 1px line, Tabletop a 16px dialog with none. */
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
    children: <button className={buttonPrimary}>Save</button>,
  },
} satisfies Meta<typeof Modal>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { play: looks("20px", "1px") };
export const Dark: Story = { globals: { theme: "dark" } };
export const Opaque: Story = { args: { opaque: true } };
export const Tabletop: Story = { decorators: [tabletop], play: looks("16px", "0px") };
export const TabletopDark: Story = { ...Tabletop, globals: { theme: "dark" } };
