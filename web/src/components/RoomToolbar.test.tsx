import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { RoomToolbar } from "./RoomToolbar";

afterEach(() => localStorage.clear());

it("Calm celebrations toggles the app-wide calm preference", async () => {
  render(<RoomToolbar kind="retro" presentHref="#" soundOn canManage={false} onAction={() => {}} />);
  await userEvent.click(screen.getByRole("button", { name: "Room options" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Calm celebrations" }));
  expect(localStorage.getItem("parley:calm")).toBe("1");
  expect(screen.getByRole("menuitem", { name: "Calm celebrations" }).getAttribute("aria-pressed")).toBe("true");
});
