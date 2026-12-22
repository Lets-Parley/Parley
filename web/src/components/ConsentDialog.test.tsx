import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import type { DescribedGrant, InstalledPlugin, PluginPreview } from "../lib/plugins";
import { ConsentDialog } from "./ConsentDialog";

const log: DescribedGrant = { capability: "log", scope: "", permits: "Can write lines into this server's log." };
const kv: DescribedGrant = { capability: "kv", scope: "", permits: "Keeps its own notes." };
const bundle = { digest: "d1", key_id: "k1" };

let preview: PluginPreview;
let fetchMock: ReturnType<typeof vi.fn>;
const previewPosts = () =>
  fetchMock.mock.calls.filter(([p, i]) => i?.method === "POST" && String(p).endsWith("/preview")).map(([p]) => p);

beforeEach(() => {
  preview = { name: "retro", version: "1.0.0", grants: [log], upgrade: false, added: [], removed: [], widens: false, kinds: [] };
  fetchMock = vi.fn(async (path: string) =>
    String(path).endsWith("/preview") ? new Response(JSON.stringify(preview)) : new Response("{}", { status: 201 }),
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const dialog = (org: string, installs: InstalledPlugin[] = []) => (
  <ConsentDialog org={org} bundle={bundle} installs={installs} onDone={() => {}} onClose={() => {}} />
);
const box = () => screen.getByRole("checkbox", { name: /I grant it/ }) as HTMLInputElement;

describe("ConsentDialog", () => {
  // A display name is the author's own text and is not unique; consent names the plugin id.
  it("names the plugin by its id and version, whatever its kind is called", async () => {
    preview = { ...preview, name: "retro", version: "1.2.0", kinds: [{ kind: "retro", display: "Planning poker", icon_png: "aWNvbg==" }] };
    renderApp(dialog("acme"));
    const d = await screen.findByRole("dialog", { name: "Install retro 1.2.0?" });
    expect(within(d).getByRole("heading").textContent).toContain("retro 1.2.0");
    expect(d.querySelector('img[src="data:image/png;base64,aWNvbg=="]')?.getAttribute("alt")).toBe("");
    expect(within(d).getByText("Provides: Planning poker")).toBeTruthy();
    expect(within(d).getByRole("button", { name: "Install retro 1.2.0" })).toBeTruthy();
  });

  it("asks the org it was given, and asks again for another org", async () => {
    const { rerender } = renderApp(dialog("acme"));
    await screen.findByRole("dialog", { name: "Install retro 1.0.0?" });
    expect(previewPosts()).toEqual(["/api/orgs/acme/admin/plugins/preview"]);
    rerender(dialog("beta"));
    await waitFor(() => expect(previewPosts()).toEqual(["/api/orgs/acme/admin/plugins/preview", "/api/orgs/beta/admin/plugins/preview"]));
  });

  it("unticks the grant when the org changes", async () => {
    const { rerender } = renderApp(dialog("acme"));
    await screen.findByRole("dialog", { name: "Install retro 1.0.0?" });
    await userEvent.click(box());
    expect(box().checked).toBe(true);
    rerender(dialog("beta"));
    await waitFor(() => expect(previewPosts()).toHaveLength(2));
    expect(((await screen.findByRole("checkbox", { name: /I grant it/ })) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("button", { name: "Install retro 1.0.0" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("unticks the grant when a refetch changes what is asked for", async () => {
    const { queryClient } = renderApp(dialog("acme"));
    await screen.findByRole("dialog", { name: "Install retro 1.0.0?" });
    await userEvent.click(box());
    preview = { ...preview, grants: [log, kv] };
    await queryClient.refetchQueries({ queryKey: ["plugin-preview"] });
    await screen.findByText("Keeps its own notes.");
    expect(box().checked).toBe(false);
  });

  it("keeps the tick through a refetch that asks for the same thing", async () => {
    const { queryClient } = renderApp(dialog("acme"));
    await screen.findByRole("dialog", { name: "Install retro 1.0.0?" });
    await userEvent.click(box());
    await queryClient.refetchQueries({ queryKey: ["plugin-preview"] });
    await waitFor(() => expect(previewPosts()).toHaveLength(2));
    expect(box().checked).toBe(true);
  });

  it("unticks the grant when what this does changes, from an install to an upgrade", async () => {
    const { rerender } = renderApp(dialog("acme"));
    await screen.findByRole("dialog", { name: "Install retro 1.0.0?" });
    await userEvent.click(box());
    const running = { id: "p1", name: "retro", version: "0.9.0", enabled: true, grants: [log], provides: [], health: { state: "healthy", reason: "" } } as InstalledPlugin;
    rerender(dialog("acme", [running]));
    await screen.findByRole("dialog", { name: "Upgrade retro to 1.0.0?" });
    expect(box().checked).toBe(false);
  });

  it("does not refetch the preview when the window regains focus", async () => {
    renderApp(dialog("acme"));
    await screen.findByRole("dialog", { name: "Install retro 1.0.0?" });
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(previewPosts()).toHaveLength(1);
    focusManager.setFocused(undefined);
  });

  it("says why a failed preview failed and leads with Try again beside a quiet Close", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ error: "that bundle is not in the catalog" }), { status: 404 })));
    renderApp(dialog("acme"));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't check what this plugin may do. This bundle is no longer in the catalog. Nothing was installed.");
    expect(screen.getByRole("button", { name: "Try again" }).hasAttribute("data-lead")).toBe(true);
    const close = screen.getAllByRole("button", { name: "Close" }).find((b) => b.textContent === "Close")!;
    expect(close.hasAttribute("data-lead")).toBe(false);
    const first = screen.getByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(previewPosts()).toHaveLength(2));
    // A second failure is a new alert, so a screen reader hears it again.
    await waitFor(() => expect(screen.getByRole("alert") === first).toBe(false));
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("splits an upgrade into what is new and what was already granted", async () => {
    preview = { ...preview, version: "1.1.0", upgrade: true, grants: [log, kv], added: [kv], widens: true };
    const running = { id: "p1", name: "retro", version: "1.0.0", enabled: true, grants: [log], provides: [], health: { state: "healthy", reason: "" } } as InstalledPlugin;
    const { container } = renderApp(dialog("acme", [running]));
    const d = await screen.findByRole("dialog", { name: "Upgrade retro to 1.1.0?" });
    const list = (h: string) => within(d).getByRole("heading", { name: new RegExp(`^${h}`) }).nextElementSibling as HTMLElement;
    expect(within(list("New in 1\\.1\\.0")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("Keeps its own notes.")]);
    expect(list("New in 1\\.1\\.0").hasAttribute("data-new")).toBe(true);
    expect(within(list("Already granted")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("Can write lines into this server's log."),
    ]);
    expect(list("Already granted").hasAttribute("data-new")).toBe(false);
    expect(list("Already granted").hasAttribute("data-kept")).toBe(true);
    expect(within(d).getByRole("heading", { name: /^New in 1\.1\.0 · 1$/ })).toBeTruthy();
    expect(within(d).getByRole("heading", { name: /^Already granted · 1$/ })).toBeTruthy();
    expect(document.activeElement).toBe(within(d).getByRole("button", { name: "Not now" }));
    await expectNoViolations(container);
  });
});
