import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "react-router-dom";
import { OrgSwitcher } from "./OrgSwitcher";
import { renderApp } from "../test/render";
import { ApiError, type OrgMembership } from "../lib/api";
import { isInstanceOperator } from "../lib/operator";

let mode: "open" | "oidc" = "oidc";
let createReply: () => unknown = () => ({});
const posts: unknown[] = [];

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (method: string, path: string, body?: unknown) => {
      if (path === "/api/auth") return { mode };
      if (method === "POST" && path === "/api/orgs") {
        posts.push(body);
        return createReply();
      }
      return [];
    }),
  };
});

const orgs: OrgMembership[] = [
  { slug: "acme", name: "Acme", role: "admin" },
  { slug: "guild", name: "Platform Guild", role: "member" },
];
const operatorOrgs: OrgMembership[] = [{ slug: "default", name: "Parley", role: "admin" }, ...orgs];

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

async function openDialog() {
  renderApp(
    <>
      <OrgSwitcher orgs={operatorOrgs} current="acme" />
      <Where />
    </>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Acme, switch organization" }));
  await userEvent.click(await screen.findByRole("button", { name: "New organization…" }));
  return screen.getByRole("dialog", { name: "New organization" });
}

beforeEach(() => {
  mode = "oidc";
  posts.length = 0;
  createReply = () => ({ slug: "platform-guild-2", name: "Platform Guild 2", claimValue: "Platform-Guild-2" });
});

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

describe("isInstanceOperator", () => {
  it("is true only in oidc mode for an admin of the default org", () => {
    expect(isInstanceOperator(operatorOrgs, "oidc")).toBe(true);
    // Open mode, a default-org member, an admin of another org, a guest with no orgs.
    expect(isInstanceOperator(operatorOrgs, "open")).toBe(false);
    expect(isInstanceOperator([{ slug: "default", name: "Parley", role: "member" }], "oidc")).toBe(false);
    expect(isInstanceOperator(orgs, "oidc")).toBe(false);
    expect(isInstanceOperator([], "oidc")).toBe(false);
    expect(isInstanceOperator(operatorOrgs, undefined)).toBe(false);
  });
});

describe("New organization", () => {
  it("shows to the operator only, never in open mode", async () => {
    const { unmount } = renderApp(<OrgSwitcher orgs={operatorOrgs} current="acme" />);
    await userEvent.click(screen.getByRole("button", { name: "Acme, switch organization" }));
    expect(await screen.findByRole("button", { name: "New organization…" })).toBeTruthy();
    unmount();

    renderApp(<OrgSwitcher orgs={orgs} current="acme" />);
    await userEvent.click(screen.getByRole("button", { name: "Acme, switch organization" }));
    await screen.findByRole("link", { name: "Org admin" });
    expect(screen.queryByRole("button", { name: "New organization…" })).toBeNull();
  });

  it("is hidden in open mode even for a default-org admin", async () => {
    mode = "open";
    renderApp(<OrgSwitcher orgs={operatorOrgs} current="acme" />);
    await userEvent.click(screen.getByRole("button", { name: "Acme, switch organization" }));
    await screen.findByRole("link", { name: "Org admin" });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("button", { name: "New organization…" })).toBeNull();
  });

  it("suggests a slug, creates the org, names the claim value and lands on the org", async () => {
    await openDialog();
    // Focus starts on the first field.
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name" }));
    expect(screen.getByRole("button", { name: "Create organization" })).toHaveProperty("disabled", true);
    await userEvent.keyboard("Platform Guild 2");
    expect(screen.getByRole("textbox", { name: "Slug" })).toHaveProperty("value", "platform-guild-2");
    expect(
      screen.getByText(
        "Required. Everyone whose sign-in carries this exact value joins this org at their next sign-in. It is a group or org name your identity provider sends at sign-in. Case-sensitive.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("You become its first admin.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create organization" }).getAttribute("aria-describedby")).toBe(
      screen.getByText("Add a claim value to create the organization.").id,
    );
    expect(screen.getByText("Lowercase letters, digits and hyphens. Address: /o/platform-guild-2")).toBeTruthy();
    await userEvent.tab();
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Claim value" }));
    await userEvent.keyboard("Platform-Guild-2{Enter}");
    expect(posts).toEqual([{ name: "Platform Guild 2", slug: "platform-guild-2", claimValue: "Platform-Guild-2" }]);
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/o/platform-guild-2"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByText("Created Platform Guild 2. People whose sign-in carries “Platform-Guild-2” join at their next sign-in."),
    ).toBeTruthy();
  });

  it("keeps an edited slug", async () => {
    await openDialog();
    await userEvent.type(screen.getByRole("textbox", { name: "Slug" }), "x");
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Ops");
    expect(screen.getByRole("textbox", { name: "Slug" })).toHaveProperty("value", "x");
  });

  function refuse(status: number, error: string, field?: string) {
    createReply = () => {
      throw new ApiError(status, error, undefined, undefined, { error, field });
    };
  }
  async function fillAndSubmit() {
    await openDialog();
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Ops");
    await userEvent.type(screen.getByRole("textbox", { name: "Claim value" }), "ops");
    await userEvent.click(screen.getByRole("button", { name: "Create organization" }));
  }

  it.each([
    [409, "an org already has this claim value", "claimValue", "Claim value", "Another org already uses this claim value."],
    [409, "an org already has this slug", "slug", "Slug", "Another org already uses this slug."],
    [400, "slug must be 1-64 lowercase letters", "slug", "Slug", "Slug must be 1-64 lowercase letters"],
    [400, "name must be 1-64 characters", "name", "Name", "Name must be 1-64 characters"],
  ])("shows a %i on %s beside its field and focuses it", async (status, error, field, label, shown) => {
    refuse(status, error, field);
    await fillAndSubmit();
    const input = screen.getByRole("textbox", { name: label });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(shown);
    expect(input.getAttribute("aria-describedby")).toContain(alert.id);
    expect(screen.getByTestId("where").textContent).toBe("/");
  });

  it("shows a refusal inline and returns focus to Create", async () => {
    refuse(403, "forbidden");
    await fillAndSubmit();
    expect((await screen.findByRole("alert")).textContent).toContain("forbidden");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Create organization" })));
  });

  it("shows a network failure as a form alert", async () => {
    createReply = () => {
      throw new TypeError("Failed to fetch");
    };
    await fillAndSubmit();
    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Claim value" }).getAttribute("aria-invalid")).toBeNull();
  });

  it("folds accents into the suggested slug", async () => {
    await openDialog();
    await userEvent.keyboard("Équipe Ops");
    expect(screen.getByRole("textbox", { name: "Slug" })).toHaveProperty("value", "equipe-ops");
  });

  it("asks for a slug when the name suggests none", async () => {
    await openDialog();
    await userEvent.keyboard("運用チーム");
    expect(screen.getByRole("textbox", { name: "Slug" })).toHaveProperty("value", "");
    expect(screen.getByText("This name suggests no slug. Type one: lowercase letters, digits and hyphens.")).toBeTruthy();
  });

  it("hides New organization from a member of the default org", async () => {
    renderApp(<OrgSwitcher orgs={[{ slug: "default", name: "Parley", role: "member" }, ...orgs]} current="acme" />);
    await userEvent.click(screen.getByRole("button", { name: "Acme, switch organization" }));
    await screen.findByRole("link", { name: "Org admin" });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("button", { name: "New organization…" })).toBeNull();
  });

  it("returns focus to the switcher when dismissed with Escape", async () => {
    const dialog = (await openDialog()) as HTMLDialogElement;
    // jsdom does not turn Escape into cancel; dispatch what the browser would.
    await userEvent.keyboard("{Escape}");
    act(() => {
      dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Acme, switch organization" }));
  });
});
