import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { JIRA_RETURN_KEY, JiraConnection } from "./JiraConnection";

const orgs = [{ slug: "acme", name: "Acme", role: "member" as const }];
const sites = [
  { id: "c1", name: "acme", url: "https://acme.atlassian.net" },
  { id: "c2", name: "beta", url: "https://beta.atlassian.net" },
];

function serve(status: unknown, writes: number) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const s = (init?.method ?? "GET") === "GET" ? 200 : writes;
    return { status: s, ok: s < 400, text: async () => JSON.stringify(s < 400 ? status : { error: "raw server text" }) } as Response;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("JiraConnection errors", () => {
  it("a failed disconnect never mentions the Jira admin", async () => {
    serve({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false }, 500);
    renderApp(<JiraConnection orgs={orgs} />);
    await userEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await userEvent.click(within2(await screen.findByRole("dialog")));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't disconnect Jira. Try again.");
  });

  it("a failed site save says so and keeps the old site", async () => {
    serve({ connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: false }, 500);
    renderApp(<JiraConnection orgs={orgs} />);
    const pick = (await screen.findByRole("combobox", { name: "Jira site" })) as HTMLSelectElement;
    await userEvent.selectOptions(pick, "c2");
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't save the Jira site. Try again.");
    await waitFor(() => expect(pick.value).toBe("c1"));
  });

  it("a failed disconnect restores its own trigger when focus would otherwise be lost", async () => {
    serve({ connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: true }, 500);
    renderApp(<JiraConnection orgs={orgs} />);
    const disconnect = await screen.findByRole("button", { name: "Disconnect" });
    await userEvent.click(disconnect);
    await userEvent.click(within2(await screen.findByRole("dialog")));
    await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(disconnect));
  });
});

describe("JiraConnection busy", () => {
  it("a slow disconnect does not move focus after switching organizations", async () => {
    const status = { connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: true };
    let finishDisconnect!: (response: Response) => void;
    const slowDisconnect = new Promise<Response>((resolve) => { finishDisconnect = resolve; });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) =>
      init?.method === "DELETE"
        ? slowDisconnect
        : { status: 200, ok: true, text: async () => JSON.stringify(status) } as Response,
    );
    renderApp(<JiraConnection orgs={[...orgs, { slug: "beta", name: "Beta", role: "member" }]} />);
    await userEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await userEvent.click(within2(await screen.findByRole("dialog")));
    const org = await screen.findByRole("combobox", { name: "Organization" });
    org.focus();
    await userEvent.selectOptions(org, "beta");
    finishDisconnect({ status: 500, ok: false, text: async () => "{}" } as Response);
    const reconnect = await screen.findByRole<HTMLButtonElement>("button", { name: "Reconnect Jira" });
    await waitFor(() => expect(reconnect.disabled).toBe(false));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(document.activeElement).toBe(org);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the site select refuses a second change while one is saving", async () => {
    const puts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      if ((init?.method ?? "GET") === "GET")
        return { status: 200, ok: true, text: async () => JSON.stringify({ connected: true, cloudId: "c1", siteName: "acme", sites, needsReconnect: false }) } as Response;
      puts.push(String(init!.body));
      return new Promise<Response>(() => {});
    });
    renderApp(<JiraConnection orgs={orgs} />);
    const pick = (await screen.findByRole("combobox", { name: "Jira site" })) as HTMLSelectElement;
    await userEvent.selectOptions(pick, "c2");
    await waitFor(() => expect(pick.getAttribute("aria-disabled")).toBe("true"));
    await userEvent.selectOptions(pick, "c1");
    expect(puts).toEqual(['{"cloudId":"c2"}']);
    expect(pick.value).toBe("c2");
  });
});

function within2(dialog: HTMLElement) {
  return [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Disconnect")!;
}

describe("JiraConnection write tier", () => {
  function record(status: unknown) {
    const posts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if ((init?.method ?? "GET") === "GET") return { status: 200, ok: true, text: async () => JSON.stringify(status) } as Response;
      posts.push(String(input));
      return { status: 200, ok: true, text: async () => JSON.stringify({ url: "https://auth.atlassian.com/example" }) } as Response;
    });
    vi.stubGlobal("location", { ...window.location, assign: vi.fn() });
    return posts;
  }

  function expectWriteDisclosure(button: HTMLElement) {
    const hints = button.getAttribute("aria-describedby")?.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
    expect(hints).toMatch(/permission to edit issues as you/);
    expect(hints).toMatch(/only changes the estimate field when a facilitator chooses Write to Jira/);
    expect(hints).toMatch(/Jira may notify issue watchers/);
  }

  it("a read-only connection offers to allow writing estimates, which asks Atlassian for the write tier", async () => {
    const posts = record({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false, canWrite: false });
    renderApp(<JiraConnection orgs={orgs} />);
    const upgrade = await screen.findByRole("button", { name: "Allow writing estimates" });
    expectWriteDisclosure(upgrade);
    await userEvent.click(upgrade);
    expect(posts).toEqual(["/api/orgs/acme/jira/connect?tier=write"]);
    expect(JSON.parse(sessionStorage.getItem(JIRA_RETURN_KEY)!)).toMatchObject({ org: "acme", tier: "write" });
  });

  it("a write-capable connection says so and offers no second grant", async () => {
    record({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false, canWrite: true });
    renderApp(<JiraConnection orgs={orgs} />);
    expect(await screen.findByText("Parley can set the estimate field on Jira issues as you.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow writing estimates" })).toBeNull();
  });

  it("reconnecting keeps the write tier a person already granted, and connecting fresh asks for read", async () => {
    const posts = record({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: true, canWrite: true });
    const { unmount } = renderApp(<JiraConnection orgs={orgs} />);
    const reconnect = await screen.findByRole("button", { name: "Reconnect Jira" });
    expectWriteDisclosure(reconnect);
    await userEvent.click(reconnect);
    unmount();
    vi.restoreAllMocks();
    const fresh = record({ connected: false, sites: [], needsReconnect: false });
    renderApp(<JiraConnection orgs={orgs} />);
    await userEvent.click(await screen.findByRole("button", { name: "Connect Jira" }));
    expect(posts).toEqual(["/api/orgs/acme/jira/connect?tier=write"]);
    expect(fresh).toEqual(["/api/orgs/acme/jira/connect"]);
  });

  it("reports when returning from a write upgrade still leaves a read-only connection", async () => {
    sessionStorage.setItem(JIRA_RETURN_KEY, JSON.stringify({ org: "acme", at: Date.now(), tier: "write" }));
    record({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false });
    const announce = vi.fn();
    renderApp(<JiraConnection orgs={orgs} announce={announce} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Writing estimates is still off.");
    expect(screen.getByRole("button", { name: "Allow writing estimates" })).toBeTruthy();
    expect(announce).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(JIRA_RETURN_KEY)).toBeNull();
  });

  it("announces a successful write upgrade once", async () => {
    sessionStorage.setItem(JIRA_RETURN_KEY, JSON.stringify({ org: "acme", at: Date.now(), tier: "write" }));
    record({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false, canWrite: true });
    const announce = vi.fn();
    renderApp(<JiraConnection orgs={orgs} announce={announce} />);
    await waitFor(() => expect(announce.mock.calls).toEqual([["Writing estimates to Jira is enabled."]]));
  });
});
