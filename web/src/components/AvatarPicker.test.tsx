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

describe("AvatarPicker carousel motion", () => {
  function withAnimate() {
    const anims: { el: Element; frames: Keyframe[]; cancel: ReturnType<typeof vi.fn> }[] = [];
    const real = (Element.prototype as { animate?: unknown }).animate;
    (Element.prototype as unknown as { animate: unknown }).animate = function (this: Element, frames: Keyframe[]) {
      const a = { el: this, frames, cancel: vi.fn(), onfinish: null, finished: new Promise(() => {}) };
      anims.push(a);
      return a;
    };
    return { anims, restore: () => ((Element.prototype as { animate?: unknown }).animate = real) };
  }
  const slides = <T extends { el: Element }>(anims: T[]) => anims.filter((a) => a.el.hasAttribute("data-strip"));

  it("continues a mid-slide change from where the strip is, not from a fresh offset", async () => {
    const { anims, restore } = withAnimate();
    const realStyle = window.getComputedStyle;
    try {
      render(<Carousel start="bo" spy={() => {}} />);
      await userEvent.click(screen.getByRole("button", { name: "Next face" }));
      expect(slides(anims)[0].frames[0].transform).toBe("translateX(50px)");
      // Halfway back: the strip sits at 20px when the next click lands.
      window.getComputedStyle = ((el: Element) =>
        el.hasAttribute("data-strip") ? ({ transform: "matrix(1, 0, 0, 1, 20, 0)" } as CSSStyleDeclaration) : realStyle(el)) as typeof window.getComputedStyle;
      await userEvent.click(screen.getByRole("button", { name: "Next face" }));
      expect(slides(anims)[0].cancel).toHaveBeenCalled();
      expect(slides(anims)[1].frames[0].transform).toBe("translateX(70px)");
    } finally {
      window.getComputedStyle = realStyle;
      restore();
    }
  });

  it("cancels the slide on unmount", async () => {
    const { anims, restore } = withAnimate();
    try {
      const { unmount } = render(<Carousel start="bo" spy={() => {}} />);
      await userEvent.click(screen.getByRole("button", { name: "Next face" }));
      unmount();
      expect(slides(anims)[0].cancel).toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("springs the preview on each change", async () => {
    const { anims, restore } = withAnimate();
    try {
      render(<Carousel start="bo" spy={() => {}} />);
      await userEvent.click(screen.getByRole("button", { name: "Shuffle" }));
      const squashes = anims.filter((a) => a.el.hasAttribute("data-preview"));
      expect(squashes).toHaveLength(1);
      expect(String(squashes[0].frames[0].transform)).toMatch(/^scale\(/);
    } finally {
      restore();
    }
  });
});

describe("AvatarPicker carousel strip", () => {
  it("keeps a face in every slot through three clicks inside one slide", async () => {
    render(<Carousel start="bo" spy={() => {}} />);
    for (let i = 0; i < 3; i++) await userEvent.click(screen.getByRole("button", { name: "Next face" }));
    const strip = document.querySelector("[data-strip]")!;
    const slots = Array.from(strip.children);
    // 3 visible each side + 4 spares for the largest offset, each side, plus the choice.
    expect(slots).toHaveLength(15);
    expect(slots.filter((s) => !s.querySelector("[data-avatar-disc]"))).toEqual([]);
    // Bo, then Cleo, Noor, Eli.
    expect(slots[7].textContent).toBe("Eli");
  });
});
