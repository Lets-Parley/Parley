import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { BackCrumb } from "./BackCrumb";
import { renderApp } from "../test/render";

const items = [
  { label: "Acme", to: "/o/acme" },
  { label: "Platform Team", to: "/o/acme/s/platform-team" },
  { label: "Sprint 34" },
];

describe("BackCrumb", () => {
  it("makes the parent crumb the way back and the last crumb the heading", () => {
    renderApp(<BackCrumb items={items} />, { route: "/session/1" });
    expect(screen.getByRole("link", { name: "Back to Platform Team" }).getAttribute("href")).toBe("/o/acme/s/platform-team");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sprint 34");
  });

  it("skips a crumb that links to the page you are on", () => {
    renderApp(<BackCrumb items={items} />, { route: "/o/acme/s/platform-team" });
    expect(screen.queryByRole("link", { name: /Platform Team/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Back to Acme" })).toBeTruthy();
  });

  it("gives a guest plain text and no way back", () => {
    renderApp(<BackCrumb items={items} guest lead={<button>Acme</button>} />, { route: "/session/1" });
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Platform Team")).toBeTruthy();
  });
});
