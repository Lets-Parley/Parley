import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { splitFanOf } from "../lib/splitFan";
import { splitEnv } from "./splitStoryFixtures";
import { SplitRail } from "./SplitRail";

const fan = splitFanOf(splitEnv("plan", "b").state, "parent")!;
const toggled = (panel: HTMLElement, newState: "open" | "closed") =>
  fireEvent(panel, Object.assign(new Event("toggle"), { newState, oldState: newState === "open" ? "closed" : "open" }));

describe("SplitRail story details", () => {
  it("takes focus when opened and hands it back to its trigger when closed", () => {
    render(<SplitRail fan={fan} currentStoryId="b" canEdit={false} />);
    const trigger = screen.getByRole("button", { name: "Story details" });
    const panel = document.getElementById(trigger.getAttribute("popovertarget")!)!;
    expect(panel.getAttribute("tabindex")).toBe("-1");
    // jsdom will not focus a closed popover, so assert the calls.
    const panelFocus = vi.spyOn(panel, "focus");
    const triggerFocus = vi.spyOn(trigger, "focus");
    toggled(panel, "open");
    expect(panelFocus).toHaveBeenCalledTimes(1);
    expect(triggerFocus).not.toHaveBeenCalled();
    toggled(panel, "closed");
    expect(triggerFocus).toHaveBeenCalledTimes(1);
  });

  it("omits the trigger when the display is shared", () => {
    render(<SplitRail fan={fan} currentStoryId="b" canEdit={false} showDetails={false} />);
    expect(screen.queryByRole("button", { name: "Story details" })).toBeNull();
  });

  it("shows the trigger without onDeal, for the story on the table only", () => {
    render(<SplitRail fan={fan} currentStoryId="b" canEdit={false} />);
    expect(screen.getAllByRole("button", { name: "Story details" }).length).toBe(1);
  });
});
