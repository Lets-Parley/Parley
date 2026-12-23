import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog } from "./ConfirmDialog";

describe("ConfirmDialog", () => {
  it("starts on the safe choice and runs the action once", async () => {
    const ok = vi.fn();
    render(<ConfirmDialog title="End this session?" action="End session" cancel="Keep playing" onConfirm={ok} onCancel={() => {}}>Body</ConfirmDialog>);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep playing" }));
    await userEvent.click(screen.getByRole("button", { name: "End session" }));
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("waits for the typed word before enabling the action", async () => {
    render(<ConfirmDialog title="Delete?" action="Delete space" word="platform-team" onConfirm={() => {}} onCancel={() => {}}>Body</ConfirmDialog>);
    const field = screen.getByLabelText("Type platform-team to confirm");
    expect(document.activeElement).toBe(field);
    const action = screen.getByRole("button", { name: "Delete space" }) as HTMLButtonElement;
    expect(action.disabled).toBe(true);
    await userEvent.type(field, "platform-tea");
    expect(action.disabled).toBe(true);
    await userEvent.type(field, "m");
    expect(action.disabled).toBe(false);
  });

  it("keeps a blocked action disabled even with the word typed", async () => {
    render(<ConfirmDialog title="Remove?" action="Remove" word="ada" blocked onConfirm={() => {}} onCancel={() => {}}>Body</ConfirmDialog>);
    await userEvent.type(screen.getByLabelText("Type ada to confirm"), "ada");
    expect((screen.getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("reports Cancel to onCancel", async () => {
    const no = vi.fn();
    render(<ConfirmDialog title="Remove?" action="Remove" onConfirm={() => {}} onCancel={no}>Body</ConfirmDialog>);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(no).toHaveBeenCalledTimes(1);
  });

  it("matches the typed word case-sensitively", async () => {
    render(<ConfirmDialog title="Delete?" action="Delete space" word="platform-team" onConfirm={() => {}} onCancel={() => {}}>Body</ConfirmDialog>);
    await userEvent.type(screen.getByLabelText("Type platform-team to confirm"), "Platform-Team");
    expect((screen.getByRole("button", { name: "Delete space" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
