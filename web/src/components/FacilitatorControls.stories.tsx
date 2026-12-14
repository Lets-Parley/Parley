import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { FacilitatorClaim, FacilitatorHandoff } from "./FacilitatorControls";
import type { Envelope, Person } from "../lib/api";
import { ToastProvider } from "../lib/ui";
import { oneEdge } from "../test/oneEdge";

const people: Person[] = [
  // Initials, not a portrait: the claim card's avatar must hold 4.5:1 (axe color-contrast) with the initials drawn.
  { userId: "carrie", name: "Carrie Lawson", avatarHue: 200, spectator: false },
  { userId: "kyle", name: "Kyle Brennan", avatarHue: 30, spectator: false },
  { userId: "guest", name: "Levi", avatarHue: 120, spectator: false, guest: true },
];

const tabletop: Decorator = (Story) => (
  <ToastProvider>
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", minHeight: 320 }}>
      <Story />
    </div>
  </ToastProvider>
);

const meta = {
  component: FacilitatorHandoff,
  decorators: [tabletop],
  parameters: { viewport: { options: { phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } },
  args: { env: { participants: people, facilitatorId: "carrie" }, onTransfer: fn(async () => true) },
} satisfies Meta<typeof FacilitatorHandoff>;
export default meta;
type Story = StoryObj<typeof meta>;
const phone = { viewport: { value: "phone", isRotated: false } };

export const HandoffButton: Story = {};
export const HandoffButtonDark: Story = { globals: { theme: "dark" } };
/** The roster offers members only: not the holder, not a link guest. */
export const HandoffRoster: Story = {
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Hand off" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "Hand the room to someone else" });
    await expect(within(dialog).getAllByRole("button", { name: /Kyle Brennan|Levi|Carrie/ })).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole("button", { name: /Kyle Brennan/ }));
    await expect(args.onTransfer).toHaveBeenCalledWith(people[1]);
    await waitFor(() => expect(canvasElement.ownerDocument.querySelector("dialog[open]")).toBeNull());
  },
};
export const HandoffRosterDark: Story = { ...HandoffRoster, globals: { theme: "dark" } };
export const HandoffNobody: Story = {
  args: { env: { participants: [people[0], people[2]], facilitatorId: "carrie" }, open: true, onOpenChange: fn() },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement.ownerDocument.body).findByText("There is nobody else here who can take it yet.")).toBeVisible();
  },
};
export const HandoffNobodyDark: Story = { ...HandoffNobody, globals: { theme: "dark" } };

const stranded = (secondsOffline: number) =>
  ({
    id: "s1",
    participants: people,
    facilitatorId: "carrie",
    facilitatorConnected: false,
    facilitatorOfflineSince: "2026-12-10T17:00:00Z",
    serverTime: new Date(Date.parse("2026-12-10T17:00:00Z") + secondsOffline * 1000).toISOString(),
    endedAt: null,
  }) as unknown as Envelope;

/** Grace is over: Claim facilitator is live and is the one lead. */
export const Claimable: Story = {
  render: () => <FacilitatorClaim env={stranded(90)} isFacilitator={false} guest={false} onClaim={async () => true} />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/lost connection/)).toBeVisible();
    await oneEdge(canvasElement, /^Claim facilitator$/);
  },
};
export const ClaimableDark: Story = { ...Claimable, globals: { theme: "dark" } };
export const ClaimablePhone: Story = { ...Claimable, globals: phone };
export const ClaimablePhoneDark: Story = { ...Claimable, globals: { ...phone, theme: "dark" } };
/** The compact line a phone's hand dock uses. */
export const ClaimableCompactPhone: Story = {
  render: () => <FacilitatorClaim compact env={stranded(90)} isFacilitator={false} guest={false} onClaim={async () => true} />,
  globals: phone,
  play: Claimable.play,
};
export const ClaimableCompactPhoneDark: Story = { ...ClaimableCompactPhone, globals: { ...phone, theme: "dark" } };
/** Still inside the grace period: the button counts down, disabled, and nothing leads. */
export const Waiting: Story = {
  render: () => <FacilitatorClaim env={stranded(20)} isFacilitator={false} guest={false} onClaim={async () => true} />,
  parameters: { focusCheck: "no-controls" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/lost connection/)).toBeVisible();
    await expect(within(canvasElement).getByRole("button", { name: /^Claim in 0:/ })).toBeDisabled();
  },
};
export const WaitingDark: Story = { ...Waiting, globals: { theme: "dark" } };
