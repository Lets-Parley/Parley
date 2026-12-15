import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import * as apiModule from "../lib/api";
import type { SessionLink } from "../lib/links";
import { LinkPanel } from "./LinkPanel";
import { Modal } from "./Modal";

const link = (over: Partial<SessionLink> = {}): SessionLink => ({
  id: "l1",
  sessionId: "sess-1",
  createdBy: "dana",
  expiresAt: "2099-01-01T10:00:00.000Z",
  revokedAt: null,
  redemptions: 3,
  createdAt: "2026-08-18T10:00:00.000Z",
  ...over,
});

let links: SessionLink[] = [];

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (method: string, path: string) => {
      if (method === "GET" && path === "/api/sessions/sess-1/links") return { links };
      if (method === "POST" && path === "/api/sessions/sess-1/links") {
        links = [...links, link({ id: "l2", redemptions: 0 })];
        return { id: "l2", token: "tok-abc", expiresAt: "2099-01-01T10:00:00.000Z" };
      }
      if (method === "DELETE" && path.startsWith("/api/sessions/sess-1/links/")) {
        links = links.filter((l) => l.id !== path.split("/").pop());
        return undefined;
      }
      throw new Error(`unexpected api call: ${method} ${path}`);
    }),
  };
});

let copied: string[] = [];
let clipboardDenied = false;

beforeEach(() => {
  links = [link()];
  copied = [];
  clipboardDenied = false;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: vi.fn(async (text: string) => {
        if (clipboardDenied) throw new Error("denied");
        copied.push(text);
      }),
    },
  });
});

