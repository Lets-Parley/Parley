import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { StandupCircle, type CircleSeat } from "./StandupCircle";

const team: CircleSeat[] = [
  { id: "carrie", name: "Carrie Lawson", hue: 30, icon: "ada", state: "spoken", label: "Spoke" },
  { id: "kyle", name: "Kyle Brennan", hue: 200, icon: "bo", state: "speaking", label: "Speaking" },
  { id: "yolanda", name: "Yolanda Pierce", hue: 120, icon: "kit", state: "waiting", label: "Up next", me: true },
  { id: "derek", name: "Derek Holt", hue: 280, icon: "otto", state: "waiting", label: "Waiting" },
  { id: "meghan", name: "Meghan Fischer", hue: 340, icon: "mira", state: "skipped", label: "Skipped" },
  { id: "rafael", name: "Rafael Ortiz", hue: 160, state: "waiting", label: "Waiting", facilitator: true },
  { id: "levi", name: "Levi Hartmann", hue: 60, state: "away", label: "Away" },
];

/** The facilitator's Next button, wired to the piece: each press throws it on. */
function Round({ seats = team }: { seats?: CircleSeat[] }) {
  const [i, setI] = useState(1);
  return (
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s4)", minHeight: "100vh" }}>
      <StandupCircle seats={seats} holder={seats[i]?.id ?? null} footer={seats.length > 0 && <span>Next: {seats[(i + 1) % seats.length]?.name}</span>}>
        {seats.length > 0 && <button type="button" className="tt-btn" onClick={() => setI((n) => (n + 1) % seats.length)}>Next</button>}
      </StandupCircle>
    </div>
  );
}

const meta = {
  component: Round,
  parameters: {
    layout: "fullscreen",
    viewport: {
      options: {
        phone: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        wide: { name: "Wide 1920", styles: { width: "1920px", height: "1080px" }, type: "desktop" },
      },
    },
  },
} satisfies Meta<typeof Round>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Passing: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("button", { name: "Next" }));
    await expect(c.getByText("Next: Derek Holt")).toBeVisible();
    // On a short, wide felt no seat's avatar, name or state comes within 24px of another seat's (#1370).
    const parts = [...canvasElement.querySelectorAll<HTMLElement>(".tt-su-ring .tt-su-spot")].map((s) => [...s.querySelectorAll("[data-seat-av], [data-seat-name], [data-seat-state]")].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0));
    for (const [i, a] of parts.entries())
      for (const b of parts.slice(i + 1))
        for (const p of a)
          for (const q of b) await expect(Math.max(q.left - p.right, p.left - q.right, q.top - p.bottom, p.top - q.bottom), "seats apart").toBeGreaterThanOrEqual(24);
  },
};
export const Dark: Story = { globals: { theme: "dark" } };
export const Wide: Story = { globals: { viewport: { value: "wide", isRotated: false } } };
export const Phone: Story = { globals: { viewport: { value: "phone", isRotated: false } } };
export const Empty: Story = {
  args: { seats: [] },
  parameters: { focusCheck: "no-controls" },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("button", { name: "Next" })).toBeNull();
  },
};
