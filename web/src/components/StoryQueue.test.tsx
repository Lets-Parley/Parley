import { describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoryQueue } from "./StoryQueue";
import { renderApp } from "../test/render";
import type { Story } from "../lib/api";

const stories = [
  { id: "s1", title: "Set up CI", ref: "P-1", position: 1, estimate: null },
  { id: "s2", title: "Ship the deck", ref: "P-2", position: 2, estimate: null },
  { id: "s3", title: "Retire the cron", ref: "P-3", position: 3, estimate: "5" },
] as unknown as Story[];

function renderQueue() {
  renderApp(
    <StoryQueue
      sessionId="sess-1"
      stories={stories}
      currentStoryId={null}
      leadDeal
      isFacilitator
      onQuickRound={vi.fn()}
      fail={null}
      onFail={vi.fn()}
      onDismiss={vi.fn()}
    />,
  );
}

describe("StoryQueue add flow", () => {
  it("keeps an open draft but pauses both writes until the room reconnects", async () => {
    const onQuickRound = vi.fn();
    const queue = (paused: boolean) => (
      <StoryQueue sessionId="sess-1" stories={stories} currentStoryId={null} isFacilitator
        paused={paused} onQuickRound={onQuickRound} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />
    );
    const { rerender } = renderApp(queue(false));
    await userEvent.click(screen.getByRole("button", { name: "Add story" }));
    await userEvent.type(screen.getByLabelText("Story title"), "Draft");
    rerender(queue(true));
    const dialog = within(screen.getByRole("dialog"));
    const add = dialog.getByRole("button", { name: "Add to queue" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await userEvent.click(dialog.getByRole("button", { name: "Add and deal" }));
    expect(onQuickRound).not.toHaveBeenCalled();
    expect(dialog.getByText(/Reconnecting/)).toBeTruthy();
    rerender(queue(false));
    expect(add.disabled).toBe(false);
    expect(dialog.getByDisplayValue("Draft")).toBeTruthy();
  });

  it("retains the story draft and explains a failed submission inside the composer", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "network unavailable" }), { status: 500 }));
    renderQueue();
    await userEvent.click(screen.getByRole("button", { name: "Add story" }));
    await userEvent.type(screen.getByLabelText("Story title"), "Keep this story");
    await userEvent.type(screen.getByLabelText("Notes or link"), "Keep these notes");
    await userEvent.click(screen.getByRole("button", { name: "Add to queue" }));
    await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("network unavailable"));
    expect((screen.getByLabelText("Story title") as HTMLInputElement).value).toBe("Keep this story");
    expect((screen.getByLabelText("Notes or link") as HTMLInputElement).value).toBe("Keep these notes");
    fetchSpy.mockRestore();
  });
  it("offers one way in, not an ad-hoc button and a ticket button", () => {
    renderQueue();
    expect(screen.getByRole("button", { name: "Add story" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "+ Ad hoc" })).toBeNull();
    expect(screen.queryByRole("button", { name: "+ Ticket" })).toBeNull();
  });

  it("labels every field in the dialog, not only by placeholder", async () => {
    renderQueue();
    await userEvent.click(screen.getByRole("button", { name: "Add story" }));
    const ticket = screen.getByLabelText("Ticket ID (optional)") as HTMLInputElement;
    expect(ticket.placeholder.length).toBeLessThanOrEqual(12);
    expect(screen.getByLabelText("Story title")).toBeTruthy();
    expect(screen.getByLabelText("Notes or link")).toBeTruthy();
  });

  it("keeps the ad-hoc round one click inside the dialog", async () => {
    const onQuickRound = vi.fn();
    renderApp(
      <StoryQueue sessionId="sess-1" stories={stories} currentStoryId={null} isFacilitator
        onQuickRound={onQuickRound} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add story" }));
    await userEvent.click(screen.getByRole("button", { name: "Start an ad hoc round" }));
    expect(onQuickRound).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("StoryQueue deal primary", () => {
  it("leads with the next story to deal when nothing is on the table", () => {
    renderQueue();
    const deals = [...document.querySelectorAll("[data-queue-deal]")];
    expect(deals.map((b) => [b.getAttribute("aria-label"), b.classList.contains("tt-btn-piece")])).toEqual([
      ["Deal Set up CI", true],
      ["Deal Ship the deck", false],
    ]);
  });

  it("leaves every Deal quiet while a story is on the table", () => {
    renderApp(
      <StoryQueue sessionId="sess-1" stories={stories} currentStoryId="s1" isFacilitator
        onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(document.querySelectorAll("[data-queue-deal].tt-btn-piece")).toHaveLength(0);
  });
});

it("sets a split's label words in Geist and only its ticket ref in mono", () => {
  const split = [
    { id: "p", title: "Checkout redesign", ref: "PAR-150", position: 1, estimate: null, planningRole: "planning" },
    { id: "a", title: "Cart API", ref: "", position: 2, estimate: null, parentId: "p", planningRole: "planning" },
  ] as unknown as Story[];
  renderApp(
    <StoryQueue sessionId="sess-1" stories={split} allStories={split} currentStoryId={null} isFacilitator
      onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
  );
  const label = screen.getByText(/· splitting/);
  expect(label.closest(".font-mono")).toBeNull();
  expect(within(label).getByText("PAR-150").className).toContain("font-mono");
});

it("marks the current story in ink, never marigold, in the list and in a split", () => {
  const list = [
    { id: "p", title: "Checkout redesign", ref: "PAR-150", position: 1, estimate: null, planningRole: "planning" },
    { id: "a", title: "Cart API", ref: "", position: 2, estimate: null, parentId: "p", planningRole: "planning" },
    { id: "s1", title: "Set up CI", ref: "P-1", position: 3, estimate: null },
    { id: "s3", title: "Retire the cron", ref: "P-3", position: 4, estimate: "5" },
  ] as unknown as Story[];
  for (const current of ["a", "s1"]) {
    const { unmount } = renderApp(
      <StoryQueue sessionId="sess-1" stories={list} allStories={list} currentStoryId={current} isFacilitator
        onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
    );
    const html = document.body.innerHTML;
    expect(html).not.toContain("--tt-signal");
    // The agreed estimate is ink on a card, not the old Maritime purple.
    expect(html).not.toMatch(/\b(border|text)-settled\b/);
    unmount();
  }
});

describe("StoryQueue progress", () => {
  it("says how far the queue has come and what it is worth", () => {
    renderQueue();
    expect(document.querySelector("[data-queue-meta] p")!.textContent).toBe("1 of 3 estimated5 points so far");
  });

  it("drops \"so far\" and still says to go once the room has ended", () => {
    renderApp(
      <StoryQueue sessionId="sess-1" stories={stories} currentStoryId={null} ended isFacilitator={false}
        onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(document.querySelector("[data-queue-meta] p")!.textContent).toBe("1 of 3 estimated5 points");
    expect(screen.getByRole("img", { name: "1 estimated, 2 to go" })).toBeTruthy();
    expect(document.querySelector("[data-seg-legend]")!.textContent).toBe("EstimatedTo go");
  });

  it("leaves points out when an estimate is not a number", () => {
    renderApp(
      <StoryQueue sessionId="sess-1" stories={[{ ...stories[0], estimate: "M" }, stories[1]] as Story[]}
        currentStoryId={null} isFacilitator onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(document.querySelector("[data-queue-meta] p")!.textContent).toBe("1 of 2 estimated");
  });

  it("shows zero points for a settled story when other estimates are excluded", () => {
    const list: Story[] = [
      { ...stories[0], estimate: "0" },
      { ...stories[1], estimate: "5", planningRole: "proposed" },
      { ...stories[2], estimate: "8", estimateNeedsReview: true },
    ];
    renderApp(
      <StoryQueue sessionId="sess-1" stories={list} currentStoryId={null} isFacilitator={false}
        onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(document.querySelector("[data-queue-meta] p")?.textContent).toBe("1 of 2 estimated0 points so far");
  });

  it("marks a story that was dealt and left, but not one never dealt or the current one", () => {
    const list = [
      { ...stories[0], status: "voting" },
      { ...stories[1], status: "pending" },
      { ...stories[2], id: "s4", ref: "P-4", title: "On the table", estimate: null, status: "voting" },
    ] as unknown as Story[];
    renderApp(
      <StoryQueue sessionId="sess-1" stories={list} currentStoryId="s4" isFacilitator
        onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(within(screen.getByText("Set up CI").closest("li")!).getByText("Not estimated")).toBeTruthy();
    expect(within(screen.getByTitle("On the table").closest("li")!).queryByText("Not estimated")).toBeNull();
    // A row that has had its turn is not reordered (prototype `movable`).
    expect(screen.queryByRole("button", { name: "Reorder Set up CI" })).toBeNull();
    // An icon with a name and a tip, not the word on every row.
    const reorder = screen.getByRole("button", { name: "Reorder On the table" });
    expect(reorder.textContent).toBe("");
    expect(reorder.getAttribute("data-tip")).toBe("Reorder");
  });

  it("offers no reorder on an estimated story", () => {
    renderQueue();
    const estimated = stories.find((s) => s.estimate)!;
    expect(screen.queryByRole("button", { name: `Reorder ${estimated.title}` })).toBeNull();
  });
});

describe("StoryQueue titles", () => {
  it("wraps a long title over two lines and keeps the whole of it as the tooltip", () => {
    renderQueue();
    const title = screen.getByText("Set up CI");
    expect(title.className).toContain("line-clamp-2");
    expect(title.className).not.toContain("truncate");
    expect(title.getAttribute("title")).toBe("Set up CI");
  });

  it("widens the rail on a wide screen", () => {
    renderQueue();
    expect(screen.getByRole("complementary", { name: /Story queue/ }).className).toContain("min-[1100px]:w-[340px]");
  });
});

describe("StoryQueue", () => {
  it("labels the queue landmark with its own heading", () => {
    renderQueue();
    expect(screen.getByRole("complementary", { name: /Story queue/ })).toBeTruthy();
  });

  it("gives every Deal button a distinct accessible name", () => {
    renderQueue();
    expect(screen.getByRole("button", { name: "Deal Set up CI" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deal Ship the deck" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Deal" })).toBeNull();
  });

  it("reveals reorder controls only for the chosen story", async () => {
    renderQueue();
    expect(screen.queryByRole("button", { name: "Move Set up CI up" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reorder Set up CI" }));
    const up = screen.getByRole("button", { name: "Move Set up CI up" });
    expect(up.className).toContain("touch-hit");
    expect(screen.queryByRole("button", { name: "Move Ship the deck up" })).toBeNull();
  });

  it("moves a story directly to a selected queue position", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    renderQueue();
    await userEvent.click(screen.getByRole("button", { name: "Reorder Set up CI" }));
    await userEvent.selectOptions(screen.getByLabelText("Move Set up CI to position"), "2");
    const [path, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/story");
    expect(JSON.parse(init.body as string)).toMatchObject({ storyId: "s1", position: 4 });
    fetchSpy.mockRestore();
  });

  it("gives the agreed-estimate chip a real accessible name", () => {
    renderQueue();
    expect(screen.getByRole("img", { name: "Agreed estimate 5" })).toBeTruthy();
  });

  it("falls back to the ticket ref when a story has no title", () => {
    renderApp(
      <StoryQueue
        sessionId="sess-1"
        stories={[{ id: "s9", title: "", ref: "PAR-142", position: 1, estimate: null }] as unknown as Story[]}
        currentStoryId={null}
        isFacilitator
        onQuickRound={vi.fn()}
        fail={null}
        onFail={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Deal PAR-142" })).toBeTruthy();
  });

  it("sets the ad hoc label in sans, keeping mono for real ticket refs", () => {
    renderApp(
      <StoryQueue
        sessionId="sess-1"
        stories={[{ id: "s8", title: "Quick one", ref: "", position: 1, estimate: null }, ...stories] as unknown as Story[]}
        currentStoryId={null}
        isFacilitator
        onQuickRound={vi.fn()}
        fail={null}
        onFail={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByText("ad hoc").className).not.toMatch(/font-mono/);
    expect(screen.getByText("P-1").className).toMatch(/font-mono/);
  });

  it("enables the composer submit when only the ticket ref is filled in", async () => {
    renderQueue();
    await userEvent.click(screen.getByRole("button", { name: "Add story" }));
    const submit = screen.getByRole("button", { name: "Add to queue" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Ticket ID (optional)"), "PAR-142");
    expect(submit.disabled).toBe(false);
  });

  it("adds a ref-only ticket to the queue", async () => {
    // The submit guard is behavior, not an attribute: a ref with no title has
    // to actually reach the server. Asserting on `disabled` alone leaves the
    // guard free to be an && and nobody notices.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    renderQueue();
    await userEvent.click(screen.getByRole("button", { name: "Add story" }));
    await userEvent.type(screen.getByLabelText("Ticket ID (optional)"), "PAR-142");
    await userEvent.click(screen.getByRole("button", { name: "Add to queue" }));

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [path, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/stories");
    expect(JSON.parse(init.body as string)).toMatchObject({ ref: "PAR-142", title: "" });
    fetchSpy.mockRestore();
  });

  it("keeps a failed queue action's reason inside the queue, dismissable", async () => {
    // It used to be routed up to one shared line between the results panel and
    // the hand — a different column from the button that failed.
    const onDismiss = vi.fn();
    const retry = vi.fn().mockResolvedValue(undefined);
    renderApp(
      <StoryQueue
        sessionId="sess-1"
        stories={stories}
        currentStoryId={null}
        isFacilitator
        onQuickRound={vi.fn()}
        fail={{ msg: "Could not deal that story.", retry }}
        onFail={vi.fn()}
        onDismiss={onDismiss}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("Could not deal that story.")).toBeTruthy();
    expect(screen.getByRole("complementary", { name: /Story queue/ }).contains(alert)).toBe(true);

    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    await userEvent.click(within(alert).getByRole("button", { name: "Dismiss error" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("offers Try again for a real failed Deal, driven through StoryQueue's own run", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ error: "Could not deal that story." }), { status: 500 }));
    let failArgs: [string, (() => Promise<unknown>) | undefined] | null = null;
    renderApp(
      <StoryQueue
        sessionId="sess-1"
        stories={stories}
        currentStoryId={null}
        isFacilitator
        onQuickRound={vi.fn()}
        fail={null}
        onFail={(msg, retry) => {
          failArgs = [msg, retry];
        }}
        onDismiss={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Deal Set up CI" }));
    expect(failArgs).not.toBeNull();
    const [msg, retry] = failArgs!;
    expect(msg).toBe("Could not deal that story.");
    expect(retry).toBeTypeOf("function");
    fetchSpy.mockRestore();
  });

  it("does not offer Try again for a failed ticket creation, since retrying can duplicate it", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ error: "Could not add the ticket." }), { status: 500 }));
    let failArgs: [string, (() => Promise<unknown>) | undefined] | null = null;
    renderApp(
      <StoryQueue
        sessionId="sess-1"
        stories={stories}
        currentStoryId={null}
        isFacilitator
        onQuickRound={vi.fn()}
        fail={null}
        onFail={(msg, retry) => {
          failArgs = [msg, retry];
        }}
        onDismiss={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add story" }));
    await userEvent.type(screen.getByLabelText("Ticket ID (optional)"), "PAR-142");
    await userEvent.click(screen.getByRole("button", { name: "Add to queue" }));

    expect(failArgs).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain("Could not add the ticket.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("keeps brass off the agreed-estimate chip", () => {
    // Brass means authority — the facilitator, and only the facilitator. An
    // agreed estimate is a decision at rest: ink on a card.
    renderQueue();
    const chip = screen.getByRole("img", { name: /Agreed estimate/ });
    expect(chip.className).toContain("border-(color:--tt-ink)");
    expect(chip.className).not.toContain("brass");
  });

  describe("a story whose drafts are set aside", () => {
    const parkedParent = { id: "p", title: "Checkout redesign", ref: "PAR-150", position: 1, estimate: null, planningRole: "planning", draftsParked: true };
    const everyStory = [
      parkedParent,
      { id: "a", title: "Cart API", ref: "", position: 2, estimate: null, parentId: "p", planningRole: "proposed" },
      { id: "b", title: "Payment form", ref: "", position: 3, estimate: null, parentId: "p", planningRole: "proposed" },
      { id: "gone", title: "Dropped", ref: "", position: 4, estimate: null, parentId: "p", planningRole: "proposed", removedAt: "2026-10-10" },
    ] as unknown as Story[];
    function renderParked(isFacilitator: boolean, onContinueSplit = vi.fn(), onDeal = vi.fn()) {
      renderApp(
        <StoryQueue
          sessionId="sess-1"
          stories={[parkedParent] as unknown as Story[]}
          allStories={everyStory}
          currentStoryId={null}
          isFacilitator={isFacilitator}
          onQuickRound={vi.fn()}
          onDeal={onDeal}
          onContinueSplit={onContinueSplit}
          fail={null}
          onFail={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
      return { onContinueSplit, onDeal };
    }

    it("does nothing at all while paused, by click or by key, on every write control", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
      const onContinueSplit = vi.fn();
      const other = { id: "o", title: "Ship the deck", ref: "", position: 5, estimate: null };
      renderApp(
        <StoryQueue
          sessionId="sess-1"
          stories={[parkedParent, other] as unknown as Story[]}
          allStories={[...everyStory, other] as unknown as Story[]}
          currentStoryId={null}
          isFacilitator
          paused
          onQuickRound={vi.fn()}
          onContinueSplit={onContinueSplit}
          fail={null}
          onFail={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
      const queue = screen.getByRole("complementary", { name: /Story queue/ });
      const names = ["Add story", "Deal Checkout redesign", "Deal Ship the deck", "Reorder Ship the deck", "Continue splitting Checkout redesign, 2 draft stories"];
      for (const name of names) {
        const b = within(queue).getByRole("button", { name });
        expect(`${name}:${b.getAttribute("aria-disabled")}`).toBe(`${name}:true`);
        await userEvent.click(b);
        b.focus();
        await userEvent.keyboard("{Enter}");
        await userEvent.keyboard(" ");
      }
      expect(onContinueSplit.mock.calls.length).toBe(0);
      expect(fetchSpy.mock.calls.length).toBe(0);
      expect(screen.queryByRole("dialog") === null).toBe(true);
    });

    it("reads as an ordinary story with a quiet way back to its drafts for the facilitator", async () => {
      const { onContinueSplit, onDeal } = renderParked(true);
      const queue = screen.getByRole("complementary", { name: /Story queue/ });
      expect(within(queue).queryByText(/splitting/i)).toBeNull();
      expect(within(queue).queryByText(/not counted until the split/)).toBeNull();
      expect(within(queue).queryByRole("button", { name: /Show the split/ })).toBeNull();
      await userEvent.click(within(queue).getByRole("button", { name: "Deal Checkout redesign" }));
      expect(onDeal).toHaveBeenCalledWith(parkedParent);
      const drafts = within(queue).getByRole("button", { name: "Continue splitting Checkout redesign, 2 draft stories" });
      expect(drafts.textContent).toBe("2 draft stories");
      await userEvent.click(drafts);
      expect(onContinueSplit).toHaveBeenCalledWith(parkedParent);
    });

    it("can always be dealt from the queue, also when its estimate needs review", async () => {
      const reviewed = { ...parkedParent, estimate: "16", estimateProvenance: "story-total", estimateNeedsReview: true, splitRevision: 7 };
      const onDeal = vi.fn();
      renderApp(
        <StoryQueue
          sessionId="sess-1"
          stories={[reviewed] as unknown as Story[]}
          allStories={[reviewed, ...everyStory.slice(1)] as unknown as Story[]}
          currentStoryId={null}
          isFacilitator
          onQuickRound={vi.fn()}
          onDeal={onDeal}
          onContinueSplit={vi.fn()}
          fail={null}
          onFail={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
      const queue = screen.getByRole("complementary", { name: /Story queue/ });
      expect(within(queue).getByText("Needs review · previous 16")).toBeTruthy();
      const deal = within(queue).getByRole("button", { name: "Deal Checkout redesign" });
      expect(deal.hasAttribute("data-queue-deal")).toBe(true);
      await userEvent.click(deal);
      expect(onDeal).toHaveBeenCalledWith(reviewed);
    });

    it("shows a participant the count and nothing to press", () => {
      renderParked(false);
      const queue = screen.getByRole("complementary", { name: /Story queue/ });
      expect(within(queue).getByText("2 draft stories")).toBeTruthy();
      expect(within(queue).queryByRole("button", { name: /draft stor/ })).toBeNull();
      expect(within(queue).queryByText(/splitting/i)).toBeNull();
    });

    it("keeps today's wording for a split that is being drafted and was never set aside", () => {
      renderApp(
        <StoryQueue
          sessionId="sess-1"
          stories={[{ ...parkedParent, draftsParked: false }] as unknown as Story[]}
          allStories={[{ ...parkedParent, draftsParked: false }, ...everyStory.slice(1)] as unknown as Story[]}
          currentStoryId={null}
          isFacilitator
          onQuickRound={vi.fn()}
          fail={null}
          onFail={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
      expect(screen.getByText(/· splitting/).textContent).toBe("PAR-150 · splitting");
      expect(screen.getByText("2 drafted · not counted until the split")).toBeTruthy();
    });

    it("shows a story whose drafts were all discarded as an ordinary row, with a quiet way to its removed stories for the facilitator alone", async () => {
      const canceled = { ...parkedParent, draftsParked: false };
      const discarded = everyStory.slice(1).map((story) => ({ ...story, removedAt: "2026-10-10" })) as Story[];
      const onShowSplit = vi.fn();
      const props = {
        sessionId: "sess-1",
        stories: [canceled] as unknown as Story[],
        allStories: [canceled, ...discarded] as unknown as Story[],
        currentStoryId: null,
        onQuickRound: vi.fn(),
        onDeal: vi.fn(),
        onShowSplit,
        fail: null,
        onFail: vi.fn(),
        onDismiss: vi.fn(),
      };
      const seat = renderApp(<StoryQueue {...props} isFacilitator={false} />);
      let queue = screen.getByRole("complementary", { name: /Story queue/ });
      expect(within(queue).queryByText(/splitting|drafted/i)).toBeNull();
      expect(within(queue).queryByRole("button", { name: /removed stor/ })).toBeNull();
      seat.unmount();
      renderApp(<StoryQueue {...props} isFacilitator />);
      queue = screen.getByRole("complementary", { name: /Story queue/ });
      expect(within(queue).queryByText(/splitting|drafted/i)).toBeNull();
      expect(within(queue).getByRole("button", { name: "Deal Checkout redesign" })).toBeTruthy();
      await userEvent.click(within(queue).getByRole("button", { name: "Show the 3 removed stories of Checkout redesign" }));
      expect(onShowSplit).toHaveBeenCalledWith(canceled);
    });

    it("counts a committed split in the same words the split view uses", () => {
      const committed = { ...parkedParent, draftsParked: false, planningRole: "context" };
      const children = [
        { id: "a", title: "Cart API", ref: "", position: 2, estimate: "3", parentId: "p", planningRole: "planning" },
        { id: "b", title: "Payment form", ref: "", position: 3, estimate: "5", estimateNeedsReview: true, parentId: "p", planningRole: "planning" },
        { id: "c", title: "Receipts", ref: "", position: 4, estimate: null, parentId: "p", planningRole: "planning" },
      ];
      renderApp(
        <StoryQueue
          sessionId="sess-1"
          stories={children as unknown as Story[]}
          allStories={[committed, ...children] as unknown as Story[]}
          currentStoryId={null}
          isFacilitator
          onQuickRound={vi.fn()}
          fail={null}
          onFail={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
      expect(screen.getByText("1 estimated, 1 without an estimate, 1 needs review")).toBeTruthy();
    });
  });
});

describe("a committed ticket in the queue", () => {
  const parent = { id: "p", title: "Checkout", ref: "PAR-150", position: 1, estimate: "13", estimateProvenance: "story-total", planningRole: "context", votedUserIds: [] } as unknown as Story;
  const children = [
    { id: "a", title: "Cart", ref: "", position: 2, estimate: "5", parentId: "p", planningRole: "planning", votedUserIds: [] },
    { id: "b", title: "Payment", ref: "", position: 3, estimate: "8", parentId: "p", planningRole: "planning", votedUserIds: [] },
  ] as unknown as Story[];
  function renderCommitted(currentStoryId: string | null, over: Partial<Story> = {}) {
    const ticket = { ...parent, ...over };
    renderApp(
      <StoryQueue sessionId="sess-1" stories={children} allStories={[ticket, ...children]} currentStoryId={currentStoryId} isFacilitator={false} onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
    );
    return screen.getByRole("complementary", { name: /Story queue/ });
  }
  it("shows the ticket's own estimate with where it came from", () => {
    expect(within(renderCommitted(null)).getByText((_, node) => node?.textContent === "Ticket: 13 · Sum of parts")).toBeTruthy();
  });
  it("says so when the total is out of date", () => {
    expect(within(renderCommitted(null, { estimateNeedsReview: true })).getByText((_, node) => node?.textContent === "Ticket: Needs review · previous 13")).toBeTruthy();
  });
  it("says the ticket is on the table when it is the one being estimated", () => {
    expect(within(renderCommitted("p", { estimate: null })).getByText("On the table: Checkout")).toBeTruthy();
  });
});

describe("StoryQueue progress", () => {
  const base = { notes: "", votedUserIds: [] as string[] };
  const four = [
    { ...base, id: "a", ref: "", title: "Half", position: 1, estimate: "½", status: "estimated" as const },
    { ...base, id: "b", ref: "", title: "Three", position: 2, estimate: "3", status: "estimated" as const },
    { ...base, id: "c", ref: "", title: "Left", position: 3, estimate: null, status: "voting" as const },
    { ...base, id: "d", ref: "", title: "Next", position: 4, estimate: null, status: "pending" as const },
  ];

  it("heads the queue in plain sans and counts ½ as half a point", () => {
    renderApp(<StoryQueue sessionId="s" stories={four} currentStoryId={null} isFacilitator={false} onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />);
    const heading = screen.getByRole("heading", { name: "Story queue" });
    expect(heading.className).not.toContain("font-mono");
    expect(heading.className).not.toContain("uppercase");
    expect(screen.getByText("3.5")).toBeTruthy();
    expect(screen.getByRole("img", { name: "2 estimated, 1 not estimated, 1 to go" })).toBeTruthy();
  });

  it("calls a revised split child's estimate needs review, as the summary does, never not dealt", () => {
    const stale = { ...base, id: "e", ref: "", title: "Revised", position: 5, estimate: "5", status: "estimated" as const, estimateNeedsReview: true };
    renderApp(<StoryQueue sessionId="s" stories={[...four, stale]} currentStoryId={null} ended isFacilitator={false} onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByRole("img", { name: "2 estimated, 1 needs review, 1 not estimated, 1 to go" })).toBeTruthy();
    expect(document.querySelector("[data-seg-legend]")!.textContent).toBe("EstimatedNeeds reviewNot estimatedTo go");
  });

  it("says need, not needs, when two estimates need review", () => {
    const stale = (id: string, position: number) => ({ ...base, id, ref: "", title: "Revised " + id, position, estimate: "5", status: "estimated" as const, estimateNeedsReview: true });
    renderApp(<StoryQueue sessionId="s" stories={[...four, stale("e", 5), stale("f", 6)]} currentStoryId={null} ended isFacilitator={false} onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByRole("img", { name: "2 estimated, 2 need review, 1 not estimated, 1 to go" })).toBeTruthy();
  });
});

describe("StoryQueue reorder glide", () => {
  it("glides the rows that moved from where they were drawn, whoever moved them", () => {
    const animate = vi.fn((_frames: Keyframe[], _opts?: unknown) => ({ finished: Promise.resolve(), cancel: vi.fn() }));
    const rect = Element.prototype.getBoundingClientRect;
    const proto = Element.prototype as unknown as { animate?: unknown };
    proto.animate = animate;
    // Each row is 50px tall, drawn at its index in the list.
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const row = (this as HTMLElement).dataset?.flipId;
      const i = row ? [...this.parentElement!.children].indexOf(this) : 0;
      return { top: i * 50, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: i * 50, toJSON() {} } as DOMRect;
    };
    try {
      const props = { sessionId: "s", currentStoryId: null, isFacilitator: true, onQuickRound: vi.fn(), fail: null, onFail: vi.fn(), onDismiss: vi.fn() };
      const { rerender } = renderApp(<StoryQueue {...props} stories={stories} />);
      expect(animate).not.toHaveBeenCalled();
      // Another client moved s3 to the top: s3 rises 100px, s1 and s2 each drop 50px.
      rerender(<StoryQueue {...props} stories={[stories[2], stories[0], stories[1]]} />);
      const els = animate.mock.contexts as HTMLElement[];
      const moved = els.filter((el: HTMLElement) => el.tagName === "LI").map((el: HTMLElement) => el.dataset.flipId);
      expect(moved.sort()).toEqual(["s1", "s2", "s3"]);
      const s3 = animate.mock.calls[els.findIndex((el: HTMLElement) => el.dataset.flipId === "s3")][0];
      expect(s3[0]).toEqual({ transform: "translate(0.0px, 100.0px)" });
      expect(s3[s3.length - 1]).toEqual({ transform: "translate(0.0px, 0.0px)" });
    } finally {
      Element.prototype.getBoundingClientRect = rect;
      delete proto.animate;
    }
  });
});

describe("StoryQueue ended crossfade", () => {
  it("lays the old panel over the new one hidden from assistive tech, inert, and without ids", () => {
    const proto = Element.prototype as unknown as { animate?: unknown };
    proto.animate = vi.fn(() => ({ finished: new Promise(() => {}), cancel: vi.fn() }));
    try {
      const props = { sessionId: "s", stories, currentStoryId: null, isFacilitator: true, onQuickRound: vi.fn(), fail: null, onFail: vi.fn(), onDismiss: vi.fn() };
      const { rerender } = renderApp(<StoryQueue {...props} />);
      rerender(<StoryQueue {...props} ended isFacilitator={false} />);
      const ghost = document.querySelector<HTMLElement>("aside[aria-hidden='true']")!;
      expect(ghost).toBeTruthy();
      expect(ghost.inert).toBe(true);
      expect(ghost.hasAttribute("aria-labelledby")).toBe(false);
      expect(ghost.querySelectorAll("[id]")).toHaveLength(0);
      expect(screen.getAllByRole("complementary")).toHaveLength(1);
    } finally {
      delete proto.animate;
    }
  });
});

describe("StoryQueue relationship work", () => {
  it("keeps order, nested rows and the facilitator's first Deal in a mixed queue", async () => {
    const story = (id: string, overrides: Partial<Story> = {}): Story => ({
      ...stories[0], id, title: id, ref: "", ...overrides,
    });
    const ticket = story("Ticket");
    const draft = story("Draft", { parentId: ticket.id, planningRole: "proposed" });
    const nested = story("Nested row", { parentId: draft.id });
    const current = story("Current row");
    const removed = story("Removed", { parentId: current.id, removedAt: "2026-12-12" });
    const props = {
      sessionId: "sess-1", stories: [current, nested, ticket], allStories: [current, ticket, draft, nested, removed],
      onQuickRound: vi.fn(), onDeal: vi.fn(), onShowSplit: vi.fn(), fail: null, onFail: vi.fn(), onDismiss: vi.fn(),
    };
    const { rerender } = renderApp(<StoryQueue {...props} currentStoryId={current.id} isFacilitator={false} />);
    expect(screen.getAllByRole("listitem").map((row) => row.getAttribute("data-queue-story"))).toEqual([null, current.id, nested.id]);
    expect(screen.getByText("1 drafted · not counted until the split")).toBeTruthy();
    expect(screen.getByText("· current")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Deal / })).toBeNull();

    rerender(<StoryQueue {...props} currentStoryId={null} isFacilitator leadDeal />);
    expect(screen.getByRole("button", { name: "Show the removed story of Current row" })).toBeTruthy();
    const deal = screen.getByRole("button", { name: "Deal Ticket" });
    expect(deal.hasAttribute("data-lead")).toBe(true);
    deal.focus();
    await userEvent.keyboard("{Enter}");
    expect(props.onDeal).toHaveBeenCalledWith(ticket);
    expect(document.activeElement).toBe(deal);
  });

  it.each([100, 500])("visits parent IDs linearly for %i member rows", (size) => {
    let reads = 0;
    const flat: Story[] = Array.from({ length: size }, (_, index) => ({
      ...stories[0], id: `flat-${index}`, title: `Story ${index}`, position: index,
      get parentId() {
        reads += 1;
        return null;
      },
    }));
    renderApp(
      <StoryQueue sessionId="sess-1" stories={flat} currentStoryId={flat[0].id} isFacilitator={false}
        onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(size);
    expect(reads).toBeLessThanOrEqual(20 * size);
  });
});

it.each([undefined, false])("offers Add story and Import only where the queue can grow: canAdd %s", async (canAdd) => {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ connected: true }));
  const { queryClient } = renderApp(
    <StoryQueue sessionId="sess-1" stories={stories} currentStoryId={null} isFacilitator orgSlug="acme" canAdd={canAdd}
      onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />,
  );
  const count = canAdd === false ? 0 : 1;
  // Import waits for the Jira answer, so its absence means nothing until that has arrived.
  await waitFor(() => expect(queryClient.getQueryData(["jira", "acme"])).toEqual({ connected: true }));
  await act(async () => {});
  expect(screen.queryAllByRole("button", { name: "Import from Jira" })).toHaveLength(count);
  expect(screen.queryAllByRole("button", { name: "Add story" })).toHaveLength(count);
  expect(screen.getByRole("button", { name: "Deal Set up CI" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reorder Set up CI" })).toBeTruthy();
  fetchSpy.mockRestore();
});

it("keeps the next draft when a retried creation arrives late", async () => {
  const post = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, {status: 500}))
    .mockResolvedValueOnce(new Response(null, {status: 204}));
  const queue = (rows: Story[]) => <StoryQueue sessionId="sess-1" stories={rows} currentStoryId={null}
    isFacilitator onQuickRound={vi.fn()} fail={null} onFail={vi.fn()} onDismiss={vi.fn()} />;
  const view = renderApp(queue(stories));
  await userEvent.click(screen.getByRole("button", {name: "Add story"}));
  await userEvent.type(screen.getByLabelText("Story title"), "First");
  const another = screen.getByRole("button", {name: "Add another"});
  await userEvent.click(another);
  await screen.findByRole("alert");
  await userEvent.click(another);
  await screen.findByText("Added First");
  const ids = post.mock.calls.map(([,init]) => JSON.parse(String(init?.body)).operationId);
  expect(ids).toEqual([expect.any(String), ids[0]]);
  await userEvent.type(screen.getByLabelText("Story title"), "Second");
  view.rerender(queue([...stories, {...stories[0], id:"first", title:"First", creationOperation:ids[0]}]));
  expect(screen.getByDisplayValue("Second")).toBeTruthy();
});
