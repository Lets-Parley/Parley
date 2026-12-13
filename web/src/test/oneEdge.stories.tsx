import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { oneLeadEveryFrame, paintedNow, type Painted } from "./oneEdge";

/** The oneEdge helpers' own checks: each story is a frame a sloppier helper would pass. */
const meta = {
  title: "Test/oneEdge",
  render: () => (
    <div data-world="tabletop" style={{ padding: 24, display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
      <button type="button" className="tt-btn tt-btn-piece" data-lead="">
        Save
      </button>
      {/* A layer over the 2px piece shadow just below the box, not the box itself. */}
      <div style={{ position: "relative", width: 120, height: 12, background: "var(--tt-ground)" }} />
    </div>
  ),
  parameters: { focusCheck: "no-controls" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** A layer over the piece shadow hides the edge as surely as one over the button. */
export const ShadowCovered: Story = {
  play: async ({ canvasElement }) => {
    const [save] = paintedNow(canvasElement);
    await expect(save.name).toBe("Save");
    await expect(save.seen).toBe(false);
  },
};

const lead = (name: string): Painted => ({ name, lead: true, opacity: 1, seen: true, contrast: 7 });
/** An outgoing lead that keeps the edge for frames after the incoming one is on screen fails the handoff. */
export const OutgoingLeadLingers: Story = {
  render: () => <div />,
  play: async () => {
    const to = /^Download CSV$/;
    const leads = [["Deal"], ["Deal", "Download CSV"], ["Deal", "Download CSV"], ["Download CSV"]];
    const lingers = [[lead("Deal")], [lead("Deal")], [lead("Deal")], [lead("Download CSV")]];
    await expect(oneLeadEveryFrame(lingers, { to, leads })).rejects.toThrow(/incoming lead is on screen/);
    const snaps = [[lead("Deal")], [lead("Download CSV")], [lead("Download CSV")], [lead("Download CSV")]];
    await oneLeadEveryFrame(snaps, { to, leads });
    await expect(oneLeadEveryFrame([[lead("Deal")]], { to, leads: [["Deal"]] })).rejects.toThrow(/never came/);
  },
};

/** A pointer-less layer from a stylesheet, not an inline style, still covers the lead. */
export const VeiledByStylesheet: Story = {
  render: () => (
    <div data-world="tabletop" style={{ padding: 24, position: "relative" }}>
      <style>{".veil { position: absolute; inset: 0; background: var(--tt-ground); pointer-events: none; }"}</style>
      <button type="button" className="tt-btn tt-btn-piece" data-lead="">
        Save
      </button>
      <div className="veil" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const [save] = paintedNow(canvasElement);
    await expect(save.seen).toBe(false);
  },
};

/** A pointer-less, childless layer painted only by a gradient still covers the lead. */
export const VeiledByGradient: Story = {
  render: () => (
    <div data-world="tabletop" style={{ padding: 24, position: "relative" }}>
      <button type="button" className="tt-btn tt-btn-piece" data-lead="">
        Save
      </button>
      <div style={{ position: "absolute", inset: 0, backgroundImage: "linear-gradient(var(--tt-ground), var(--tt-ground))", pointerEvents: "none" }} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const [save] = paintedNow(canvasElement);
    await expect(save.seen).toBe(false);
  },
};

/** A pointer-less layer whose only paint (a gradient, or a child) is elsewhere does not hide the lead it merely overlaps. */
export const GradientClearOfLead: Story = {
  render: () => (
    <div data-world="tabletop" style={{ padding: 24, position: "relative" }}>
      <button type="button" className="tt-btn tt-btn-piece" data-lead="">
        Save
      </button>
      <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
        <div style={{ position: "absolute", right: 0, top: 0, width: 20, height: 20, background: "var(--tt-ground)" }} />
      </div>
      <div style={{ position: "absolute", left: 0, top: 0, width: 26, height: 100, backgroundImage: "linear-gradient(transparent, transparent)", pointerEvents: "none" }} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const [save] = paintedNow(canvasElement);
    await expect(save.seen).toBe(true);
  },
};
