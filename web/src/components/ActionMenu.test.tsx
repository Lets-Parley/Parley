import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { expectNoViolations } from "../test/axe";
import { ActionMenu, menuItem } from "./ActionMenu";

function renderMenu(onRun: () => void = () => {}) {
  return renderApp(
    <>
      <ActionMenu label="Room" trigger="⋯" triggerClassName="">
        {(close) => (
          <>
            <button type="button" className={menuItem} onClick={() => { onRun(); close(); }}>
              End session
            </button>
            <a href="/export.csv" className={menuItem}>Export CSV</a>
          </>
        )}
      </ActionMenu>
      <button type="button">Elsewhere</button>
    </>,
  );
}
const trigger = () => screen.getByRole("button", { name: "Room" });
const endSession = () => screen.queryByRole("button", { name: "End session" });

describe("ActionMenu without the popover API", () => {
  it("places a tall list above a low trigger and limits it to the available space", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return (this.tagName === "BUTTON"
        ? { top: 630, bottom: 674, left: 800, right: 900, width: 100, height: 44 }
        : { top: 0, bottom: 500, left: 0, right: 224, width: 224, height: 500 }) as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(224);
    renderMenu();
    await userEvent.click(trigger());
    const list = screen.getByRole("group", { name: "Room" });
    expect(list.style.top).toBe("124px");
    expect(list.style.maxHeight).toBe("616px");
    expect(list.style.overflowY).toBe("auto");
  });

  it.each(["scroll", "resize"])("dismisses on %s and returns focus when an action held it", async (event) => {
    renderMenu();
    await userEvent.click(trigger());
    // A real move: the trigger shifts on scroll, the width changes on resize.
    vi.spyOn(trigger(), "getBoundingClientRect").mockReturnValue({ top: 40, left: 0 } as DOMRect);
    const width = window.innerWidth;
    if (event === "resize") window.innerWidth = width - 100;
    fireEvent(window, new Event(event));
    window.innerWidth = width;
    expect(endSession()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("keeps its actions out of reach until the trigger opens it, and closes after one runs", async () => {
    const ran = vi.fn();
    renderMenu(ran);
    expect(endSession()).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("group", { name: "Room" })).toBeTruthy();
    await userEvent.click(endSession()!);
    expect(ran).toHaveBeenCalledOnce();
    expect(endSession()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("is a disclosure, not an ARIA menu", async () => {
    renderMenu();
    await userEvent.click(trigger());
    expect(trigger().getAttribute("aria-haspopup")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    renderMenu();
    await userEvent.click(trigger());
    expect(endSession()).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(endSession()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("closes on a press outside, but not on one inside", async () => {
    renderMenu();
    await userEvent.click(trigger());
    fireEvent.pointerDown(screen.getByRole("group", { name: "Room" }));
    expect(endSession()).toBeTruthy();
    // Nothing focusable is pressed, so no blur can be what closes it.
    fireEvent.pointerDown(document.body);
    expect(endSession()).toBeNull();
  });

  it("closes when Tab leaves the list", async () => {
    renderMenu();
    await userEvent.click(trigger());
    expect(document.activeElement).toBe(endSession());
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Export CSV" }));
    expect(endSession()).toBeTruthy();
    await userEvent.tab();
    expect(endSession()).toBeNull();
  });

  it("has no accessibility violations while open", async () => {
    const { container } = renderMenu();
    await userEvent.click(trigger());
    await expectNoViolations(container);
  });
});

describe("ActionMenu on the popover API", () => {
  const open = new WeakSet<Element>();
  const matches = Element.prototype.matches;
  const shown = vi.fn();
  const hidden = vi.fn();

  beforeEach(() => {
    shown.mockClear();
    hidden.mockClear();
    Object.assign(HTMLElement.prototype, {
      // jsdom hides any [popover]; a real engine shows it while open.
      showPopover(this: HTMLElement) { open.add(this); this.style.display = "block"; shown(); },
      hidePopover(this: HTMLElement) { open.delete(this); this.style.display = ""; hidden(); },
    });
    Element.prototype.matches = function (this: Element, selector: string) {
      return selector === ":popover-open" ? open.has(this) : matches.call(this, selector);
    } as typeof Element.prototype.matches;
  });
  afterEach(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
    delete (HTMLElement.prototype as Partial<HTMLElement>).hidePopover;
    Element.prototype.matches = matches;
  });

  it("shows the popover on open and hides it, unmounted, when the trigger toggles it closed", async () => {
    renderMenu();
    await userEvent.click(trigger());
    expect(shown).toHaveBeenCalledOnce();
    expect(screen.getByRole("group", { name: "Room" }).getAttribute("popover")).toBe("auto");
    await userEvent.click(trigger());
    expect(hidden).toHaveBeenCalledOnce();
    expect(endSession()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("unmounts when the platform dismisses it, and Tab out hides it", async () => {
    renderMenu();
    await userEvent.click(trigger());
    const list = screen.getByRole("group", { name: "Room" });
    const toggle = new Event("toggle");
    Object.assign(toggle, { newState: "closed" });
    act(() => { list.dispatchEvent(toggle); });
    expect(endSession()).toBeNull();

    await userEvent.click(trigger());
    await userEvent.tab();
    await userEvent.tab();
    expect(endSession()).toBeNull();
    expect(hidden).toHaveBeenCalled();
  });

  it("has no accessibility violations while open", async () => {
    const { container } = renderMenu();
    await userEvent.click(trigger());
    await expectNoViolations(container);
  });
});

describe("ActionMenu as a menu button", () => {
  function renderCommands() {
    return renderApp(
      <ActionMenu label="Room options" trigger="⋯" triggerClassName="" menu>
        {(close) => (
          <>
            <button type="button" className={menuItem} onClick={close}>Hand off</button>
            <button type="button" className={menuItem} disabled>Calm</button>
            <button type="button" className={menuItem} onClick={close}>End room</button>
          </>
        )}
      </ActionMenu>,
    );
  }
  const item = (name: string) => screen.getByRole("menuitem", { name });

  it("exposes menu roles and moves with arrows, Home and End, skipping disabled items", async () => {
    renderCommands();
    const t = screen.getByRole("button", { name: "Room options" });
    expect(t.getAttribute("aria-haspopup")).toBe("menu");
    await userEvent.click(t);
    expect(screen.getByRole("menu", { name: "Room options" })).toBeTruthy();
    expect(document.activeElement).toBe(item("Hand off"));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(item("End room"));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(item("Hand off"));
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(item("End room"));
    await userEvent.keyboard("{Home}");
    expect(document.activeElement).toBe(item("Hand off"));
  });

  it("returns focus to the trigger on Escape", async () => {
    renderCommands();
    const t = screen.getByRole("button", { name: "Room options" });
    await userEvent.click(t);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(t);
  });

  it("stays a disclosure without the flag", async () => {
    renderMenu();
    await userEvent.click(trigger());
    expect(trigger().getAttribute("aria-haspopup")).toBeNull();
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("opens from the trigger with ArrowDown on the first item and ArrowUp on the last", async () => {
    renderCommands();
    const t = screen.getByRole("button", { name: "Room options" });
    t.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(item("Hand off"));
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(t);
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(item("End room"));
  });

  it("keeps items out of the tab order, so Tab leaves and closes the menu", async () => {
    renderCommands();
    await userEvent.click(screen.getByRole("button", { name: "Room options" }));
    expect(item("Hand off").getAttribute("tabindex")).toBe("-1");
    await userEvent.tab();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("gives the menuitem role to an item rendered after the menu opened", async () => {
    function Late() {
      const [more, setMore] = useState(false);
      return (
        <ActionMenu label="Room options" trigger="⋯" triggerClassName="" menu>
          {() => (
            <>
              <button type="button" className={menuItem} onClick={() => setMore(true)}>Show more</button>
              {more && <button type="button" className={menuItem}>Export</button>}
            </>
          )}
        </ActionMenu>
      );
    }
    renderApp(<Late />);
    await userEvent.click(screen.getByRole("button", { name: "Room options" }));
    await userEvent.click(item("Show more"));
    expect(item("Export")).toBeTruthy();
  });

  it("left-aligns to a trigger near the left edge instead of running off it", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return (this.tagName === "BUTTON"
        ? { top: 10, bottom: 54, left: 12, right: 56, width: 44, height: 44 }
        : { top: 0, bottom: 100, left: 0, right: 224, width: 224, height: 100 }) as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(224);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    renderCommands();
    await userEvent.click(screen.getByRole("button", { name: "Room options" }));
    // right - width = 56 - 224 < 8, so the list starts at the trigger's left, 12px.
    expect(screen.getByRole("menu").style.left).toBe("12px");
    vi.restoreAllMocks();
  });
});

describe("ActionMenu as a disclosure", () => {
  function renderLinks() {
    return renderApp(
      <ActionMenu label="Orgs" trigger="Orgs" triggerClassName="">
        {() => (
          <>
            <a href="#a">Acme</a>
            <a href="#b">Guild</a>
          </>
        )}
      </ActionMenu>,
    );
  }

  it("moves focus with ArrowDown and stays open", async () => {
    renderLinks();
    await userEvent.click(screen.getByRole("button", { name: "Orgs" }));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Guild" }));
  });

  it("stays open through a scroll that leaves the trigger in place", async () => {
    renderLinks();
    await userEvent.click(screen.getByRole("button", { name: "Orgs" }));
    fireEvent.scroll(window);
    expect(screen.getByRole("link", { name: "Acme" })).toBeTruthy();
  });

  it("stays open through a resize that changes only the height", async () => {
    renderLinks();
    await userEvent.click(screen.getByRole("button", { name: "Orgs" }));
    const height = window.innerHeight;
    window.innerHeight = height - 100;
    fireEvent(window, new Event("resize"));
    window.innerHeight = height;
    expect(screen.getByRole("link", { name: "Acme" })).toBeTruthy();
  });
});

describe("ActionMenu, round 2", () => {
  function renderLinks() {
    return renderApp(
      <ActionMenu label="Orgs" trigger="Orgs" triggerClassName="">
        {() => (
          <>
            <a href="#a">Acme</a>
            <a href="#b">Beta</a>
            <a href="#c">Guild</a>
          </>
        )}
      </ActionMenu>,
    );
  }

  it("keeps the list open through a scroll inside it, even when the trigger moved", async () => {
    renderLinks();
    await userEvent.click(screen.getByRole("button", { name: "Orgs" }));
    vi.spyOn(screen.getByRole("button", { name: "Orgs" }), "getBoundingClientRect").mockReturnValue({ top: 40, left: 0 } as DOMRect);
    fireEvent.scroll(screen.getByRole("group", { name: "Orgs" }));
    expect(screen.getByRole("link", { name: "Acme" })).toBeTruthy();
  });

  it("lands ArrowUp on the last item when no item holds focus", async () => {
    renderLinks();
    await userEvent.click(screen.getByRole("button", { name: "Orgs" }));
    screen.getByRole("button", { name: "Orgs" }).focus();
    fireEvent.keyDown(screen.getByRole("group", { name: "Orgs" }), { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Guild" }));
  });
});

describe("ActionMenu heading, footer and anchor", () => {
  function renderSlotted(anchor?: { current: HTMLElement | null }) {
    return renderApp(
      <ActionMenu
        label="Estimate"
        trigger="Estimate"
        triggerClassName=""
        menu
        heading="Pick an estimate"
        footer={<a href="/help">How estimates work</a>}
        anchorRef={anchor}
      >
        {(close) => (
          <>
            <button type="button" className={menuItem} onClick={close}>3 points</button>
            <button type="button" className={menuItem} onClick={close}>5 points</button>
          </>
        )}
      </ActionMenu>,
    );
  }

  it("renders the heading and footer, and keeps a footer link out of the items", async () => {
    renderSlotted();
    const t = screen.getByRole("button", { name: "Estimate" });
    await userEvent.click(t);
    expect(screen.getByText("Pick an estimate")).toBeTruthy();
    const help = screen.getByRole("link", { name: "How estimates work" });
    expect(help.getAttribute("role")).toBeNull();
    expect(help.getAttribute("tabindex")).toBeNull();
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(["3 points", "5 points"]);
    expect(document.activeElement?.textContent).toBe("3 points");
    // Arrows wrap over the two items and never land on the footer link.
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("3 points");
    await userEvent.keyboard("{End}");
    expect(document.activeElement?.textContent).toBe("5 points");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(t);
  });

  it("places the list under the anchor element, not the trigger", async () => {
    const card = document.createElement("div");
    document.body.appendChild(card);
    card.getBoundingClientRect = () => ({ top: 100, bottom: 300, left: 40, right: 400, width: 360, height: 200, x: 40, y: 100, toJSON() {} });
    renderSlotted({ current: card });
    await userEvent.click(screen.getByRole("button", { name: "Estimate" }));
    expect(screen.getByRole("menu").style.top).toBe("306px");
    card.remove();
  });
});
