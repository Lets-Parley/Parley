import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { JiraImportDialog } from "./JiraImportDialog";

type Handler = (url: string, body: Record<string, unknown>) => [number, unknown, Record<string, string>?];
function stub(handler: Handler) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const [status, body, headers] = handler(String(input), JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers }));
  });
}
const bodies = (spy: ReturnType<typeof stub>, suffix: string) =>
  spy.mock.calls.filter((c) => String(c[0]).endsWith(suffix)).map((c) => JSON.parse(String((c[1] as RequestInit).body)) as Record<string, unknown>);
const issues = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ key: `PLAT-${from + i}`, summary: `Issue ${from + i}` }));

async function find(text: string) {
  await userEvent.type(screen.getByLabelText("Find issues"), text);
  await userEvent.click(screen.getByRole("button", { name: "Search" }));
}

afterEach(() => vi.restoreAllMocks());

describe("JiraImportDialog", () => {
  it("tells an access change apart from an expired connection", async () => {
    stub(() => [409, { error: "Your Jira access to that site changed — reconnect", reconnect: true, accessChanged: true }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Jira says you no longer have access to that site or issue.");
    expect(alert.textContent).not.toContain("expired");
  });

  it("sends typed keys as keys, says none were found, and names missing keys", async () => {
    const spy = stub(() => [200, { issues: [], nextPageToken: "", missing: ["PLAT-9"] }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("plat-9");
    expect(await screen.findByText("No issues found. Not found: PLAT-9")).toBeTruthy();
    expect(bodies(spy, "/search")[0]).toEqual({ keys: ["PLAT-9"], nextPageToken: "" });
  });

  it("loads more with the query that produced the page, not the edited box", async () => {
    const spy = stub((_u, b) => [200, b.nextPageToken ? { issues: issues(1, 2), nextPageToken: "" } : { issues: issues(1), nextPageToken: "p2" }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    await userEvent.type(screen.getByLabelText("Find issues"), " AND edited");
    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await screen.findByText("2 issues found");
    expect(bodies(spy, "/search")[1]).toEqual({ jql: "project = PLAT", nextPageToken: "p2" });
  });

  it("disables the rest at 50 chosen and says why", async () => {
    stub(() => [200, { issues: issues(51), nextPageToken: "" }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    const boxes = await screen.findAllByRole("checkbox");
    for (const b of boxes.slice(0, 50)) await userEvent.click(b);
    expect((boxes[50] as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/50 selected \(max 50\)\. Import these, then search again/)).toBeTruthy();
  });

  it("names how many fit when the room's limit refuses the batch", async () => {
    stub((u) => (u.endsWith("/import") ? [409, { error: "only 1 more stories fit in this session", fit: 1 }] : [200, { issues: issues(2), nextPageToken: "" }]));
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    for (const b of await screen.findAllByRole("checkbox")) await userEvent.click(b);
    await userEvent.click(screen.getByRole("button", { name: "Import 2" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Only 1 more story fits in this room. Choose fewer issues.");
    const importButton = () => screen.getByRole("button", { name: /^Import/ }) as HTMLButtonElement;
    expect(importButton().disabled).toBe(true);
    expect(screen.getByText(/Unselect 1 to continue/)).toBeTruthy();
    await userEvent.click(screen.getAllByRole("checkbox")[0]);
    expect(importButton().disabled).toBe(false);
  });

  it("shows skipped and missing keys in the dialog after import", async () => {
    const onClose = vi.fn();
    stub((u) => (u.endsWith("/import") ? [200, { imported: 1, skipped: ["PLAT-2"], missing: ["PLAT-3"] }] : [200, { issues: issues(3), nextPageToken: "" }]));
    renderApp(<JiraImportDialog sessionId="s" onClose={onClose} />);
    await find("project = PLAT");
    for (const b of await screen.findAllByRole("checkbox")) await userEvent.click(b);
    await userEvent.click(screen.getByRole("button", { name: "Import 3" }));
    expect(await screen.findByText("PLAT-2")).toBeTruthy();
    expect(screen.getByText("PLAT-3")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("sends the facilitator to reconnect in a new tab, keeping the room", async () => {
    stub(() => [401, { error: "reconnect Jira", reconnect: true }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    const link = await screen.findByRole("link", { name: "profile (opens a new tab)" });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Your Jira connection expired. Reconnect it in your profile"));
  });
});
