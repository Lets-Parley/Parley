import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CodeInput } from "./CodeInput";

const cell = (n: number, of = 8) => screen.getByLabelText(`Character ${n} of ${of}`) as HTMLInputElement;
const paste = (text: string) =>
  fireEvent.paste(cell(1), { clipboardData: { getData: () => text } });

describe("CodeInput", () => {
  it("defaults to 8 labeled cells inside a group named by its label", () => {
    render(<CodeInput label="Join code" onComplete={() => {}} />);
    expect(screen.getByRole("group", { name: "Join code" })).toBeTruthy();
    expect(screen.getAllByRole("textbox")).toHaveLength(8);
  });

  it("advances as you type and completes on the last cell", async () => {
    const done = vi.fn();
    render(<CodeInput label="Join code" onComplete={done} />);
    await userEvent.click(cell(1));
    await userEvent.keyboard("k7qm4pa");
    expect(done).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(cell(8));
    await userEvent.keyboard("c");
    expect(done).toHaveBeenCalledWith("K7QM4PAC");
  });

  it("drops characters outside the join-code alphabet from a paste", () => {
    render(<CodeInput label="Join code" acceptLengths={[1, 8]} onComplete={() => {}} />);
    // 0, 1, O, I, B, S, Z, L, 2, 5, 8 are not in the alphabet; 9 is.
    paste("0O1IBSZL2589");
    expect(cell(1).value).toBe("9");
    expect(cell(2).value).toBe("");
  });

  it("ignores a typed character outside the alphabet", async () => {
    render(<CodeInput label="Join code" onComplete={() => {}} />);
    await userEvent.click(cell(1));
    await userEvent.keyboard("B");
    expect(cell(1).value).toBe("");
  });

  it("spreads a paste across the cells, tolerating spaces and dashes", () => {
    const done = vi.fn();
    render(<CodeInput label="Join code" onComplete={done} />);
    paste("k7qm-4pac");
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => cell(n).value).join("")).toBe("K7QM4PAC");
    expect(done).toHaveBeenCalledWith("K7QM4PAC");
  });

  it("completes a pasted legacy 6-character code only where 6 is accepted", () => {
    const strict = vi.fn();
    const { unmount } = render(<CodeInput label="Join code" onComplete={strict} />);
    paste("K7Q M4P");
    expect(strict).not.toHaveBeenCalled();
    unmount();
    const legacy = vi.fn();
    render(<CodeInput label="Join code" acceptLengths={[6, 8]} onComplete={legacy} />);
    paste("K7Q M4P");
    expect(legacy).toHaveBeenCalledWith("K7QM4P");
  });

  it("submits a typed 6-character code on Enter where 6 is accepted", async () => {
    const done = vi.fn();
    render(<CodeInput label="Join code" acceptLengths={[6, 8]} onComplete={done} />);
    await userEvent.click(cell(1));
    await userEvent.keyboard("K7QM4P{Enter}");
    expect(done).toHaveBeenCalledWith("K7QM4P");
  });

  it("steps back on Backspace from an empty cell and moves with the arrows", async () => {
    render(<CodeInput label="Join code" onComplete={() => {}} />);
    await userEvent.click(cell(1));
    await userEvent.keyboard("K7");
    expect(document.activeElement).toBe(cell(3));
    await userEvent.keyboard("{Backspace}");
    expect(cell(2).value).toBe("");
    expect(document.activeElement).toBe(cell(2));
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(cell(1));
  });

  it("announces an error and marks the cells invalid", () => {
    render(<CodeInput label="Join code" onComplete={() => {}} error="No room has that code." />);
    expect(screen.getByRole("alert").textContent).toBe("No room has that code.");
    expect(screen.getByRole("group", { name: "Join code" }).getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    expect(cell(1).getAttribute("aria-invalid")).toBe("true");
  });

  it("does not submit a code with a gap on Enter", async () => {
    const done = vi.fn();
    render(<CodeInput label="Join code" acceptLengths={[6, 8]} onComplete={done} />);
    await userEvent.click(cell(1));
    await userEvent.keyboard("K7");
    await userEvent.click(cell(4));
    await userEvent.keyboard("M4PA{Enter}");
    // Cells read K 7 _ M 4 P A _: six filled, but not six in a row.
    expect(done).not.toHaveBeenCalled();
  });

  it("focuses the cell after the one edited and fires once per distinct full code", async () => {
    const done = vi.fn();
    render(<CodeInput label="Join code" onComplete={done} />);
    paste("K7QM4PAC");
    expect(done).toHaveBeenCalledTimes(1);
    await userEvent.click(cell(3));
    await userEvent.keyboard("X");
    expect(cell(3).value).toBe("X");
    expect(document.activeElement).toBe(cell(4));
    expect(done).toHaveBeenLastCalledWith("K7XM4PAC");
    await userEvent.click(cell(3));
    await userEvent.keyboard("X");
    expect(done).toHaveBeenCalledTimes(2);
  });

  it("takes the code out of an invite link", () => {
    const done = vi.fn();
    render(<CodeInput label="Join code" onComplete={done} />);
    paste("https://parley.example/o/acme/s/platform#c=K7QM4PAC");
    expect(done).toHaveBeenCalledWith("K7QM4PAC");
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("refuses a link with no join code instead of cleaning it into junk", () => {
    const done = vi.fn();
    render(<CodeInput label="Join code" onComplete={done} />);
    paste("https://example.com/watch?v=AC4K7");
    expect(done).not.toHaveBeenCalled();
    expect(cell(1).value).toBe("");
    expect(screen.getByRole("alert").textContent).toBe("That link has no join code in it. Paste the code or the invite link.");
  });

  it("can be labeled by a heading on the page", () => {
    render(
      <>
        <h2 id="code-heading">Have a code?</h2>
        <CodeInput labelledBy="code-heading" onComplete={() => {}} />
      </>,
    );
    expect(screen.getByRole("group", { name: "Have a code?" })).toBeTruthy();
  });
});
