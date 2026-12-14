import { describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { HAND_LEAVE_MS, Table, faceOf, celebrationBeats, planCelebration } from "./Table";
import { PILE_ON_EMOJI, hopStartsAt, CARD_HOP_MS } from "../lib/motion";
import { makePerson } from "../test/render";
import { notificationAudio } from "../lib/notificationAudio";

describe("reveal entrance", () => {
  const props = { votedUserIds: ["dana"], votes: new Map([["dana", "5"]]) };
  const face = () => seat("Dana").getByRole("img", { name: "voted 5" });

  it("breaks a long custom face onto two lines on its card, named in a title", () => {
    renderTable({ votedUserIds: ["dana"], votes: new Map([["dana", "SizeFFFF"]]), revealed: true }, true);
    const card = seat("Dana").getByRole("img", { name: "voted SizeFFFF" });
    expect(card.className).toContain("tt-face-long");
    expect(card.className).toContain("overflow-hidden");
    expect(card.getAttribute("title")).toBe("SizeFFFF");
    expect(card.querySelector("span")?.innerHTML).toBe("Size<wbr>FFFF");
  });

  // Reloading a revealed room used to replay the turn-over for every card.
  it("does not replay the flip for a room that was already revealed on load", () => {
    renderTable({ ...props, revealed: true }, true);
    expect(face().style.animation).toBe("");
  });

  it("flips the cards when the reveal happens while watching", () => {
    const { rerender } = render(
      <Table seated={[dana]} spectators={[]} online={new Set(["dana"])} votedUserIds={["dana"]}
        votes={new Map([["dana", "5"]])} revealed={false} consensus={false} facilitatorId="dana" meId="dana" />,
    );
    rerender(
      <Table seated={[dana]} spectators={[]} online={new Set(["dana"])} votedUserIds={["dana"]}
        votes={new Map([["dana", "5"]])} revealed consensus={false} facilitatorId="dana" meId="dana" />,
    );
    // Seat 0: its back turns out from 0ms for 100ms, the face turns in from 100ms for 200ms.
    expect(face().style.animation).toBe("card-turn-in 200ms linear 100ms both");
    const back = face().parentElement!.querySelector<HTMLElement>("[data-turning-back]");
    expect(back?.style.animation).toBe("card-turn-out 100ms linear 0ms both");
  });

  it("turns each seat's back out in its own stagger slot, the face following from the edge", () => {
    renderTable({ votedUserIds: ["dana", "marcus"], votes: new Map([["dana", "5"], ["marcus", "8"]]), revealed: true });
    // Seat 1 (Marcus): his own gap, round(70 * 0.85) = 60ms, and his own turn,
    // round(300 * 1.15) = 345ms, a third of it (115ms) the back turning out.
    const card = seat("Marcus").getByRole("img", { name: "voted 8" });
    expect(card.parentElement!.querySelector<HTMLElement>("[data-turning-back]")?.style.animation).toBe("card-turn-out 115ms linear 60ms both");
    expect(card.style.animation).toBe("card-turn-in 230ms linear 175ms both");
    // Priya never voted: no card to turn. Her outline fades over her own turn
    // (round(300 * 0.85) = 255ms) from her start, 60 + round(70 * 0.9) = 123ms.
    const empty = seat("Priya").getByRole("img", { name: "no card" });
    expect(empty.parentElement!.querySelector("[data-turning-back]")).toBeNull();
    expect(empty.style.animation).toBe("fade-out 255ms ease-in 123ms both");
  });
});

describe("felt growth", () => {
  // jsdom has no layout or Web Animations: the field is 375px tall until the
  // center mounts, then 708px, and animate() is recorded.
  function grow(reduce: boolean) {
    const animate = vi.fn(() => ({ cancel() {} }) as unknown as Animation);
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const h = this.dataset.testid === "table-field" ? (this.querySelector("[data-table-center]") ? 708 : 375) : 0;
      return { height: h } as DOMRect;
    });
    Object.defineProperty(Element.prototype, "animate", { value: animate, configurable: true, writable: true });
    document.documentElement.classList.toggle("reduce", reduce);
    try {
      const r = renderTable();
      r.rerender(
        <Table seated={[dana, marcus, priya]} spectators={[]} online={new Set(["dana", "marcus", "priya"])}
          votedUserIds={[]} votes={new Map()} revealed consensus={false} facilitatorId="dana" meId="dana" center={<p>result</p>} />,
      );
      return animate.mock.contexts.flatMap((el, i) =>
        el === field() && "height" in (animate.mock.calls[i] as unknown as [object])[0] ? [animate.mock.calls[i]] : [],
      );
    } finally {
      rect.mockRestore();
      delete (Element.prototype as { animate?: unknown }).animate;
      document.documentElement.classList.remove("reduce");
    }
  }

  it("eases the field from its old px height to the new one once the hand has gone", () => {
    expect(grow(false)).toEqual([[
      { height: ["375px", "708px"] },
      { duration: 480, delay: HAND_LEAVE_MS, easing: "cubic-bezier(.45,0,.2,1)", fill: "backwards" },
    ]]);
  });

  it("jumps straight to the new height under reduced motion", () => {
    expect(grow(true)).toEqual([]);
  });

  it("grows from the voting height a mid-round joiner made, not the round's first one", () => {
    // 375px with three seats, 520px once a fourth joins, 708px with the result.
    const animate = vi.fn(() => ({ cancel() {} }) as unknown as Animation);
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid !== "table-field") return { height: 0 } as DOMRect;
      if (this.querySelector("[data-table-center]")) return { height: 708 } as DOMRect;
      return { height: this.querySelectorAll("[data-seat-user]").length > 3 ? 520 : 375 } as DOMRect;
    });
    Object.defineProperty(Element.prototype, "animate", { value: animate, configurable: true, writable: true });
    const kai = makePerson({ userId: "kai", name: "Kai Moreno" });
    const ui = (revealed: boolean, seated = [dana, marcus, priya, kai]) => (
      <Table seated={seated} spectators={[]} online={new Set(seated.map((p) => p.userId))}
        votedUserIds={[]} votes={new Map()} revealed={revealed} consensus={false} facilitatorId="dana" meId="dana"
        center={revealed ? <p>result</p> : undefined} />
    );
    try {
      const r = render(ui(false, [dana, marcus, priya]));
      r.rerender(ui(false));
      r.rerender(ui(true));
      const heights = animate.mock.contexts.flatMap((el, i) =>
        el === field() && "height" in (animate.mock.calls[i] as unknown as [object])[0] ? [(animate.mock.calls[i] as unknown as [{ height: string[] }])[0].height] : [],
      );
      expect(heights).toEqual([["520px", "708px"]]);
    } finally {
      rect.mockRestore();
      delete (Element.prototype as { animate?: unknown }).animate;
    }
  });
});

describe("faceOf", () => {
  it("renders the coffee card as its glyph", () => {
    expect(faceOf("coffee")).toBe("☕");
  });

  it("passes every other card through untouched", () => {
    for (const v of ["0", "1", "5", "13", "?", "XL", "½"]) expect(faceOf(v)).toBe(v);
  });
});

const dana = makePerson({ userId: "dana", name: "Dana Whitfield" });
const marcus = makePerson({ userId: "marcus", name: "Marcus Okonjo" });
const priya = makePerson({ userId: "priya", name: "Priya Raman" });

function renderTable(over: Partial<Parameters<typeof Table>[0]> = {}, asReload = false) {
  const ui = (extra: Partial<Parameters<typeof Table>[0]> = {}) => (
    <Table
      seated={[dana, marcus, priya]}
      spectators={[]}
      online={new Set(["dana", "marcus", "priya"])}
      votedUserIds={[]}
      votes={new Map()}
      revealed={false}
      consensus={false}
      facilitatorId="dana"
      meId="dana"
      {...over}
      {...extra}
    />
  );
  // A reveal is something seen happen: mount unrevealed, then reveal. Only a
  // reload (asReload) mounts already revealed, and plays none of it.
  const result = render(ui(over.revealed && !asReload ? { revealed: false } : {}));
  if (over.revealed && !asReload) result.rerender(ui());
  // A websocket frame that changes nothing still re-renders the table. It has
  // to be a fresh element each time: handed back the same one, React sees the
  // identical reference and bails out without re-rendering at all.
  return { ...result, repaint: () => result.rerender(ui()) };
}

