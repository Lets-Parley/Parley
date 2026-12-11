import { useState } from "react";
import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { FaceCustomizer, FaceGrid, FaceStrip } from "./FacePicker";
import { parseFace, type Face } from "../lib/face";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-surface)", padding: "var(--tt-s6)", maxWidth: 760 }}>
    <Story />
  </div>
);

function Grid({ start = "a-3310111", stored = "a-3310111" }: { start?: string; stored?: string }) {
  const [value, setValue] = useState(start);
  return (
    <>
      <h3 id="faces">Choose a face</h3>
      <FaceGrid name="Carrie Whitfield" value={value} stored={stored} onChange={setValue} labelledBy="faces" />
    </>
  );
}
function Builder() {
  const [face, setFace] = useState<Face>(parseFace("a-6410321")!);
  return <FaceCustomizer face={face} onChange={setFace} />;
}
function Strip() {
  const [value, setValue] = useState("a-7220542");
  return <FaceStrip name="Levi Turner" value={value} onChange={setValue} random={() => 0} />;
}

const meta = { component: Grid, decorators: [tabletop] } satisfies Meta<typeof Grid>;
export default meta;
type Story = StoryObj<typeof meta>;

export const PortraitGrid: Story = {};
export const PortraitGridDark: Story = { globals: { theme: "dark" } };
// A legacy voxel face keeps its own Current face cell.
export const PortraitGridLegacy: Story = { args: { start: "bo", stored: "bo" } };
export const PortraitGridKeyboard: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    page.getByRole("radio", { name: "Bo" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(page.getByRole("radio", { name: "Cleo" })).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("w");
    await expect(page.getByRole("radio", { name: "Wren" })).toHaveAttribute("aria-checked", "true");
    (canvasElement.ownerDocument.activeElement as HTMLElement | null)?.blur();
  },
};

export const Customizer: Story = { render: () => <Builder /> };
export const CustomizerDark: Story = { render: () => <Builder />, globals: { theme: "dark" } };

export const JoinStrip: Story = { render: () => <Strip /> };
export const JoinStripDark: Story = { render: () => <Strip />, globals: { theme: "dark" } };
export const JoinStripPhone: Story = { render: () => <Strip />, parameters: { viewport: { defaultViewport: "mobile1" } } };
