import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { ApiError, NetworkError, api } from "../lib/api";
import { linkGuestFor } from "../lib/links";
import { LinkPage } from "./LinkPage";

const navigated: string[] = [];
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return { ...actual, useNavigate: () => (to: string) => navigated.push(to) };
});

let avatar: () => unknown = () => ({ id: "guest-1", name: "Priya", avatarHue: 200, avatarIcon: "ada" });

// What the redeem route answers with. A test swaps it for a failure.
let redeem: () => unknown = () => ({
  sessionId: "sess-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  me: { id: "guest-1", name: "Priya", avatarHue: 200 },
});

// What the preview route answers with.
let preview: () => unknown = () => ({ title: "Sprint 12" });

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (_method: string, path: string) => {
      if (path === "/api/auth") return { mode: "open" };
      if (path === "/api/links/preview") return preview();
      if (path === "/api/links/redeem") return redeem();
      if (path === "/api/me/avatar") return avatar();
      throw new Error(`unexpected api call: ${path}`);
    }),
  };
});

const calls = () =>
  (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
    ([, path]) => path === "/api/links/redeem",
  );

beforeEach(() => {
  (api as unknown as { mock: { calls: unknown[][] } }).mock.calls.length = 0;
  navigated.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/link#t=tok-abc");
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
  preview = () => ({ title: "Sprint 12" });
  avatar = () => ({ id: "guest-1", name: "Priya", avatarHue: 200, avatarIcon: "ada" });
  redeem = () => ({
    sessionId: "sess-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    me: { id: "guest-1", name: "Priya", avatarHue: 200 },
  });
});