/** Mounts unrevealed, then reveals: a flip only plays for a reveal seen live. */
function revealLive(over: Partial<Parameters<typeof Table>[0]>) {
  const r = renderTable({ ...over, revealed: false });
  r.rerender(
    <Table
      seated={[dana, marcus, priya]}
      spectators={[]}
      online={new Set(["dana", "marcus", "priya"])}
      votedUserIds={[]}
      votes={new Map()}
      consensus={false}
      facilitatorId="dana"
      meId="dana"
      {...over}
      revealed
    />,
  );
}

const field = () => screen.getByTestId("table-field");

/**
 * Scopes queries to the seat container holding the given first name.
 * When two seats share a first name — an impostor wearing a member's name —
 * pass `userId` to pick the seat by its `data-seat-user`, since a
 * document-wide `getByText` can't tell the seats apart on name alone.
 */
function seat(firstName: string, userId?: string) {
  if (userId !== undefined) {
    const container = document.querySelector(`[data-seat-user="${userId}"]`);
    if (!container) throw new Error(`could not find seat container for userId "${userId}"`);
    return within(container as HTMLElement);
  }
  const nameNode = [...document.querySelectorAll("[data-seat-name]")].find((n) => n.textContent?.split(/\s/)[0] === firstName);
  const container = nameNode?.closest("[data-seat-user]");
  if (!container) throw new Error(`could not find seat container for "${firstName}"`);
  return within(container as HTMLElement);
}

