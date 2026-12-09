import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AvatarPicker } from "./AvatarPicker";

function Carousel({ start = "", random, spy }: { start?: string; random?: () => number; spy: (id: string) => void }) {
  const [value, setValue] = useState(start);
  return (
    <AvatarPicker
      layout="carousel"
      name="Ada Lovelace"
      hue={180}
      value={value}
      random={random}
      onChange={(id) => {
        spy(id);
        setValue(id);
      }}
    />
  );
}

describe("AvatarPicker carousel", () => {
  it("is a radiogroup whose checked face is the only tab stop", () => {
    render(<Carousel start="bo" spy={() => {}} />);
    const group = screen.getByRole("radiogroup", { name: "Choose your face" });
    const radios = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
    expect(radios).toHaveLength(7);
    expect(radios.filter((r) => r.tabIndex === 0).map((r) => r.textContent)).toEqual(["Bo"]);
    expect(screen.getByRole("radio", { name: "Bo" }).getAttribute("aria-checked")).toBe("true");
  });

  it("moves and selects with the arrows, Home and End, keeping focus on the choice", async () => {
    const spy = vi.fn();
    render(<Carousel start="bo" spy={spy} />);
    screen.getByRole("radio", { name: "Bo" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(spy).toHaveBeenLastCalledWith("cleo");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Cleo" }));
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(spy).toHaveBeenLastCalledWith("ada");
    await userEvent.keyboard("{End}");
    expect(spy).toHaveBeenLastCalledWith("dot");
    await userEvent.keyboard("{Home}");
    expect(spy).toHaveBeenLastCalledWith("");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Initials" }));
  });

  it("shuffles with the injected random, never onto the current face", async () => {
    const spy = vi.fn();
    // 31 faces; from initials, 1 + floor(0.5 * 30) = 16 steps on: Pia.
    render(<Carousel random={() => 0.5} spy={spy} />);
    await userEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    expect(spy).toHaveBeenLastCalledWith("pia");
    await userEvent.click(screen.getByRole("button", { name: "Next face" }));
    expect(spy).toHaveBeenLastCalledWith("quinn");
  });

  it("shuffles to the next face at random() = 0, so it never stays put", async () => {
    const spy = vi.fn();
    render(<Carousel start="dot" random={() => 0} spy={spy} />);
    await userEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    expect(spy).toHaveBeenLastCalledWith("");
  });
});