describe("LinkPage", () => {
  it("shows joining feedback while redemption is pending", async () => {
    redeem = () => new Promise(() => {});
    renderApp(<LinkPage />, { route: "/link" });
    await userEvent.type(await screen.findByLabelText("Your name"), "Priya");
    await userEvent.click(screen.getByRole("button", { name: "Take a seat" }));
    expect((screen.getByRole("button", { name: "Joining…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  // #1385: the guest can check the room before spending one of the link's uses.
  it("names the room before the link is redeemed, as plain text", async () => {
    preview = () => ({ title: "<b>Payments</b> refinement" });
    renderApp(<LinkPage />, { route: "/link" });

    expect(await screen.findByText("Your seat in <b>Payments</b> refinement")).toBeTruthy();
    expect(screen.queryByText("Your seat in this room")).toBeNull();
    const mock = (api as unknown as { mock: { calls: unknown[][] } }).mock;
    expect(mock.calls.filter(([, path]) => String(path).startsWith("/api/links/"))).toEqual([
      ["POST", "/api/links/preview", { token: "tok-abc" }],
    ]);
  });

  it.each<[string, () => unknown]>([
    ["is refused", () => Promise.reject(new ApiError(404, "this link is not valid"))],
    ["is throttled", () => Promise.reject(new ApiError(429, "too many tries"))],
    ["cannot reach the server", () => Promise.reject(new NetworkError("Failed to fetch"))],
    ["never answers", () => new Promise(() => {})],
  ])("joins as before when the preview %s", async (_, answer) => {
    preview = answer;
    renderApp(<LinkPage />, { route: "/link" });

    await userEvent.type(await screen.findByLabelText("Your name"), "Priya");
    expect(screen.getByText("Your seat in this room")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Take a seat" }));
    await waitFor(() => expect(navigated).toEqual(["/session/sess-1"]));
  });

  // The fragment is the credential. It must not survive into a bookmark, the
  // back button or a screenshot, and it must never have been in the query.
  it("takes the token from the fragment and wipes it on arrival", async () => {
    renderApp(<LinkPage />, { route: "/link" });

    await screen.findByLabelText("Your name");
    expect(window.location.hash).toBe("");
    expect(window.location.search).toBe("");
  });

  it("redeems with the name, remembers the guest, and opens the room", async () => {
    renderApp(<LinkPage />, { route: "/link" });

    await userEvent.type(await screen.findByLabelText("Your name"), "Priya");
    await userEvent.click(screen.getByRole("button", { name: "Take a seat" }));

    await waitFor(() => expect(navigated).toEqual(["/session/sess-1"]));
    expect(calls()).toEqual([["POST", "/api/links/redeem", { token: "tok-abc", name: "Priya" }]]);
    expect(linkGuestFor("sess-1")?.me.name).toBe("Priya");
  });

  // #1086: a link guest picks its own portrait at the door.
  it("saves the picked portrait after redeeming and remembers it", async () => {
    renderApp(<LinkPage />, { route: "/link" });

    await userEvent.type(await screen.findByLabelText("Your name"), "Priya");
    // The door starts on Hana; Next moves to Jai, "a-2024071".
    await userEvent.click(screen.getByRole("button", { name: "Next face" }));
    expect(screen.getByRole("radio", { name: "Face 11 of 30: caesar, no glasses" }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Take a seat" }));

    await waitFor(() => expect(navigated).toEqual(["/session/sess-1"]));
    const mock = (api as unknown as { mock: { calls: unknown[][] } }).mock;
    expect(mock.calls.map(([, path]) => path)).toEqual(["/api/links/preview", "/api/links/redeem", "/api/me/avatar"]);
    expect(mock.calls.filter(([, path]) => path === "/api/me/avatar")).toEqual([["PATCH", "/api/me/avatar", { icon: "a-2024071" }]]);
    expect(linkGuestFor("sess-1")?.me.avatarIcon).toBe("ada");
  });

  it("sends the starting face when the guest does not change it", async () => {
    renderApp(<LinkPage />, { route: "/link" });

    await userEvent.type(await screen.findByLabelText("Your name"), "Priya");
    await userEvent.click(screen.getByRole("button", { name: "Take a seat" }));

    await waitFor(() => expect(navigated).toEqual(["/session/sess-1"]));
    const mock = (api as unknown as { mock: { calls: unknown[][] } }).mock;
    expect(mock.calls.filter(([, path]) => path === "/api/me/avatar")).toEqual([["PATCH", "/api/me/avatar", { icon: "a-7220542" }]]);
  });

  it("keeps Take a seat focusable with no name, and says why when pressed", async () => {
    renderApp(<LinkPage />, { route: "/link" });
    const field = await screen.findByLabelText("Your name");
    expect(screen.getByText("Add your name to take a seat.")).toBeTruthy();
    const seat = screen.getByRole("button", { name: "Take a seat" }) as HTMLButtonElement;
    expect(seat.disabled).toBe(false);
    expect(seat.getAttribute("aria-disabled")).toBe("true");

    await userEvent.click(seat);
    const said = "Your seat needs a name. Type it above, then take a seat.";
    expect(screen.getAllByText(said)).toHaveLength(2); // the inline message and the live region
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    expect(calls()).toEqual([]);

    await userEvent.type(field, "P");
    expect(screen.queryByText(said)).toBeNull();
    expect(screen.getByText("Everyone in the room sees this name.")).toBeTruthy();
  });

  it("still seats the guest when the portrait fails to save, and says so", async () => {
    avatar = () => {
      throw new ApiError(500, "boom");
    };
    renderApp(<LinkPage />, { route: "/link" });

    await userEvent.type(await screen.findByLabelText("Your name"), "Priya");
    // The door starts on Hana; Next moves to Jai, "a-2024071".
    await userEvent.click(screen.getByRole("button", { name: "Next face" }));
    expect(screen.getByRole("radio", { name: "Face 11 of 30: caesar, no glasses" }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Take a seat" }));

    await waitFor(() => expect(navigated).toEqual(["/session/sess-1"]));
    expect(linkGuestFor("sess-1")?.me).toEqual({ id: "guest-1", name: "Priya", avatarHue: 200 });
    expect(await screen.findByText("Your portrait did not save. You are seated with your initials.")).toBeTruthy();
  });

  // Every redemption spends one of the link's 25. A redeem that fires twice —
  // on a re-render, or on a second click while the first is in flight — burns
  // one for nothing. The invite equivalent is guarded in SpacePage.test.tsx.
  it("redeems exactly once across re-renders and repeat clicks", async () => {
    const { rerender } = renderApp(<LinkPage />, { route: "/link" });

    await userEvent.type(await screen.findByLabelText("Your name"), "Priya");
    const seat = screen.getByRole("button", { name: "Take a seat" });
    await userEvent.click(seat);
    await userEvent.click(seat);
    rerender(<LinkPage />);
    rerender(<LinkPage />);

    await waitFor(() => expect(navigated.length).toBe(1));
    expect(calls()).toHaveLength(1);
  });

  // Expired, revoked, exhausted and simply wrong are all one 404 on the wire,
  // and the UI must not guess which — telling a holder "expired" rather than
  // "wrong" tells them the token was real.
  it("says the link no longer works, without echoing the token", async () => {
    redeem = () => {
      throw new ApiError(404, "this link is not valid");
    };
    renderApp(<LinkPage />, { route: "/link" });

    await userEvent.type(await screen.findByLabelText("Your name"), "Priya");
    await userEvent.click(screen.getByRole("button", { name: "Take a seat" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/no longer works/i);
    expect(alert.textContent).not.toMatch(/tok-abc/);
    expect(document.body.textContent).not.toMatch(/tok-abc/);
    expect(navigated).toEqual([]);
  });

  // The fragment is wiped on arrival and the token then lives only in React
  // state, so the join card is a page with nothing to dismiss, not a dialog.
  it("is a page, not a dismissible dialog, since the token is unrecoverable", async () => {
    renderApp(<LinkPage />, { route: "/link" });

    await screen.findByLabelText("Your name");
    expect(screen.queryByRole("dialog")).toBe(null);
    expect(screen.getByRole("heading", { level: 1, name: "Take a seat" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Take a seat" })).toBeTruthy();
    expect(window.location.hash).toBe("");
  });

  it("asks for nothing when the URL carries no token", async () => {
    window.history.replaceState(null, "", "/link");
    renderApp(<LinkPage />, { route: "/link" });

    expect((await screen.findByText(/no longer works/i)).textContent).toMatch(/no longer works/i);
    expect(screen.queryByLabelText("Your name")).toBe(null);
    expect(calls()).toEqual([]);
  });
});

describe("LinkPage with no token", () => {
  it("is a page with a hint and a way home", async () => {
    window.history.replaceState(null, "", "/link");
    renderApp(<LinkPage />, { route: "/link" });
    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByText(/check that you copied the whole link/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to your spaces" }).getAttribute("href")).toBe("/");
  });
});
