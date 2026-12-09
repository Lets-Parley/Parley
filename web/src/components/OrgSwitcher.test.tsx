import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OrgSwitcher } from "./OrgSwitcher";
import { renderApp } from "../test/render";
import type { OrgMembership } from "../lib/api";

const orgs: OrgMembership[] = [
  { slug: "acme", name: "Acme", role: "admin" },
  { slug: "guild", name: "Platform Guild", role: "member" },
];

describe("OrgSwitcher", () => {
  it("lists every org, marks the current one, and offers its admin hub to an admin", async () => {
    renderApp(<OrgSwitcher orgs={orgs} current="acme" />);
    await userEvent.click(screen.getByRole("button", { name: "Acme, switch organization" }));
    expect(screen.getByRole("link", { name: "Platform Guild" }).getAttribute("href")).toBe("/o/guild");
    expect(screen.getByRole("link", { name: /Acme/ }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Org admin" }).getAttribute("href")).toBe("/o/acme/admin");
  });

  it("offers no admin hub to a member", async () => {
    renderApp(<OrgSwitcher orgs={orgs} current="guild" />);
    await userEvent.click(screen.getByRole("button", { name: "Platform Guild, switch organization" }));
    expect(screen.queryByRole("link", { name: "Org admin" })).toBeNull();
  });
});
