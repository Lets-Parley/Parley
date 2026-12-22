import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, Route, Routes, useLocation } from "react-router-dom";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import { ApiError, api } from "../lib/api";
import { useAuthMode, useMe } from "../components/NameGate";
import { OrgInvitePage } from "./OrgInvitePage";

/**
 * Page-level: the token arrives in the real address bar and storage, and every
 * request is recorded, so an invite that joined somebody by itself, or a token
 * that reached a URL or the query cache, fails here.
 */

let me: unknown;
let mode: "oidc" | "open";
let preview: () => unknown;
let join: () => unknown;
const redeems: unknown[] = [];

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: vi.fn(async (_method: string, path: string, body?: { preview?: boolean }) => {
      if (path === "/api/auth") return { mode };
      if (path === "/api/me") {
        if (!me) throw new actual.ApiError(401, "sign in");
        return me;
      }
      if (path === "/api/org-invites/redeem") {
        redeems.push(body);
        return body?.preview ? preview() : join();
      }
      throw new Error(`unexpected api call: ${path}`);
    }),
  };
});

const acme = { slug: "acme", name: "Acme Corp" };
const dana = { id: "u1", name: "Dana Whitfield", avatarHue: 1 };
const refused = () => {
  throw new ApiError(404, "no such org", undefined, undefined, { code: "enroll_refused" });
};

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}
const render = () =>
  renderApp(
    <>
      <Where />
      <Routes>
        <Route path="/invite" element={<OrgInvitePage />} />
        <Route path="*" element={null} />
      </Routes>
    </>,
    { route: "/invite" },
  );
const where = () => screen.getByTestId("where").textContent;
const parked = () => sessionStorage.getItem("parley:pending-org-invite");

beforeEach(() => {
  me = dana;
  mode = "oidc";
  preview = () => ({ org: acme, member: false });
  join = () => ({ org: acme });
  redeems.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  vi.mocked(api).mockClear();
  window.history.replaceState(null, "", "/invite#t=tok-abc");
});

