import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { BoardFormat } from "./BoardFormat";

const piece = { id: "a", type: "shape", props: { kind: "diamond", color: "blue" }, z: "a", x: 0, y: 0, w: 180, h: 120,
  text: "", geoRev: 1, textRev: 1, styleRev: 1, gen: 1 };

it("keeps a diamond's shape when changing color", async () => {
  const user = userEvent.setup();
  const edits = { style: vi.fn(), reorder: vi.fn() };
  render(<BoardFormat el={piece} elements={[piece]} edits={edits} mayEdit />);
  await user.click(screen.getByRole("button", { name: "Format and arrange" }));
  await user.click(screen.getByRole("button", { name: "Green" }));
  expect(edits.style).toHaveBeenCalledWith("a", { color: "green", kind: "diamond" });
});

it("can move a teammate's note to the front without offering recoloring", async () => {
  const user = userEvent.setup();
  const edits = { style: vi.fn(), reorder: vi.fn() };
  render(<BoardFormat el={piece} elements={[piece, { ...piece, id: "b", z: "z" }]} edits={edits} mayEdit={false} />);
  await user.click(screen.getByRole("button", { name: "Format and arrange" }));
  expect(screen.queryByRole("button", { name: "Green" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Bring to front" }));
  expect(edits.reorder.mock.calls[0][0]).toBe("a");
  expect(edits.reorder.mock.calls[0][1] > "z").toBe(true);
});

it("uses element IDs to break stacking ties in either direction", async () => {
  const user = userEvent.setup();
  const edits = { style: vi.fn(), reorder: vi.fn() };
  const elements = [{ ...piece, id: "b" }, piece];
  const { rerender } = render(<BoardFormat el={piece} elements={elements} edits={edits} mayEdit />);
  await user.click(screen.getByRole("button", { name: "Format and arrange" }));
  await user.click(screen.getByRole("button", { name: "Bring to front" }));
  expect(edits.reorder.mock.calls[0]?.[1] > piece.z).toBe(true);

  rerender(<BoardFormat el={elements[0]} elements={elements} edits={edits} mayEdit />);
  await user.click(screen.getByRole("button", { name: "Format and arrange" }));
  await user.click(screen.getByRole("button", { name: "Send to back" }));
  expect(edits.reorder.mock.calls[1]?.[1] < piece.z).toBe(true);
});

it("keeps sending items behind previously reordered items", async () => {
  const user = userEvent.setup();
  const edits = { style: vi.fn(), reorder: vi.fn() };
  let back = { ...piece, z: "1" };
  let front = { ...piece, id: "b" };
  const { rerender } = render(<BoardFormat el={front} elements={[back, front]} edits={edits} mayEdit />);
  for (let i = 0; i < 5; i++) {
    await user.click(screen.getByRole("button", { name: "Format and arrange" }));
    await user.click(screen.getByRole("button", { name: "Send to back" }));
    const z = edits.reorder.mock.calls[i]?.[1];
    expect(z).toMatch(/^[0-9A-Za-z]{1,64}$/);
    expect(z < back.z).toBe(true);
    [back, front] = [{ ...front, z }, back];
    rerender(<BoardFormat el={front} elements={[back, front]} edits={edits} mayEdit />);
  }
});
