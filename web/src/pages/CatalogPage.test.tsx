import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import { CatalogPage } from "./CatalogPage";
import { PluginsPage } from "./PluginsPage";

const catalog = {
  can_upload: false,
  plugins: [
    {
      name: "retro",
      versions: [
        {
          version: "1.0.0",
          digest: "abc123",
          key_id: "k1",
          grants: [{ capability: "log", scope: "", permits: "Copy written by the server." }],
        },
      ],
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/catalog" && (!init?.method || init.method === "GET")) {
      return new Response(JSON.stringify(catalog), { status: 200 });
    }
    return new Response("{}", { status: 201 });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  catalog.can_upload = false;
});

describe("CatalogPage", () => {
  it("offers one selected org and version action while preserving rollback", async () => {
    const versions = [
      { version: "1.0.0", digest: "old", key_id: "k1", grants: [] },
      { version: "2.0.0", digest: "new", key_id: "k1", grants: [] },
    ];
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/api/orgs") return new Response(JSON.stringify([
        { slug: "acme", name: "Acme", role: "admin" }, { slug: "beta", name: "Beta", role: "admin" },
      ]));
      if (path.endsWith("/preview"))
        return new Response(JSON.stringify({ name: "retro", version: "1.0.0", grants: [], upgrade: true, added: [], removed: [], widens: false, kinds: [] }));
      if (path.endsWith("/admin/plugins") && init?.method !== "POST") return new Response(JSON.stringify({ installs: [
        { id: path.includes("beta") ? "pb" : "pa", name: "retro", version: "2.0.0", bundle: { digest: "new", key_id: "k1" } },
      ] }));
      if (init?.method === "POST") return new Response("{}", { status: 200 });
      return new Response(JSON.stringify({ can_upload: false, plugins: [{ name: "retro", versions }] }));
    });
    renderApp(<CatalogPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Install retro" }));
    await userEvent.selectOptions(await screen.findByLabelText("Organization for retro"), "beta");
    await userEvent.selectOptions(screen.getByLabelText("Version for retro"), "old/k1");
    const roll = await screen.findByRole("button", { name: "Roll back Beta to 1.0.0 (retro 1.0.0)" });
    expect(screen.getAllByRole("button", { name: /\(retro / })).toHaveLength(1);
    await userEvent.click(roll);
    // The consent is scoped to the org picked: preview and rollback both go to Beta.
    const dialog = await screen.findByRole("dialog", { name: "Roll retro back to 1.0.0?" });
    expect(within(dialog).getByText("Beta")).toBeTruthy();
    const posted = () => fetchMock.mock.calls.filter(([, i]) => i?.method === "POST").map(([p, i]) => [p, i?.body]);
    expect(posted()).toEqual([["/api/orgs/beta/admin/plugins/preview", JSON.stringify({ digest: "old", key_id: "k1" })]]);
    await userEvent.click(within(dialog).getByRole("checkbox", { name: /I grant it/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Roll back to retro 1.0.0" }));
    await waitFor(() => expect(posted()[1]).toEqual(["/api/orgs/beta/admin/plugins/pb/rollback", JSON.stringify({ digest: "old", key_id: "k1" })]));
    expect(await screen.findByText("Beta: Rolled back.")).toBeTruthy();
  });

  it("installs only with an explicit grant decision, carrying grantsAccepted", async () => {
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/api/orgs") return new Response(JSON.stringify([{ slug: "acme", name: "Acme", role: "admin" }]));
      if (path.endsWith("/preview"))
        return new Response(JSON.stringify({ name: "retro", version: "1.0.0", grants: catalog.plugins[0].versions[0].grants, upgrade: false, added: [], removed: [], widens: false, kinds: [] }));
      if (path === "/api/orgs/acme/admin/plugins" && init?.method !== "POST") return new Response(JSON.stringify({ installs: [] }));
      if (init?.method === "POST") return new Response("{}", { status: 201 });
      return new Response(JSON.stringify(catalog));
    });
    renderApp(<CatalogPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Install retro" }));
    await userEvent.click(await screen.findByRole("button", { name: "Install in Acme (retro 1.0.0)" }));
    const dialog = await screen.findByRole("dialog", { name: "Install retro 1.0.0?" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Not now" }));
    const go = within(dialog).getByRole("button", { name: "Install retro 1.0.0" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await userEvent.click(within(dialog).getByRole("checkbox", { name: /I grant it/ }));
    await userEvent.click(go);
    await waitFor(() =>
      expect(fetchMock.mock.calls.find(([p, i]) => p === "/api/orgs/acme/admin/plugins" && i?.method === "POST")?.[1]?.body).toBe(
        JSON.stringify({ digest: "abc123", key_id: "k1", grantsAccepted: true }),
      ),
    );
  });
  it("titles the tab", () => {
    fetchMock.mockImplementation(async () => new Response("[]", { status: 200 }));
    renderApp(<CatalogPage />);
    expect(document.title).toBe("Plugin catalog - Parley");
  });

  it("recovers a failed catalog load with a retry", async () => {
    fetchMock.mockImplementation(async (path: string) => path === "/api/catalog"
      ? new Response(JSON.stringify({ error: "catalog unavailable" }), { status: 503 })
      : new Response("[]", { status: 200 }));
    renderApp(<CatalogPage />);
    const retry = await screen.findByRole("button", { name: "Try again" });
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(catalog), { status: 200 }));
    await userEvent.click(retry);
    expect(await screen.findByRole("heading", { name: /^retro/ })).toBeTruthy();
  });

  it("lists bundles with the server's capability copy and offers no upload to a non-curator", async () => {
    const { container } = renderApp(<CatalogPage />);
    expect(await screen.findByRole("heading", { name: /^retro/ })).toBeTruthy();
    expect(screen.getByText("Asks for 1 capability.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a bundle" })).toBeNull();
    await expectNoViolations(container);
    await userEvent.click(screen.getByRole("button", { name: "Details for retro" }));
    expect(within(await screen.findByRole("dialog")).getByText("Copy written by the server.")).toBeTruthy();
  });

  it("offers an org admin a link that installs a version in their org", async () => {
    fetchMock.mockImplementation(async (path: string) =>
      path === "/api/orgs"
        ? new Response(
            JSON.stringify([
              { slug: "acme", name: "Acme", role: "admin" },
              { slug: "beta", name: "Beta", role: "member" },
            ]),
            { status: 200 },
          )
        : new Response(JSON.stringify(catalog), { status: 200 }),
    );
    const { container } = renderApp(<CatalogPage />);
    const card = await screen.findByRole("button", { name: "Install retro" });
    expect(card.querySelector('[data-icon="download"]')).not.toBeNull();
    await expectNoViolations(container);
    await userEvent.click(card);
    // Only orgs the caller administers are offered.
    const orgs = within(await screen.findByLabelText("Organization for retro")).getAllByRole("option").map((o) => o.textContent);
    expect(orgs).toEqual(["Acme"]);
    expect(screen.getByRole("button", { name: "Install in Acme (retro 1.0.0)" }).querySelector('[data-icon="download"]')).not.toBeNull();
  });

  it("tells a non-admin why there is nothing to install with, and offers no install", async () => {
    fetchMock.mockImplementation(async (path: string) =>
      path === "/api/orgs"
        ? new Response(JSON.stringify([{ slug: "acme", name: "Acme", role: "member" }]), { status: 200 })
        : new Response(JSON.stringify(catalog), { status: 200 }),
    );
    renderApp(<CatalogPage />);
    expect(await screen.findByText(/Installing needs org admin rights\. Ask an admin of Acme to install from here\./)).toBeTruthy();
    expect(screen.queryAllByRole("link", { name: "Catalog" })).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /^(Install|Upgrade) / })).toBeNull();
  });

  it("says what an admin's org already runs: installed, or an upgrade to this version", async () => {
    const two = {
      ...catalog,
      plugins: [
        {
          name: "retro",
          versions: [
            { version: "1.0.0", digest: "abc123", key_id: "k1", grants: [] },
            { version: "2.0.0", digest: "def456", key_id: "k1", grants: [] },
          ],
        },
      ],
    };
    fetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/orgs") return new Response(JSON.stringify([{ slug: "acme", name: "Acme", role: "admin" }]), { status: 200 });
      if (path === "/api/orgs/acme/admin/plugins")
        return new Response(
          JSON.stringify({ installs: [{ id: "p1", name: "retro", version: "1.0.0", bundle: { digest: "abc123", key_id: "k1" } }] }),
          { status: 200 },
        );
      return new Response(JSON.stringify(two), { status: 200 });
    });
    renderApp(<CatalogPage />);
    expect(await screen.findByText("Installed in Acme")).toBeTruthy();
    await userEvent.click(await screen.findByRole("button", { name: "Upgrade retro" }));
    const up = await screen.findByRole("button", { name: "Upgrade Acme to 2.0.0 (retro 2.0.0)" });
    expect(up.textContent).toBe("Upgrade Acme to 2.0.0");
  });

  it("uses neutral copy with no orgs, and holds the links back while installs load", async () => {
    fetchMock.mockImplementation(async (path: string) =>
      path === "/api/orgs" ? new Response("[]", { status: 200 }) : new Response(JSON.stringify(catalog), { status: 200 }),
    );
    const none = renderApp(<CatalogPage />);
    expect(await screen.findByText(/Ask an admin of an org to install/)).toBeTruthy();
    none.unmount();

    fetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/orgs") return new Response(JSON.stringify([{ slug: "acme", name: "Acme", role: "admin" }]), { status: 200 });
      if (path === "/api/orgs/acme/admin/plugins") return new Promise<Response>(() => {});
      return new Response(JSON.stringify(catalog), { status: 200 });
    });
    renderApp(<CatalogPage />);
    expect(await screen.findByText("Checking…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install retro" })).toBeNull();
  });

  it("does not leave a raw registry where the plugins page would read it as normalized", async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/orgs") return new Response(JSON.stringify([{ slug: "acme", name: "Acme", role: "admin" }]), { status: 200 });
      if (path === "/api/orgs/acme/admin/plugins")
        return new Response(
          JSON.stringify({ hostRunning: true, installs: [{ id: "p1", name: "retro", version: "1.0.0", enabled: true, grants: null, provides: null, history: null, health: { state: "healthy", reason: "" } }] }),
          { status: 200 },
        );
      return new Response(JSON.stringify(catalog), { status: 200 });
    });
    const first = renderApp(<CatalogPage />);
    await screen.findByRole("heading", { name: /^retro/ });
    await waitFor(() => expect(first.queryClient.getQueryState(["catalog-installs", "acme"])?.status).toBe("success"));
    expect(first.queryClient.getQueryData(["plugins", "acme"])).toBeUndefined();
    first.unmount();
    renderApp(<PluginsPage />, { route: "/o/acme/admin/plugins", path: "/o/:org/admin/plugins" });
    expect(await screen.findByText("retro")).toBeTruthy();
  });

  it("confirms the exact bundle, keeps referenced versions and refreshes after removal", async (): Promise<void> => {
    catalog.can_upload = true;
    renderApp(<CatalogPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Details for retro" }));
    const remove = () => screen.getByRole("button", { name: /Remove 1.0.0/ });
    await userEvent.click(remove());
    const dialog = screen.getByRole("dialog", { name: /Remove retro 1.0.0/ });
    expect(dialog.textContent).toContain("abc123");
    expect(dialog.textContent).toContain("k1");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);

    await userEvent.click(remove());
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "rollback history" }), { status: 409 }));
    await userEvent.click(screen.getByRole("button", { name: "Remove bundle" }));
    expect((await screen.findByRole("alert")).textContent).toContain("rollback history");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ can_upload: true, plugins: [] })));
    await userEvent.click(screen.getByRole("button", { name: "Remove bundle" }));
    expect(await screen.findByText("The catalog is empty")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/catalog/bundles", expect.objectContaining({
      method: "DELETE", body: JSON.stringify({ digest: "abc123", key_id: "k1" }),
    }));
  });

  it("keeps the digest behind a Verify disclosure", async () => {
    renderApp(<CatalogPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Details for retro" }));
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
    const summary = await screen.findByText("Verify");
    expect(summary.closest("details")?.open).toBe(false);
    expect(summary.closest("details")?.textContent).toContain("Copy digest");
  });

  it("summarizes each plugin once and flags only what changes between versions", async () => {
    const log = { capability: "log", scope: "", permits: "Copy written by the server." };
    const kv = { capability: "kv", scope: "", permits: "Keeps its own notes." };
    const saved = catalog.plugins;
    catalog.plugins = [
      {
        name: "retro",
        versions: [
          { version: "1.0.0", digest: "abc123", key_id: "k1", grants: [log], provides: ["Retrospective"], published_at: "2026-09-01T00:00:00Z" },
          { version: "1.1.0", digest: "def456", key_id: "k1", grants: [log, kv], provides: ["Retrospective"], published_at: "2026-09-20T00:00:00Z" },
        ],
      },
    ] as unknown as typeof catalog.plugins;
    try {
      const { container } = renderApp(<CatalogPage />);
      const card = await screen.findByRole("region", { name: /^Retrospective/ });
      expect(card.textContent).toContain("2 versions");
      expect(within(card).getByRole("heading").textContent).toBe("Retrospective 1.1.0");
      expect(card.textContent).toContain("retro · Signed · Room kind");
      await expectNoViolations(container);
      await userEvent.click(within(card).getByRole("button", { name: "Details for Retrospective" }));
      expect(screen.getAllByText("Copy written by the server.")).toHaveLength(1);
      expect(screen.getByText(/adds kv/)).toBeTruthy();
      expect(screen.getAllByRole("row").length).toBeGreaterThanOrEqual(2);
      await expectNoViolations(container);
    } finally {
      catalog.plugins = saved;
    }
  });

  it("filters the grid by name and by type, and clears back to everything", async () => {
    const saved = catalog.plugins;
    catalog.plugins = [
      saved[0],
      { name: "standup", versions: [{ version: "1.0.0", digest: "s1", key_id: "k1", grants: [], provides: ["Standup"] }] },
    ] as unknown as typeof catalog.plugins;
    try {
      renderApp(<CatalogPage />);
      await screen.findByRole("heading", { name: /^Standup/ });
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Type" }), "kinds");
      expect(screen.queryByRole("heading", { name: /^retro/ })).toBeNull();
      expect(screen.getByRole("list", { name: "Available plugins (1)" })).toBeTruthy();
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Type" }), "");
      await userEvent.type(screen.getByRole("searchbox", { name: "Find a plugin" }), "zzz");
      expect(screen.getByRole("heading", { name: "No plugins match" })).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
      expect(screen.getByRole("list", { name: "Available plugins (2)" })).toBeTruthy();
    } finally {
      catalog.plugins = saved;
    }
  });

  it("offers no install in an org whose installs could not be read, rather than treating it as empty", async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/orgs") return new Response(JSON.stringify([{ slug: "acme", name: "Acme", role: "admin" }]));
      if (path === "/api/orgs/acme/admin/plugins") return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
      return new Response(JSON.stringify(catalog));
    });
    renderApp(<CatalogPage />);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not read what Acme already runs");
    expect(screen.queryByRole("button", { name: /^(Install|Upgrade) retro/ })).toBeNull();
  });

  it("shows a loading line while the catalog is pending", async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    renderApp(<CatalogPage />);
    expect(await screen.findByText("Loading the catalog…")).toBeTruthy();
  });


  const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
  const zone = async () => {
    const open = document.querySelector<HTMLElement>("[data-drop-zone]");
    if (open) return open;
    await userEvent.click(await screen.findByRole("button", { name: "Add a bundle" }));
    await screen.findByLabelText("A signed .parley file");
    return document.querySelector<HTMLElement>("[data-drop-zone]")!;
  };
  const answerPost = (post: () => Promise<Response>) =>
    fetchMock.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === "POST" ? post() : new Response(JSON.stringify(catalog), { status: 200 }),
    );

  describe("uploading", () => {
    beforeEach(() => {
      catalog.can_upload = true;
    });

    it("uploads a picked file at once, raw, with the bundle content type", async () => {
      const { container } = renderApp(<CatalogPage />);
      await zone();
      await expectNoViolations(container);
      const file = new File([new Uint8Array([31, 139])], "retro.parley");
      await userEvent.upload(screen.getByLabelText("A signed .parley file"), file);
      await screen.findByText("Added retro.parley to the catalog.");
      expect(posts()).toHaveLength(1);
      const [path, init] = posts()[0];
      expect(path).toBe("/api/catalog/bundles");
      expect((init?.headers as Record<string, string>)["Content-Type"]).toBe("application/vnd.parley.bundle");
      expect(init?.body).toBe(file);
    });

    it("uploads a dropped file at once, with no click", async () => {
      renderApp(<CatalogPage />);
      fireEvent.drop(await zone(), { dataTransfer: { files: [new File(["x"], "retro.parley")] } });
      await screen.findByText("Added retro.parley to the catalog.");
      expect(posts()).toHaveLength(1);
    });

    it("refuses a file that is not a .parley bundle with no upload", async () => {
      renderApp(<CatalogPage />);
      fireEvent.drop(await zone(), { dataTransfer: { files: [new File(["x"], "retro.zip")] } });
      expect(await screen.findByText(/retro\.zip/)).toBeTruthy();
      expect(posts()).toHaveLength(0);
    });

    it("shows the upload on the zone and ignores a second drop meanwhile", async () => {
      let finish: (r: Response) => void = () => {};
      answerPost(() => new Promise<Response>((res) => (finish = res)));
      renderApp(<CatalogPage />);
      const z = await zone();
      fireEvent.drop(z, { dataTransfer: { files: [new File(["x"], "one.parley")] } });
      // Announced, not only drawn on the zone.
      await waitFor(() =>
        expect(document.querySelector("[data-upload-result] [role=status]")?.textContent).toBe("Uploading one.parley…"),
      );
      expect(z.getAttribute("aria-busy")).toBe("true");
      expect((screen.getByLabelText("A signed .parley file") as HTMLInputElement).disabled).toBe(true);
      fireEvent.drop(z, { dataTransfer: { files: [new File(["y"], "two.parley")] } });
      expect(posts()).toHaveLength(1);
      finish(new Response("{}", { status: 201 }));
      await screen.findByText("Added one.parley to the catalog.");
      expect(z.getAttribute("aria-busy")).toBe("false");
      expect(screen.queryByText("Uploading one.parley…")).toBeNull();
    });

    it("says a bundle already held is already there, as a status", async () => {
      answerPost(async () =>
        new Response(JSON.stringify({ name: "retro", versions: [{ version: "1.0.0" }] }), { status: 200 }),
      );
      renderApp(<CatalogPage />);
      fireEvent.drop(await zone(), { dataTransfer: { files: [new File(["x"], "retro.parley")] } });
      expect(await screen.findByText("retro 1.0.0 is already in the catalog.")).toBeTruthy();
      expect(screen.queryByText(/Added/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("has its result region in place before any upload, taking no room while empty", async () => {
      const { container } = renderApp(<CatalogPage />);
      await zone();
      const region = container.querySelector("[data-upload-result]");
      expect(region).not.toBeNull();
      expect(region?.textContent).toBe("");
      answerPost(async () => new Response("", { status: 413 }));
      fireEvent.drop(await zone(), { dataTransfer: { files: [new File(["x"], "a.parley")] } });
      const line = await screen.findByText("That bundle is too large to upload.");
      expect(region?.contains(line)).toBe(true);
    });

    it("changes its copy and state while a file is dragged over, and restores both on leave", async () => {
      const { container } = renderApp(<CatalogPage />);
      const z = await zone();
      const one = { dataTransfer: { items: [{ kind: "file" }], types: ["Files"] } };
      fireEvent.dragEnter(z, one);
      expect(z.getAttribute("data-drag")).toBe("over");
      expect(screen.getByText("Release to add it to the catalog")).toBeTruthy();
      // Entering a child and leaving the zone's own box must not flicker.
      fireEvent.dragEnter(z.firstElementChild as Element, one);
      fireEvent.dragLeave(z, one);
      expect(z.getAttribute("data-drag")).toBe("over");
      fireEvent.dragLeave(z.firstElementChild as Element, one);
      expect(z.getAttribute("data-drag")).toBe("idle");
      expect(screen.queryByText("Release to add it to the catalog")).toBeNull();
      await expectNoViolations(container);
    });

    it("takes several files at once and reports each one", async () => {
      fetchMock.mockImplementation(async (_path: string, init?: RequestInit) => {
        if (init?.method !== "POST") return new Response(JSON.stringify(catalog), { status: 200 });
        const name = (init.body as File).name;
        if (name === "a.parley") return new Response("{}", { status: 201 });
        if (name === "b.parley")
          return new Response(JSON.stringify({ name: "retro", versions: [{ version: "1.0.0" }] }), { status: 200 });
        return new Response(JSON.stringify({ error: "another bundle already holds this plugin name and version" }), { status: 409 });
      });
      renderApp(<CatalogPage />);
      const z = await zone();
      fireEvent.dragEnter(z, { dataTransfer: { items: [{ kind: "file" }, { kind: "file" }], types: ["Files"] } });
      expect(screen.getByText("Release to add them to the catalog")).toBeTruthy();
      fireEvent.drop(z, {
        dataTransfer: {
          files: [
            new File(["a"], "a.parley"),
            new File(["b"], "b.parley"),
            new File(["c"], "c.zip"),
            new File(["d"], "d.parley"),
          ],
        },
      });
      expect(await screen.findByText("Added a.parley to the catalog.")).toBeTruthy();
      expect(await screen.findByText("retro 1.0.0 is already in the catalog.")).toBeTruthy();
      expect(await screen.findByText("1 added, 1 already there, 2 refused.")).toBeTruthy();
      expect(screen.getByText(/c\.zip/)).toBeTruthy();
      expect(screen.getByText("another bundle already holds this plugin name and version")).toBeTruthy();
      // One polite live region carries every result; no row interrupts.
      expect(screen.queryAllByRole("alert")).toHaveLength(0);
      const live = document.querySelector("[data-upload-result] [aria-live=polite]");
      expect(live?.textContent).toContain("1 added, 1 already there, 2 refused.");
      expect(live?.textContent).toContain("c.zip");
      expect(posts()).toHaveLength(3);
      expect(z.getAttribute("aria-busy")).toBe("false");
      expect((screen.getByLabelText("A signed .parley file") as HTMLInputElement).multiple).toBe(true);
    });

    it("is a real, visible file input reached by Tab, and the zone is not a fake button", async () => {
      renderApp(<CatalogPage />);
      const z = await zone();
      const input = screen.getByLabelText("A signed .parley file") as HTMLInputElement;
      expect(input.type).toBe("file");
      expect(input.accept).toBe(".parley");
      expect(input.className).not.toContain("sr-only");
      expect(input.tabIndex).toBe(0);
      expect(z.getAttribute("role")).toBeNull();
      expect(z.hasAttribute("tabindex")).toBe(false);
    });

    const refusals: Array<[string, () => Promise<Response>, string]> = [
      ["409", async () => new Response(JSON.stringify({ error: "another bundle already holds this plugin name and version" }), { status: 409 }), "another bundle already holds this plugin name and version"],
      ["422", async () => new Response(JSON.stringify({ error: "the bundle is not signed by a key this instance trusts" }), { status: 422 }), "the bundle is not signed by a key this server trusts"],
      ["413", async () => new Response("", { status: 413 }), "That bundle is too large to upload."],
      ["a network error", async () => { throw new TypeError("Failed to fetch"); }, "Can't reach the server — check your connection and try again."],
    ];
    for (const [label, answer, text] of refusals) {
      it(`reports ${label} as an alert, resets the zone, and clears it on the next file`, async () => {
        answerPost(answer);
        renderApp(<CatalogPage />);
        const z = await zone();
        fireEvent.drop(z, { dataTransfer: { files: [new File(["x"], "a.parley")] } });
        expect(await screen.findByText(text)).toBeTruthy();
        expect(z.getAttribute("aria-busy")).toBe("false");
        expect((screen.getByLabelText("A signed .parley file") as HTMLInputElement).disabled).toBe(false);
        expect(screen.queryByText(/to the catalog\./)).toBeNull();
        answerPost(() => new Promise<Response>(() => {}));
        fireEvent.drop(z, { dataTransfer: { files: [new File(["y"], "b.parley")] } });
        expect(screen.queryByText(text)).toBeNull();
      });
    }
  });
});

describe("navigation", () => {
  it("offers a way back home, so the catalog is not a dead end", async () => {
    vi.stubGlobal("fetch", async (path: string) => new Response(JSON.stringify(
      path === "/api/orgs" ? [{ slug: "acme", role: "admin" }] : catalog,
    )));
    renderApp(<CatalogPage />);
    await screen.findByRole("heading", { level: 1, name: "Catalog" });
    expect(screen.getAllByRole("link", { name: "Parley home" })[0].getAttribute("href")).toBe("/");
    // Instance-wide: the crumb names no org.
    expect(screen.getByRole("navigation", { name: "Breadcrumb" }).textContent).toBe("Catalog");
    // The rail and the phone tab bar both name the page you are on.
    const mains = screen.getAllByRole("navigation", { name: "Main" });
    expect(mains.map((n) => n.hasAttribute("data-tabbar"))).toEqual([false, true]);
    for (const n of mains) expect((await within(n).findByRole("link", { name: "Catalog" })).getAttribute("aria-current")).toBe("page");
  });
});
