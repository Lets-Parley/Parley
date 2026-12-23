import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Avatar, initialsOf } from "./Avatar";

describe("initialsOf", () => {
  it("takes first and last initials from a full name", () => {
    expect(initialsOf("Dana Whitfield")).toBe("DW");
    expect(initialsOf("Marcus Okonjo")).toBe("MO");
  });

  it("skips the middle of a three-part name", () => {
    expect(initialsOf("Nina Marie Kowalski")).toBe("NK");
  });

  it("takes two letters from a single name", () => {
    expect(initialsOf("Tomas")).toBe("TO");
  });

  it("uppercases whatever it is given", () => {
    expect(initialsOf("ben alvarez")).toBe("BA");
  });

  it("handles a one-letter name without running off the end", () => {
    expect(initialsOf("x")).toBe("X");
  });

  it("collapses stray whitespace rather than reading it as a name part", () => {
    expect(initialsOf("  Priya   Raman  ")).toBe("PR");
  });

  it("falls back to a question mark rather than rendering nothing", () => {
    expect(initialsOf("")).toBe("?");
    expect(initialsOf("   ")).toBe("?");
  });

  it("passes non-ASCII names through", () => {
    expect(initialsOf("Émile Zola")).toBe("ÉZ");
  });

  it("picks whole graphemes before uppercasing, and holds two after", () => {
    expect(initialsOf("ßß")).toBe("SS");
    expect(initialsOf("👩‍💻")).toBe("👩‍💻");
    expect(initialsOf("😀 Smith")).toBe("😀S");
    expect(initialsOf("E\u0301 Smith")).toBe("E\u0301S");
    expect(initialsOf("王小明")).toBe("王小");
    expect(initialsOf("A")).toBe("A");
  });

  it("falls back to code points where Intl.Segmenter is missing", () => {
    const Segmenter = Intl.Segmenter;
    const intl = Intl as { Segmenter?: typeof Intl.Segmenter };
    // Older engines (Firefox before 125) have no Segmenter.
    delete intl.Segmenter;
    try {
      expect(initialsOf("ßß")).toBe("SS");
      expect(initialsOf("😀 Smith")).toBe("😀S");
      expect(initialsOf("王小明")).toBe("王小");
    } finally {
      intl.Segmenter = Segmenter;
    }
  });
});

