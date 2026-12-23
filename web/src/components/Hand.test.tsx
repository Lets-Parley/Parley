import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Hand, HandStrip } from "./Hand";

const deck = ["1", "2", "3", "5", "coffee"];

function renderHand(over: Partial<Parameters<typeof Hand>[0]> = {}) {
  const onPick = vi.fn();
  const onToggleSpectate = vi.fn();
  render(
    <Hand
      values={deck}
      deckName="fibonacci"
      selected={null}
      spectating={false}
      canSpectate
      status="live"
      onPick={onPick}
      onToggleSpectate={onToggleSpectate}
      {...over}
    />,
  );
  return { onPick, onToggleSpectate };
}

describe("Hand deck name", () => {
  it("shows a built-in deck by its display label, not its slug", () => {
    renderHand({ deckName: "modified-fibonacci" });
    expect(screen.getByRole("heading", { name: /Your hand · Modified Fibonacci/ })).toBeTruthy();
    expect(screen.queryByText("modified-fibonacci")).toBeNull();
  });

  it("keeps a custom deck's own capitalization", () => {
    renderHand({ deckName: "Team sizes" });
    expect(screen.getByRole("heading", { name: /Your hand · Team sizes/ })).toBeTruthy();
  });
});

describe("Hand", () => {
  it("deals one button per card, coffee drawn as its icon", () => {
    renderHand();
    expect(screen.getAllByRole("button")).toHaveLength(deck.length + 1); // + spectate
    expect(screen.getByRole("button", { name: "Coffee break" }).querySelector("svg.tt-card-icon")).toBeTruthy();
  });

  it("groups the cards as 'Your vote' and names the specials", () => {
    renderHand({ values: ["1", "?", "coffee"] });
    const group = screen.getByRole("group", { name: "Your vote" });
    expect(group.querySelectorAll("button")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Unsure" }).textContent).toBe("?");
    expect(screen.getByRole("button", { name: "Coffee break" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "1" })).toBeTruthy();
  });

  it("explains hidden voting before the first pick", () => {
    renderHand();
    expect(screen.getByText("Hidden until reveal")).toBeTruthy();
  });

  it("keeps asynchronous votes private until reveal", () => {
    renderHand({ openVoting: true });
    expect(screen.getByText("Async · hidden until reveal")).toBeTruthy();
    expect(screen.queryByText(/everyone sees your pick/)).toBeNull();
  });

  it("shows the revealed phase instead of inviting a private vote", () => {
    renderHand({ disabled: true });
    expect(screen.getByText("Votes revealed")).toBeTruthy();
    expect(screen.queryByText(/Private vote/)).toBeNull();
  });

  it("does not invite spectators to pick a card", () => {
    renderHand({ spectating: true });
    expect(screen.getByText("Watching this round")).toBeTruthy();
    expect(screen.queryByText(/Private vote/)).toBeNull();
  });

  it("reports the card you pick", async () => {
    const { onPick } = renderHand();
    await userEvent.click(screen.getByRole("button", { name: "5" }));
    expect(onPick).toHaveBeenCalledWith("5");
  });

  it("keeps the played card marked as committed once the reveal locks the hand", () => {
    // The reveal flips aria-pressed to false for every card, which used to
    // take the only mark of what you played down with it. The mark rides on
    // `played` — the room's record — not on the pick, which the reveal clears.
    renderHand({ selected: null, played: "3", disabled: true });
    const played = screen.getByRole("button", { name: "3" });
    expect(played.getAttribute("data-played")).toBe("true");
    // The committed look is the tabletop.css [data-played] hook; the pick is gone.
    expect(played.getAttribute("aria-pressed")).toBe("false");
    // Rest, not lift: lift means hovered, selected, or modal.
    expect(played.className).not.toMatch(/shadow-lift/);
    expect(screen.getByRole("button", { name: "5" }).getAttribute("data-played")).toBeNull();
  });

  it("stops spent cards lifting under the cursor once the round is revealed", () => {
    renderHand({ selected: "3", disabled: true });
    for (const face of ["5", "2"]) {
      expect(screen.getByRole("button", { name: face }).className).not.toMatch(/hover:shadow-lift/);
    }
  });

  it("says it is holding, not confirming, while the socket is down", () => {
    // An optimistic pick reads as confirmed in `go`. That is the right trade
    // while the socket is up and a lie while it is down.
    renderHand({ selected: "5", status: "reconnecting" });
    expect(screen.getByText(/holding 5/i).textContent).toMatch(/reconnecting/i);
    expect(screen.queryByText(/^picked/i)).toBeNull();
  });

  it("labels the hand region with its own heading", () => {
    renderHand();
    expect(screen.getByRole("region", { name: /Your hand/ })).toBeTruthy();
  });

  it("keeps the picked-card confirmation visible at every breakpoint", () => {
    renderHand({ selected: "5" });
    const confirmation = screen.getByText("picked 5");
    expect(confirmation.className.includes("sr-only")).toBe(false);
    expect(confirmation.className.includes("sm:hidden")).toBe(false);
  });

  it("marks the picked card as pressed", () => {
    renderHand({ selected: "3" });
    expect(screen.getByRole("button", { name: "3" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "5" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("drops the pressed state once the hand is locked, so a revealed round reads as settled", () => {
    renderHand({ selected: "3", disabled: true });
    expect(screen.getByRole("button", { name: "3" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps a disabled card face readable while it still reads as disabled", () => {
    renderHand({ disabled: true });
    const card = screen.getByRole("button", { name: "5" });
    // opacity-45 composited the face down to 2.77:1 in the light theme.
    expect(card.className).toMatch(/\bopacity-70\b/);
    expect(card.className).toMatch(/cursor-not-allowed/);
  });

  it("refuses picks while disabled", async () => {
    const { onPick } = renderHand({ disabled: true });
    const card = screen.getByRole("button", { name: "5" }) as HTMLButtonElement;
    expect(card.disabled).toBe(true);
    await userEvent.click(card).catch(() => {});
    expect(onPick).not.toHaveBeenCalled();
  });

  it("puts the hand away at the rail and keeps the seat warm", () => {
    renderHand({ spectating: true });
    expect(screen.queryByRole("button", { name: "5" })).toBeNull();
    expect(screen.getByText(/Your seat is kept warm/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Spectating · rejoin" })).toBeTruthy();
  });

  it("offers no spectate toggle where spectating is not allowed", () => {
    renderHand({ canSpectate: false });
    expect(screen.queryByRole("button", { name: /Spectat/ })).toBeNull();
  });

  it("reports a spectate toggle", async () => {
    const { onToggleSpectate } = renderHand();
    await userEvent.click(screen.getByRole("button", { name: "Spectate" }));
    expect(onToggleSpectate).toHaveBeenCalledOnce();
  });

  it("names the deck it is dealing", () => {
    renderHand();
    expect(screen.getByRole("heading", { name: /Your hand · Fibonacci/ })).toBeTruthy();
  });
});

describe("HandStrip", () => {
  it("collapses a revealed hand to one line naming what you played", () => {
    render(<HandStrip played="5" spectating={false} />);
    expect(screen.getByText("You played 5 · votes revealed")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("says so when you did not vote, or were watching", () => {
    const { rerender } = render(<HandStrip played={null} spectating={false} />);
    expect(screen.getByText("You did not vote · votes revealed")).toBeTruthy();
    rerender(<HandStrip played={null} spectating />);
    expect(screen.getByText("Watching this round · votes revealed")).toBeTruthy();
  });
});
