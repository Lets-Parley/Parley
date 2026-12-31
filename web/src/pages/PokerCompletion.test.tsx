import { RoomHeaderContext } from "../lib/roomHeader";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { Envelope } from "../lib/api";
import { getKind } from "../lib/kinds";
import { makePerson, renderApp } from "../test/render";
import { NewSessionModal } from "./SpacePage";
import { PokerRoom } from "./PokerRoom";

const me = { id: "dana", name: "Dana", avatarHue: 42 };
const room: Envelope = {
  id: "s", kind: "poker", title: "Refinement", phase: "voting", revealed: false, version: 1,
  facilitatorId: me.id, facilitatorConnected: true, endedAt: null, presence: [me.id],
  orgSlug: "acme", spaceSlug: "demo", participants: [makePerson({ userId: me.id, name: me.name })],
  serverTime: "2026-10-26T10:00:00Z",
  state: {
    deck: { name: "fibonacci", values: ["1", "2", "3"], ordinal: false }, autoReveal: false, openVoting: false,
    currentStoryId: null, stories: ["A", "B"].map((id, position) => ({
      id, position, title: id, ref: "DEV-" + position, notes: "", estimate: "3", status: "estimated", votedUserIds: [],
    })),
  },
};
const ended = { ...room, endedAt: room.serverTime, version: 2 };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("keeps a partial Jira receipt through end and reopen and retries only the failed ticket", async () => {
  const writes: string[][] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input).endsWith("/jira/connection")) return Response.json({ connected: true });
    if (String(input).endsWith("/jira/write")) {
      const items = JSON.parse(String(init?.body)).items as { storyId: string }[];
      writes.push(items.map(item => item.storyId));
      return Response.json({ results: items.map(({ storyId }, i) => ({ storyId, outcome: i ? "try_again" : "written" })) });
    }
    return Response.json([]);
  });
  const { rerender } = renderApp(<PokerRoom env={room} me={me} />);
  const open = async () => {
    const label = await screen.findByText("Write to Jira");
    if (!label.closest("details")?.open) await userEvent.click(label);
  };
  await open();
  await userEvent.click(screen.getByRole("button", { name: "Write all 2" }));
  await screen.findByText("1 of 2 written");
  rerender(<PokerRoom env={ended} me={me} />);
  await screen.findByText("1 of 2 written");
  rerender(<PokerRoom env={{ ...room, version: 3 }} me={me} />);
  await open();
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("All written");
  expect(writes).toEqual([["A", "B"], ["B"]]);
});

it("keeps an invalid CSV response in the room and downloads the original bytes on retry", async () => {
  let failed = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    if (!String(input).endsWith("/export.csv")) return Response.json([]);
    if (!failed) {
      failed = true;
      return new Response("<html>Login</html>", { headers: { "Content-Type": "text/html" } });
    }
    return new Response("title\r\nCafé", { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="sprint-10.csv"' } });
  });
  const create = vi.fn((_blob: Blob) => "blob:download");
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = create; static revokeObjectURL = revoke; });
  const downloads: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
  renderApp(<PokerRoom env={ended} me={me} />);
  await userEvent.click(screen.getByRole("link", { name: "Download CSV" }));
  await screen.findByText(/Couldn’t download/);
  expect(create).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Retry download" }));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:download"));
  expect(downloads).toEqual(["sprint-10.csv"]);
  expect(await create.mock.calls[0][0].text()).toBe("title\r\nCafé");
});

it("keeps typed room settings on custom deck retry", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("{}", { status: 500 }))
    .mockResolvedValueOnce(Response.json([{ id: "a", name: "Platform", cards: ["S","L"], ordinal: true }]));
  renderApp(<NewSessionModal org="acme" slug="demo" kinds={[getKind("poker")!]} initialKind="poker" onClose={vi.fn()} />);
  await userEvent.type(screen.getByRole("textbox"), "Demo");
  await userEvent.click(screen.getByRole("radio", { name: /T-shirt/ }));
  await userEvent.click(await screen.findByRole("button", { name: "Retry decks" }));
  expect(await screen.findByRole("radio", { name: /Platform/ })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: /T-shirt/ }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("Demo");
});

it("rechecks Jira without sending writes and closes the import if authority changes", async () => {
  let checks = 0;
  const changes: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (init?.method === "POST") changes.push(String(input));
    if (String(input).endsWith("/jira/connection")) {
      return ++checks === 1 ? new Response("{}", { status: 429 }) : Response.json({ connected: true, canWrite: false });
    }
    return Response.json([]);
  });
  const { rerender } = renderApp(<PokerRoom env={room} me={me} />);
  await userEvent.click(await screen.findByRole("button", { name: "Retry connection" }));
  await screen.findByRole("link", { name: "Allow writing estimates" });
  await userEvent.click(screen.getByRole("button", { name: "Import from Jira" }));
  await userEvent.type(screen.getByLabelText("Find issues"), "Sprint");
  rerender(<PokerRoom env={{ ...room, facilitatorId: "another", version: 2 }} me={me} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(<PokerRoom env={{ ...room, version: 3 }} me={me} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(changes).toEqual([]);
});

it("reports a failed toolbar export in the phone queue without hiding the error in the Table pane", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
    matches: media.includes("max-width: 760px"), media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList);
  vi.spyOn(globalThis, "fetch").mockImplementation(async input =>
    String(input).endsWith("/export.csv") ? new Response("{}", { status: 500 }) : Response.json([]));
  renderApp(<RoomHeaderContext.Provider value={{ slot: document.body }}><PokerRoom env={room} me={me} /></RoomHeaderContext.Provider>);
  await userEvent.click(screen.getByRole("button", { name: "Queue" }));
  await userEvent.click(screen.getByRole("button", { name: "Room options" }));
  await userEvent.click(screen.getByText("Export CSV"));
  expect((await screen.findByRole("button", { name: "Retry download" })).closest("[hidden]")).toBeNull();
  expect(screen.getByRole("button", { name: "Queue", pressed: true })).toBeTruthy();
});