describe("Table", () => {
  it("refits when content above the field moves it, ring to compact and back", () => {
    const watched = new Set<Element>();
    let notify: (entries: { target: Element; contentRect: { width: number } }[]) => void = () => {};
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: typeof notify) { notify = cb; }
      observe(el: Element) { watched.add(el); }
      unobserve() {}
      disconnect() {}
    });
    const css = window.getComputedStyle;
    const style = vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const real = css(el, pseudo);
      if ((el as HTMLElement).dataset?.testid !== "table-field") return real;
      return { ...real, getPropertyValue: (k: string) => (k === "--ring-on" ? "1" : real.getPropertyValue(k)) } as CSSStyleDeclaration;
    });
    // A tall room: the ring fits until a claim above pushes the felt down.
    let top = 0;
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { top: this.dataset.testid === "table-field" ? top : 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 } as DOMRect;
    });
    const tall = vi.spyOn(window, "innerHeight", "get").mockReturnValue(5000);
    const wide = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === "table-field" ? 300 : 80;
    });
    const high = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
    try {
      renderTable();
      const felt = screen.getByTestId("table-field");
      expect(felt.dataset.ring).toBeUndefined();
      // Something outside the field and its seats changes size when the claim toggles.
      const room = [...watched].find((el) => !felt.contains(el));
      expect(room).toBeDefined();
      top = 4990;
      act(() => notify([{ target: room!, contentRect: { width: 1 } }]));
      expect(felt.dataset.ring).toBe("compact");
      top = 0;
      act(() => notify([{ target: room!, contentRect: { width: 1 } }]));
      expect(felt.dataset.ring).toBeUndefined();
    } finally {
      style.mockRestore();
      rect.mockRestore();
      tall.mockRestore();
      wide.mockRestore();
      high.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("fits the ring when its seats change, not on every frame that changes nothing", () => {
    const style = vi.spyOn(window, "getComputedStyle");
    const { repaint, rerender } = renderTable();
    const fits = () => style.mock.calls.filter(([el]) => (el as HTMLElement).dataset?.testid === "table-field").length;
    const first = fits();
    expect(first).toBeGreaterThan(0);
    repaint();
    repaint();
    expect(fits()).toBe(first);
    rerender(
      <Table seated={[dana, marcus]} spectators={[]} online={new Set(["dana", "marcus"])} votedUserIds={[]} votes={new Map()} revealed={false} consensus={false} facilitatorId="dana" meId="dana" />,
    );
    expect(fits()).toBeGreaterThan(first);
    style.mockRestore();
  });

  // A guest can redeem a link under any name, a member's included, so the seat
  // has to say which one it is. The mark comes from the server.
  it("marks a link guest's seat, even one wearing a member's name", () => {
    const impostor = makePerson({ userId: "guest", name: "Dana Whitfield", guest: true });
    renderTable({
      seated: [dana, impostor],
      online: new Set(["dana", "guest"]),
    });
    // Both seats say "Dana" — the marker has to land on the impostor's seat
    // specifically, and must not also land on the real member's.
    expect(seat("Dana", "guest").getByTestId("seat-state").textContent).toBe("guest");
    expect(seat("Dana", "dana").getByTestId("seat-state").textContent).toBe("you");
  });

  // jsdom does no layout, so this cannot observe whether the marker is
  // visually clipped — it pins the structural property that keeps it safe
  // from truncation instead: the marker must not live inside, or contain, an
  // element carrying the `truncate` class, or an ellipsis could eat it the
  // way it ate the whole name-plus-marker line before this fix.
  it("keeps the guest and you tells outside any truncating element", () => {
    const impostor = makePerson({ userId: "guest", name: "A Very Long Guest Display Name", guest: true });
    renderTable({ seated: [dana, impostor], online: new Set(["dana", "guest"]) });

    for (const [firstName, userId] of [
      ["Dana", "dana"],
      ["A", "guest"],
    ] as const) {
      const tells = seat(firstName, userId).getByTestId("seat-state");
      expect(tells.textContent).not.toBe("");
      expect(tells.closest(".truncate")).toBeNull();
      expect(tells.querySelector(".truncate")).toBeNull();
    }
  });

  // A link guest looking at their own seat is BOTH "you" and "guest". Both
  // tells used to sit inline beside the name inside a 74px seat, and measured
  // in Chrome they take 29.7px + 41.2px + gaps = 74.9px — the whole seat — so
  // the name was squeezed to zero width and "skippy" rendered as "s…".
  // The tells now have their own row, which leaves the name the full width.
  it("gives the name its own row when a seat is both you and a guest", () => {
    const guestMe = makePerson({ userId: "me", name: "skippy", guest: true });
    renderTable({
      seated: [dana, guestMe],
      online: new Set(["dana", "me"]),
      meId: "me",
    });

    const mine = seat("skippy", "me");
    const name = mine.getByText("skippy", { exact: false });
    const tells = mine.getByTestId("seat-state");

    // Both tells survive, and the guest one especially: it is a defense, not
    // a decoration — any name is available to a link guest.
    expect(tells.textContent).toBe("you · guest");
    // The name is not sharing its line with them any more. Asserted on the
    // name's own row rather than on the tells row, so re-adding an inline
    // copy of either tell beside the name fails this even while the separate
    // row still exists.
    const nameRow = name.parentElement;
    if (!nameRow) throw new Error("the name has no row");
    expect(nameRow.textContent).toBe("skippy");
    expect(nameRow.contains(tells)).toBe(false);
    expect(tells.contains(name)).toBe(false);
    // And nothing in the tells row can be eaten by an ellipsis.
    expect(tells.closest(".truncate")).toBeNull();
    expect(tells.querySelector(".truncate")).toBeNull();
  });

  // Every seat reserves the tells row whether or not it has any tells. Left
  // conditional, a seat with tells would be a line taller than one without
  // and the two cards would no longer line up — the same misalignment as the
  // avatar one below, one row further down.
  it("reserves the tells row on every seat so the cards stay level", () => {
    const guestMe = makePerson({ userId: "me", name: "skippy", guest: true });
    renderTable({
      seated: [dana, marcus, guestMe],
      online: new Set(["dana", "marcus", "me"]),
      meId: "me",
    });
    for (const [firstName, userId] of [
      ["Dana", "dana"],
      ["Marcus", "marcus"],
      ["skippy", "me"],
    ] as const) {
      expect(seat(firstName, userId).getByTestId("seat-state")).toBeTruthy();
    }
    expect(seat("Marcus", "marcus").getByTestId("seat-state").textContent).toBe("");
  });

  /**
   * Measured in Chrome against a faithful static repro of the seat, not
   * guessed: with the avatar in a `block` wrapper, the portrait seat's wrapper
   * came out 53px tall and the initials seat's 46px, and the initials card
   * therefore sat 7px higher than the portrait one.
   *
   * The cause is the wrapper's line box, not the avatar. `Avatar` is an
   * `inline-flex` box of a fixed pixel size either way, but its baseline moves
   * with its content: with an `<img>` flex item the baseline is the box's
   * bottom edge, so the line box adds the strut's descender *below* the whole
   * 46px disc; with initials the baseline is the text baseline well inside the
   * disc, and the descender fits in the space already there.
   *
   * jsdom does no layout, so this cannot observe those 7px. It pins the
   * property that makes them impossible instead: the wrapper carries an
   * explicit height equal to the avatar's, so nothing about the avatar's
   * contents can change how much room it takes above the card.
   */
  it("pins the avatar wrapper to a fixed height on every seat", () => {
    const portrait = makePerson({ userId: "dana", name: "Dana Whitfield", avatarIcon: "ada" });
    const initials = makePerson({ userId: "me", name: "skippy" });
    renderTable({
      seated: [portrait, initials],
      online: new Set(["dana", "me"]),
      facilitatorId: "dana",
      meId: "me",
    });

    const wrapperOf = (userId: string) => {
      const el = document.querySelector(`[data-seat-user="${userId}"] [data-avatar]`);
      if (!el) throw new Error(`no avatar wrapper for "${userId}"`);
      return el as HTMLElement;
    };
    // The portrait seat really is rendering a portrait, or this asserts
    // nothing about the case that broke.
    expect(wrapperOf("dana").querySelector("img")).toBeTruthy();
    expect(wrapperOf("me").querySelector("img")).toBeNull();

    const disc = (userId: string) => wrapperOf(userId).querySelector<HTMLElement>("[data-avatar-disc]")!;
    expect(disc("dana").style.height).toBe("46px");
    expect(disc("me").style.height).toBe(disc("dana").style.height);
  });

  it("counts votes against who could still vote while hidden", () => {
    renderTable({ votedUserIds: ["dana", "marcus"] });
    expect(screen.getByText("2 of 3 voted")).toBeTruthy();
  });

  it("lets the count reach N of N when a silent seat drops", () => {
    renderTable({ votedUserIds: ["dana", "marcus"], online: new Set(["dana", "marcus"]) });
    expect(screen.getByText("2 of 2 voted")).toBeTruthy();
  });

  it("switches to a plain total once the round is revealed", () => {
    renderTable({
      revealed: true,
      votes: new Map([
        ["dana", "5"],
        ["marcus", "8"],
      ]),
    });
    expect(screen.getByText("2 votes on the table")).toBeTruthy();
  });

  it("says vote, singular, for one", () => {
    renderTable({ revealed: true, votes: new Map([["dana", "5"]]) });
    expect(screen.getByText("1 vote on the table")).toBeTruthy();
  });

  it("draws absence: a seat whose owner has left is dimmed and says away", () => {
    // The tally counts connected voters, so a seat that looks like any other
    // made "0 / 1 voted" beside three seats read as a bug. Name the absence.
    renderTable({ online: new Set(["dana", "marcus"]) });
    expect(screen.queryByText("zzz")).toBeNull();
    expect(seat("Priya").getByTestId("seat-state").textContent).toBe("away");
    expect(seat("Priya").queryByRole("img", { name: "no card yet" })).toBeNull();
    expect(seat("Marcus").getByRole("img", { name: "no card yet" })).toBeTruthy();
    expect(document.querySelector('[data-seat-user="priya"] [data-avatar-disc][data-dim]')).toBeTruthy();
    // Present seats are untouched, and the name itself is never dimmed.
    expect(seat("Marcus").getByTestId("seat-state").textContent).toBe("");
    expect(document.querySelector('[data-seat-user="marcus"] [data-dim]')).toBeNull();
    expect(document.querySelector('[data-seat-user="priya"] [data-seat-name]')!.closest("[class*='opacity'], [data-dim]")).toBeNull();
  });

  it("counts the seats the tally left out, beside the tally", () => {
    renderTable({ online: new Set(["dana"]), votedUserIds: ["dana"] });
    expect(screen.getByTestId("waiting-count").textContent).toBe("1 / 1voted· 2 away");
  });

  it("does not dim an away seat that already voted, but still says away", () => {
    renderTable({ online: new Set(["dana", "marcus"]), votedUserIds: ["priya"] });
    expect(seat("Priya").getByTestId("seat-state").textContent).toBe("away");
    expect(document.querySelector('[data-seat-user="priya"] [data-dim]')).toBeNull();
  });

  it("gives the coffee and question-mark cards one wobble as they land, and no other card", () => {
    const votes = new Map([["dana", "?"], ["marcus", "coffee"], ["priya", "5"]]);
    revealLive({ votes, votedUserIds: ["dana", "marcus", "priya"] });
    const anim = (name: string) => seat(name).getByRole("img", { name: /^voted / }).getAttribute("style") ?? "";
    // Starts as the flip ends: 300ms for seat 0, plus 70ms per seat after it.
    // Dana (seat 0) plays "?", Marcus (seat 1) plays coffee. Hand-computed:
    // hop start = seat*70 + 300, duration 420, no fill keyword.
    expect(anim("Dana")).toContain("card-wobble-question 420ms linear 300ms");
    expect(anim("Dana")).toContain("--wobble: 7deg");
    expect(anim("Marcus")).toContain("card-wobble-coffee 420ms linear 405ms");
    expect(anim("Marcus")).toContain("--wobble: 3.5deg");
    expect(anim("Dana")).not.toMatch(/card-wobble-question 420ms linear 300ms (both|forwards|backwards)/);
    expect(anim("Marcus")).not.toMatch(/card-wobble-coffee 420ms linear 405ms (both|forwards|backwards)/);
    expect(anim("Priya")).not.toContain("card-wobble");
  });

  it("leaves the wobble out when the whole table agrees and is already hopping", () => {
    const votes = new Map([["dana", "coffee"], ["marcus", "coffee"], ["priya", "coffee"]]);
    revealLive({ consensus: true, votes, votedUserIds: ["dana", "marcus", "priya"] });
    const style = seat("Dana").getByRole("img", { name: /^voted / }).getAttribute("style");
    expect(style).toContain("card-hop");
    expect(style).not.toContain("card-wobble");
  });

  it("shows card faces only once revealed", () => {
    const votes = new Map([["dana", "coffee"]]);
    const { rerender } = renderTable({ votes, votedUserIds: ["dana"] });
    expect(screen.queryByText("☕")).toBeNull();

    rerender(
      <Table
        seated={[dana, marcus, priya]}
        spectators={[]}
        online={new Set(["dana", "marcus", "priya"])}
        votedUserIds={["dana"]}
        votes={votes}
        revealed
        consensus={false}
        facilitatorId="dana"
        meId="dana"
      />,
    );
    expect(screen.getByText("☕")).toBeTruthy();
  });

  it("marks which seat is yours by first name", () => {
    renderTable();
    expect(seat("Dana", "dana").getByTestId("seat-state").textContent).toBe("you");
    expect(document.querySelectorAll("[data-seat-dot]")).toHaveLength(1);
    expect(document.querySelector('[data-seat-user="dana"] [data-seat-dot]')).toBeTruthy();
  });

  it("lists spectators separately and keeps them out of the count", () => {
    const nina = makePerson({ userId: "nina", name: "Nina Kowalski", spectator: true });
    renderTable({ spectators: [nina], votedUserIds: ["dana"] });
    expect(screen.getByText("spectators")).toBeTruthy();
    expect(screen.getByText("1 of 3 voted")).toBeTruthy();
  });

  it("hides the spectator rail when there are none", () => {
    renderTable();
    expect(screen.queryByText("spectators")).toBeNull();
  });

  it("gives every seat state a text equivalent on the card, tied to the right seat", () => {
    renderTable({ online: new Set(["dana", "marcus"]), votedUserIds: ["dana"] });
    // dana: seated + online + voted -> back ("voted")
    // marcus: seated + online + not voted -> empty ("no card yet")
    // priya: seated + offline, nothing played -> no card is owed, none drawn
    expect(seat("Dana").getByRole("img", { name: "voted" })).toBeTruthy();
    expect(seat("Marcus").getByRole("img", { name: "no card yet" })).toBeTruthy();
    expect(seat("Priya").queryByRole("img")).toBeNull();
  });

  it("turns nothing over at the reveal for a departed seat that played nothing", () => {
    renderTable({
      online: new Set(["dana", "marcus"]), // priya has gone
      revealed: true,
      votes: new Map([["dana", "5"]]),
    });
    expect(seat("Priya").queryByRole("img")).toBeNull();
    expect(seat("Marcus").getByRole("img", { name: "no card" })).toBeTruthy();
  });

  it("still turns a present seat's empty card face-up at the reveal", () => {
    // The other half of the same branch: absence is drawn as absence, but a
    // present abstainer has a card to turn over and still turns it.
    renderTable({
      online: new Set(["dana", "marcus", "priya"]),
      revealed: true,
      votes: new Map([["dana", "5"]]),
    });
    expect(seat("Priya").getByRole("img", { name: "no card" })).toBeTruthy();
  });

  it("puts every revealed value into the seat's accessible name, tied to the right seat", () => {
    renderTable({
      revealed: true,
      votes: new Map([
        ["dana", "5"],
        ["marcus", "coffee"],
      ]),
    });
    expect(seat("Dana").getByRole("img", { name: "voted 5" })).toBeTruthy();
    expect(seat("Marcus").getByRole("img", { name: "voted coffee" })).toBeTruthy();
    expect(seat("Priya").getByRole("img", { name: "no card" })).toBeTruthy();
  });

  it("announces the tally without repeating a person's name per seat", () => {
    renderTable();
    expect(screen.getByRole("status").textContent).toBe("0 of 3 voted");
    // The seat's name is its text; the avatar beside it is decoration.
    expect(screen.queryAllByRole("img", { name: "Dana Whitfield" })).toHaveLength(0);
    expect(screen.getAllByText("Dana Whitfield", { exact: false })).toHaveLength(1);
  });

  it("reports 0 of 0 for an empty table rather than crashing", () => {
    renderTable({ seated: [], online: new Set() });
    expect(screen.getByText("0 of 0 voted")).toBeTruthy();
  });

  // Criterion 7. One live region, or two voices talk over each other.
  it("keeps the count in a single status element", () => {
    renderTable({ votedUserIds: ["dana"], cueState: "first-light" });
    const live = screen.getAllByRole("status");
    expect(live).toHaveLength(1);
    expect(live[0].textContent).toBe("1 of 3 voted");
  });

  // The cue is a wash of color, and its step names are internal codenames.
  // Printing them told a user nothing the "n of m voted" line does not.
  it("never spells the cue's codename out on screen", () => {
    for (const state of ["overcast", "first-light", "daybreak", "day"] as const) {
      const { container, unmount } = renderTable({ votedUserIds: ["dana"], cueState: state });
      expect(container.textContent).not.toMatch(/overcast|first light|daybreak/i);
      unmount();
    }
  });

  it("says nothing about the light when the light is cut", () => {
    renderTable({ votedUserIds: ["dana"], cueState: null });
    expect(screen.getByRole("status").textContent).toBe("1 of 3 voted");
    expect(field().getAttribute("style")).not.toContain("--cue-");
  });

  // Criterion 8. A helper that finds something is not a helper that scopes.
  it("scopes each seat to its own marks and nobody else's", () => {
    renderTable({ online: new Set(["dana", "marcus"]), votedUserIds: ["dana"] });
    expect(seat("Marcus").getByRole("img", { name: "no card yet" })).toBeTruthy();
    expect(seat("Dana").queryByRole("img", { name: "no card yet" })).toBeNull();
  });

  // Criterion 9. Sibling AFTER the ranks, not inline with a divider.
  it("puts the spectator rail below the seat ranks", () => {
    const nina = makePerson({ userId: "nina", name: "Nina Kowalski", spectator: true });
    renderTable({ spectators: [nina] });
    const ranks = screen.getByTestId("seat-ranks");
    const rail = screen.getByTestId("spectator-rail");
    // FOLLOWING, and not CONTAINED_BY: inline-with-a-divider would be inside.
    const rel = ranks.compareDocumentPosition(rail);
    expect(rel & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rel & Node.DOCUMENT_POSITION_CONTAINED_BY).toBeFalsy();
    expect(rail.parentElement).toBe(ranks.parentElement);
  });

  it("wraps seats into ranks instead of scrolling them sideways", () => {
    // 15 seats need two ranks at every desktop width — 74px + a 12px gap is
    // 86px a seat against a widest row of 884px. jsdom does not lay out, so
    // this asserts the mechanism, not the wrap point.
    const { container } = renderTable();
    expect(screen.getByTestId("seat-ranks").className).toContain("flex-wrap");
    expect(container.querySelector(".overflow-x-auto")).toBeNull();
  });

  // Criterion 3. The animating ground touches exactly one element, and every
  // mark sits on a fixed-luminance token instead.
  it("keeps every mark off the animating field", () => {
    const { container } = renderTable({ votedUserIds: ["dana"], cueState: "daybreak" });
    const cued = container.querySelectorAll('[style*="--cue-"]');
    expect(cued).toHaveLength(1);
    expect(cued[0]).toBe(field());
    expect(seat("Dana").getByRole("img", { name: "voted" }).className).toContain("tt-seat-back");
    expect(container.querySelector('[class*="ring-"], [class*="tt-seat-back"]')).toBeTruthy();
  });

  // Criterion 4. There is no JS interpolation to stop — the arc is a CSS
  // transition, which tokens.css's reduced-motion rule already kills. What
  // this proves is that nothing schedules frames behind its back.
  it("lands straight on the target state under reduced motion", () => {
    const raf = vi.spyOn(globalThis, "requestAnimationFrame");
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaQueryList);
    renderTable({ votedUserIds: ["dana", "marcus"], cueState: "daybreak" });
    expect(field().getAttribute("data-cue")).toBe("daybreak");
    expect(field().getAttribute("style")).toContain("--cue-daybreak");
    expect(raf).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("names the field state for each step of the arc", () => {
    for (const state of ["overcast", "first-light", "daybreak", "day"] as const) {
      const { unmount } = renderTable({ cueState: state });
      expect(field().getAttribute("style")).toContain(`var(--cue-${state})`);
      unmount();
    }
  });

  it("carries the waiting count on the field, and says it only once", () => {
    // It shipped at 11px under the field — unreadable from across the room
    // it is projected into. Big on the field, spoken once by the live region.
    renderTable({ votedUserIds: ["dana"], cueState: "first-light" });
    const big = screen.getByTestId("waiting-count");
    // Pinned exact: votedCount and canVote sit on either side of the slash,
    // so a swap between them would read as plausible if only substrings were
    // checked.
    expect(big.textContent).toBe("1 / 3voted");
    expect(big.className).toContain("text-[1.5rem]");
    expect(big.className).toContain("tabular-nums");
    expect(big.getAttribute("aria-hidden")).toBe("true");
    // One live region, one voice: the count is spoken, not printed twice.
    expect(screen.getByRole("status").textContent).toContain("1 of 3");
    // Before reveal, the live-region span carrying the count must stay
    // sr-only — it duplicates what is already big on the field.
    const liveCountSpan = screen.getByRole("status").querySelector("span:first-child");
    expect(liveCountSpan?.className).toContain("sr-only");
  });

  it("hands the field back to the seats once the votes are up", () => {
    renderTable({ votedUserIds: ["dana"], revealed: true, cueState: "day" });
    // Fades out but still holds its height, so the seats do not rise at the reveal.
    expect(screen.getByTestId("waiting-count").style.animation).toBe("fade-out 220ms ease-in both");
    // The words do not change under the fade: still the pre-reveal line.
    expect(screen.getByTestId("waiting-count").textContent).toBe("1 / 3voted");
    // The seats stay put on reveal — this test's name promises exactly that.
    expect(screen.getByTestId("seat-ranks").children.length).toBe(3);
    // After reveal the count is spoken only: the results panel prints the
    // vote total right under the table, so drawing it here said it twice.
    expect(screen.getByRole("status").textContent).toContain("1 vote on the table");
    const liveCount = screen.getByRole("status").querySelector("span:first-child");
    expect(liveCount?.className).toContain("sr-only");
  });
});