describe("OrgInvitePage", () => {
  it("asks before joining, and joins nobody by loading", async () => {
    const { container } = render();
    await screen.findByRole("heading", { name: "Join Acme Corp?" });
    expect(redeems).toEqual([{ token: "tok-abc", preview: true }]);
    expect(where()).toBe("/invite");
    expect(screen.getByRole("link", { name: "Not now" }).getAttribute("href")).toBe("/");
    await expectNoViolations(container);
  });

  it("joins on the button and lands on the org's page", async () => {
    render();
    await userEvent.click(await screen.findByRole("button", { name: "Join Acme Corp" }));
    await waitFor(() => expect(where()).toBe("/o/acme"));
    expect(redeems).toEqual([{ token: "tok-abc", preview: true }, { token: "tok-abc" }]);
  });

  it("takes an existing member straight to the org", async () => {
    preview = () => ({ org: acme, member: true });
    render();
    await waitFor(() => expect(where()).toBe("/o/acme"));
    expect(redeems).toEqual([{ token: "tok-abc", preview: true }]);
  });

  it("carries the invite across a sign-in and still asks first", async () => {
    me = null;
    render();
    const go = await screen.findByRole("link", { name: "Continue to sign in" });
    // Neither the address nor where sign-in returns to names the token.
    expect(go.getAttribute("href")).toBe("/auth/login?next=%2Finvite");
    expect(window.location.href).not.toContain("tok-abc");
    expect(redeems).toEqual([]);
    expect(parked()).toContain("tok-abc");

    // The provider sends the browser back to a fresh page with no fragment.
    cleanup();
    me = dana;
    render();
    await screen.findByRole("heading", { name: "Join Acme Corp?" });
    expect(redeems).toEqual([{ token: "tok-abc", preview: true }]);
    expect(parked()).toBeNull();
  });

  it("asks a link guest to sign in rather than previewing as them", async () => {
    me = { ...dana, linkSessionId: "s1" };
    render();
    await screen.findByRole("link", { name: "Continue to sign in" });
    expect(redeems).toEqual([]);
  });

  it("forgets the invite when sign-in is declined", async () => {
    me = null;
    render();
    await screen.findByRole("link", { name: "Continue to sign in" });
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(where()).toBe("/"));
    expect(parked()).toBeNull();
  });

  it("ignores an invite parked longer ago than a sign-in can take", async () => {
    window.history.replaceState(null, "", "/invite");
    sessionStorage.setItem("parley:pending-org-invite", JSON.stringify({ token: "tok-old", at: Date.now() - 11 * 60 * 1000 }));
    render();
    await screen.findByRole("heading", { name: "Open your invite link again" });
    expect(redeems).toEqual([]);
  });

  it("asks for the link again after a refresh, rather than calling it dead", async () => {
    render();
    await screen.findByRole("heading", { name: "Join Acme Corp?" });
    cleanup();
    render();
    await screen.findByRole("heading", { name: "Open your invite link again" });
    expect(screen.queryByText(/doesn't work/)).toBeNull();
    expect(redeems).toHaveLength(1);
  });

  it("parks the invite when the app already knew nobody was signed in", async () => {
    me = null;
    const Home = () => {
      const [me, mode] = [useMe(), useAuthMode()];
      return me.isSuccess && mode.data ? <Link to="/invite">Open</Link> : null;
    };
    renderApp(<Routes><Route path="/" element={<Home />} /><Route path="/invite" element={<OrgInvitePage />} /></Routes>);
    await userEvent.click(await screen.findByRole("link", { name: "Open" }));
    await screen.findByRole("heading", { name: "Sign in to open your invite" });
    expect(parked()).toContain("tok-abc");
  });

  it("shows one dead end, naming no org, on load and on a join that lost a race", async () => {
    preview = refused;
    const { container } = render();
    await screen.findByRole("heading", { name: "This invite link doesn't work" });
    expect(container.textContent).not.toContain("Acme");

    cleanup();
    window.history.replaceState(null, "", "/invite#t=tok-abc");
    preview = () => ({ org: acme, member: false });
    join = refused;
    render();
    await userEvent.click(await screen.findByRole("button", { name: "Join Acme Corp" }));
    await screen.findByRole("heading", { name: "This invite link doesn't work" });
  });

  it("never asks for a sign-in on a server without one", async () => {
    mode = "open";
    me = null;
    render();
    await screen.findByRole("heading", { name: "This invite link doesn't work" });
    expect(redeems).toEqual([]);
  });

  it("keeps the question when the org's cap is hit, and lets a failed check be retried", async () => {
    preview = () => {
      throw new ApiError(429, "too many attempts");
    };
    render();
    await screen.findByText("too many attempts");
    preview = () => ({ org: acme, member: false });
    join = () => {
      throw new ApiError(429, "too many people joined");
    };
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await userEvent.click(await screen.findByRole("button", { name: "Join Acme Corp" }));
    expect((await screen.findByRole("alert")).textContent).toContain("too many people joined");
    expect(screen.getByRole("heading", { name: "Join Acme Corp?" })).toBeTruthy();
  });

  it("opens a second link pasted over the first", async () => {
    render();
    await screen.findByRole("heading", { name: "Join Acme Corp?" });
    preview = () => ({ org: { slug: "beta", name: "Beta" }, member: false });
    act(() => {
      window.location.hash = "#t=tok-two";
    });
    await screen.findByRole("heading", { name: "Join Beta?" });
    expect(redeems.at(-1)).toEqual({ token: "tok-two", preview: true });
    expect(window.location.hash).toBe("");
  });

  it("keeps the token out of the address bar and the query cache", async () => {
    const { queryClient } = render();
    await userEvent.click(await screen.findByRole("button", { name: "Join Acme Corp" }));
    await waitFor(() => expect(where()).toBe("/o/acme"));
    expect(window.location.href).not.toContain("tok-abc");
    const cached = [
      ...queryClient.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]),
      ...queryClient.getMutationCache().getAll().map((m) => m.state),
    ];
    expect(JSON.stringify(cached)).not.toContain("tok-abc");
    for (const [, path] of vi.mocked(api).mock.calls) expect(path).not.toContain("tok-abc");
  });
});