describe("LinkPanel", () => {
  it("shows how long a guest link can be used before it is created", async () => {
    links = [];
    renderApp(<LinkPanel sessionId="sess-1" ended={false} />);

    expect(await screen.findByText("No guest links for this room yet.")).toBeTruthy();
    const expiry = screen.getByText(/24 hours after creation/);
    expect(expiry.textContent).toMatch(/25 times/);
    expect(expiry.textContent).toMatch(/revoke/i);
  });

  it("shows a failed read instead of claiming there are no guest links", async () => {
    const { api } = await import("../lib/api");
    vi.mocked(api).mockRejectedValueOnce(new Error("Links unavailable"));
    renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Links unavailable");
    expect(screen.queryByText("No guest links for this room yet.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Retry links" }));
    expect(await screen.findByRole("button", { name: "Revoke link 1" })).toBeTruthy();
  });

  it.each(["hanging", "rejected"])("keeps a confirmed mint usable after a %s refresh", async (refresh) => {
    const { api } = await import("../lib/api");
    const mock = vi.mocked(api);
    const original = mock.getMockImplementation()!;
    let rejectMint!: (error: Error) => void;
    const refused = new Promise<never>((_, reject) => { rejectMint = reject; });
    let attempts = 0;
    let refreshed = false;
    mock.mockImplementation((async (method: string, path: string) => {
      if (method === "POST" && ++attempts === 1) return refused;
      if (method === "GET" && attempts === 2 && !refreshed) {
        refreshed = true;
        if (refresh === "rejected") throw new Error("Could not refresh links");
        return new Promise<never>(() => {});
      }
      return original(method, path);
    }) as typeof api);
    try {
      const { queryClient } = renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
      await screen.findByRole("button", { name: "Revoke link 1" });
      await userEvent.click(screen.getByRole("button", { name: "Create a guest link" }));
      const waiting = await screen.findByRole<HTMLButtonElement>("button", { name: "Creating…" });
      expect(waiting.disabled).toBe(true);
      await userEvent.click(waiting);
      expect(attempts).toBe(1);

      await act(async () => rejectMint(new Error("Could not mint link")));
      expect((await screen.findByRole("alert")).textContent).toContain("Could not mint link");
      await userEvent.click(screen.getByRole("button", { name: "Create a guest link" }));
      const credential = await screen.findByLabelText<HTMLInputElement>("Guest link");
      expect(credential.value).toContain("tok-abc");
      expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Create another guest link" })).disabled).toBe(false);

      if (refresh === "rejected") {
        expect((await screen.findByRole("alert")).textContent).toContain("Could not refresh links");
        await userEvent.click(screen.getByRole("button", { name: "Retry links" }));
        await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      } else {
        expect(queryClient.getQueryState(["links", "sess-1"])?.fetchStatus).toBe("fetching");
      }
      expect(attempts).toBe(2);
    } finally {
      mock.mockImplementation(original);
    }
  });

  it("keeps each newly created credential available until the panel closes", async () => {
    const { api } = await import("../lib/api");
    const original = vi.mocked(api).getMockImplementation()!;
    let minted = 0;
    vi.mocked(api).mockImplementation((async (method: string, path: string) => {
      if (method === "POST") return { id: `new-${++minted}`, token: `token-${minted}`, expiresAt: "2099-01-01T10:00:00Z" };
      return original(method, path);
    }) as typeof api);
    try {
      renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
      await userEvent.click(screen.getByRole("button", { name: "Create a guest link" }));
      await userEvent.click(await screen.findByRole("button", { name: "Create another guest link" }));
      await waitFor(() => expect(screen.getAllByLabelText("Guest link")).toHaveLength(2));
      expect(screen.getAllByLabelText("Guest link").map((field) => (field as HTMLInputElement).value)).toEqual([
        expect.stringContaining("token-1"), expect.stringContaining("token-2"),
      ]);
    } finally {
      vi.mocked(api).mockImplementation(original);
    }
  });

  it("lists live links with how much of the cap they have spent", async () => {
    renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
    expect((await screen.findByText(/3 of 25/)).textContent).toMatch(/3 of 25/);
  });

  // The token goes in the fragment, never the query: a query string reaches the
  // Referer header and every access log, and the URL is the whole credential.
  it("mints a link whose token rides in the fragment", async () => {
    renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
    await userEvent.click(await screen.findByRole("button", { name: "Create a guest link" }));

    const field = (await screen.findByLabelText("Guest link")) as HTMLInputElement;
    expect(field.value).toMatch(/\/link#t=tok-abc$/);
    expect(field.value).not.toMatch(/\?/);
  });

  it("copies the link, and says so", async () => {
    renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
    await userEvent.click(await screen.findByRole("button", { name: "Create a guest link" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy link" }));

    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toMatch(/#t=tok-abc$/);
    expect(screen.getByRole("status").textContent).toMatch(/copied/i);
  });

  // A clipboard write rejects on an insecure origin or a denied permission. A
  // success toast over a failed copy sends people off to paste nothing.
  it("owns up when the browser refuses the clipboard", async () => {
    clipboardDenied = true;
    renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
    await userEvent.click(await screen.findByRole("button", { name: "Create a guest link" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy link" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/could not copy/i);
  });

  it("asks before revoking, then drops the row", async () => {
    renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke link 1" }));
    // One click only asks, as Settings does: the same act, the same guard.
    const dialog = screen.getByRole("dialog", { name: "Revoke link 1?" });
    expect(dialog.textContent).toMatch(/anyone using it right now is removed from the room\. It has been used 3 times\./);
    expect(vi.mocked(apiModule.api).mock.calls.some(([m]) => m === "DELETE")).toBe(false);
    await userEvent.click(within(dialog).getByRole("button", { name: "Revoke link" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke link 1" })).toBe(null));
    expect(screen.getByText(/No guest links/i)).toBeTruthy();
  });

  it("sends one revoke for a double click on the confirm", async () => {
    const real = vi.mocked(apiModule.api).getMockImplementation()!;
    let release = () => {};
    vi.mocked(apiModule.api).mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (method === "DELETE") await new Promise<void>((r) => (release = r));
      return real(method, path, body);
    });
    renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke link 1" }));
    await userEvent.dblClick(within(screen.getByRole("dialog", { name: "Revoke link 1?" })).getByRole("button", { name: "Revoke link" }));
    expect(vi.mocked(apiModule.api).mock.calls.filter(([m]) => m === "DELETE")).toHaveLength(1);
    release();
    vi.mocked(apiModule.api).mockImplementation(real);
  });

  it("Escape on the revoke confirm keeps the guest links dialog and an uncopied link", async () => {
    const onClose = vi.fn();
    renderApp(
      <Modal title="Guest links" onClose={onClose}>
        <LinkPanel sessionId="sess-1" ended={false} />
      </Modal>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Create a guest link" }));
    await screen.findByDisplayValue(/tok-abc/);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke link 1" }));
    screen.getByRole("dialog", { name: "Revoke link 1?" }).dispatchEvent(new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Revoke link 1?" })).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue(/tok-abc/)).toBeTruthy();
  });

  it("shows a failed revoke in the panel and lets Revoke be tried again", async () => {
    const real = vi.mocked(apiModule.api).getMockImplementation()!;
    vi.mocked(apiModule.api).mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (method === "DELETE") throw new Error("link service unavailable");
      return real(method, path, body);
    });
    renderApp(<LinkPanel sessionId="sess-1" ended={false} />);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke link 1" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Revoke link 1?" })).getByRole("button", { name: "Revoke link" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/link service unavailable/);
    vi.mocked(apiModule.api).mockImplementation(real);
    await userEvent.click(screen.getByRole("button", { name: "Revoke link 1" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "Revoke link 1?" })).getByRole("button", { name: "Revoke link" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke link 1" })).toBe(null));
  });

  // The server refuses to mint on an ended session, so the button must not
  // offer it.
  it("cannot mint once the session has ended", async () => {
    renderApp(<LinkPanel sessionId="sess-1" ended={true} />);
    const create = (await screen.findByRole("button", {
      name: "Create a guest link",
    })) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
  });
});