/** The seat's own element, for the animation styles a `within` scope can't reach. */
function seatEl(userId: string): HTMLElement {
  const el = document.querySelector(`[data-seat-user="${userId}"]`);
  if (!el) throw new Error(`no seat for "${userId}"`);
  return el as HTMLElement;
}

describe("celebrationBeats", () => {
  /* Literal, for the same reason as lib/motion/plan.test.ts: asserting that
     start (defined as cardsLand + 60) exceeds cardsLand is trivially true for
     any value of CARD_HOP_MS, negative ones included. The numbers below are
     the latest landing among the first n seats (plan.test.ts lists them) + 480, worked out by hand. */
  it("waits out the slowest card at every table size", () => {
    expect(celebrationBeats(1, 1).start).toBe(780);
    expect(celebrationBeats(2, 1).start).toBe(885);
    expect(celebrationBeats(6, 3).start).toBe(1184);
    expect(celebrationBeats(15, 8).start).toBe(1756);
    // ...and it is always after the last card has stopped bouncing.
    for (const n of [1, 2, 6, 15]) {
      const cardsLand = Math.max(...Array.from({ length: n }, (_, i) => hopStartsAt(i))) + CARD_HOP_MS;
      expect(celebrationBeats(n, Math.ceil(n / 2)).start).toBeGreaterThan(cardsLand);
    }
  });

  it("keeps the whole ripple inside a fixed budget as the table grows", () => {
    const spread = (groups: number) => celebrationBeats(15, groups).stagger * (groups - 1);
    expect(celebrationBeats(2, 1).stagger).toBe(0);
    expect(spread(2)).toBeLessThanOrEqual(420);
    expect(spread(8)).toBeLessThanOrEqual(420);
  });
});

