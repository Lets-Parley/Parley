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

function serve(status: unknown, writes: number) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const s = (init?.method ?? "GET") === "GET" ? 200 : writes;
    return { status: s, ok: s < 400, text: async () => JSON.stringify(s < 400 ? status : { error: "raw server text" }) } as Response;
  });
}

afterEach(() => vi.restoreAllMocks());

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
});

describe("JiraConnection busy", () => {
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
      // Never resolves: the page would be leaving for Atlassian.
      return new Promise<Response>(() => {});
    });
    return posts;
  }

  it("a read-only connection offers to allow writing estimates, which asks Atlassian for the write tier", async () => {
    const posts = record({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false, canWrite: false });
    renderApp(<JiraConnection orgs={orgs} />);
    await userEvent.click(await screen.findByRole("button", { name: "Allow writing estimates" }));
    expect(posts).toEqual(["/api/orgs/acme/jira/connect?tier=write"]);
  });

  it("a write-capable connection says so and offers no second grant", async () => {
    record({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: false, canWrite: true });
    renderApp(<JiraConnection orgs={orgs} />);
    expect(await screen.findByText("You allowed Parley to set an estimate field on Jira issues, as you.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow writing estimates" })).toBeNull();
  });

  it("reconnecting keeps the write tier a person already granted, and connecting fresh asks for read", async () => {
    const posts = record({ connected: true, cloudId: "c1", siteName: "acme", sites: [sites[0]], needsReconnect: true, canWrite: true });
    const { unmount } = renderApp(<JiraConnection orgs={orgs} />);
    await userEvent.click(await screen.findByRole("button", { name: "Reconnect Jira" }));
    unmount();
    vi.restoreAllMocks();
    const fresh = record({ connected: false, sites: [], needsReconnect: false });
    renderApp(<JiraConnection orgs={orgs} />);
    await userEvent.click(await screen.findByRole("button", { name: "Connect Jira" }));
    expect(posts).toEqual(["/api/orgs/acme/jira/connect?tier=write"]);
    expect(fresh).toEqual(["/api/orgs/acme/jira/connect"]);
  });
});
