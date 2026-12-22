import { act } from "react";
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
    const spy = stub(() => [200, { issues: [], nextPageToken: "", siteBinding: "first-site", missing: ["PLAT-9"] }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("plat-9");
    expect(await screen.findByText("No issues found. Not found: PLAT-9")).toBeTruthy();
    expect(bodies(spy, "/search")[0]).toEqual({ keys: ["PLAT-9"], nextPageToken: "" });
  });

  it("loads more with the query that produced the page, not the edited box", async () => {
    const spy = stub((_u, b) => [200, b.nextPageToken ? { issues: issues(1, 2), nextPageToken: "", siteBinding: "first-site" } : { issues: issues(1), nextPageToken: "p2", siteBinding: "first-site" }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    await userEvent.type(screen.getByLabelText("Find issues"), " AND edited");
    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await screen.findByText("2 issues found");
    expect(bodies(spy, "/search")[1]).toEqual({ jql: "project = PLAT", nextPageToken: "p2", siteBinding: "first-site" });
  });

  it("clears stale results when Jira refuses a selection from an old site", async () => {
    const spy = stub((url) => url.endsWith("/import")
      ? [409, { error: "Your Jira site changed. Search again.", siteChanged: true }]
      : [200, { issues: issues(1), nextPageToken: "", siteBinding: "first-site" }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    await userEvent.click(await screen.findByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "Import 1" }));
    await screen.findByRole("alert");
    expect(bodies(spy, "/import")).toEqual([{ keys: ["PLAT-1"], siteBinding: "first-site" }]);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("disables the rest at 50 chosen and says why", async () => {
    stub(() => [200, { issues: issues(51), nextPageToken: "", siteBinding: "first-site" }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    const boxes = await screen.findAllByRole("checkbox", { name: /-\d/ });
    for (const b of boxes.slice(0, 50)) await userEvent.click(b);
    expect((boxes[50] as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/50 selected \(max 50\)\. Import these, then search again/)).toBeTruthy();
  });

  it("selects all listed issues from one labelled, keyboard-operable header box that shows a partial choice", async () => {
    stub(() => [200, { issues: issues(3), nextPageToken: "", siteBinding: "first-site" }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    const all = (await screen.findByRole("checkbox", { name: "Select all" })) as HTMLInputElement;
    expect(all.checked).toBe(false);
    expect(all.indeterminate).toBe(false);

    await userEvent.click(screen.getByRole("checkbox", { name: /PLAT-2/ }));
    expect(all.indeterminate).toBe(true);

    // A partial choice completes; only a full list clears.
    all.focus();
    await userEvent.keyboard(" ");
    expect(all.checked).toBe(true);
    expect(all.indeterminate).toBe(false);
    expect(screen.getByRole("button", { name: "Import 3" })).toBeTruthy();
    await userEvent.keyboard(" ");
    expect(screen.getByText(/^0 selected/)).toBeTruthy();
  });

  it("holds Select all with its reason once the cap leaves no room", async () => {
    stub((_u, b) => [200, b.nextPageToken ? { issues: issues(2, 51), nextPageToken: "", siteBinding: "first-site" } : { issues: issues(50), nextPageToken: "p2", siteBinding: "first-site" }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    await userEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("52 issues found");
    const all = screen.getByRole("checkbox", { name: "Select all" }) as HTMLInputElement;
    expect(all.getAttribute("aria-disabled")).toBe("true");
    expect(all.indeterminate).toBe(true);
    expect(document.getElementById(all.getAttribute("aria-describedby")!)!.textContent).toBe("50 selected (max 50). Import these, then search again for more.");
    await userEvent.click(all);
    expect(screen.getByRole("button", { name: "Import 50" })).toBeTruthy();
  });

  it("stops Select all at the 50 cap", async () => {
    stub(() => [200, { issues: issues(51), nextPageToken: "", siteBinding: "first-site" }]);
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    await userEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
    expect(screen.getByRole("button", { name: "Import 50" })).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: /^PLAT-51Issue/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("names how many fit when the room's limit refuses the batch", async () => {
    stub((u) => (u.endsWith("/import") ? [409, { error: "only 1 more stories fit in this session", fit: 1 }] : [200, { issues: issues(2), nextPageToken: "", siteBinding: "first-site" }]));
    renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
    await find("project = PLAT");
    for (const b of await screen.findAllByRole("checkbox", { name: /-\d/ })) await userEvent.click(b);
    await userEvent.click(screen.getByRole("button", { name: "Import 2" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Only 1 more story fits in this room. Choose fewer issues.");
    const importButton = () => screen.getByRole("button", { name: /^Import/ }) as HTMLButtonElement;
    expect(importButton().disabled).toBe(true);
    expect(screen.getByText(/Unselect 1 to continue/)).toBeTruthy();
    await userEvent.click(screen.getAllByRole("checkbox", { name: /-\d/ })[0]);
    expect(importButton().disabled).toBe(false);
  });

  it("shows skipped and missing keys in the dialog after import", async () => {
    const onClose = vi.fn();
    stub((u) => (u.endsWith("/import") ? [200, { imported: 1, skipped: ["PLAT-2"], missing: ["PLAT-3"] }] : [200, { issues: issues(3), nextPageToken: "", siteBinding: "first-site" }]));
    renderApp(<JiraImportDialog sessionId="s" onClose={onClose} />);
    await find("project = PLAT");
    for (const b of await screen.findAllByRole("checkbox", { name: /-\d/ })) await userEvent.click(b);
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

  describe("search as you type", () => {
    afterEach(() => vi.useRealTimers());
    const setup = () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    };
    const pause = (ms = 400) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    it("cancels a queued search and holds the selection while the room reconnects", async () => {
      const user = setup();
      const spy = stub((url) => url.endsWith("/import")
        ? [200, { imported: 1 }]
        : [200, { issues: issues(1), nextPageToken: "", siteBinding: "first-site" }]);
      const onClose = vi.fn();
      const view = (paused: boolean) => <JiraImportDialog sessionId="s" onClose={onClose} paused={paused} />;
      const { rerender } = renderApp(view(false));
      await user.type(screen.getByLabelText("Find issues"), "ab");
      await pause();
      await user.click(await screen.findByRole("checkbox"));
      await user.type(screen.getByLabelText("Find issues"), "c");
      rerender(view(true));
      await pause(1000);
      expect(bodies(spy, "/search")).toHaveLength(1);
      const importButton = screen.getByRole<HTMLButtonElement>("button", { name: "Import 1" });
      expect(importButton.disabled).toBe(true);
      await user.click(importButton);
      expect(bodies(spy, "/import")).toHaveLength(0);
      rerender(view(false));
      await user.click(importButton);
      expect(bodies(spy, "/import")).toEqual([{ keys: ["PLAT-1"], siteBinding: "first-site" }]);
    });

    it("issues one text search after the pause, not one per keystroke, and treats in/is as words", async () => {
      const user = setup();
      const spy = stub(() => [200, { issues: issues(1), nextPageToken: "", siteBinding: "first-site" }]);
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      await user.type(screen.getByLabelText("Find issues"), "bug in login is broken");
      expect(bodies(spy, "/search")).toHaveLength(0);
      await pause();
      await screen.findByText("1 issue found");
      expect(bodies(spy, "/search")).toEqual([{ jql: 'text ~ "bug in login is broken*" ORDER BY updated DESC', nextPageToken: "" }]);
    });

    it("strips reserved characters and skips a search with nothing left", async () => {
      const user = setup();
      const spy = stub(() => [200, { issues: issues(1), nextPageToken: "", siteBinding: "first-site" }]);
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      const box = screen.getByLabelText("Find issues");
      await user.type(box, '?* "');
      await pause(1000);
      expect(bodies(spy, "/search")).toHaveLength(0);
      await user.clear(box);
      await user.type(box, 'a?b* "c\\d"');
      await pause();
      await screen.findByText("1 issue found");
      expect(bodies(spy, "/search")).toEqual([{ jql: 'text ~ "a b c d*" ORDER BY updated DESC', nextPageToken: "" }]);
    });

    it("keeps a submitted search alive through later keystrokes", async () => {
      const user = setup();
      const resolvers: Array<() => void> = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(() =>
        new Promise((res) => { resolvers.push(() => res(new Response(JSON.stringify({ issues: issues(1), nextPageToken: "", siteBinding: "first-site" })))); }));
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      await user.type(screen.getByLabelText("Find issues"), "project = PLAT{Enter}");
      await user.type(screen.getByLabelText("Find issues"), " ");
      resolvers[0]();
      await screen.findByText("1 issue found");
    });

    it("lets only the latest request end Searching", async () => {
      const user = setup();
      const resolvers: Array<() => void> = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(() =>
        new Promise((res) => { resolvers.push(() => res(new Response(JSON.stringify({ issues: issues(1), nextPageToken: "", siteBinding: "first-site" })))); }));
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      const box = screen.getByLabelText("Find issues");
      await user.type(box, "ab");
      await pause();
      await user.type(box, "c");
      await pause();
      expect(resolvers).toHaveLength(2);
      resolvers[0]();
      await pause(50);
      expect(screen.getByRole("button", { name: "Searching…" })).toBeTruthy();
      resolvers[1]();
      await screen.findByRole("button", { name: "Search" });
    });

    it("locks Import and Cancel while a search is in flight", async () => {
      const user = setup();
      let search = 0;
      vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        search++;
        return search === 1 ? Promise.resolve(new Response(JSON.stringify({ issues: issues(1), nextPageToken: "", siteBinding: "first-site" }))) : new Promise(() => {});
      });
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      const box = screen.getByLabelText("Find issues");
      await user.type(box, "ab");
      await pause();
      await user.click(await screen.findByRole("checkbox"));
      await user.type(box, "c");
      await pause();
      await screen.findByRole("button", { name: "Searching…" });
      expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByRole("button", { name: /^Import/ }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("disables the input and starts no live search while importing", async () => {
      const user = setup();
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input) =>
        String(input).endsWith("/import") ? new Promise(() => {}) : Promise.resolve(new Response(JSON.stringify({ issues: issues(1), nextPageToken: "", siteBinding: "first-site" }))));
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      await user.type(screen.getByLabelText("Find issues"), "ab");
      await pause();
      await user.click(await screen.findByRole("checkbox"));
      await user.click(screen.getByRole("button", { name: "Import 1" }));
      expect((screen.getByLabelText("Find issues") as HTMLInputElement).disabled).toBe(true);
      await pause(1000);
      expect(spy.mock.calls.filter((c) => String(c[0]).endsWith("/search"))).toHaveLength(1);
    });

    it("shows selected issues missing from the current results above them, so they can be unchecked", async () => {
      const user = setup();
      stub((_u, b) => [200, { issues: String(b.jql).includes("first") ? issues(2) : issues(1, 7), nextPageToken: "", siteBinding: "first-site" }]);
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      const box = screen.getByLabelText("Find issues");
      await user.type(box, "first");
      await pause();
      await user.click((await screen.findAllByRole("checkbox", { name: /-\d/ }))[0]);
      await user.clear(box);
      await user.type(box, "other");
      await pause();
      await screen.findByText("Issue 7");
      const boxes = screen.getAllByRole("checkbox", { name: /-\d/ }) as HTMLInputElement[];
      expect(boxes).toHaveLength(2);
      expect(boxes[0].checked).toBe(true);
      expect(screen.getByText("Issue 1")).toBeTruthy();
      await user.click(boxes[0]);
      expect(screen.getByText("0 selected (max 50)")).toBeTruthy();
    });

    it("ignores a slow earlier response and keeps the selection", async () => {
      const user = setup();
      let slow!: () => void;
      const reply = (n: number, from: number) => new Response(JSON.stringify({ issues: issues(n, from), nextPageToken: "", siteBinding: "first-site" }));
      vi.spyOn(globalThis, "fetch").mockImplementation((_i, init) =>
        String(init?.body).includes("slow") ? new Promise((res) => { slow = () => res(reply(1, 90)); }) : Promise.resolve(reply(2, 1)));
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      const box = screen.getByLabelText("Find issues");
      await user.type(box, "slow");
      await pause();
      await user.clear(box);
      await user.type(box, "fast");
      await pause();
      await screen.findByText("2 issues found");
      await user.click(screen.getAllByRole("checkbox", { name: /-\d/ })[0]);
      slow();
      await pause(50);
      expect(screen.getByText("2 issues found")).toBeTruthy();
      expect(screen.queryByText("PLAT-90")).toBeNull();
      expect(screen.getByText("1 selected (max 50)")).toBeTruthy();
    });

    it("requires a new selection when live search finds the same key on another site", async () => {
      const user = setup();
      let search = 0;
      stub(() => {
        search++;
        return [200, {
          issues: [{ key: "PLAT-1", summary: search === 1 ? "Original site" : "Other site" }],
          nextPageToken: "",
          siteBinding: search === 1 ? "first-site" : "second-site",
        }];
      });
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      const box = screen.getByLabelText("Find issues");
      await user.type(box, "first");
      await pause();
      await user.click(await screen.findByRole("checkbox", { name: /Original site/ }));
      await user.type(box, " other");
      await pause();
      const result = await screen.findByRole<HTMLInputElement>("checkbox", { name: /Other site/ });
      expect(result.checked).toBe(false);
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Import" }).disabled).toBe(true);
    });

    it("checks the displayed site when a queued search returns", async () => {
      const user = setup();
      const reply = (siteBinding: string, summary: string) => new Response(JSON.stringify({
        issues: [{ key: "PLAT-1", summary }], nextPageToken: "", siteBinding,
      }));
      let finishOtherSite!: () => void;
      vi.spyOn(globalThis, "fetch")
        .mockImplementationOnce(() => Promise.resolve(reply("first-site", "Original site")))
        .mockImplementationOnce(() => new Promise((resolve) => { finishOtherSite = () => resolve(reply("other-site", "Other site")); }))
        .mockImplementationOnce(() => Promise.resolve(reply("first-site", "Back on original site")));
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      const box = screen.getByLabelText("Find issues");
      await user.type(box, "ab");
      await pause();
      await user.type(box, "c");
      await pause();
      await user.type(box, "d");
      await act(async () => { finishOtherSite(); });
      await user.click(screen.getByRole("checkbox", { name: /Other site/ }));
      await pause();
      expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /Back on original site/ }).checked).toBe(false);
    });

    it("keeps the selection when newer results arrive", async () => {
      const user = setup();
      stub(() => [200, { issues: issues(2), nextPageToken: "", siteBinding: "first-site" }]);
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      await user.type(screen.getByLabelText("Find issues"), "ab");
      await pause();
      await user.click((await screen.findAllByRole("checkbox", { name: /-\d/ }))[0]);
      await user.type(screen.getByLabelText("Find issues"), "c");
      await pause();
      await waitFor(() => expect((screen.getAllByRole("checkbox", { name: /-\d/ })[0] as HTMLInputElement).checked).toBe(true));
    });

    it("runs JQL only on submit", async () => {
      const user = setup();
      const spy = stub(() => [200, { issues: issues(1), nextPageToken: "", siteBinding: "first-site" }]);
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      await user.type(screen.getByLabelText("Find issues"), "project = PLAT AND status in (Open)");
      await pause(1000);
      expect(bodies(spy, "/search")).toHaveLength(0);
      await user.keyboard("{Enter}");
      await screen.findByText("1 issue found");
      expect(bodies(spy, "/search")[0].jql).toBe("project = PLAT AND status in (Open)");
    });

    it("waits for two characters and stops live search after a 429 until submit", async () => {
      const user = setup();
      const spy = stub(() => [429, { error: "slow down" }, { "Retry-After": "5" }]);
      renderApp(<JiraImportDialog sessionId="s" onClose={() => {}} />);
      const box = screen.getByLabelText("Find issues");
      await user.type(box, "a");
      await pause(1000);
      expect(bodies(spy, "/search")).toHaveLength(0);
      await user.type(box, "b");
      await pause();
      expect((await screen.findByRole("alert")).textContent).toContain("Jira is busy");
      await user.type(box, "c");
      await pause(1000);
      expect(bodies(spy, "/search")).toHaveLength(1);
      await user.keyboard("{Enter}");
      await waitFor(() => expect(bodies(spy, "/search")).toHaveLength(2));
    });
  });
});
