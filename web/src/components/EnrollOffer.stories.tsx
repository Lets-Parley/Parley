import type { Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter } from "react-router-dom";
import { expect, within } from "storybook/test";
import { EnrollDeadEnd, EnrollOffer } from "./EnrollOffer";
import { oneEdge } from "../test/oneEdge";

// The question a signed-in outsider gets when an invite can add them to an org.
const meta = {
  component: EnrollOffer,
  decorators: [(Story) => <MemoryRouter><Story /></MemoryRouter>],
  parameters: { layout: "fullscreen", viewport: { options: { phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } },
  args: { orgName: "Acme Corp", spaceName: "Platform Team", onJoin: () => {} },
} satisfies Meta<typeof EnrollOffer>;
export default meta;
type Story = StoryObj<typeof meta>;

const phone = { viewport: { value: "phone", isRotated: false } };

/** Join is the only edged lead; Not now is a quiet way home. */
export const Offer: Story = {
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Join Acme Corp/);
    await expect(within(canvasElement).getByRole("link", { name: "Not now" })).toBeTruthy();
  },
};
export const OfferDark: Story = { ...Offer, globals: { theme: "dark" } };
export const OfferPhone: Story = { ...Offer, globals: phone };
export const OfferPhoneDark: Story = { ...Offer, globals: { ...phone, theme: "dark" } };

/** An org's own invite: no space comes with it. */
export const OrgOnly: Story = {
  args: { spaceName: undefined },
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Join Acme Corp/);
    await expect(within(canvasElement).getByText(/^This invite makes you a member of Acme Corp/)).toBeTruthy();
  },
};
export const OrgOnlyPhoneDark: Story = { ...OrgOnly, globals: { ...phone, theme: "dark" } };

/** The org's cap was hit: the question stays, with the reason under it. */
export const OfferCapped: Story = {
  args: { error: "too many people joined this org in the last hour — try again later" },
};

/** The org does not add people by invite. */
export const Refused: Story = {
  render: () => <EnrollDeadEnd kind="refused" spaceName="Platform Team" />,
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Go to your spaces/);
  },
};
export const RefusedDark: Story = { ...Refused, globals: { theme: "dark" } };
export const RefusedPhone: Story = { ...Refused, globals: phone };

/** The space's join code changed since the link was made. */
export const OutOfDate: Story = {
  render: () => <EnrollDeadEnd kind="stale" spaceName="Platform Team" />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByText(/admin/)).toBeNull();
  },
};
export const OutOfDateDark: Story = { ...OutOfDate, globals: { theme: "dark" } };
export const OutOfDatePhone: Story = { ...OutOfDate, globals: phone };

/** The handle ran out during a sign-in round trip. */
export const Expired: Story = { render: () => <EnrollDeadEnd kind="expired" spaceName="Platform Team" /> };

/** An org invite that was replaced, revoked or never existed: one page for all of them. */
export const Dead: Story = {
  render: () => <EnrollDeadEnd kind="dead" />,
  play: async ({ canvasElement }) => {
    await oneEdge(canvasElement, /Go to your spaces/);
  },
};
export const DeadPhoneDark: Story = { ...Dead, globals: { ...phone, theme: "dark" } };

/** The page was refreshed, so it no longer holds the invite. */
export const Missing: Story = { render: () => <EnrollDeadEnd kind="missing" /> };
export const MissingPhoneDark: Story = { ...Missing, globals: { ...phone, theme: "dark" } };

/** A long name with nowhere to break still stays inside the page. */
export const LongOrgName: Story = {
  args: { orgName: "Internationalplatformengineeringandinfrastructureorganizations64", spaceName: undefined },
  globals: phone,
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole("button");
    const text = document.createRange();
    text.selectNodeContents(button);
    await expect(text.getBoundingClientRect().top - button.getBoundingClientRect().top).toBeGreaterThanOrEqual(8);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};
