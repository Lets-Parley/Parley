import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import { expect, fn, userEvent, within } from "storybook/test";
import { EndedBanner } from "./EndedBanner";
import type { Envelope } from "../lib/api";
import { oneEdge } from "../test/oneEdge";

const tabletop: Decorator = (Story) => (
  <MemoryRouter>
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 760 }}>
      <Story />
    </div>
  </MemoryRouter>
);

const env = { id: "s1", orgSlug: "acme", spaceSlug: "platform-team", endedAt: "2026-12-10T17:07:00Z" } as Envelope;

const meta = {
  component: EndedBanner,
  decorators: [tabletop],
  parameters: { viewport: { options: { phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } },
  args: { env, guest: false, isFacilitator: true, announce: false, onReopen: fn() },
} satisfies Meta<typeof EndedBanner>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Back to the space is the one lead; Reopen it stays quiet. */
export const Facilitator: Story = {
  play: async ({ canvasElement, args }) => {
    await oneEdge(canvasElement, /Back to the space/);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Reopen it" }));
    await expect(args.onReopen).toHaveBeenCalledOnce();
  },
};
export const FacilitatorDark: Story = { ...Facilitator, globals: { theme: "dark" } };
export const Phone: Story = { ...Facilitator, globals: { viewport: { value: "phone", isRotated: false } } };
export const PhoneDark: Story = { ...Facilitator, globals: { viewport: { value: "phone", isRotated: false }, theme: "dark" } };

export const Member: Story = {
  args: { isFacilitator: false },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Back to the space/);
    await expect(within(canvasElement).queryByRole("button", { name: "Reopen it" })).toBeNull();
  },
};
export const MemberDark: Story = { ...Member, globals: { theme: "dark" } };

/** A link guest's capability is this room alone: no way out to the space, no Reopen. */
export const Guest: Story = {
  args: { guest: true, isFacilitator: false },
  parameters: { focusCheck: "no-controls" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("link")).toBeNull();
  },
};
export const GuestDark: Story = { ...Guest, globals: { theme: "dark" } };

/** This tab watched the room end: the heading takes focus and a status says so once. */
export const JustEnded: Story = {
  args: { announce: true },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("heading", { name: "This session has ended" })).toHaveFocus();
    await expect(within(canvasElement).getByRole("status")).toHaveTextContent("This session has ended.");
    await oneEdge(canvasElement, /Back to the space/);
  },
};
export const JustEndedDark: Story = { ...JustEnded, globals: { theme: "dark" } };