describe("planCelebration", () => {
  const rows = (n: number, perRank = n) =>
    Array.from({ length: n }, (_, i) => Math.floor(i / perRank));

  it("leans a pair together and bursts once between them", () => {
    const plan = planCelebration(rows(4), true);
    expect(plan[0].animation).toContain("highfive-right");
    expect(plan[1].animation).toContain("highfive-left");
    expect(plan.filter((p) => p.burst)).toHaveLength(2);
  });

  it("fires both halves of a pair on the same beat", () => {
    const plan = planCelebration(rows(4), true);
    expect(plan[0].beat).toBe(plan[1].beat);
    expect(plan[2].beat).toBeGreaterThan(plan[0].beat);
  });

  // Pairing on index alone hands the last seat of an odd rank a partner on
  // the row below — the two then lean at each other across the whole table.
  it("never pairs across a rank break", () => {
    const plan = planCelebration(rows(6, 3), true); // ranks of 3 and 3
    expect(plan[2].animation).toContain("highfive-solo");
    expect(plan[3].animation).toContain("highfive-right");
    expect(plan[2].burst).toBe(false);
  });

  it("gives a rank's odd seat out a solo jump rather than a lean at nobody", () => {
    const plan = planCelebration(rows(3), true);
    expect(plan[2].animation).toContain("highfive-solo");
  });

  // The burst is thrown into the gap to the seat's right, so it has to be the
  // pair's right-hand seat that owns it — hung off the left seat it lands
  // outside the pair instead of between them.
  it("hangs the burst off the pair's right seat", () => {
    const plan = planCelebration(rows(4), true);
    expect(plan[0].burst).toBe(true);
    expect(plan[1].burst).toBe(false);
  });

  it("leaves a rank of one on its own beat with nothing to throw", () => {
    const plan = planCelebration(rows(1), true);
    expect(plan[0].animation).toContain("highfive-solo");
    expect(plan[0].burst).toBe(false);
    expect(plan[0].beat).toBe(celebrationBeats(1, 1).start);
  });

  // The solo isn't its own beat in the ripple — it fires alongside the pair
  // it trails, not after it. A later beat for the solo also inflates
  // groupCount, stretching the ripple's stagger budget for every rank after it.
  it("lands the odd seat out on its rank's last pair's beat", () => {
    const plan = planCelebration(rows(3), true);
    expect(plan[2].beat).toBe(plan[0].beat);

    const mixed = planCelebration(rows(5, 3), true); // ranks of 3 and 2
    expect(mixed[2].beat).toBe(mixed[0].beat);
    expect(mixed[3].beat).toBeGreaterThan(mixed[0].beat);
  });

  it("plans nothing at all when the table did not agree", () => {
    expect(planCelebration(rows(4), false).every((p) => !p.animation && !p.burst)).toBe(true);
  });
});

describe("the consensus high-five", () => {
  const agreed = {
    revealed: true,
    consensus: true,
    votes: new Map([
      ["dana", "5"],
      ["marcus", "5"],
      ["priya", "5"],
    ]),
    votedUserIds: ["dana", "marcus", "priya"],
  };

  it("celebrates a unanimous reveal", () => {
    renderTable(agreed);
    expect(seatEl("dana").querySelector("[style*='highfive-right']")).not.toBeNull();
    expect(seatEl("marcus").querySelector("[style*='highfive-left']")).not.toBeNull();
    expect(screen.getAllByTestId("highfive-burst")).toHaveLength(1);
  });

  // Inside the animating span, every particle would inherit the jump's
  // transform and snap back to the seat when it ended.
  it("anchors the burst outside the jumping avatar", () => {
    renderTable(agreed);
    const burst = screen.getByTestId("highfive-burst");
    expect(burst.closest("[style*='highfive-right']")).toBeNull();
    expect(burst.closest("[data-seat-user]")).not.toBeNull();
  });

  // scatter() stands in for Math.random so confetti survives the table
  // re-rendering on every websocket frame without restarting mid-flight.
  // A real random per render would make this test flaky/red.
  it("throws the same confetti geometry on every render", () => {
    const particleStyles = () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid='highfive-burst'] [style*='--dx']")).map(
        (el) => el.getAttribute("style"),
      );
    const { repaint } = renderTable(agreed);
    const before = particleStyles();
    repaint();
    const after = particleStyles();
    expect(before.length).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });

  it("stays still when the table did not agree", () => {
    renderTable({ ...agreed, consensus: false });
    expect(screen.queryByTestId("highfive-burst")).toBeNull();
    expect(field().querySelector("[style*='highfive']")).toBeNull();
  });

  it("leaves a no-card seat empty under reduced motion, as full motion does", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaQueryList);
    try {
      renderTable({ votedUserIds: ["dana"], votes: new Map([["dana", "5"]]), revealed: true });
      const empty = seat("Priya").getByRole("img", { name: "no card" });
      expect(empty.textContent).toBe("");
      expect(empty.querySelector("[data-reduced-card-face]")?.classList.contains("opacity-0")).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("cross-fades face cards without movement and briefly marks a live reveal under reduced motion", () => {
    vi.useFakeTimers();
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaQueryList);
    try {
      revealLive(agreed);
      const vote = seat("Dana").getByRole("img", { name: /^voted / });
      const face = vote.querySelector("[data-reduced-card-face]");
      expect(face?.classList.contains("opacity-100")).toBe(true);
      expect(vote.querySelector("[data-reduced-card-back]")?.classList.contains("opacity-0")).toBe(true);
      expect(vote.getAttribute("style")).toBeNull();
      // Same end state as full motion: the count gone (its height kept), and
      // a seat with no card shows no card, not a dash.
      expect(screen.getByTestId("waiting-count").style.visibility).toBe("hidden");
      expect(field().hasAttribute("data-reveal-ring")).toBe(true);
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(field().hasAttribute("data-reveal-ring")).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("waits for the reveal before celebrating", () => {
    renderTable({ ...agreed, revealed: false });
    expect(screen.queryByTestId("highfive-burst")).toBeNull();
    expect(field().querySelector("[style*='highfive']")).toBeNull();
  });

  // The global reduced-motion rule only cancels animations; it cannot remove
  // 14 particle nodes per pair, so the celebration is never built at all.
  it("builds no celebration at all under prefers-reduced-motion", () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) =>
      ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList) as typeof window.matchMedia;
    try {
      renderTable(agreed);
      expect(screen.queryByTestId("highfive-burst")).toBeNull();
      expect(field().querySelector("[style*='highfive']")).toBeNull();
    } finally {
      window.matchMedia = real;
    }
  });
});

