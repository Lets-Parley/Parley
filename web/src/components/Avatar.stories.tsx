import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { Avatar } from "./Avatar";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

const meta = { parameters: { focusCheck: "no-controls" }, component: Avatar, args: { name: "Ada Lovelace", hue: 210 } } satisfies Meta<typeof Avatar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { decorators: [tabletop] };
export const Dark: Story = { decorators: [tabletop], globals: { theme: "dark" } };
export const Facilitator: Story = { args: { facilitator: true, size: "lg" }, decorators: [tabletop] };
export const FacilitatorDark: Story = { ...Facilitator, globals: { theme: "dark" } };
export const Portrait: Story = { args: { icon: "ada", size: "lg" }, decorators: [tabletop] };
// Avataaars faces through the one face path, 96px down to 24px.
const cast = [
  ["Carrie Lawson", "a-5410321"], ["Kyle Brennan", "a-1600040"], ["Yolanda Pierce", "a-9060332"], ["Derek Holt", "a-2154070"],
  ["Meghan Fischer", "a-6230161"], ["Rafael Ortiz", "a-4042000"], ["Levi Hartmann", "a-3710410"],
] as const;
export const Faces: Story = {
  decorators: [tabletop],
  render: () => (
    <div style={{ display: "grid", gap: 12 }}>
      {(["xl", "lg", "md", "sm", "xs"] as const).map((size) => (
        <div key={size} style={{ display: "flex", gap: 10, alignItems: "center" }}>
          {cast.map(([name, icon]) => (
            <Avatar key={name} name={name} icon={icon} size={size} />
          ))}
        </div>
      ))}
    </div>
  ),
};
export const FacesDark: Story = { ...Faces, globals: { theme: "dark" } };
// Out-of-range digits and unknown ids fall back to initials.
export const FaceFallback: Story = { args: { icon: "a-d000000", size: "lg" }, decorators: [tabletop] };
// Outside the scope the Maritime chip is unchanged.
export const Maritime: Story = { args: { facilitator: true, size: "lg" } };

// Offline in the Tabletop scope: a quiet disc, not opacity, so the initials
// keep AA (the a11y check runs on this story in both themes).
export const Offline: Story = {
  args: { dim: true, size: "lg" },
  decorators: [tabletop],
  play: async ({ canvasElement }) => {
    const chip = within(canvasElement).getByRole("img", { name: "Ada Lovelace" });
    await expect(getComputedStyle(chip).opacity).toBe("1");
  },
};
export const OfflineDark: Story = { ...Offline, globals: { theme: "dark" } };

/** Initials that grow when uppercased ("ßß" is "SSSS") still fit the smallest discs at the 12px floor. */
export const ExpandingInitials: Story = {
  decorators: [tabletop],
  render: () => (
    <div style={{ display: "flex", gap: 12 }}>
      <Avatar name="ßß" size="xs" />
      <Avatar name="ßß" size="sm" />
      <Avatar name="ß ß" size="xs" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const discs = [...canvasElement.querySelectorAll<HTMLElement>("[data-avatar-disc]")];
    await expect(discs).toHaveLength(3);
    for (const disc of discs) {
      const text = [...disc.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())!;
      const range = document.createRange();
      range.selectNodeContents(text);
      const [r, d] = [range.getBoundingClientRect(), disc.getBoundingClientRect()];
      await expect(parseFloat(getComputedStyle(disc).fontSize)).toBeGreaterThanOrEqual(12);
      await expect(r.left >= d.left && r.right <= d.right, `${text.textContent} [${r.width}] fits its ${d.width}px disc`).toBe(true);
    }
  },
};
