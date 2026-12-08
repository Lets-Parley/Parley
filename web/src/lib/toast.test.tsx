import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider, useCopy } from "./ui";

function Copy() {
  const copy = useCopy();
  return <button onClick={() => void copy("K7QM4PAC", "Join code copied")}>Copy</button>;
}
const clipboard = (writeText: () => Promise<void>) =>
  Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });

describe("copy toasts", () => {
  afterEach(() => vi.restoreAllMocks());

  it("confirms only after the clipboard accepts", async () => {
    clipboard(() => Promise.resolve());
    render(<ToastProvider><Copy /></ToastProvider>);
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(region.textContent).toBe("Join code copied");
  });

  it("shows the text, selectable, in the same live region when the clipboard refuses", async () => {
    clipboard(() => Promise.reject(new Error("denied")));
    render(<ToastProvider><Copy /></ToastProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("Could not copy — copy it by hand. K7QM4PAC✕");
    expect(region.querySelector("code")?.className).toContain("select-all");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(region.textContent).toBe("");
  });
});
