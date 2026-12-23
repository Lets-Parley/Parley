import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { TtIcon } from "./TtIcon";

describe("TtIcon", () => {
  it("stays out of the accessibility tree; the control carries the label", () => {
    const { container } = render(<TtIcon name="moon" />);
    expect(container.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws the poker kind icon without marigold", () => {
    const { container } = render(<TtIcon name="k-poker" />);
    expect(container.innerHTML).not.toContain("--tt-signal");
    expect(container.innerHTML).toContain("--tt-felt-ink-soft");
  });
});
