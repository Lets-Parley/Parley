import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { TtIcon } from "./TtIcon";

describe("TtIcon", () => {
  it("stays out of the accessibility tree; the control carries the label", () => {
    const { container } = render(<TtIcon name="moon" />);
    expect(container.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });
});