describe("Avatar", () => {
  it("labels itself with the name so the chip is not a mystery to a screen reader", () => {
    render(<Avatar name="Dana Whitfield" hue={200} />);
    expect(screen.getByRole("img", { name: "Dana Whitfield" }).textContent).toBe("DW");
  });

  it("strips a bidi override from its accessible name", () => {
    render(<Avatar name={"Eve\u202E"} hue={200} />);
    expect(screen.getByRole("img", { name: "Eve" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Eve" }).getAttribute("aria-label")).not.toContain(
      "\u202E",
    );
  });

  it("keeps an Arabic name as its accessible label", () => {
    render(<Avatar name="فاطمة" hue={200} />);
    expect(screen.getByRole("img", { name: "فاطمة" })).toBeTruthy();
  });

  it("marks the facilitator", () => {
    render(<Avatar name="Dana Whitfield" hue={200} facilitator />);
    expect(screen.getByRole("img", { name: "facilitator" })).toBeTruthy();
  });

  it("does not mark an ordinary seat", () => {
    render(<Avatar name="Dana Whitfield" hue={200} />);
    expect(screen.queryByLabelText("facilitator")).toBeNull();
  });

  it("paints the disc from the face, not the server hue", () => {
    // "a-5400021" is Ada; brown hair keeps the 72% disc. Hue 150..335 only.
    const { rerender } = render(<Avatar name="Dana Whitfield" hue={30} icon="a-5400021" />);
    const one = screen.getByLabelText("Dana Whitfield").style.background;
    rerender(<Avatar name="Dana Whitfield" hue={300} icon="a-5400021" />);
    expect(screen.getByLabelText("Dana Whitfield").style.background).toBe(one);
    expect(screen.getByLabelText("Dana Whitfield").style.getPropertyValue("--l")).toBe("72%");
  });

  it("dims a spectator and an offline seat", () => {
    const { rerender } = render(<Avatar name="A B" hue={1} spectator />);
    expect(screen.getByLabelText("A B").style.opacity).toBe("0.7");
    rerender(<Avatar name="A B" hue={1} dim />);
    expect(screen.getByLabelText("A B").style.opacity).toBe("0.7");
    rerender(<Avatar name="A B" hue={1} />);
    expect(screen.getByLabelText("A B").style.opacity).toBe("1");
  });
});

describe("Avatar portraits", () => {
  it("draws the chosen portrait instead of the initials", () => {
    const { container } = render(<Avatar name="Dana Whitfield" hue={200} icon="ada" />);
    expect(container.querySelector("img")?.getAttribute("src")).toContain("ada");
    expect(screen.getByRole("img", { name: "Dana Whitfield" }).textContent).toBe("");
  });

  it("fills the disc at every size that draws one, so nothing reads as mush", () => {
    for (const [size, px] of [["sm", 28], ["md", 38], ["lg", 46]] as const) {
      const { container, unmount } = render(
        <Avatar name="Dana Whitfield" hue={200} icon="ada" size={size} />,
      );
      const img = container.querySelector("img")!;
      expect(img.getAttribute("width")).toBe(String(px));
      expect(img.getAttribute("height")).toBe(String(px));
      unmount();
    }
  });

  it("keeps one accessible name — the portrait itself is hidden", () => {
    const { container } = render(<Avatar name="Dana Whitfield" hue={200} icon="ada" />);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("aria-hidden")).toBe("true");
    expect(img.getAttribute("alt")).toBe("");
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("draws no portrait for a retired id — the twelve old marks are a visible reset", () => {
    for (const id of ["parrot", "kraken", "anchor", "rubber-duck", "coffee", "terminal", "pager"]) {
      const { container, unmount } = render(<Avatar name="Dana Whitfield" hue={200} icon={id} />);
      expect(container.querySelector("img")).toBeNull();
      expect(screen.getByRole("img", { name: "Dana Whitfield" }).textContent).toBe("DW");
      unmount();
    }
  });

  it("renders initials for an id it does not know rather than a blank chip", () => {
    const { container } = render(<Avatar name="Dana Whitfield" hue={200} icon="unicorn" />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "Dana Whitfield" }).textContent).toBe("DW");
  });

  it("draws an Avataaars face from its id, tight at 24px and head and shoulders above 48", () => {
    const { container, rerender } = render(<Avatar name="Dana Whitfield" icon="a-5400021" size="xs" />);
    const tight = decodeURIComponent(container.querySelector("img")!.getAttribute("src")!);
    expect(tight).toContain('viewBox="24 8 232 232"');
    rerender(<Avatar name="Dana Whitfield" icon="a-5400021" size="xl" />);
    expect(decodeURIComponent(container.querySelector("img")!.getAttribute("src")!)).toContain('viewBox="6 6 268 268"');
  });

  it("falls back to initials on an out-of-range digit", () => {
    // Thirteen hair options (0..c): "d" is one past the end.
    const { container } = render(<Avatar name="Dana Whitfield" icon="a-d000000" />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "Dana Whitfield" }).textContent).toBe("DW");
  });

  it("renders initials when nothing was ever chosen", () => {
    const { container } = render(<Avatar name="Dana Whitfield" hue={200} icon="" />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "Dana Whitfield" }).textContent).toBe("DW");
  });

  it("renders initials rather than an inherited prototype value for a hostile id", () => {
    for (const id of ["constructor", "hasownproperty", "tostring", "valueof", "__proto__"]) {
      const { container, unmount } = render(<Avatar name="Dana Whitfield" hue={200} icon={id} />);
      expect(container.querySelector("img")).toBeNull();
      expect(screen.getByRole("img", { name: "Dana Whitfield" }).textContent).toBe("DW");
      unmount();
    }
  });
});
