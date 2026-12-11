import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { JiraConnection } from "./JiraConnection";

const orgs = [{ slug: "acme", name: "Acme", role: "member" as const }];
const sites = [
  { id: "c1", name: "acme", url: "https://acme.atlassian.net" },
  { id: "c2", name: "beta", url: "https://beta.atlassian.net" },
];

function serve(status: unknown, connect: { status: number; body: unknown } = { status: 200, body: { url: "https://auth.atlassian.com/x" } }) {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const method = init?.method ?? "GET";
    const path = String(input);
    const json = (v: unknown, s = 200) => ({ status: s, ok: s < 400, text: async () => JSON.stringify(v) }) as Response;
    if (method !== "GET") calls.push(`${method} ${path} ${init?.body ?? ""}`.trim());
    if (path.endsWith("/connect")) return json(connect.body, connect.status);
    if (method !== "GET") return { status: 204, ok: true, text: async () => "" } as Response;
    return json(status);
  });
  return calls;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("JiraConnection", () => {
  it("Connect sends the browser to Atlassian", async () => {
    serve({ connected: false, sites: [], needsReconnect: false });
    const go = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign: go });
    renderApp(<JiraConnection orgs={orgs} />);
    await userEvent.click(await screen.findByRole("button", { name: "Connect Jira" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://auth.atlassian.com/x"));
  });

  it("says what failed and names the admin block", async () => {
    serve({ connected: false, sites: [], needsReconnect: false }, { status: 500, body: { error: "could not start the jira connection" } });
    renderApp(<JiraConnection orgs={orgs} />);
    await userEvent.click(await screen.findByRole("button", { name: "Connect Jira" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not start the jira connection.*Jira admin may block apps/);
  });

  it("Disconnect deletes the connection", async () => {
    const calls = serve({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false });
    renderApp(<JiraConnection orgs={orgs} />);
    await userEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(calls).toEqual(["DELETE /api/orgs/acme/jira/connection"]));
  });

  it("choosing a site saves it", async () => {
    const calls = serve({ connected: true, sites, needsReconnect: false });
    renderApp(<JiraConnection orgs={orgs} />);
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Jira site" }), "c2");
    await waitFor(() => expect(calls).toEqual(['PUT /api/orgs/acme/jira/connection/site {"cloudId":"c2"}']));
  });
});
