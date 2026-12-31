import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PokerRoom } from "./PokerRoom";
import { makePerson, renderApp } from "../test/render";
import type { Envelope } from "../lib/api";

const me = { id: "dealer", name: "Dealer", avatarHue: 1 };
const env: Envelope = {
  id: "room", kind: "poker", title: "Sprint", phase: "voting", version: 1,
  facilitatorId: me.id, facilitatorConnected: true,
  endedAt: null, presence: [me.id, "alice"], orgSlug: "", spaceSlug: "team",
  participants: [makePerson({ userId: me.id, name: me.name }),
    makePerson({ userId: "alice", name: "Alice", spectator: true }),
    makePerson({ userId: "guest", name: "Alice", guest: true })],
  serverTime: "2026-08-18T10:00:30.000Z", revealed: false,
  state: { deck: { name: "fibonacci", values: ["1","2"], ordinal: false },
    autoReveal: false, openVoting: false, currentStoryId: null, stories: [] },
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("manages spectators before dealing and isolates removal drafts by recipient", async () => {
  const post = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  renderApp(<PokerRoom env={env} me={me} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /People · 3/ }));
  await user.click(screen.getByRole("button", { name: "Remove Alice" }));
  const note = screen.getByLabelText(/message/i);
  fireEvent.change(note, { target: { value: "あ".repeat(42) } });
  expect(screen.getByRole("button", { name: "Remove from room" }).hasAttribute("disabled")).toBe(true);
  await user.click(screen.getByRole("button", { name: "Keep them" }));
  await user.click(screen.getByRole("button", { name: "Remove Alice (guest)" }));
  expect((screen.getByLabelText(/message/i) as HTMLTextAreaElement).value).toBe("");
  await user.click(screen.getByRole("button", { name: "Remove from room" }));
  expect(post).toHaveBeenCalledWith("/api/sessions/room/participants/guest/remove", expect.objectContaining({ body: JSON.stringify({message: ""}) }));
});

it("keeps a rejected transfer actionable inside the dialog", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response('{"error":"membership changed"}', {status: 400}));
  renderApp(<PokerRoom env={env} me={me} />);
  await userEvent.click(screen.getByRole("button", { name: "Room options" }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Hand off the room/ }));
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.click(dialog.getByRole("button", {name: /Alice/}));
  expect((await dialog.findByRole("alert")).textContent).toMatch(/membership changed/);
});

it("excludes a former member retained in the voting record from handoff", async () => {
  const { queryClient } = renderApp(<PokerRoom env={env} me={me} />);
  queryClient.setQueryData(["space", env.orgSlug, env.spaceSlug], {members: [env.participants[0]]});
  await userEvent.click(screen.getByRole("button", {name: /People ·/}));
  expect(screen.getByText("Nobody else can take over yet.")).toBeTruthy();
  expect(screen.queryByRole("button", {name: /Hand off to/})).toBeNull();
});

it("refreshes stale membership when opening handoff for a new arrival", async () => {
  const room = {...env, orgSlug: "org"};
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    String(url).endsWith("/spaces/team")
      ? Response.json({members: room.participants.slice(0, 2)})
      : new Response(null, {status:404}));
  const { queryClient } = renderApp(<PokerRoom env={room} me={me} />);
  queryClient.setQueryData(["space", room.orgSlug, room.spaceSlug], {members: [room.participants[0]]});
  await userEvent.click(screen.getByRole("button", {name: /People ·/}));
  expect(await screen.findByRole("button", {name:"Hand off to Alice"})).toBeTruthy();
  expect(screen.queryByRole("button", {name:"Hand off to Alice (guest)"})).toBeNull();
});
