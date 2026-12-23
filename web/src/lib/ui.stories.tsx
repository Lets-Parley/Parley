import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { buttonQuiet } from "../components/Modal";
import { ToastProvider, useToast } from "./ui";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

function Say({ msg, fallback }: { msg: string; fallback?: string }) {
  const say = useToast();
  return <button type="button" className={buttonQuiet} onClick={() => say(msg, fallback)}>Show toast</button>;
}

const meta = {
  title: "Toast",
  component: Say,
  decorators: [(Story) => <ToastProvider><Story /></ToastProvider>, tabletop],
  args: { msg: "Join code copied" },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Show toast" }));
    await expect(within(canvasElement.ownerDocument.body).getByRole("status")).toHaveTextContent(/./);
  },
} satisfies Meta<typeof Say>;
export default meta;
type Story = StoryObj<typeof meta>;
const dark = { globals: { theme: "dark" } };

export const Copied: Story = {};
export const CopiedDark: Story = { ...dark };
/** The clipboard refused: the text stays on screen to select by hand. */
export const CopyFallback: Story = { args: { msg: "Could not copy — copy it by hand.", fallback: "K7QM4PAC" } };
export const CopyFallbackDark: Story = { ...CopyFallback, ...dark };