describe("the emoji pile-on", () => {
  const room = ["ana", "ben", "cy", "dee", "eli"].map((id) =>
    makePerson({ userId: id, name: `${id[0].toUpperCase()}${id.slice(1)} Vance` }),
  );
  const online = new Set(room.map((p) => p.userId));

  function reveal(values: string[]) {
    const ui = (revealed: boolean) => (
      <Table
        seated={room}
        spectators={[]}
        online={online}
        votedUserIds={room.map((p) => p.userId)}
        votes={new Map(room.map((p, i) => [p.userId, values[i]]))}
        revealed={revealed}
        consensus={new Set(values).size === 1}
        facilitatorId="ana"
        meId="ana"
      />
    );
    // Seen happening, not loaded already revealed.
    const result = render(ui(false));
    result.rerender(ui(true));
    return result;
  }

  const flying = () =>
    Array.from(screen.getByTestId("pileon-layer").children, (c) => c.textContent);

  it("throws one emoji from every other seat at the lone dissenter", () => {
    reveal(["5", "5", "5", "5", "8"]);
    const thrown = flying();
    expect(thrown).toHaveLength(room.length - 1);
    for (const emoji of thrown) expect(PILE_ON_EMOJI).toContain(emoji);
  });

  it("sounds each throw at the moment it lands, and cancels on unmount", () => {
    const cancel = vi.fn();
    const hits = vi.spyOn(notificationAudio, "hits").mockReturnValue(cancel);
    const { unmount } = reveal(["5", "5", "5", "5", "8"]);
    expect(hits).toHaveBeenCalledOnce();
    const landed = hits.mock.calls[0][0];
    expect(landed.map((h) => h.emoji)).toEqual(flying());
    for (const h of landed) expect(h.atMs).toBeGreaterThan(0);
    unmount();
    expect(cancel).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("stays out of the way of the consensus high-five", () => {
    reveal(["5", "5", "5", "5", "5"]);
    expect(flying()).toHaveLength(0);
    expect(screen.getAllByTestId("highfive-burst").length).toBeGreaterThan(0);
  });

  it("does not fire on a genuine split", () => {
    reveal(["5", "5", "5", "8", "13"]);
    expect(flying()).toHaveLength(0);
  });

  it("finds a dissenter whose id carries selector metacharacters", () => {
    const odd = [...room.slice(0, 4), makePerson({ userId: 'we"ird', name: "Odd Vance" })];
    const ui = (revealed: boolean) => (
      <Table
        seated={odd}
        spectators={[]}
        online={new Set(odd.map((p) => p.userId))}
        votedUserIds={odd.map((p) => p.userId)}
        votes={new Map(odd.map((p, i) => [p.userId, i === 4 ? "8" : "5"]))}
        revealed={revealed}
        consensus={false}
        facilitatorId="ana"
        meId="ana"
      />
    );
    render(ui(false)).rerender(ui(true));
    expect(flying()).toHaveLength(odd.length - 1);
  });

  it("creates no overlay children under reduced motion, and schedules no frames", () => {
    const raf = vi.spyOn(globalThis, "requestAnimationFrame");
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaQueryList);
    reveal(["5", "5", "5", "5", "8"]);
    expect(flying()).toHaveLength(0);
    expect(raf).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("cancels its cleanup timer and empties the overlay when the table unmounts", () => {
    const clear = vi.spyOn(window, "clearTimeout");
    const { unmount, container } = reveal(["5", "5", "5", "5", "8"]);
    const layer = screen.getByTestId("pileon-layer");
    expect(layer.children.length).toBeGreaterThan(0);
    unmount();
    expect(clear).toHaveBeenCalled();
    expect(layer.children).toHaveLength(0);
    expect(container.querySelector('[data-testid="pileon-layer"]')).toBeNull();
    vi.restoreAllMocks();
  });
});

/*
 * The drop-in. `css: false` in the Vitest config means no computed styles, but
 * `--drop-d` and the animation shorthand are inline on the seat, so both are
 * directly observable.
 */
describe("Table drop-in", () => {
  const three = ["dana", "marcus", "priya"];

  function joinable(over: Partial<Parameters<typeof Table>[0]> = {}) {
    const props = (presence: string[], extra: Partial<Parameters<typeof Table>[0]> = {}) => (
      <Table
        seated={[dana, marcus, priya]}
        spectators={[]}
        online={new Set(presence)}
        status="live"
        votedUserIds={[]}
        votes={new Map()}
        revealed={false}
        consensus={false}
        facilitatorId="dana"
        meId="dana"
        {...over}
        {...extra}
      />
    );
    const r = render(props(["dana", "marcus"]));
    return {
      ...r,
      arrive: (presence = three, extra = {}) => r.rerender(props(presence, extra)),
    };
  }

  const seatEl = (userId: string) =>
    document.querySelector(`[data-seat-user="${userId}"]`) as HTMLElement;

  it("animates nobody on the first envelope", () => {
    joinable();
    for (const id of ["dana", "marcus"]) expect(seatEl(id).style.animation).toBe("");
  });

  it("drops a mid-session joiner into their slot", () => {
    const { arrive } = joinable();
    arrive();
    const el = seatEl("priya");
    expect(el.style.animation).toContain("seat-drop");
    const d = Number(el.style.getPropertyValue("--drop-d").replace("px", ""));
    expect(d).toBeGreaterThan(70);
    expect(d).toBeLessThan(130);
    // The row is FLIPped open first, so the fall cannot start on frame zero.
    expect(el.style.animation).toMatch(/(\d+)ms both$/);
    expect(Number(el.style.animation.match(/ (\d+)ms both$/)![1])).toBeGreaterThanOrEqual(260);
    // Everyone already seated is left alone.
    expect(seatEl("dana").style.animation).toBe("");
  });

  // The room renders before the socket has registered you, so your own id
  // arrives in a later presence envelope — and used to fall into the seat you
  // were already sitting in, a second after the page settled.
  it("never drops the viewer into their own seat, joiner in the same burst or not", () => {
    const { arrive } = joinable({ meId: "dana" });
    // The first envelope has everyone but the viewer; the rebroadcast carries
    // the viewer's own registration and a genuine arrival together.
    arrive(["marcus"]);
    arrive(["marcus", "dana", "priya"]);
    expect(seatEl("dana").style.animation).toBe("");
    expect(seatEl("priya").style.animation).toContain("seat-drop");
  });

  it("holds the joiner's animation steady across later envelopes", () => {
    const { arrive } = joinable();
    arrive();
    const before = seatEl("priya").style.animation;
    arrive();
    arrive();
    expect(seatEl("priya").style.animation).toBe(before);
  });

  it("staggers a burst without queueing it", () => {
    const { arrive } = joinable();
    arrive();
    const delay = (id: string) => Number(seatEl(id).style.animation.match(/ (\d+)ms both$/)![1]);
    expect(delay("priya")).toBeGreaterThanOrEqual(260);
    expect(delay("priya")).toBeLessThanOrEqual(260 + 420);
  });

  it("schedules nothing at all under prefers-reduced-motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const timer = vi.spyOn(globalThis, "setTimeout");
    const raf = vi.spyOn(globalThis, "requestAnimationFrame");
    const { arrive } = joinable();
    arrive();
    expect(seatEl("priya").style.animation).toBe("");
    expect(timer).not.toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
  });

  // The prune loop's comment claims the drop map "is bounded by the roster".
  // Churn a seat in and out and then bring it back on a frame that seeds
  // rather than diffs: with the pruning gone the stale entry survives the
  // absence and paints a fall nobody triggered, which is the same leak as an
  // unbounded map, made visible.
  it("forgets a drop once its seat leaves the roster", () => {
    const props = (seated: Parameters<typeof Table>[0]["seated"], presence: string[], status: "live" | "reconnecting" = "live") => (
      <Table
        seated={seated}
        spectators={[]}
        online={new Set(presence)}
        status={status}
        votedUserIds={[]}
        votes={new Map()}
        revealed={false}
        consensus={false}
        facilitatorId="dana"
        meId="dana"
      />
    );
    const pair = [dana, marcus];
    const trio = [dana, marcus, priya];
    const r = render(props(pair, ["dana", "marcus"]));
    for (let i = 0; i < 10; i++) {
      r.rerender(props(trio, ["dana", "marcus", "priya"]));
      expect(seatEl("priya").style.animation).toContain("seat-drop");
      r.rerender(props(pair, ["dana", "marcus"]));
    }
    // Back on a reconnect: nothing joined, so nothing may be falling.
    r.rerender(props(trio, ["dana", "marcus", "priya"], "reconnecting"));
    expect(seatEl("priya").style.animation).toBe("");
  });

  it("does not animate the room back in after a reconnect", () => {
    const { arrive } = joinable();
    arrive(["dana", "marcus"], { status: "reconnecting" as const });
    arrive(three, { status: "live" as const });
    for (const id of three) expect(seatEl(id).style.animation).toBe("");
  });
});

describe("the kick", () => {
  const seatedTrio = [dana, marcus, priya];

  /** Layout, which jsdom has none of: enough for the boot to have somewhere to swing. */
  function withLayout() {
    const rect = (el: Element): DOMRect => {
      const seat = el.closest?.("[data-seat-user]") as HTMLElement | null;
      const i = seat ? seatedTrio.findIndex((p) => p.userId === seat.dataset.seatUser) : -1;
      const left = 300 + Math.max(0, i) * 86;
      const box =
        el.hasAttribute?.("data-avatar") || el.querySelector?.("[data-avatar]") === null
          ? { left: left + 13, top: 210, width: 48, height: 48 }
          : { left, top: 200, width: 74, height: 150 };
      if ((el as HTMLElement).dataset?.testid === "kick-layer" || el === document.body) {
        return { left: 0, top: 100, width: 1280, height: 400, right: 1280, bottom: 500, x: 0, y: 100, toJSON: () => ({}) } as DOMRect;
      }
      return {
        ...box,
        right: box.left + box.width,
        bottom: box.top + box.height,
        x: box.left,
        y: box.top,
        toJSON: () => ({}),
      } as DOMRect;
    };
    return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      return rect(this);
    });
  }

  function kickable(over: Partial<Parameters<typeof Table>[0]> = {}) {
    const ui = (kicked: { userId: string; seq: number } | null) => (
      <Table
        seated={seatedTrio}
        spectators={[]}
        online={new Set(["dana", "marcus", "priya"])}
        votedUserIds={[]}
        votes={new Map()}
        revealed={false}
        consensus={false}
        facilitatorId="dana"
        meId="dana"
        kicked={kicked}
        {...over}
      />
    );
    const r = render(ui(null));
    return { ...r, boot: () => r.rerender(ui({ userId: "priya", seq: 1 })) };
  }

  const layer = () => screen.getByTestId("kick-layer");
  const seatOf = (id: string) => document.querySelector(`[data-seat-user="${id}"]`);

  it("offers a remove control on every seat but your own, only when it is given one", () => {
    render(
      <Table
        seated={seatedTrio}
        spectators={[]}
        online={new Set(["dana", "marcus", "priya"])}
        votedUserIds={[]}
        votes={new Map()}
        revealed={false}
        consensus={false}
        facilitatorId="dana"
        meId="dana"
        onRemove={() => {}}
      />,
    );
    expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Remove Dana Whitfield" })).toBeNull();
  });

  it("offers none at all without one", () => {
    kickable();
    expect(screen.queryAllByRole("button", { name: /^Remove / })).toHaveLength(0);
  });

  it("sounds the boot's contact, and cancels it on unmount", () => {
    const rects = withLayout();
    const cancel = vi.fn();
    const hits = vi.spyOn(notificationAudio, "hits").mockReturnValue(cancel);
    try {
      const { boot, unmount } = kickable();
      boot();
      expect(hits).toHaveBeenCalledOnce();
      const [landed] = hits.mock.calls[0][0];
      expect(landed.emoji).toBe("🥾");
      expect(landed.atMs).toBeGreaterThan(0);
      unmount();
      expect(cancel).toHaveBeenCalled();
    } finally {
      rects.mockRestore();
      hits.mockRestore();
    }
  });

  it("holds the seat in the row until the launch is off screen, then closes it", () => {
    vi.useFakeTimers();
    const rects = withLayout();
    try {
      const { boot } = kickable();
      boot();
      // The boot is beside the seat before anything moves, and it is the only
      // thing in the overlay until it connects.
      expect(layer().textContent).toContain("🥾");
      expect(seatOf("priya")).not.toBeNull();

      // Contact: the seat is cloned into the overlay and held, invisible, in
      // the row. The row must NOT have closed.
      act(() => vi.advanceTimersByTime(400));
      expect(layer().querySelector("[aria-hidden='true'] [data-seat-name]")).not.toBeNull();
      expect(seatOf("priya")).not.toBeNull();

      // And once it is gone, the row closes.
      act(() => vi.advanceTimersByTime(4000));
      expect(seatOf("priya")).toBeNull();
    } finally {
      rects.mockRestore();
      vi.useRealTimers();
    }
  });

  // Observed in a browser: the server drops the kicked person from the roster,
  // and that envelope landed before the boot connected. The row closed at
  // once and the boot swung at an empty gap.
  it("holds the seat even when the roster drops the victim before contact", () => {
    vi.useFakeTimers();
    const rects = withLayout();
    try {
      const { boot, rerender } = kickable();
      boot();
      const without = (
        <Table
          seated={[dana, marcus]}
          spectators={[]}
          online={new Set(["dana", "marcus"])}
          votedUserIds={[]}
          votes={new Map()}
          revealed={false}
          consensus={false}
          facilitatorId="dana"
          meId="dana"
          kicked={{ userId: "priya", seq: 1 }}
        />
      );
      rerender(without);
      expect(seatOf("priya")).not.toBeNull();
      act(() => vi.advanceTimersByTime(400));
      expect(seatOf("priya")).not.toBeNull();

      act(() => vi.advanceTimersByTime(4000));
      rerender(without);
      expect(seatOf("priya")).toBeNull();
    } finally {
      rects.mockRestore();
      vi.useRealTimers();
    }
  });

  // Observed in a browser: the glyph held its last frame for the best part of
  // a second, because the overlay was only emptied once the SEAT had left.
  it("takes the boot out on its own schedule, while the seat is still flying", () => {
    vi.useFakeTimers();
    const rects = withLayout();
    try {
      const { boot } = kickable();
      boot();
      expect(layer().textContent).toContain("🥾");

      // Past the boot's own ending, but before the seat is gone.
      act(() => vi.advanceTimersByTime(720));
      expect(layer().textContent).not.toContain("🥾");
      // The seat's flight and the row's reflow are untouched by that.
      expect(layer().querySelector("[aria-hidden='true'] [data-seat-name]")).not.toBeNull();
      expect(seatOf("priya")).not.toBeNull();
    } finally {
      rects.mockRestore();
      vi.useRealTimers();
    }
  });

  it("leaves no stray glyph when there is no geometry to swing through", () => {
    // jsdom's own rects: every one of them zero, so the swing has no arc.
    vi.useFakeTimers();
    try {
      const { boot } = kickable();
      boot();
      expect(layer().childElementCount).toBe(0);
      // The row still closes — a removal nobody could animate is still a removal.
      expect(seatOf("priya")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes the seat outright under prefers-reduced-motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const rects = withLayout();
    const raf = vi.spyOn(globalThis, "requestAnimationFrame");
    try {
      const { boot } = kickable();
      boot();
      expect(seatOf("priya")).toBeNull();
      expect(layer().childElementCount).toBe(0);
      expect(raf).not.toHaveBeenCalled();
    } finally {
      rects.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  // Observed in a browser: the roster delta holds its last value while
  // nothing changes, so pruning the departed against `joined` put a seat that
  // had joined a moment earlier straight back into the row the instant it was
  // kicked.
  it("stays gone when the same person had only just joined", () => {
    const ui = (online: string[], kicked: { userId: string; seq: number } | null) => (
      <Table
        seated={seatedTrio}
        spectators={[]}
        online={new Set(online)}
        votedUserIds={[]}
        votes={new Map()}
        revealed={false}
        consensus={false}
        facilitatorId="dana"
        meId="dana"
        kicked={kicked}
      />
    );
    const r = render(ui(["dana", "marcus"], null));
    r.rerender(ui(["dana", "marcus", "priya"], null)); // priya arrives
    r.rerender(ui(["dana", "marcus", "priya"], { userId: "priya", seq: 1 }));
    expect(seatOf("priya")).toBeNull();
    // And a frame that changes nothing must not bring her back either.
    r.rerender(ui(["dana", "marcus"], { userId: "priya", seq: 1 }));
    expect(seatOf("priya")).toBeNull();
  });

  it("gives the seat back when they come around again", () => {
    const ui = (online: string[], kicked: { userId: string; seq: number } | null) => (
      <Table
        seated={seatedTrio}
        spectators={[]}
        online={new Set(online)}
        votedUserIds={[]}
        votes={new Map()}
        revealed={false}
        consensus={false}
        facilitatorId="dana"
        meId="dana"
        kicked={kicked}
      />
    );
    const r = render(ui(["dana", "marcus", "priya"], null));
    r.rerender(ui(["dana", "marcus", "priya"], { userId: "priya", seq: 1 }));
    expect(seatOf("priya")).toBeNull();
    r.rerender(ui(["dana", "marcus"], { userId: "priya", seq: 1 })); // presence catches up
    expect(seatOf("priya")).toBeNull();
    r.rerender(ui(["dana", "marcus", "priya"], { userId: "priya", seq: 1 })); // she walks back in
    expect(seatOf("priya")).not.toBeNull();
  });

  // Issue #462's last criterion: a removal arriving mid pile-on or mid drop-in
  // strands neither. Asserting the two overlay NODES differ never renders a
  // pile-on at all, so it cannot see stranding — these run one and watch it
  // survive a kick landing on somebody else's seat.
  // jsdom implements no WAAPI at all, so the adapter's feature detection makes
  // both animations no-op there. A stand-in gives the test something to watch:
  // whose animation was started, and whether anything canceled it.
  function recordAnimations() {
    const seen: { el: Element; canceled: boolean }[] = [];
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = "animate" in proto;
    const previous = proto.animate;
    proto.animate = function (this: Element) {
      const rec = { el: this, canceled: false };
      seen.push(rec);
      return {
        cancel: () => {
          rec.canceled = true;
        },
        finish: () => {},
      } as unknown as Animation;
    };
    const restore = () => {
      if (had) proto.animate = previous;
      else delete proto.animate;
    };
    return { seen, restore };
  }

  it("strands no pile-on that is already in flight", () => {
    vi.useFakeTimers();
    const rects = withLayout();
    const { seen, restore } = recordAnimations();
    try {
      // Priya is the lone dissenter, so the room throws at her seat. Four
      // voters, which is the fewest a pile-on fires for.
      const quartet = [...seatedTrio, makePerson({ userId: "quinn", name: "Quinn Alder" })];
      const ui = (kicked: { userId: string; seq: number } | null, revealed = true) => (
        <Table
          seated={quartet}
          spectators={[]}
          online={new Set(["dana", "marcus", "priya", "quinn"])}
          votedUserIds={["dana", "marcus", "priya", "quinn"]}
          votes={new Map([["dana", "5"], ["marcus", "5"], ["quinn", "5"], ["priya", "13"]])}
          revealed={revealed}
          consensus={false}
          facilitatorId="dana"
          meId="dana"
          kicked={kicked}
        />
      );
      const r = render(ui(null, false));
      r.rerender(ui(null));
      const pileon = screen.getByTestId("pileon-layer");
      const before = pileon.children.length;
      expect(before).toBeGreaterThan(0);
      const inFlight = seen.filter((a) => pileon.contains(a.el));
      expect(inFlight.length).toBe(before);

      // ...let the throw partially run, then remove somebody else mid-flight.
      act(() => vi.advanceTimersByTime(120));
      r.rerender(ui({ userId: "marcus", seq: 1 }));

      // The boot is in the air and the seat is still leaving, and the pile-on
      // holds exactly what it held: nothing of the kick's was added to it, and
      // nothing of its own was taken away or canceled.
      act(() => vi.advanceTimersByTime(400));
      expect(pileon.children.length).toBe(before);
      expect(inFlight.filter((a) => a.canceled)).toHaveLength(0);
      expect(inFlight.every((a) => pileon.contains(a.el))).toBe(true);
    } finally {
      restore();
      rects.mockRestore();
      vi.useRealTimers();
    }
  });

  it("strands no drop-in that is still falling", () => {
    vi.useFakeTimers();
    const rects = withLayout();
    const { seen, restore } = recordAnimations();
    try {
      const ui = (presence: string[], kicked: { userId: string; seq: number } | null) => (
        <Table
          seated={seatedTrio}
          spectators={[]}
          online={new Set(presence)}
          status="live"
          votedUserIds={[]}
          votes={new Map()}
          revealed={false}
          consensus={false}
          facilitatorId="dana"
          meId="dana"
          kicked={kicked}
        />
      );
      const r = render(ui(["dana", "marcus"], null));
      // Priya walks in and is still falling...
      r.rerender(ui(["dana", "marcus", "priya"], null));
      const falling = () => document.querySelector<HTMLElement>('[data-seat-user="priya"]')!;
      const drop = falling().style.animation;
      const distance = falling().style.getPropertyValue("--drop-d");
      expect(drop).toContain("seat-drop");
      expect(distance).not.toBe("");

      // ...when Marcus is removed out from under her.
      act(() => vi.advanceTimersByTime(60));
      r.rerender(ui(["dana", "marcus", "priya"], { userId: "marcus", seq: 1 }));
      act(() => vi.advanceTimersByTime(400));

      // Her fall is untouched: the same animation, from the same distance, not
      // restarted and not canceled.
      expect(falling().style.animation).toBe(drop);
      expect(falling().style.getPropertyValue("--drop-d")).toBe(distance);
      expect(seen.filter((a) => a.el === falling() && a.canceled)).toHaveLength(0);
    } finally {
      restore();
      rects.mockRestore();
      vi.useRealTimers();
    }
  });

  it("keeps the pile-on's overlay to itself", () => {
    // Two layers, not one: a kick landing mid-pile-on tears down its own
    // overlay when it is done, and must not empty the other's.
    kickable();
    expect(screen.getByTestId("pileon-layer")).not.toBe(screen.getByTestId("kick-layer"));
  });
});

describe("tumbleweed", () => {
  const at = (votedUserIds: string[], antics = true) => (
    <Table seated={[dana]} spectators={[]} online={new Set(["dana"])} votedUserIds={votedUserIds} votes={new Map()} revealed={false} consensus={false} facilitatorId="dana" meId="dana" antics={antics} roundVersion={3} />
  );

  it("rolls in after the table sits empty, and is not pulled when the first vote lands", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(at([]));
      act(() => {
        vi.advanceTimersByTime(7999);
      });
      expect(screen.queryByTestId("tumbleweed")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByTestId("tumbleweed")).toBeTruthy();
      rerender(at(["dana"]));
      expect(screen.getByTestId("tumbleweed")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never rolls with antics off", () => {
    vi.useFakeTimers();
    try {
      render(at([], false));
      act(() => {
        vi.advanceTimersByTime(20000);
      });
      expect(screen.queryByTestId("tumbleweed")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never rolls under prefers-reduced-motion", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      render(at([]));
      act(() => {
        vi.advanceTimersByTime(20000);
      });
      expect(screen.queryByTestId("tumbleweed")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe("gravity cards", () => {
  const deck = ["1", "2", "3", "5", "8", "13", "?", "coffee"];
  const at = (antics: boolean, revealed = true) => (
    <Table seated={[dana]} spectators={[]} online={new Set(["dana"])} votedUserIds={["dana"]} votes={new Map([["dana", "13"]])} revealed={revealed} consensus={false} facilitatorId="dana" meId="dana" antics={antics} roundVersion={3} deck={deck} />
  );
  const slot = () => (screen.getByRole("img", { name: /voted/ }).closest("[data-seat-slot]") as HTMLElement).style.top;
  const reducedMotion = () =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));

  it("rests the top card 14px down under reduced motion", () => {
    reducedMotion();
    try {
      render(at(true));
      expect(slot()).toBe("14px");
      expect(screen.getByTestId("felt-dent")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("drops the top card to rest 14px down after the reveal settles", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(at(true, false));
      rerender(at(true));
      // The settle timer, then the frames it starts.
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(slot()).toBe("14px");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sinks nothing with antics off", () => {
    reducedMotion();
    try {
      render(at(false));
      expect(slot()).toBe("");
      expect(screen.queryByTestId("felt-dent")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sinks nothing before the reveal", () => {
    reducedMotion();
    try {
      render(at(true, false));
      expect(slot()).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("your seat on a phone", () => {
  it("comes first however the roster sorts, so the hand never covers it", () => {
    renderTable({ meId: "priya" });
    const seats = [...document.querySelectorAll("[data-seat-user]")];
    expect(seats.map((s) => s.getAttribute("data-seat-user"))).toEqual(["dana", "marcus", "priya"]);
    expect(seats[2].className.split(/\s+/)).toContain("max-[760px]:order-first");
    expect(seats.slice(0, 2).some((s) => s.className.includes("order-first"))).toBe(false);
  });
});
