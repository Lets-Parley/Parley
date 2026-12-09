import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider, useCopy, useToast } from "./ui";

function Copy() {
  const copy = useCopy();
  return <button onClick={() => void copy("K7QM4PAC", "Join code copied")}>Copy</button>;
}
const clipboard = (writeText: () => Promise<void>) =>
  Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });

describe("copy toasts", () => {
  afterEach(() => vi.restoreAllMocks());

  it("confirms only after the clipboard accepts", async () => {
    let accept = () => {};
    clipboard(() => new Promise<void>((resolve) => (accept = resolve)));
    render(<ToastProvider><Copy /></ToastProvider>);
    const region = screen.getByRole("status");
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    // The write is still pending: nothing may be claimed yet.
    expect(region.textContent).toBe("");
    await act(async () => accept());
    expect(region.textContent).toBe("Join code copied");
  });

  it("shows the text, selectable, in the same live region when the clipboard refuses", async () => {
    clipboard(() => Promise.reject(new Error("denied")));
    render(<ToastProvider><Copy /></ToastProvider>);
    const region = screen.getByRole("status");
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(region.textContent ?? ""));
    watch.observe(region, { childList: true, subtree: true, characterData: true });
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    watch.disconnect();
    expect(seen.some((t) => t.includes("Join code copied"))).toBe(false);
    expect(region.textContent).toBe("Could not copy — copy it by hand.K7QM4PAC");
    expect(region.querySelector("code")?.className).toContain("select-all");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(region.textContent).toBe("");
  });

  it("takes the Tabletop look only while a Tabletop page is on screen, not from its own region", async () => {
    function Say() {
      const say = useToast();
      return <button onClick={() => say("Saved")}>Say</button>;
    }
    function Page({ tabletop }: { tabletop: boolean }) {
      return <div data-world={tabletop ? "tabletop" : undefined}><Say /></div>;
    }
    const { rerender } = render(<ToastProvider><Page tabletop /></ToastProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Say" }));
    expect(screen.getByRole("status").getAttribute("data-world")).toBe("tabletop");
    rerender(<ToastProvider><Page tabletop={false} /></ToastProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Say" }));
    expect(screen.getByRole("status").getAttribute("data-world")).toBeNull();
  });
});
