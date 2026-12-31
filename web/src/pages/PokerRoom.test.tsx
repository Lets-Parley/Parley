import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ThrowsProvider } from "../components/Throws";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PokerRoom, leaveTimes } from "./PokerRoom";
import { makePerson, renderApp } from "../test/render";
import type { Envelope, Me } from "../lib/api";
import { expectNoViolations } from "../test/axe";

const me: Me = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 };

it("counts and deals only retained planning stories from a split", () => {
  const env = envelope({ facilitatorId: me.id });
  env.state.stories = [
    { id: "parent", title: "Parent context", planningRole: "context", estimate: "13" },
    { id: "draft", title: "Proposed draft", planningRole: "proposed", estimate: null },
    { id: "removed", title: "Removed child", planningRole: "planning", removedAt: "2026-10-10", estimate: null },
    { id: "child", title: "Planning child", planningRole: "planning", estimate: "3" },
  ].map((s, i) => ({ ref: "", notes: "", position: i, status: "pending", votedUserIds: [], ...s })) as Envelope["state"]["stories"];
  renderApp(<PokerRoom env={env} me={me} />);
  expect(screen.getByRole("complementary", { name: "Story queue" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Deal Proposed draft" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Deal Parent context" })).toBeNull();
});

// Nothing on the table: one edged Deal, on whichever pane is showing (#1183).
const visibleEdged = () =>
  Array.from(document.querySelectorAll(":is(.tt-btn-piece, .tt-btn-signal):not(.tt-btn-flat, :disabled)"))
    .filter((b) => !b.closest("[hidden]"))
    .map((b) => b.getAttribute("aria-label") ?? b.textContent);
const emptyTable = (rows: Partial<Envelope["state"]["stories"][number]>[]) => {
  const env = envelope({ facilitatorId: me.id });
  env.state.currentStoryId = null;
  env.state.stories = rows.map((s, i) => ({ ref: "", notes: "", position: i, status: "pending", votedUserIds: [], estimate: null, ...s })) as Envelope["state"]["stories"];
  return env;
};
const phoneView = (on: boolean) =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (q) => ({ matches: on && q.includes("max-width: 760px"), media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
  );
it.each([
  ["desktop", false],
  ["phone", true],
])("leads an empty table with one Deal on the visible pane: %s", (_, phone) => {
  phoneView(phone);
  renderApp(<PokerRoom env={emptyTable([{ id: "a", title: "Set up CI" }, { id: "b", title: "Ship the deck" }])} me={me} />);
  expect(visibleEdged()).toEqual(["Deal Set up CI"]);
});
it("puts the phone's Deal lead in the table header and reports a failed deal there", async () => {
  phoneView(true);
  vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(JSON.stringify({ error: "deal refused" }), { status: 500 })));
  renderApp(<PokerRoom env={emptyTable([{ id: "a", title: "Set up CI" }])} me={me} />);
  const lead = screen.getByRole("button", { name: "Deal Set up CI" });
  expect(lead.closest("[data-strip-acts]")).not.toBeNull();
  await userEvent.click(lead);
  const alert = await screen.findByText(/deal refused/);
  expect(alert.closest("[hidden]")).toBeNull();
});
it.each([
  ["desktop", false],
  ["phone", true],
])("keeps Split this story under the title on a desk and in the round menu on a phone: %s", async (_, phone) => {
  phoneView(phone);
  renderApp(<PokerRoom env={envelope({ facilitatorId: me.id })} me={me} />);
  expect(screen.queryAllByRole("button", { name: "Split this story" }).length).toBe(phone ? 0 : 1);
  await userEvent.click(screen.getByRole("button", { name: "Round actions" }));
  expect(screen.queryAllByRole("button", { name: "Split this story" }).length).toBe(1);
  if (!phone) return;
  await userEvent.click(screen.getByRole("button", { name: "Split this story" }));
  expect(await screen.findByRole("textbox", { name: "Name a story, then press Enter" })).toBeTruthy();
});
it.each([
  ["desktop", false],
  ["phone", true],
])("lists an ended room's stories once on a phone, in the summary: %s", (_, phone) => {
  phoneView(phone);
  renderApp(<PokerRoom env={envelope({ endedAt: "2026-08-18T10:00:10.000Z" })} me={me} />);
  expect(document.querySelector("[data-summary-slot]")!.closest("[hidden]")).toBeNull();
  expect(screen.getByRole("heading", { name: "Story queue", hidden: true }).closest("[hidden]") !== null).toBe(phone);
});

it("leads with a split's Deal when the queue holds only splits", () => {
  phoneView(false);
  renderApp(
    <PokerRoom
      env={emptyTable([
        { id: "p", title: "Checkout redesign", planningRole: "planning" },
        { id: "c", title: "Cart API", parentId: "p", planningRole: "planning" },
      ])}
      me={me}
    />,
  );
  expect(visibleEdged()).toEqual(["Deal Checkout redesign"]);
});

/**
 * A fetch stub that answers the plugin-panel list itself.
 *
 * The room asks /api/sessions/{id}/plugins/panels for the plugins that ship UI. That request
 * is not what any test below is about, so it is answered with "none" here and
 * every mock keeps describing only the call it cares about.
 */
/** The calls a test is about: everything except the plugin-panel list. */
function roomCalls(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter((c) => !String(c[0]).includes("/plugins/panels") && !String(c[0]).includes("/jira/connection"));
}

function answering(response: Response) {
  return (input: RequestInfo | URL) => {
    if (String(input).includes("/plugins/panels")) {
      return Promise.resolve(new Response("[]", { status: 200 }));
    }
    if (String(input).includes("/jira/connection")) return Promise.resolve(new Response("", { status: 404 }));
    return Promise.resolve(response);
  };
}


/** Secondary controls live behind the room's "⋯" menu; open it before reaching for one. */
async function openRoomMenu(name = "Round actions") {
  await userEvent.click(screen.getByRole("button", { name }));
  return screen.queryByRole("group", { name }) ?? screen.getByRole("menu");
}

/** Dana is the facilitator; the viewer is Marcus, an ordinary seat. */
function envelope(over: Partial<Envelope> = {}): Envelope {
  return {
    id: "sess-1",
    kind: "poker",
    title: "Sprint 12",
    phase: "voting",
    revealed: false,
    version: 1,
    facilitatorId: "dana",
    facilitatorConnected: false,
    facilitatorOfflineSince: "2026-08-18T10:00:00.000Z",
    endedAt: null,
    presence: ["marcus"],
    orgSlug: "acme",
    spaceSlug: "platform-team",
    participants: [
      makePerson({ userId: "dana", name: "Dana Whitfield" }),
      makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
    ],
    serverTime: "2026-08-18T10:00:30.000Z",
    state: {
      deck: { name: "fibonacci", values: ["1", "2", "3", "5", "8"], ordinal: false },
      autoReveal: false,
      openVoting: false,
      currentStoryId: "story-1",
      stories: [
        {
          id: "story-1",
          ref: "PLAT-412",
          title: "Rate-limit the join endpoint",
          notes: "",
          position: 1,
          estimate: null,
          status: "voting",
          votedUserIds: [],
        },
      ],
    },
    ...over,
  };
}

const claimButton = () => screen.getByRole("button", { name: /^Claim/ }) as HTMLButtonElement;

afterEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe("PokerRoom facilitator claim", () => {
  it("enables the claim button at the exact moment the grace period runs out", () => {
    // The shipped bug was `disabled={!claimLeft}`: !0 is true, so the button
    // went inert at precisely the moment it should have become live. This
    // lived in the JSX, so no amount of testing the arithmetic catches it.
    renderApp(
      <PokerRoom env={envelope({ serverTime: "2026-08-18T10:01:00.000Z" })} me={me} />,
    );
    const btn = claimButton();
    expect(btn.textContent).toBe("Claim facilitator");
    expect(btn.disabled).toBe(false);
  });

  it("docks the claim in the hand on a phone, below your seat, during the countdown and after", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (q) => ({ matches: q.includes("max-width: 760px"), media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
    );
    for (const serverTime of [undefined, "2026-08-18T10:01:00.000Z"]) {
      const seat = renderApp(<PokerRoom env={envelope(serverTime ? { serverTime } : {})} me={me} />);
      expect(claimButton().closest("[data-poker-hand]")).not.toBeNull();
      expect(document.querySelectorAll("[data-claim]")).toHaveLength(1);
      // Your seat stays on the felt, first in the ranks, above the dock.
      const mine = document.querySelector(`[data-seat-user="${me.id}"]`)!;
      expect(mine.closest("[data-poker-hand]")).toBeNull();
      expect(mine.className).toContain("max-[760px]:order-first");
      seat.unmount();
    }
  });

  it("keeps the button inert while the grace period is still draining", () => {
    renderApp(<PokerRoom env={envelope()} me={me} />);
    const btn = claimButton();
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe("Claim in 0:30");
  });

  it("stays enabled once the grace period is long past", () => {
    renderApp(
      <PokerRoom env={envelope({ serverTime: "2026-08-18T10:05:00.000Z" })} me={me} />,
    );
    expect(claimButton().disabled).toBe(false);
  });

  it("claims the chair on click", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    renderApp(
      <PokerRoom env={envelope({ serverTime: "2026-08-18T10:01:00.000Z" })} me={me} />,
    );
    claimButton().click();
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/sessions/sess-1/facilitator/claim",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("names who dropped and says the grace period is over", () => {
    renderApp(
      <PokerRoom env={envelope({ serverTime: "2026-08-18T10:01:00.000Z" })} me={me} />,
    );
    expect(screen.getByText(/Dana Whitfield — the facilitator — lost connection/)).toBeTruthy();
    expect(screen.getByText(/The grace period is over/)).toBeTruthy();
  });

  it("strips bidi overrides from the facilitator name in the claim banner", () => {
    const spoofed = "Alice\u202Ekkad";
    const env = envelope({
      serverTime: "2026-08-18T10:01:00.000Z",
      participants: [
        makePerson({ userId: "dana", name: spoofed }),
        makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
      ],
    });
    renderApp(<PokerRoom env={env} me={me} />);
    const line = screen.getByText(/the facilitator — lost connection/);
    expect(line.textContent).toBe("Alicekkad — the facilitator — lost connection");
    expect(line.textContent).not.toContain("\u202E");
  });

  it("offers the chair to nobody while the facilitator is connected", () => {
    renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={me} />);
    expect(screen.queryByRole("button", { name: /^Claim/ })).toBeNull();
  });

  it("offers the chair to nobody once the session has ended", () => {
    renderApp(<PokerRoom env={envelope({ endedAt: "2026-08-18T10:00:10.000Z" })} me={me} />);
    expect(screen.queryByRole("button", { name: /^Claim/ })).toBeNull();
  });

  it("does not offer the facilitator their own chair", () => {
    const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 200 };
    renderApp(<PokerRoom env={envelope()} me={dana} />);
    expect(screen.queryByRole("button", { name: /^Claim/ })).toBeNull();
  });
});

describe("PokerRoom story on the table", () => {
  it("names a ref-only story by its ticket reference", () => {
    // A ticket may carry only a reference, and an empty <h1> is not a name.
    const env = envelope();
    env.state.stories[0].title = "";
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.getByRole("heading", { level: 2, name: "PLAT-412" })).toBeTruthy();
  });
});

/** A table of `n` seats, all online, with the first `voted` of them voted. */
function bigEnv(seats: number, voted: number, online = seats, over: Partial<Envelope> = {}) {
  const people = Array.from({ length: seats }, (_, i) =>
    makePerson({ userId: `u${i}`, name: `Person${i} Surname` }),
  );
  const env = envelope({
    participants: people,
    presence: people.slice(0, online).map((p) => p.userId),
    facilitatorId: "u0",
    facilitatorConnected: true,
    ...over,
  });
  env.state.stories[0].votedUserIds = people.slice(0, voted).map((p) => p.userId);
  return env;
}

describe("PokerRoom round boundary", () => {
  it("clears the picked card on a pre-reveal reset", () => {
    const voted = bigEnv(5, 3);
    voted.state.deck = { name: "fibonacci", values: ["1", "2", "3"], ordinal: false };
    const { rerender } = renderApp(<PokerRoom env={voted} me={me} />);
    const three = screen.getByRole("button", { name: "3" });
    three.click();
    const cleared = bigEnv(5, 0);
    cleared.state.deck = voted.state.deck;
    rerender(<PokerRoom env={cleared} me={me} />);
    expect(screen.getByRole("button", { name: "3" }).getAttribute("aria-pressed")).toBe("false");
  });
});

describe("PokerRoom ended session", () => {
  it("takes the live table down with the hand", () => {
    // <Hand> was gated on !ended and <Table> was not, so an ended session
    // showed a live table underneath its own "this session has ended" card.
    renderApp(
      <PokerRoom env={envelope({ endedAt: "2026-08-18T10:00:10.000Z" })} me={me} />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Sprint 12" })).toBeTruthy();
    expect(screen.queryByTestId("table-field")).toBeNull();
    expect(screen.queryByText(/Your hand/)).toBeNull();
  });

  it("shows the CSV download in the ended summary without opening a menu", () => {
    const env = envelope({ endedAt: "2026-08-18T10:00:10.000Z" });
    renderApp(<PokerRoom env={env} me={me} />);
    const summary = screen.getByRole("region", { name: "Sprint 12" });
    expect(within(summary).getByRole("link", { name: "Download CSV" }).getAttribute("href"))
      .toBe(`/api/sessions/${env.id}/export.csv`);
  });

  function endedWith(
    stories: Envelope["state"]["stories"],
    currentStoryId: string | null = stories[0]?.id ?? null,
  ) {
    const env = envelope({ endedAt: "2026-08-18T10:00:10.000Z" });
    env.state.stories = stories;
    env.state.currentStoryId = currentStoryId;
    return env;
  }

  it("lists unestimated stories in queue order, not alphabetically", () => {
    renderApp(
      <PokerRoom
        env={endedWith([
          {
            id: "s1",
            ref: "PLAT-1",
            title: "Zebra",
            notes: "",
            position: 1,
            estimate: null,
            status: "pending",
            votedUserIds: [],
          },
          {
            id: "s2",
            ref: "PLAT-2",
            title: "Already saved",
            notes: "",
            position: 2,
            estimate: "5",
            status: "estimated",
            votedUserIds: [],
          },
          {
            id: "s3",
            ref: "PLAT-3",
            title: "Apple",
            notes: "",
            position: 3,
            estimate: null,
            status: "pending",
            votedUserIds: [],
          },
        ])}
        me={me}
      />,
    );
    expect(within(screen.getByRole("table", { name: "Stories" })).getAllByRole("row").slice(1).map((tr) => tr.textContent)).toEqual(["PLAT-1ZebraTo go", "PLAT-2Already saved5", "PLAT-3AppleTo go"]);
  });

  it("includes a story left mid-vote, even while it is still current", () => {
    renderApp(
      <PokerRoom
        env={endedWith(
          [
            {
              id: "s1",
              ref: "PLAT-1",
              title: "Saved first",
              notes: "",
              position: 1,
              estimate: "3",
              status: "estimated",
              votedUserIds: ["marcus"],
            },
            {
              id: "s2",
              ref: "PLAT-2",
              title: "Left on the table",
              notes: "",
              position: 2,
              estimate: null,
              status: "voting",
              votedUserIds: ["marcus"],
            },
          ],
          "s2",
        )}
        me={me}
      />,
    );
    expect(within(screen.getByRole("table", { name: "Stories" })).getAllByRole("row").slice(1).map((tr) => tr.textContent)).toEqual(["PLAT-1Saved first3", "PLAT-2Left on the tableNot estimated"]);
  });

  it("lists leftovers by missing estimate, not by status", () => {
    renderApp(
      <PokerRoom
        env={endedWith([
          {
            id: "s1",
            ref: "PLAT-1",
            title: "Number saved, status still voting",
            notes: "",
            position: 1,
            estimate: "5",
            status: "voting",
            votedUserIds: [],
          },
          {
            id: "s2",
            ref: "PLAT-2",
            title: "No number, status already estimated",
            notes: "",
            position: 2,
            estimate: null,
            status: "estimated",
            votedUserIds: [],
          },
        ])}
        me={me}
      />,
    );
    expect(within(screen.getByRole("table", { name: "Stories" })).getAllByRole("row").slice(1).map((tr) => tr.textContent)).toEqual(["PLAT-1Number saved, status still voting5", "PLAT-2No number, status already estimatedTo go"]);
  });

  it("shows a done state when every story was estimated, not an empty list", () => {
    renderApp(
      <PokerRoom
        env={endedWith([
          {
            id: "s1",
            ref: "PLAT-1",
            title: "First",
            notes: "",
            position: 1,
            estimate: "5",
            status: "estimated",
            votedUserIds: [],
          },
          {
            id: "s2",
            ref: "PLAT-2",
            title: "Second",
            notes: "",
            position: 2,
            estimate: "8",
            status: "estimated",
            votedUserIds: [],
          },
        ])}
        me={me}
      />,
    );
    expect(screen.getByText("Every story was estimated.")).toBeTruthy();
  });

  it("tallies what was estimated and drops the live chrome once ended", () => {
    const story = (id: string, title: string, estimate: string, position: number) => ({
      id, ref: "", title, notes: "", position, estimate,
      status: (estimate ? "estimated" : "pending") as "estimated" | "pending", votedUserIds: [] as string[],
    });
    renderApp(
      <PokerRoom
        env={endedWith([story("s1", "First", "5", 1), story("s2", "Second", "3", 2), story("s3", "Third", "", 3)], null)}
        me={me}
      />,
    );
    expect(screen.getByRole("heading", { name: "8 points across 2 stories" })).toBeTruthy();
    expect(screen.getByText("1 to go")).toBeTruthy();
    const rows = within(screen.getByRole("table", { name: "Stories" })).getAllByRole("row").slice(1);
    expect(rows.map((tr) => tr.textContent)).toEqual(["First5", "Second3", "ThirdTo go"]);
    expect(screen.getByText(/^Ended Aug 18, /)).toBeTruthy();
    // The way out comes after the summary, not between the heading and it.
    const back = screen.getByRole("link", { name: "Back to the space" });
    const table = screen.getByRole("table", { name: "Stories" });
    expect(table.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Session actions" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Present on a big screen" })).toBeNull();
    expect(screen.queryByText("No story on the table")).toBeNull();
  });

  it("has no axe violations on the unfinished list", async () => {
    const { container } = renderApp(
      <PokerRoom
        env={endedWith([
          {
            id: "s1",
            ref: "PLAT-1",
            title: "Unfinished",
            notes: "",
            position: 1,
            estimate: null,
            status: "pending",
            votedUserIds: [],
          },
        ])}
        me={me}
      />,
    );
    await expectNoViolations(container);
  });
});

describe("PokerRoom hand placement", () => {
  it("keeps the hand stuck to the bottom of the viewport", () => {
    // At 390px a 15-seat table is four ranks tall; the page scrolls and the
    // hand must not scroll away with it.
    const { container } = renderApp(<PokerRoom env={envelope()} me={me} />);
    const tray = container.querySelector(".fixed.bottom-0, .lg\\:sticky");
    expect(tray).toBeTruthy();
    expect(tray!.className).toContain("bottom-0");
    expect(tray!.className).toContain("fixed");
    expect(tray!.className).toContain("lg:sticky");
    expect(tray!.parentElement?.lastElementChild).toBe(tray);
  });
});

describe("PokerRoom errors", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  it("reports a failed reveal beside the button that failed, with a retry", async () => {
    // Every failure used to land in one line between the results panel and the
    // hand — for a header action, a whole column away from the control.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(JSON.stringify({ error: "Nobody has voted yet." }), { status: 409 })));
    const env = envelope({ facilitatorConnected: true });
    env.state.stories[0].votedUserIds = ["marcus"];
    renderApp(<PokerRoom env={env} me={dana} />);

    screen.getByRole("button", { name: "Reveal" }).click();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Nobody has voted yet.");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();

    await userEvent.click(within(alert).getByRole("button", { name: "Dismiss error" }));
    expect(screen.queryByRole("alert")).toBeNull();
    fetchSpy.mockRestore();
  });

  it("keeps a failed ad hoc deal inside the composer", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(JSON.stringify({ error: "Could not add the round." }), { status: 500 })));
    renderApp(<PokerRoom env={emptyTable([])} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Add story" }));
    await userEvent.click(screen.getByRole("button", { name: "Start an ad hoc round" }));
    const alert = await within(screen.getByRole("dialog")).findByRole("alert");
    expect(alert.textContent).toContain("Could not add the round.");
    fetchSpy.mockRestore();
  });

  it("does not offer Try again for a failed vote", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(
        new Response(JSON.stringify({ error: "Could not record your vote." }), { status: 500 }),
      ));
    renderApp(<PokerRoom env={envelope()} me={me} />);

    await userEvent.click(screen.getByRole("button", { name: "3" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not record your vote.");
    expect(within(alert).queryByRole("button", { name: "Try again" })).toBeNull();
    fetchSpy.mockRestore();
  });

  it("places the room's error row right after the header, before the table", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(JSON.stringify({ error: "Nobody has voted yet." }), { status: 409 })));
    const env = envelope({ facilitatorConnected: true });
    env.state.stories[0].votedUserIds = ["marcus"];
    renderApp(<PokerRoom env={env} me={dana} />);

    screen.getByRole("button", { name: "Reveal" }).click();
    const alert = await screen.findByRole("alert");
    const header = alert.parentElement?.querySelector("header");
    expect(header).toBeTruthy();
    expect(header!.nextElementSibling).toBe(alert);
    const table = screen.getByTestId("table-field");
    expect(
      alert.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fetchSpy.mockRestore();
  });

  it("clears the failure banner when the round moves on to a new story", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(JSON.stringify({ error: "Nobody has voted yet." }), { status: 409 })));
    const env = envelope({ facilitatorConnected: true });
    env.state.stories[0].votedUserIds = ["marcus"];
    const { rerender } = renderApp(<PokerRoom env={env} me={dana} />);

    screen.getByRole("button", { name: "Reveal" }).click();
    await screen.findByRole("alert");

    const next = envelope({ facilitatorConnected: true });
    next.state.currentStoryId = "story-2";
    next.state.stories = [
      {
        id: "story-2",
        ref: "PLAT-413",
        title: "Next story",
        notes: "",
        position: 2,
        estimate: null,
        status: "voting",
        votedUserIds: [],
      },
    ];
    rerender(<PokerRoom env={next} me={dana} />);
    expect(screen.queryByRole("alert")).toBeNull();
    fetchSpy.mockRestore();
  });

  it("re-runs the failed call when Try again is clicked", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(JSON.stringify({ error: "Nobody has voted yet." }), { status: 409 })));
    const env = envelope({ facilitatorConnected: true });
    env.state.stories[0].votedUserIds = ["marcus"];
    renderApp(<PokerRoom env={env} me={dana} />);

    screen.getByRole("button", { name: "Reveal" }).click();
    const alert = await screen.findByRole("alert");
    expect(roomCalls(fetchSpy).length).toBe(1);

    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(roomCalls(fetchSpy).length).toBe(2);
    const [firstPath] = roomCalls(fetchSpy)[0] as [string, RequestInit];
    const [secondPath] = roomCalls(fetchSpy)[1] as [string, RequestInit];
    expect(secondPath).toBe(firstPath);
    fetchSpy.mockRestore();
  });
});

describe("PokerRoom save offer", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  function revealed(median: number) {
    const env = envelope({ facilitatorConnected: true, revealed: true });
    env.state.stories[0].results = {
      histogram: [
        { value: "3", count: 1 },
        { value: "5", count: 1 },
      ],
      median,
      average: median,
      consensus: false,
    };
    return env;
  }

  it("starts the Vote again confirm on the safe choice", async () => {
    renderApp(<PokerRoom env={revealed(4)} me={dana} />);
    // No card to save, so Vote again is the one way back — no second one
    // beside it, and none behind the menu either.
    await openRoomMenu();
    expect(screen.getAllByRole("button", { name: "Vote again" })).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Vote again" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep votes" }));
  });

  it("keeps Vote again in the menu when the round has a card to save", async () => {
    renderApp(<PokerRoom env={revealed(3)} me={dana} />);
    expect(screen.getByRole("button", { name: "Save 3 to story" })).toBeTruthy();
    await openRoomMenu();
    expect(screen.getByRole("button", { name: "Vote again" })).toBeTruthy();
  });

  it("offers no save when the median is not a card in the deck", () => {
    // 3 and 5 average to a median of 4, which the backend rejects outright.
    renderApp(<PokerRoom env={revealed(4)} me={dana} />);
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  });

  it("says why in a live region when the median isn't a card, instead of just vanishing", () => {
    renderApp(<PokerRoom env={revealed(4)} me={dana} />);
    const note = screen.getByText("4 isn't a card in this deck — vote again to settle on one.");
    expect(note.closest("[aria-live]")).toBeTruthy();
  });

  it("still offers the save when the median is a real card", () => {
    renderApp(<PokerRoom env={revealed(3)} me={dana} />);
    expect(screen.getByRole("button", { name: "Save 3 to story" })).toBeTruthy();
  });

  it("saves the exact value it showed when clicked, and announces it", async () => {
    // heroOf used to be called three times per render (guard, click, label);
    // a caller that let just one of those calls drift from the deck could
    // post an estimate the backend would reject. Actually clicking exercises
    // the real onClick handler, not just the rendered label.
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(JSON.stringify({ ok: true }), { status: 200 })));
    renderApp(<PokerRoom env={revealed(3)} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Save 3 to story" }));
    const said = await screen.findByText(/Estimate 3 saved to PLAT-412/);
    // The chip is the visible confirmation; a toast on top made it two.
    expect(said.closest("[data-question-announcement]")).toBeTruthy();
  });

  it("saves a different card from the deck as a facilitator-set estimate, without a menu", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const env = revealed(3);
    Object.assign(env.state.stories[0], { contentRevision: 4, scopeRevision: 2 });
    renderApp(<PokerRoom env={env} me={dana} />);
    const toggle = screen.getByRole("button", { name: "Save a different value" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(toggle);
    const deck = screen.getByRole("group", { name: "Choose a different estimate" });
    expect(within(deck).getAllByRole("button", { pressed: false }).map((b) => b.textContent)).toEqual(["1", "2", "5", "8"]);
    expect(within(deck).getByRole("button", { pressed: true }).textContent).toBe("3, suggested");
    await userEvent.click(within(deck).getByRole("button", { name: "8" }));
    await userEvent.click(within(deck).getByRole("button", { name: "Save 8 instead" }));
    await screen.findByText("Estimate 8 set by the facilitator");
    const [path, init] = roomCalls(fetchSpy)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/story");
    expect(JSON.parse(String(init.body))).toEqual({
      storyId: "story-1",
      estimate: "8",
      acceptanceMode: "facilitator-set",
      expectedRevision: 4,
      expectedScopeRevision: 2,
    });
  });

  it("keeps the consensus save the one edged lead with the deck open", async () => {
    renderApp(<PokerRoom env={revealed(3)} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Save a different value" }));
    expect([...document.querySelectorAll("[data-lead]")].map((el) => el.textContent)).toEqual(["Save 3 to story"]);
  });

  it("closes the inline deck on Escape and returns focus to its control", async () => {
    renderApp(<PokerRoom env={revealed(3)} me={dana} />);
    const toggle = screen.getByRole("button", { name: "Save a different value" });
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe("1");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Choose a different estimate" })).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("offers no confirm until a card other than the suggestion is picked", async () => {
    renderApp(<PokerRoom env={revealed(3)} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Save a different value" }));
    const deck = screen.getByRole("group", { name: "Choose a different estimate" });
    expect(within(deck).getByRole("button", { name: /^3 ?, ?suggested$/ }).getAttribute("aria-pressed")).toBe("true");
    expect(within(deck).queryByRole("button", { name: /instead$/ })).toBeNull();
    await userEvent.click(within(deck).getByRole("button", { name: "5" }));
    expect(within(deck).getByRole("button", { name: "Save 5 instead" })).toBeTruthy();
  });

  it("closes the inline deck on Escape with focus still on its control", async () => {
    renderApp(<PokerRoom env={revealed(3)} me={dana} />);
    const toggle = screen.getByRole("button", { name: "Save a different value" });
    await userEvent.click(toggle);
    expect(document.activeElement).toBe(toggle);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Choose a different estimate" })).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("stops offering the consensus on a child once its override is saved", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const env = revealed(3);
    env.state.roundVersion = 7;
    env.state.stories.unshift({ id: "parent", ref: "", title: "Checkout", notes: "", position: 0, estimate: null, status: "pending", votedUserIds: [] });
    Object.assign(env.state.stories[1], { parentId: "parent", contentRevision: 4, scopeRevision: 0 });
    const { rerender } = renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Save a different value" }));
    const deck = screen.getByRole("group", { name: "Choose a different estimate" });
    await userEvent.click(within(deck).getByRole("button", { name: "8" }));
    await userEvent.click(within(deck).getByRole("button", { name: "Save 8 instead" }));
    await screen.findByText("Estimate 8 set by the facilitator");
    // What the server broadcasts: a save over the revealed round records that round.
    const saved = structuredClone(env);
    Object.assign(saved.state.stories[1], { estimate: "8", status: "estimated", estimateProvenance: "facilitator-set", acceptedRoundVersion: 7, contentRevision: 5 });
    rerender(<PokerRoom env={saved} me={dana} />);
    expect(screen.queryByRole("button", { name: /^Save Poker estimate/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save a different value" })).toBeNull();
    expect(screen.getByText(/^Saved 8 to/)).toBeTruthy();
  });

  it("refreshes the room when an override save conflicts, and the next save closes the deck", async () => {
    let saves = 0;
    const env = revealed(3);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/plugins/panels")) return Promise.resolve(new Response("[]", { status: 200 }));
      if (url.includes("/jira/connection")) return Promise.resolve(new Response("", { status: 404 }));
      if (url.includes("/actions/story")) {
        saves++;
        return Promise.resolve(saves === 1
          ? new Response(JSON.stringify({ error: "story changed; review latest" }), { status: 409 })
          : new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify(env), { status: 200 }));
    });
    renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Save a different value" }));
    const deck = screen.getByRole("group", { name: "Choose a different estimate" });
    await userEvent.click(within(deck).getByRole("button", { name: "8" }));
    await userEvent.click(within(deck).getByRole("button", { name: "Save 8 instead" }));
    await screen.findByRole("alert");
    await waitFor(() => expect(roomCalls(fetchSpy).map(([, init]) => (init as RequestInit | undefined)?.method ?? "GET")).toEqual(["PATCH", "GET"]));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("group", { name: "Choose a different estimate" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Save 8 instead" }));
    await screen.findByText("Estimate 8 set by the facilitator");
    expect(screen.queryByRole("group", { name: "Choose a different estimate" })).toBeNull();
  });

  it("offers the new round's save after an override on a top-level story", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const env = revealed(3);
    env.state.roundVersion = 7;
    Object.assign(env.state.stories[0], { contentRevision: 4, scopeRevision: 0 });
    const { rerender } = renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Save a different value" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Choose a different estimate" })).getByRole("button", { name: "8" }));
    await userEvent.click(screen.getByRole("button", { name: "Save 8 instead" }));
    await screen.findByText("Estimate 8 set by the facilitator");
    const saved = structuredClone(env);
    Object.assign(saved.state.stories[0], { estimate: "8", status: "estimated", estimateProvenance: "facilitator-set", acceptedRoundVersion: 7, contentRevision: 5 });
    rerender(<PokerRoom env={saved} me={dana} />);
    // Same round: the override reads as saved.
    expect(screen.getByText("Saved 8 to")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save 3 to story" })).toBeNull();
    // A new round settles on 5: the room offers that save, not a stale "Saved 8".
    const revoted = structuredClone(saved);
    revoted.state.roundVersion = 8;
    revoted.state.stories[0].results = { histogram: [{ value: "5", count: 2 }], median: 5, average: 5, consensus: true };
    rerender(<PokerRoom env={revoted} me={dana} />);
    expect(screen.getByRole("button", { name: "Save 5 to story" }).hasAttribute("data-lead")).toBe(true);
    expect(screen.getByRole("button", { name: "Save a different value" })).toBeTruthy();
    expect(screen.queryByText("Saved 8 to")).toBeNull();
  });

  it("still reads a legacy estimate with no accepted round as saved", () => {
    const env = revealed(3);
    Object.assign(env.state.stories[0], { estimate: "5", status: "estimated", estimateProvenance: "poker", acceptedRoundVersion: null });
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.getByText("Saved 5 to")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save 3 to story" })).toBeNull();
  });

  it("lets the facilitator change a value already saved this round", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const env = revealed(3);
    env.state.roundVersion = 7;
    Object.assign(env.state.stories[0], { estimate: "3", status: "estimated", estimateProvenance: "poker", acceptedRoundVersion: 7, contentRevision: 5, scopeRevision: 0 });
    const { rerender } = renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.getByText("Saved 3 to")).toBeTruthy();
    // The quiet control follows the lead, as it does before the save.
    const lead = screen.getByRole("button", { name: "End room" });
    expect(lead.compareDocumentPosition(screen.getByRole("button", { name: "Change the saved value" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Change the saved value" }));
    const deck = screen.getByRole("group", { name: "Choose a different estimate" });
    expect(within(deck).getByRole("button", { name: /^3 ?, ?saved$/ }).getAttribute("aria-pressed")).toBe("true");
    expect(within(deck).queryByRole("button", { name: /instead$/ })).toBeNull();
    await userEvent.click(within(deck).getByRole("button", { name: "5" }));
    await userEvent.click(within(deck).getByRole("button", { name: "Save 5 instead" }));
    await screen.findByText("Estimate 5 set by the facilitator");
    const [path, init] = roomCalls(fetchSpy)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/story");
    expect(JSON.parse(String(init.body))).toEqual({ storyId: "story-1", estimate: "5", acceptanceMode: "facilitator-set", expectedRevision: 5, expectedScopeRevision: 0 });
    const changed = structuredClone(env);
    Object.assign(changed.state.stories[0], { estimate: "5", estimateProvenance: "facilitator-set", acceptedRoundVersion: 7, contentRevision: 6 });
    rerender(<PokerRoom env={changed} me={dana} />);
    expect(screen.getByText("Saved 5 to")).toBeTruthy();
  });

  it.each([
    ["a flat story", false],
    ["a split child", true],
  ])("reads an override on %s as saved from the server alone, as after a reload", (_, isChild) => {
    const env = revealed(3);
    env.state.roundVersion = 7;
    if (isChild) {
      env.state.stories.unshift({ id: "parent", ref: "", title: "Checkout", notes: "", position: 0, estimate: null, status: "pending", votedUserIds: [] });
      Object.assign(env.state.stories[1], { parentId: "parent" });
    }
    Object.assign(env.state.stories[isChild ? 1 : 0], { estimate: "8", status: "estimated", estimateProvenance: "facilitator-set", acceptedRoundVersion: 7, contentRevision: 5, scopeRevision: 0 });
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.getByText(/^Saved 8 to/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save (Poker estimate )?3 to/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Change the saved value" })).toBeTruthy();
  });

  it("does not offer a member a different value", () => {
    const env = revealed(3);
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.queryByRole("button", { name: "Save a different value" })).toBeNull();
  });
});

describe("PokerRoom no story on the table", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
  function idle() {
    const env = envelope({ facilitatorConnected: true });
    env.state.currentStoryId = null;
    env.state.stories[0].status = "pending";
    return env;
  }

  it("offers neither Reveal nor Reset when nothing is dealt", () => {
    renderApp(<PokerRoom env={idle()} me={dana} />);
    expect(screen.queryByRole("button", { name: "Reveal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Vote again" })).toBeNull();
    expect(screen.getByText("No story on the table")).toBeTruthy();
  });

  it("keeps the room settings, which are not about any one round", async () => {
    renderApp(<PokerRoom env={idle()} me={dana} />);
    await openRoomMenu();
    expect(screen.getByRole("switch", { name: "Auto-reveal" })).toBeTruthy();
  });

  it("explains waiting for absent voters before and after enabling it", async () => {
    const off = renderApp(<PokerRoom env={idle()} me={dana} />);
    await openRoomMenu();
    expect(document.getElementById("open-voting-hint")?.className).not.toContain("sr-only");
    off.unmount();
    const on = idle();
    on.state.openVoting = true;
    renderApp(<PokerRoom env={on} me={dana} />);
    await openRoomMenu();
    expect(document.getElementById("open-voting-hint")?.className).not.toContain("sr-only");
  });

  it("groups the two round settings as switches under one name", async () => {
    renderApp(<PokerRoom env={idle()} me={dana} />);
    await openRoomMenu();
    const group = screen.getByRole("group", { name: "Round settings" });
    expect(within(group).getAllByRole("switch")).toHaveLength(2);
  });

  it("draws every setting in the room's menus with the one switch, trailing its label", async () => {
    renderApp(<PokerRoom env={idle()} me={dana} />);
    await openRoomMenu();
    const rows = within(screen.getByRole("group", { name: "Round settings" })).getAllByRole("switch");
    await userEvent.click(screen.getByRole("button", { name: "Room options" }));
    rows.push(screen.getByRole("menuitemcheckbox", { name: "Table effects" }));
    for (const row of rows) {
      expect(row.querySelectorAll(".tt-switch")).toHaveLength(1);
      expect(row.lastElementChild?.className).toContain("tt-switch");
    }
  });

  it("keeps Table effects beside Celebration animations in the room menu, and toggles it", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<PokerRoom env={idle()} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Room options" }));
    const rows = screen.getAllByRole("menuitemcheckbox").map((r) => r.textContent);
    expect(rows.indexOf("Celebration animations") - rows.indexOf("Table effects")).toBe(1);
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Table effects" }));
    expect(roomCalls(spy).some((c) => String(c[0]).endsWith("/actions/config") && String((c[1] as RequestInit).body) === '{"antics":true}')).toBe(true);
  });

  it("opens the add dialog from the one call to action on an empty room", async () => {
    const env = idle();
    env.state.stories = [];
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.queryByRole("button", { name: "Add and deal" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add a story" }));
    expect(screen.getByLabelText("Ticket ID (optional)")).toBeTruthy();
  });
});

describe("PokerRoom header actions", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  it("keeps Leave unestimated with the round, not among the session actions", async () => {
    renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={dana} />);
    const menu = await openRoomMenu();
    const round = within(menu).getByRole("group", { name: "This round" });
    expect(within(round).getByRole("button", { name: "Leave unestimated" })).toBeTruthy();
    expect(within(round).queryByRole("button", { name: "End room" })).toBeNull();
    await openRoomMenu("Room options");
    expect(screen.getByRole("menuitem", { name: "End room" })).toBeTruthy();
  });
});

describe("PokerRoom saved estimate", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  function saved() {
    const env = envelope({ facilitatorConnected: true, revealed: true });
    env.state.stories[0].estimate = "5";
    env.state.stories.push({
      id: "story-2",
      ref: "PLAT-413",
      title: "Rotate the passcodes",
      notes: "",
      position: 2,
      estimate: null,
      status: "pending",
      votedUserIds: [],
    });
    return env;
  }

  it("settles the round instead of offering Save a second time", () => {
    // The button used to read "Save 5 to story" after the save had landed.
    renderApp(<PokerRoom env={saved()} me={dana} />);
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    expect(screen.getByText((_, el) => el?.hasAttribute("data-saved") === true && el.textContent === "Saved 5 to PLAT-412")).toBeTruthy();
  });

  it("confirms the save as text under the title, out of the action row, and keeps the next title to one line", () => {
    renderApp(<PokerRoom env={saved()} me={dana} />);
    // P26 (#1376): text under the story title, not a button-shaped chip in the action row.
    const chip = screen.getByText((_, el) => el?.hasAttribute("data-saved") === true && el.textContent === "Saved 5 to PLAT-412");
    expect(chip.tagName).toBe("P");
    expect(chip.closest("[data-round-verdict], [data-strip-acts]")).toBeNull();
    expect(chip.parentElement!.querySelector("h2")?.textContent).toBe(screen.getAllByRole("heading", { level: 2 })[0].textContent);
    expect(chip.querySelector(".font-mono")?.textContent).toBe("PLAT-412");
    const next = screen.getByRole("button", { name: /^Next story/ });
    expect(next.querySelector("span")?.className).toContain("truncate");
    expect(next.getAttribute("title")).toBe("PLAT-413 · Rotate the passcodes");
  });

  it("points at the next unestimated story, and stays quiet once the queue is done", () => {
    const { unmount } = renderApp(<PokerRoom env={saved()} me={dana} />);
    expect(screen.getByRole("button", { name: "Next story: PLAT-413 · Rotate the passcodes" })).toBeTruthy();
    unmount();

    const done = saved();
    done.state.stories[1].estimate = "3";
    renderApp(<PokerRoom env={done} me={dana} />);
    expect(screen.queryByRole("button", { name: /^Next story/ })).toBeNull();
  });
});

describe("PokerRoom end session", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  it("starts the End confirm on the safe choice", async () => {
    renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={dana} />);
    await openRoomMenu("Room options");
    await userEvent.click(screen.getByRole("menuitem", { name: "End room" }));
    await screen.findByText("End this room?");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep playing" }));
  });

  it("asks before ending the session for everyone", async () => {
    // It shipped as a bare text link one cursor-width from Export CSV, and
    // one click killed the room live.
    const del = vi.spyOn(globalThis, "fetch");
    renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={dana} />);
    await openRoomMenu("Room options");
    await userEvent.click(screen.getByRole("menuitem", { name: "End room" }));
    expect(await screen.findByText("End this room?")).toBeTruthy();
    expect(roomCalls(del).length).toBe(0);
    screen.getByRole("button", { name: "Keep playing" }).click();
    await waitFor(() =>
      expect(screen.queryByText("End this room?")).toBeNull(),
    );
    expect(roomCalls(del).length).toBe(0);
  });

  it("does not offer End session to a non-facilitator", () => {
    renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={me} />);
    expect(
      screen.queryByRole("button", { name: "End room" }),
    ).toBeNull();
  });

  it("does not offer End session once the session has ended", () => {
    renderApp(
      <PokerRoom
        env={envelope({ endedAt: "2026-08-18T10:00:10.000Z" })}
        me={dana}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "End room" }),
    ).toBeNull();
  });
});

describe("PokerRoom auto-reveal", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  it("hides the toggle from a non-facilitator", () => {
    renderApp(<PokerRoom env={envelope()} me={me} />);
    expect(screen.queryByRole("switch", { name: /Auto-reveal/ })).toBeNull();
  });

  it("shows the toggle off by default for the facilitator", async () => {
    const env = envelope({ facilitatorConnected: true });
    renderApp(<PokerRoom env={env} me={dana} />);
    await openRoomMenu();
    const toggle = screen.getByRole("switch", { name: "Auto-reveal" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("PATCHes config when the facilitator turns auto-reveal on", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    const env = envelope({ facilitatorConnected: true });
    renderApp(<PokerRoom env={env} me={dana} />);
    await openRoomMenu();
    await userEvent.click(screen.getByRole("switch", { name: "Auto-reveal" }));
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/sessions/sess-1/actions/config",
      expect.objectContaining({ method: "PATCH" }),
    );
    const init = roomCalls(fetchSpy)[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ autoReveal: true });
  });

  it("offers Auto-reveal on when the flag is already set", async () => {
    const env = envelope({ facilitatorConnected: true });
    env.state.autoReveal = true;
    renderApp(<PokerRoom env={env} me={dana} />);
    await openRoomMenu();
    const toggle = screen.getByRole("switch", { name: "Auto-reveal" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });
});

describe("PokerRoom open voting", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  it("hides the toggle from a non-facilitator", () => {
    renderApp(<PokerRoom env={envelope()} me={me} />);
    expect(screen.queryByRole("switch", { name: /Wait for absent voters/ })).toBeNull();
  });

  it("shows the toggle off by default for the facilitator", async () => {
    const env = envelope({ facilitatorConnected: true });
    renderApp(<PokerRoom env={env} me={dana} />);
    await openRoomMenu();
    const toggle = screen.getByRole("switch", { name: "Wait for absent voters" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  // The whole point of the control: it is not a second reveal switch.
  it("describes the toggle as changing who the round waits for, not whether it reveals", async () => {
    const env = envelope({ facilitatorConnected: true });
    const { container } = renderApp(<PokerRoom env={env} me={dana} />);
    await openRoomMenu();
    const toggle = screen.getByRole("switch", { name: "Wait for absent voters" });
    const id = toggle.getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    const description = container.ownerDocument.getElementById(String(id));
    expect(description?.textContent).toMatch(/waits for/);
    expect(description?.textContent).toMatch(/reveal/);
  });

  it("PATCHes config when the facilitator turns open voting on", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    const env = envelope({ facilitatorConnected: true });
    renderApp(<PokerRoom env={env} me={dana} />);
    await openRoomMenu();
    await userEvent.click(screen.getByRole("switch", { name: "Wait for absent voters" }));
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/sessions/sess-1/actions/config",
      expect.objectContaining({ method: "PATCH" }),
    );
    const init = roomCalls(fetchSpy)[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ openVoting: true });
  });

  it("PATCHes openVoting false when the facilitator turns it back off", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    const env = envelope({ facilitatorConnected: true });
    env.state.openVoting = true;
    renderApp(<PokerRoom env={env} me={dana} />);
    await openRoomMenu();
    await userEvent.click(screen.getByRole("switch", { name: "Wait for absent voters" }));
    const init = roomCalls(fetchSpy)[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ openVoting: false });
  });

  it("offers Open voting on when the flag is already set", async () => {
    const env = envelope({ facilitatorConnected: true });
    env.state.openVoting = true;
    renderApp(<PokerRoom env={env} me={dana} />);
    await openRoomMenu();
    const toggle = screen.getByRole("switch", { name: "Wait for absent voters" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("has no axe violations on the facilitator's control cluster", async () => {
    const env = envelope({ facilitatorConnected: true });
    const { container } = renderApp(<PokerRoom env={env} me={dana} />);
    await expectNoViolations(container);
  });
});

describe("PokerRoom link guest", () => {
  it("never offers facilitator controls, export or spectate to a guest, even when the guest id matches the facilitator id", () => {
    // The pathological coincidence: a guest whose id happens to equal the
    // room's facilitatorId. `env.facilitatorId === me.id` alone would read
    // true here — only the `!guest &&` guard keeps it refused.
    const env = envelope({ facilitatorId: "guest-1" });
    const guestMe: Me = { id: "guest-1", name: "Priya Raman", avatarHue: 200 };
    renderApp(<PokerRoom env={env} me={guestMe} guest />);
    expect(screen.queryByText("Export CSV")).toBeNull();
    expect(screen.queryByRole("button", { name: "End room" })).toBeNull();
    expect(screen.queryByRole("button", { name: /spectat/i })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Auto-reveal/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Wait for absent voters/ })).toBeNull();
  });

  // A guest's capability is this one room. The space behind it refuses them,
  // so an ended session must not hand them a link straight into a 403 — the
  // same reasoning that hides the breadcrumb and the space nav.
  it("offers a guest no way into the space when the session has ended", () => {
    const env = envelope({ endedAt: "2026-08-18T11:00:00.000Z" });
    const guestMe: Me = { id: "guest-1", name: "Priya Raman", avatarHue: 200 };
    renderApp(<PokerRoom env={env} me={guestMe} guest />);
    expect(screen.getByRole("heading", { level: 1, name: "Sprint 12" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Back to the space" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Download CSV" })).toBeNull();
  });

  // The same screen for a seated member still has its way out.
  it("still offers a seated member the way back to the space", () => {
    const env = envelope({ endedAt: "2026-08-18T11:00:00.000Z" });
    renderApp(<PokerRoom env={env} me={me} />);
    expect(
      screen.getByRole("link", { name: "Back to the space" }).getAttribute("href"),
    ).toBe("/o/acme/s/platform-team");
  });
});

describe("PokerRoom waiting list", () => {
  // The line is for the facilitator; seats already show who has not voted.
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  // A round that stays open for asynchronous estimation can wait for someone
  // who is not in the room at all, so the table has to name who is missing.
  it("names the seats the round is still waiting for", () => {
    const env = envelope();
    env.state.stories[0].votedUserIds = ["dana"];
    renderApp(<PokerRoom env={env} me={dana} />);
    const line = screen.getByText(/Waiting on/);
    expect(line.textContent).toContain("Marcus Okonjo");
    expect(line.textContent).not.toContain("Dana Whitfield");
  });

  it("says just you when only you are left", () => {
    const env = envelope({ presence: ["dana", "marcus"] });
    env.state.stories[0].votedUserIds = ["marcus"];
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.getByText(/Waiting on/).textContent).toBe("Waiting on you");
  });

  it("leads with you while you have not voted", () => {
    const env = envelope({ presence: ["dana", "marcus"] });
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.getByText(/Waiting on/).textContent).toBe("Waiting on you and Marcus Okonjo");
  });

  it("names you first and folds the rest past five", () => {
    const names = ["Ann Ash", "Bo Birch", "Cy Cedar", "Di Dogwood", "Ed Elm", "Fay Fir"];
    const env = envelope({
      participants: [makePerson({ userId: "dana", name: "Dana Whitfield" }), ...names.map((n, i) => makePerson({ userId: `u${i}`, name: n }))],
      presence: ["dana", ...names.map((_, i) => `u${i}`)],
    });
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.getByText(/Waiting on/).textContent).toBe("Waiting on you, Ann Ash, Bo Birch, Cy Cedar, Di Dogwood, and 2 more");
  });

  it("tells a member who has not voted only about themselves", () => {
    const env = envelope({ presence: ["dana", "marcus"] });
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.getByText(/Waiting on/).textContent).toBe("Waiting on you");
  });

  it("says nothing to a member who has voted", () => {
    const env = envelope({ presence: ["dana", "marcus"] });
    env.state.stories[0].votedUserIds = ["marcus"];
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.queryByText(/Waiting on/)).toBeNull();
  });

  it("strips bidi overrides from waiting names", () => {
    const spoofed = "Marcus\u202EoknojO";
    const env = envelope({
      participants: [
        makePerson({ userId: "dana", name: "Dana Whitfield" }),
        makePerson({ userId: "marcus", name: spoofed }),
      ],
    });
    env.state.stories[0].votedUserIds = ["dana"];
    renderApp(<PokerRoom env={env} me={dana} />);
    const line = screen.getByText(/Waiting on/);
    expect(line.textContent).toBe("Waiting on MarcusoknojO");
    expect(line.textContent).not.toContain("\u202E");
  });

  // It sits under a centered table, beside a centered tally; flush left it read
  // as a misalignment rather than as a line of its own.
  it("centers the waiting line like the tally above it", () => {
    const env = envelope();
    env.state.stories[0].votedUserIds = ["dana"];
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.getByText(/Waiting on/).className).toContain("text-center");
  });

  it("says nothing once everyone expected has voted", () => {
    const env = envelope();
    env.state.stories[0].votedUserIds = ["dana", "marcus"];
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.queryByText(/Waiting on/)).toBeNull();
  });

  // The tally above this line already excludes away seats from its
  // denominator — an away seat shows zzz and cannot vote. Naming one here
  // made the footer contradict the table: "0 of 1 voted" over "Waiting on
  // Dana Whitfield, Marcus Okonjo".
  it("does not name an away seat the tally has already excluded", () => {
    // Dana is not in `presence`, so she is away and outside the denominator.
    const env = envelope();
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.getByText("0 of 1 voted")).toBeTruthy();
    const line = screen.getByText(/Waiting on/);
    expect(line.textContent).toBe("Waiting on Marcus Okonjo · Dana Whitfield is away");
  });

  it("says nothing once the only seat that could vote has", () => {
    const env = envelope();
    env.state.stories[0].votedUserIds = ["marcus"];
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.queryByText(/Waiting on/)).toBeNull();
  });

  it("says nothing once the round is revealed", () => {
    const env = envelope({ revealed: true });
    env.state.stories[0].votedUserIds = ["dana"];
    renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.queryByText(/Waiting on/)).toBeNull();
  });

  it("shows a member who has not voted nobody's name, theirs included", () => {
    const env = envelope();
    env.state.stories[0].votedUserIds = ["dana"];
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.getByText(/Waiting on/).textContent).toBe("Waiting on you");
  });
});

/**
 * The wiring, not the mechanism. Every other reconnect test constructs
 * `status` by hand and hands it straight to Table or to useRosterDelta, so
 * dropping `status={status}` from the page — where Table's default of "live"
 * silently takes over — leaves all of them green while a rejoin reads as the
 * whole room arriving at once.
 */
describe("PokerRoom reconnect wiring", () => {
  it("forwards status to the table so a reconnect is not read as new arrivals", () => {
    const roster = [
      makePerson({ userId: "dana", name: "Dana Whitfield" }),
      makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
      makePerson({ userId: "priya", name: "Priya Raman" }),
    ];
    const at = (presence: string[], status: "live" | "reconnecting") => (
      <PokerRoom env={envelope({ participants: roster, presence })} me={me} status={status} />
    );
    // A blip, then the socket returns carrying a roster that also gained
    // Priya. The assertion is on the returning frame rather than on the blip
    // itself: with no roster change there is nothing to animate either way,
    // so only a reconnect that brings somebody new tells the two apart.
    const { rerender } = renderApp(at(["dana", "marcus"], "live"));
    rerender(at(["dana", "marcus"], "reconnecting"));
    rerender(at(["dana", "marcus", "priya"], "live"));
    const seat = document.querySelector('[data-seat-user="priya"]') as HTMLElement;
    expect(seat).toBeTruthy();
    expect(seat.style.animation).toBe("");
  });
});

describe("removing someone from the room", () => {
  const fac: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
  const room = (over: Partial<Envelope> = {}) =>
    envelope({ presence: ["dana", "marcus"], ...over });

  it("offers the control to the facilitator, on every seat but their own", () => {
    renderApp(<PokerRoom env={room()} me={fac} />);
    expect(screen.getByRole("button", { name: "Remove Marcus Okonjo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove Dana Whitfield" })).toBeNull();
  });

  it("offers it to nobody else", () => {
    renderApp(<PokerRoom env={room()} me={me} />);
    expect(screen.queryAllByRole("button", { name: /^Remove / })).toHaveLength(0);
  });

  it("withdraws it from an ended room", () => {
    renderApp(
      <PokerRoom env={room({ endedAt: "2026-08-18T11:00:00.000Z" })} me={fac} />,
    );
    expect(screen.queryAllByRole("button", { name: /^Remove / })).toHaveLength(0);
  });

  it("sends the optional message, capped at 80 characters", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    const user = userEvent.setup();
    renderApp(<PokerRoom env={room()} me={fac} />);
    await user.click(screen.getByRole("button", { name: "Remove Marcus Okonjo" }));
    const box = screen.getByLabelText(/message/i) as HTMLTextAreaElement;
    // A close reason is 123 BYTES, so the cap is what stops a multi-byte
    // message being truncated mid-character on the wire.
    expect(box.maxLength).toBe(80);
    await user.type(box, "wrong room, sorry");
    await user.click(screen.getByRole("button", { name: "Remove from room" }));
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/sessions/sess-1/participants/marcus/remove",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ message: "wrong room, sorry" }),
        }),
      ),
    );
  });

  it("posts nothing when the confirm is dismissed", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const user = userEvent.setup();
    renderApp(<PokerRoom env={room()} me={fac} />);
    await user.click(screen.getByRole("button", { name: "Remove Marcus Okonjo" }));
    await user.click(screen.getByRole("button", { name: /keep them/i }));
    expect(roomCalls(fetchSpy).length).toBe(0);
  });
});

describe("the screen a removed person lands on", () => {
  it("is its own, and repeats what the facilitator said", () => {
    renderApp(
      <PokerRoom env={envelope()} me={me} status="kicked" kickReason="wrong room, sorry" />,
    );
    expect(screen.getByText(/wrong room, sorry/)).toBeTruthy();
    // Never the space-level wording: they still belong to the space.
    expect(screen.queryByText(/no longer have access to this space/)).toBeNull();
    expect(screen.queryByTestId("table-field")).toBeNull();
  });

  it("keeps the header's theme toggle for a removed or kicked viewer", () => {
    for (const status of ["kicked", "removed"] as const) {
      const seat = renderApp(<PokerRoom env={envelope()} me={me} status={status} />);
      expect(document.querySelector("[data-room-tools]")).not.toBeNull();
      // Off the table: nothing to invite to, export or put on a screen.
      expect(screen.queryByRole("button", { name: /invite/i })).toBeNull();
      expect(screen.queryByText("Export CSV")).toBeNull();
      expect(screen.queryByRole("link", { name: /present/i })).toBeNull();
      seat.unmount();
    }
  });

  it("stands on its own when nothing was said", () => {
    renderApp(<PokerRoom env={envelope()} me={me} status="kicked" />);
    expect(screen.getByRole("heading", { name: /shown the door/i })).toBeTruthy();
  });

  it("leaves an ordinary room alone", () => {
    renderApp(<PokerRoom env={envelope()} me={me} status="live" />);
    expect(screen.queryByRole("heading", { name: /shown the door/i })).toBeNull();
  });
});

describe("PokerRoom facilitator handoff", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 200 };
  const live = (over: Partial<Envelope> = {}) =>
    envelope({
      facilitatorConnected: true,
      participants: [
        makePerson({ userId: "dana", name: "Dana Whitfield" }),
        makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
        makePerson({ userId: "gabe", name: "Gabe Guest", guest: true }),
      ],
      ...over,
    });

  it("hands the chair to a named participant in one action", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    renderApp(<PokerRoom env={live()} me={dana} />);

    await openRoomMenu("Room options");
    await userEvent.click(screen.getByRole("menuitem", { name: /Hand off the room/ }));
    const roster = screen.getByRole("dialog");
    await userEvent.click(within(roster).getByRole("button", { name: /Marcus Okonjo/ }));

    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/sessions/sess-1/facilitator",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ userId: "marcus" }) }),
    );
  });

  it("offers neither itself nor a link guest as a recipient", async () => {
    renderApp(<PokerRoom env={live()} me={dana} />);
    await openRoomMenu("Room options");
    await userEvent.click(screen.getByRole("menuitem", { name: /Hand off the room/ }));
    const roster = screen.getByRole("dialog");
    expect(within(roster).queryByRole("button", { name: /Gabe Guest/ })).toBeNull();
    expect(within(roster).queryByRole("button", { name: /Dana Whitfield/ })).toBeNull();
  });

  it("gives a link guest in an ended session no menu button to open", () => {
    renderApp(
      <PokerRoom env={live({ endedAt: "2026-08-18T10:00:10.000Z" })} me={me} guest />,
    );
    expect(screen.queryByRole("button", { name: "Session actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Round and session actions" })).toBeNull();
  });

  it("does not offer the handoff to an ordinary seat, a guest, or an ended room", async () => {
    const handoff = { name: /Hand off the room/ };
    const seat = renderApp(<PokerRoom env={live()} me={me} />);
    await openRoomMenu("Room options");
    expect(screen.queryByRole("menuitem", handoff)).toBeNull();
    seat.unmount();

    const guest = renderApp(<PokerRoom env={live()} me={dana} guest />);
    await openRoomMenu("Room options");
    expect(screen.queryByRole("menuitem", handoff)).toBeNull();
    guest.unmount();

    renderApp(
      <PokerRoom env={live({ endedAt: "2026-08-18T10:00:10.000Z" })} me={dana} />,
    );
    // An ended room keeps its options (the export), but nothing to hand off.
    await openRoomMenu("Room options");
    expect(screen.queryByRole("menuitem", handoff)).toBeNull();
  });

  it("announces the new facilitator to everyone in the room", async () => {
    const { rerender } = renderApp(<PokerRoom env={live()} me={me} />);
    rerender(<PokerRoom env={live({ facilitatorId: "marcus", version: 2 })} me={me} />);
    expect(await screen.findByText("You're the facilitator now")).toBeTruthy();
  });

  it("names the new facilitator for the rest of the room", async () => {
    const other: Me = { id: "priya", name: "Priya Raman", avatarHue: 10 };
    const { rerender } = renderApp(<PokerRoom env={live()} me={other} />);
    rerender(<PokerRoom env={live({ facilitatorId: "marcus", version: 2 })} me={other} />);
    expect(await screen.findByText("Marcus Okonjo is the facilitator now")).toBeTruthy();
  });
});

describe("PokerRoom · the card you played", () => {
  /** The round after a reveal, with everyone's vote back from the server. */
  function revealed(votes: { userId: string; value: string }[], over: Partial<Envelope> = {}) {
    const base = envelope({ revealed: true, version: 2, ...over });
    return {
      ...base,
      state: {
        ...base.state,
        stories: [
          {
            ...base.state.stories[0],
            votedUserIds: votes.map((v) => v.userId),
            votes,
          },
        ],
      },
    } as Envelope;
  }

  const card = (face: string) => screen.getByRole("button", { name: face });

  // The strip takes the dock once the hand has sunk out (HAND_LEAVE_MS).
  const strip = async (text: string) => expect(await screen.findByText(text)).toBeTruthy();

  it("collapses the hand to a strip naming the card you played once revealed", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    const { rerender } = renderApp(<PokerRoom env={envelope()} me={me} />);
    await userEvent.click(card("3"));
    rerender(
      <PokerRoom
        env={revealed([
          { userId: "marcus", value: "3" },
          { userId: "dana", value: "5" },
        ])}
        me={me}
      />,
    );
    // The reveal clears the optimistic pick, so the strip has to read the
    // server's vote list or it names nothing.
    await strip("You played 3 · votes revealed");
    expect(screen.queryByRole("button", { name: "3" })).toBeNull();
    fetchSpy.mockRestore();
  });

  it("moves focus to the strip when it was on a card as the hand collapsed", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    const { rerender } = renderApp(<PokerRoom env={envelope()} me={me} />);
    await userEvent.click(card("3"));
    expect(document.activeElement).toBe(card("3"));
    rerender(<PokerRoom env={revealed([{ userId: "marcus", value: "3" }])} me={me} />);
    const stripEl = await screen.findByText("You played 3 · votes revealed");
    expect(document.activeElement).toBe(stripEl);
    fetchSpy.mockRestore();
  });

  it("keeps the hand exactly as it was while it leaves the dock at the reveal", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    const { rerender } = renderApp(<PokerRoom env={envelope()} me={me} />);
    await userEvent.click(card("3"));
    rerender(<PokerRoom env={revealed([{ userId: "marcus", value: "3" }])} me={me} />);
    // Leaving: still your pick, still pressed, no "votes revealed" anywhere in it.
    expect(card("3").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(/votes revealed/i)).toBeNull();
    await strip("You played 3 · votes revealed");
    fetchSpy.mockRestore();
  });

  it("still knows your card on a fresh mount after the reveal", async () => {
    renderApp(
      <PokerRoom
        env={revealed([
          { userId: "marcus", value: "8" },
          { userId: "dana", value: "5" },
        ])}
        me={me}
      />,
    );
    await strip("You played 8 · votes revealed");
  });

  it("says you did not vote for someone who never voted", async () => {
    renderApp(<PokerRoom env={revealed([{ userId: "dana", value: "5" }])} me={me} />);
    await strip("You did not vote · votes revealed");
  });

  it("brings the full hand back when the round is reset", async () => {
    const { rerender } = renderApp(
      <PokerRoom env={revealed([{ userId: "marcus", value: "3" }])} me={me} />,
    );
    await strip("You played 3 · votes revealed");
    rerender(<PokerRoom env={envelope({ version: 3 })} me={me} />);
    expect(card("3").getAttribute("data-played")).toBeNull();
  });

  it("shows a spectator no hand to mark", () => {
    const env = revealed([{ userId: "dana", value: "5" }]);
    renderApp(
      <PokerRoom
        env={{
          ...env,
          participants: [
            makePerson({ userId: "dana", name: "Dana Whitfield" }),
            makePerson({ userId: "marcus", name: "Marcus Okonjo", spectator: true }),
          ],
        }}
        me={me}
      />,
    );
    expect(screen.queryByRole("button", { name: "5" })).toBeNull();
  });

  it("keeps an offline spectator on the rail", () => {
    renderApp(
      <PokerRoom
        env={envelope({
          presence: ["marcus"],
          participants: [
            makePerson({ userId: "dana", name: "Dana Whitfield" }),
            makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
            makePerson({ userId: "priya", name: "Priya Rao", spectator: true }),
          ],
        })}
        me={me}
      />,
    );
    expect(screen.getByTestId("spectator-rail").textContent).toContain("Priya Rao");
  });
});

describe("PokerRoom present link", () => {
  it("opens the presenter view in a new tab", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response("{}", { status: 200 })));
    renderApp(<PokerRoom env={envelope()} me={me} />);
    const link = screen.getByRole("link", { name: "Present on a shared screen (opens a new tab)" });
    expect(link.getAttribute("href")).toBe("/session/sess-1/present?kind=poker");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener");
  });
});

describe("independent child rounds", () => {
  it("offers an explicit fresh round when dealing a child with earlier votes", async () => {
    const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
    const env=envelope({facilitatorId:me.id});
    env.state.roundVersion=7;
    env.state.stories.push({...env.state.stories[0],id:"child",title:"API child",parentId:"parent",contentRevision:1,scopeRevision:0,votedUserIds:[me.id]});
    renderApp(<PokerRoom env={env} me={me}/>);
    await userEvent.click(screen.getByRole("button",{name:"Deal API child"}));
    expect(roomCalls(spy).length).toBe(0);
    const dialog=screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button",{name:"Keep working on this round"}));
    expect(roomCalls(spy).length).toBe(0);
    await userEvent.click(screen.getByRole("button",{name:"Deal API child"}));
    await userEvent.click(screen.getByRole("button",{name:"Start fresh round"}));
    await waitFor(()=>expect(roomCalls(spy).length).toBe(1));
    expect(JSON.parse((roomCalls(spy)[0][1] as RequestInit).body as string)).toMatchObject({storyId:"child",freshRound:true,expectedCurrentStoryId:"story-1",expectedRoundVersion:7});
  });
  it("shows prior child acceptance as Needs review instead of Saved", () => {
    const env=envelope({facilitatorId:me.id,revealed:true});
    Object.assign(env.state.stories[0],{parentId:"parent",estimate:"3",estimateNeedsReview:true,estimateProvenance:"facilitator-set"});
    renderApp(<PokerRoom env={env} me={me}/>);
    expect(screen.getAllByText(/Needs review/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Saved 3/)).toBeNull();
  });
  it("says the round ends when an estimate is set on the story whose round is live, and sends the round it ends", async () => {
    const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
    const env=envelope({facilitatorId:me.id});
    Object.assign(env.state.stories[0],{parentId:"parent",contentRevision:1,scopeRevision:0});
    env.state.roundVersion=7;
    renderApp(<PokerRoom env={env} me={me}/>);
    await openRoomMenu();
    await userEvent.click(screen.getByRole("button",{name:"Set estimate"}));
    expect(screen.getByText("This round ends when you accept. Its votes are discarded.")).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText("Estimate card"),"3");
    await userEvent.click(screen.getByRole("button",{name:"Accept estimate"}));
    await waitFor(()=>expect(roomCalls(spy).length).toBe(1));
    expect(JSON.parse((roomCalls(spy)[0][1] as RequestInit).body as string)).toMatchObject({estimate:"3",storyId:"story-1",endRound:true,expectedCurrentStoryId:"story-1",expectedRoundVersion:7});
  });
  it("sets an estimate on a revealed round without ending it", async () => {
    const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
    const env=envelope({facilitatorId:me.id,revealed:true});
    Object.assign(env.state.stories[0],{parentId:"parent",contentRevision:1,scopeRevision:0});
    renderApp(<PokerRoom env={env} me={me}/>);
    await openRoomMenu();
    await userEvent.click(screen.getByRole("button",{name:"Set estimate"}));
    expect(screen.queryByText("This round ends when you accept. Its votes are discarded.")).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Estimate card"),"3");
    await userEvent.click(screen.getByRole("button",{name:"Accept estimate"}));
    await waitFor(()=>expect(roomCalls(spy).length).toBe(1));
    expect(JSON.parse((roomCalls(spy)[0][1] as RequestInit).body as string).endRound).toBeUndefined();
  });
  it("starts direct estimation with no selected card and records Facilitator-set", async () => {
    const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
    const env=envelope({facilitatorId:me.id});
    Object.assign(env.state.stories[0],{parentId:"parent",contentRevision:1,scopeRevision:0});
    renderApp(<PokerRoom env={env} me={me}/>);
    await openRoomMenu();
    await userEvent.click(screen.getByRole("button",{name:"Set estimate"}));
    const save=screen.getByRole("button",{name:"Accept estimate"}) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText("Estimate card"),"3");
    await userEvent.click(save);
    await waitFor(()=>expect(roomCalls(spy).length).toBe(1));
    expect(JSON.parse((roomCalls(spy)[0][1] as RequestInit).body as string)).toMatchObject({acceptanceMode:"facilitator-set",estimate:"3",storyId:"story-1"});
  });
});

it("keeps scope edits explicit and submits the reviewed round snapshot", async () => {
 const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
 const env=envelope({facilitatorId:me.id});env.state.roundVersion=2;
 Object.assign(env.state.stories[0],{parentId:"parent",contentRevision:4,scopeRevision:0});
 renderApp(<PokerRoom env={env} me={me}/>);
 await openRoomMenu();
 await userEvent.click(screen.getByRole("button",{name:"Change scope"}));
 await userEvent.clear(screen.getByLabelText("Title"));
 await userEvent.type(screen.getByLabelText("Title"),"More scope");
 expect(roomCalls(spy).length).toBe(0);
 await userEvent.click(screen.getByRole("button",{name:"Change scope and restart review"}));
 await waitFor(()=>expect(roomCalls(spy).length).toBe(1));
 expect(JSON.parse((roomCalls(spy)[0][1] as RequestInit).body as string)).toMatchObject({title:"More scope",scopeRestart:true,expectedRoundVersion:2,expectedCurrentStoryId:"story-1",expectedRevision:4});
});

it("shows a newly revealed child round as unsaved when only an older estimate exists", () => {
 const env=envelope({facilitatorId:me.id,revealed:true});env.state.roundVersion=9;
 Object.assign(env.state.stories[0],{parentId:"parent",estimate:"3",estimateNeedsReview:false,acceptedRoundVersion:4,estimateProvenance:"poker",results:{histogram:[],consensus:true,count:1,median:5}});
 renderApp(<PokerRoom env={env} me={me}/>);
 expect(screen.getByRole("button",{name:"Vote again"})).toBeTruthy();
 expect(screen.queryByText(/^Saved 3/)).toBeNull();
});

it("keeps child acceptance and scope-review dialogs accessible", async () => {
 const env=envelope({facilitatorId:me.id});
 Object.assign(env.state.stories[0],{parentId:"parent",contentRevision:1,scopeRevision:0});
 const {container}=renderApp(<PokerRoom env={env} me={me}/>);
 await openRoomMenu();
 await userEvent.click(screen.getByRole("button",{name:"Set estimate"}));
 await expectNoViolations(container);
 expect(screen.getByRole("button",{name:"Accept estimate"}).className).toContain("min-h");
 await userEvent.click(screen.getByRole("button",{name:"Cancel"}));
 await openRoomMenu();
 await userEvent.click(screen.getByRole("button",{name:"Change scope"}));
 await expectNoViolations(container);
});

it("saves a revealed child as Poker with its reviewed identity, scope and round", async () => {
 const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
 const env=envelope({facilitatorId:me.id,revealed:true});env.state.roundVersion=11;
 Object.assign(env.state.stories[0],{parentId:"parent",contentRevision:7,scopeRevision:3,results:{histogram:[{value:"5",count:1}],median:5,average:5,consensus:true}});
 renderApp(<PokerRoom env={env} me={me}/>);
 expect(roomCalls(spy).length).toBe(0);
 await userEvent.click(screen.getByRole("button",{name:"Save Poker estimate 5 to Rate-limit the join endpoint"}));
 await waitFor(()=>expect(roomCalls(spy).length).toBe(1));
 expect(JSON.parse((roomCalls(spy)[0][1] as RequestInit).body as string)).toMatchObject({storyId:"story-1",estimate:"5",acceptanceMode:"poker",expectedRevision:7,expectedScopeRevision:3,expectedRoundVersion:11});
});

it("sends the observed identity and round when dealing an unvoted child", async () => {
 const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
 const env=envelope({facilitatorId:me.id});env.state.roundVersion=17;
 env.state.stories.push({...env.state.stories[0],id:"child",title:"Unvoted child",parentId:"parent"});
 renderApp(<PokerRoom env={env} me={me}/>);
 await userEvent.click(screen.getByRole("button",{name:"Deal Unvoted child"}));
 await waitFor(()=>expect(roomCalls(spy).length).toBe(1));
 expect(JSON.parse((roomCalls(spy)[0][1] as RequestInit).body as string)).toMatchObject({storyId:"child",expectedCurrentStoryId:"story-1",expectedRoundVersion:17});
});

it.each(["historical", "facilitator-set"])("keeps a previous flat %s estimate separate from the new round", (provenance) => {
 const env=envelope({facilitatorId:me.id,revealed:true});env.state.roundVersion=17;
 Object.assign(env.state.stories[0],{parentId:null,splitRevision:0,estimate:"3",acceptedRoundVersion:null,estimateProvenance:provenance});
 renderApp(<PokerRoom env={env} me={me}/>);
 expect(screen.queryByText(/^Saved 3/)).toBeNull();
 expect(screen.getByText(/^Accepted 3/)).toBeTruthy();
 expect(screen.getByRole("button",{name:/^(Save \d+|Vote again)/})).toBeTruthy();
});

it("sends the observed snapshot for Next to an unvoted child", async () => {
 const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
 const env=envelope({facilitatorId:me.id,revealed:true});env.state.roundVersion=17;
 Object.assign(env.state.stories[0],{estimate:"3",acceptedRoundVersion:17});
 env.state.stories.push({...env.state.stories[0],id:"child",title:"Unvoted child",estimate:null,parentId:"parent"});
 renderApp(<PokerRoom env={env} me={me}/>);
 await userEvent.click(screen.getByRole("button",{ name: /^Next story: .*Unvoted child$/ }));
 expect(screen.queryByRole("dialog")).toBeNull();
 await waitFor(()=>expect(roomCalls(spy).length).toBe(1));
 expect(JSON.parse((roomCalls(spy)[0][1] as RequestInit).body as string)).toMatchObject({storyId:"child",expectedCurrentStoryId:"story-1",expectedRoundVersion:17});
});

it("keeps a nullable split parent acceptance unsaved for the current round", () => {
 const env=envelope({facilitatorId:me.id,revealed:true});env.state.roundVersion=17;
 Object.assign(env.state.stories[0],{parentId:null,splitRevision:2,estimate:"3",acceptedRoundVersion:null,estimateProvenance:"historical"});
 renderApp(<PokerRoom env={env} me={me}/>);
 expect(screen.getByRole("button",{name:/^(Save \d+|Vote again)/})).toBeTruthy();
 expect(screen.queryByText(/^Saved 3/)).toBeNull();
});

it("groups a split in the queue and keeps the one editor on its card in the main story area", async () => {
  const env=envelope({facilitatorId:me.id,facilitatorConnected:true});const parent=env.state.stories[0];Object.assign(parent,{planningRole:"context",estimate:"13"});
  env.state.stories.push({...parent,id:"child",title:"API",parentId:parent.id,planningRole:"planning",estimate:null});env.state.currentStoryId="child";
  renderApp(<PokerRoom env={env} me={me}/>);const queue=screen.getByRole("complementary",{name:"Story queue"});
  expect(within(queue).getByText("On the table: API")).toBeTruthy();expect(within(queue).queryByRole("button",{name:"More for API"})).toBeNull();
  await userEvent.click(screen.getByRole("button",{name:"Show the split"}));
  await userEvent.click(screen.getByRole("button",{name:"More for API"}));await userEvent.click(screen.getByRole("button",{name:"Rename or add notes"}));
  expect(screen.getAllByRole("textbox",{name:"Title for API"}).length).toBe(1);
});
it("redacts the whole room when reading authority is refused during reconciliation",async()=>{
  const env=envelope({facilitatorId:me.id});const spy=vi.spyOn(globalThis,"fetch").mockImplementation((input,init)=>{if(String(input).includes("plugins/panels"))return Promise.resolve(new Response("[]"));if(init?.method === "POST")return Promise.reject(new TypeError("response lost"));return Promise.resolve(new Response('{"error":"access removed"}',{status:403}));});
  renderApp(<PokerRoom env={env} me={me}/>);await userEvent.click(screen.getByRole("button",{name:"Split this story"}));await userEvent.type(screen.getByRole("textbox",{name:"Name a story, then press Enter"}),"Secret draft{Enter}");await screen.findByText("Your access to this room was removed.");expect(screen.queryByText("Rate-limit the join endpoint")).toBeNull();expect(screen.queryByDisplayValue("Secret draft")).toBeNull();expect(roomCalls(spy).length).toBe(2);
});

it("keeps room and queue counts at two planning units when an adopted parent gets a new proposal",()=>{
  const env=envelope({facilitatorId:me.id});const parent={...env.state.stories[0],planningRole:"context" as const,estimate:"13"};env.state.stories=[parent,{...parent,id:"api",title:"API",parentId:parent.id,planningRole:"planning",estimate:"3"},{...parent,id:"ui",title:"UI",parentId:parent.id,planningRole:"planning",estimate:"5"},{...parent,id:"draft",title:"New proposal",parentId:parent.id,planningRole:"proposed",estimate:null}];env.state.currentStoryId="api";
  renderApp(<PokerRoom env={env} me={me}/>);const queue=screen.getByRole("complementary",{name:"Story queue"});expect(within(queue).getByText("2 estimated, 0 without an estimate · 1 drafted")).toBeTruthy();expect(within(queue).getByText(/· 2 stories$/)).toBeTruthy();expect(screen.getByText("Split into 2 stories · 1 more drafted")).toBeTruthy();expect(within(screen.getByRole("region",{name:"On the table"})).getByText(/^1 of 2/)).toBeTruthy();expect(within(queue).queryByText(/3 stories/)).toBeNull();
});

it("groups unfinished children beneath context and names stale accepted estimates", () => {
  const env = envelope({ endedAt: "2026-10-10", facilitatorId: me.id });
  const base = env.state.stories[0];
  env.state.stories = [
    { ...base, id: "parent", title: "Original ticket", planningRole: "context", estimate: "13" },
    { ...base, id: "a", parentId: "parent", title: "API", planningRole: "planning", estimate: "3" },
    { ...base, id: "b", parentId: "parent", title: "UI", planningRole: "planning", estimate: "5", estimateNeedsReview: true },
    { ...base, id: "c", parentId: "parent", title: "Remaining scope", planningRole: "planning", estimate: null },
  ];
  env.state.dependencies = [
    {id:"edge-a",parentId:"parent",blockerId:"a",dependentId:"c",reviewState:"planning",retiredAt:null},
    {id:"edge-b",parentId:"parent",blockerId:"removed",dependentId:"c",reviewState:"blocker-removed-review",retiredAt:null},
  ];
  env.state.stories.push({...base,id:"removed",parentId:"parent",title:"Removed permissions",planningRole:"planning",removedAt:"2026-10-10",estimate:null});
  renderApp(<PokerRoom env={env} me={me} />);
  const table = screen.getByRole("table", {name: "Stories"});
  const row = (title: string) => within(table).getByTitle(title).closest("tr")!;
  expect(within(row("UI")).getByText("Needs review · previous 5")).toBeTruthy();
  expect(within(row("API")).getByText("3")).toBeTruthy();
  expect(within(row("Remaining scope")).getByText("Not estimated")).toBeTruthy();
  expect(within(row("Remaining scope")).getByText("Blocked by API · Planning dependency · Completion not checked")).toBeTruthy();
  expect(within(row("Remaining scope")).getByText("Blocked by Removed permissions · Needs review · blocker unavailable or changed")).toBeTruthy();
});

it("offers a reviewed leave-unestimated action without accepting points", async () => {
  const env = envelope({facilitatorId: me.id, revealed: true});
  env.state.roundVersion = 9;
  const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
  renderApp(<PokerRoom env={env} me={me} />);
  await openRoomMenu();
  await userEvent.click(screen.getByRole("button",{name:"Leave unestimated"}));
  const calls=roomCalls(spy);
  expect(calls).toEqual([["/api/sessions/sess-1/actions/select",expect.objectContaining({method:"POST",body:JSON.stringify({storyId:env.state.currentStoryId,leaveUnestimated:true,expectedCurrentStoryId:env.state.currentStoryId,expectedRoundVersion:9})})]]);
});

it("names the exact blank child on Next and starts its round without a review", async () => {
  const env = envelope({facilitatorId:me.id,revealed:true});
  const base=env.state.stories[0];
  env.state.roundVersion=12;
  env.state.stories=[{...base,id:"parent",title:"Original",planningRole:"context",estimate:"13"},{...base,id:base.id,parentId:"parent",title:"API",planningRole:"planning",estimate:"3",acceptedRoundVersion:12},{...base,id:"blank",parentId:"parent",title:"Remaining scope",planningRole:"planning",estimate:null,votedUserIds:[]}];
  renderApp(<PokerRoom env={env} me={me} />);
  const spy=vi.spyOn(globalThis,"fetch").mockImplementation(answering(new Response(null,{status:204})));
  await userEvent.click(screen.getByRole("button",{ name: /^Next story: .*Remaining scope$/ }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(()=>expect(roomCalls(spy).some(call=>String(call[0]).endsWith("/actions/select")&&JSON.parse((call[1] as RequestInit).body as string).storyId==="blank")).toBe(true));
});

it("disables leaving a story while the room is reconnecting", async () => {
  renderApp(<PokerRoom env={envelope({facilitatorId:me.id})} me={me} status="reconnecting" />);
  await openRoomMenu();
  expect((screen.getByRole("button",{name:"Leave unestimated"}) as HTMLButtonElement).disabled).toBe(true);
});

it.each(["", "Original ticket"])("keeps the parent identity in view while Next names the story for title %j", async title => {
  const env = envelope({facilitatorId:me.id,revealed:true});
  const base = env.state.stories[0]; env.state.roundVersion = 12;
  env.state.stories = [
    {...base,id:"parent",parentId:null,title,ref:"PAR-142",planningRole:"context",estimate:"13"},
    {...base,parentId:"parent",title:"API",planningRole:"planning",estimate:"3",acceptedRoundVersion:12},
    {...base,id:"blank",parentId:"parent",title:"Remaining scope",planningRole:"planning",estimate:null,votedUserIds:[]},
  ];
  renderApp(<PokerRoom env={env} me={me} />);
  expect(screen.getByRole("heading",{name:title || "PAR-142"})).toBeTruthy();
  expect(screen.getByText("Split into 2 stories")).toBeTruthy();
  expect(screen.getByRole("button",{ name: /^Next story: .*Remaining scope$/ })).toBeTruthy();
});

describe("splitting the story on the table", () => {
  const ticket = () => document.querySelector("header") as HTMLElement;
  const hand = () => document.querySelector("[data-poker-hand]") as HTMLElement;
  const composer = () => screen.queryByRole("textbox", { name: "Name a story, then press Enter" }) as HTMLInputElement | null;
  function drafted() {
    const env = envelope({ facilitatorConnected: true });
    const parent = env.state.stories[0];
    env.state.stories.push(
      { ...parent, id: "a", ref: "", title: "Throttle per key", parentId: parent.id, planningRole: "proposed" },
      { ...parent, id: "b", ref: "", title: "Shared counter", parentId: parent.id, planningRole: "proposed" },
    );
    env.state.dependencies = [{ id: "edge", parentId: parent.id, blockerId: "a", dependentId: "b", reviewState: "planning", retiredAt: null }];
    return env;
  }

  it("shows nothing of it in an ordinary round, and one quiet entry to the facilitator alone", () => {
    const seat = renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={me} />);
    expect(screen.queryByRole("button", { name: "Split this story" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull();
    expect(composer()).toBeNull();
    expect(ticket().getAttribute("data-fan-strip")).toBe("ticket");
    seat.unmount();
    renderApp(<PokerRoom env={envelope({ facilitatorId: me.id })} me={me} />);
    expect(screen.getAllByRole("button", { name: "Split this story" }).length).toBe(1);
    expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull();
    expect(composer()).toBeNull();
  });

  it("withdraws the entry from an ended room, a reconnecting one and a child story", () => {
    const ended = renderApp(<PokerRoom env={envelope({ facilitatorId: me.id, endedAt: "2026-10-10" })} me={me} />);
    expect(screen.queryByRole("button", { name: "Split this story" })).toBeNull();
    ended.unmount();
    const paused = renderApp(<PokerRoom env={envelope({ facilitatorId: me.id })} me={me} status="reconnecting" />);
    expect(screen.queryByRole("button", { name: "Split this story" })).toBeNull();
    paused.unmount();
    const env = envelope({ facilitatorId: me.id });
    env.state.stories[0].parentId = "elsewhere";
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.queryByRole("button", { name: "Split this story" })).toBeNull();
  });

  it("opens from its entry with the input focused and empty, slims the ticket and tucks the table and hand away", async () => {
    renderApp(<PokerRoom env={envelope({ facilitatorId: me.id })} me={me} />);
    expect(hand().hasAttribute("data-tucked")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Split this story" }));
    const input = composer()!;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("");
    expect(ticket().getAttribute("data-fan-strip")).toBe("slim");
    expect(within(ticket()).getByRole("heading", { name: "Rate-limit the join endpoint" })).toBeTruthy();
    expect(within(ticket()).getByText("Splitting")).toBeTruthy();
    expect(hand().hasAttribute("data-tucked")).toBe(true);
    expect(hand().hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("button", { name: "Reveal" })).toBeNull();
    await openRoomMenu("Room options");
    expect(screen.getByRole("menuitem", { name: "End room" })).toBeTruthy();
    // The table is tucked and inert, so the round's own controls stay out.
    expect(screen.queryByRole("button", { name: "Round actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Vote again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Leave unestimated" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Auto-reveal" })).toBeNull();
    expect(screen.queryByRole("group", { name: "This round" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Room options" }));
    await userEvent.click(input);
    await userEvent.keyboard("s");
    expect(input.value).toBe("s");
  });

  it("has no single-key shortcut: a stray S opens nothing, even for the facilitator", async () => {
    renderApp(<PokerRoom env={envelope({ facilitatorId: me.id })} me={me} />);
    await userEvent.keyboard("s");
    await userEvent.keyboard("S");
    expect(composer()).toBeNull();
    expect(screen.getByRole("button", { name: "Split this story" }).hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it("puts the ticket back when a split with no cards is canceled", async () => {
    renderApp(<PokerRoom env={envelope({ facilitatorId: me.id })} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Split this story" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(composer()).toBeNull();
    expect(ticket().getAttribute("data-fan-strip")).toBe("ticket");
    expect(hand().hasAttribute("data-tucked")).toBe(false);
    expect(screen.getByRole("button", { name: "Reveal" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Split this story" }));
  });

  it("gives a participant the strip, the arriving cards and their links, with the hand tucked and nothing to press", () => {
    const view = renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={me} />);
    expect(hand().hasAttribute("data-tucked")).toBe(false);
    view.rerender(<PokerRoom env={{ ...drafted(), version: 2 }} me={me} />);
    expect(ticket().getAttribute("data-fan-strip")).toBe("slim");
    const fan = screen.getByRole("region", { name: "Stories split from Rate-limit the join endpoint" });
    expect(within(fan).getAllByRole("listitem").filter((card) => card.dataset.storyId).length).toBe(2);
    expect(within(fan).getByText("waits on Throttle per key")).toBeTruthy();
    expect(within(fan).queryAllByRole("button")).toEqual([]);
    expect(within(fan).queryByRole("textbox")).toBeNull();
    expect(within(fan).queryByText("Anything left over?")).toBeNull();
    expect(hand().hasAttribute("data-tucked")).toBe(true);
    expect(screen.queryByText(/only the facilitator/i)).toBeNull();
  });

  it("makes the on-table slip the ticket and puts the round's controls in the split header", async () => {
    const env = envelope({ facilitatorId: me.id });
    const parent = { ...env.state.stories[0], planningRole: "context" as const };
    env.state.stories = [
      parent,
      { ...parent, id: "a", ref: "", title: "Throttle per key", parentId: parent.id, planningRole: "planning", estimate: "3" },
      { ...parent, id: "b", ref: "", title: "Shared counter", parentId: parent.id, planningRole: "planning" },
    ];
    env.state.currentStoryId = "b";
    renderApp(<PokerRoom env={env} me={me} />);
    const onTable = screen.getByRole("region", { name: "On the table" });
    expect(within(onTable).getByRole("heading", { name: "Shared counter" })).toBeTruthy();
    expect(within(onTable).getByText("2 of 2")).toBeTruthy();
    expect(within(onTable).getByRole("button", { name: "Reveal votes for Shared counter" })).toBeTruthy();
    await openRoomMenu();
    expect(within(onTable).getByRole("button", { name: "Leave unestimated" })).toBeTruthy();
    expect(within(ticket()).getByRole("button", { name: /Reveal/ })).toBeTruthy();
    expect(screen.queryAllByRole("heading", { name: "Shared counter", level: 2 }).filter((h) => !h.classList.contains("sr-only"))).toHaveLength(0);
    await userEvent.click(within(ticket()).getByRole("button", { name: "Split options" }));
    expect(screen.getByRole("button", { name: "Add stories" })).toBeTruthy();
    expect(hand().hasAttribute("data-tucked")).toBe(false);
    expect(screen.queryByRole("button", { name: "Split this story" })).toBeNull();
  });

  it("opens a split from the queue beside an unrelated round, and goes back to the table", async () => {
    const env = envelope({ facilitatorConnected: true });
    const parent = { ...env.state.stories[0], id: "split", title: "Earlier ticket", ref: "PLAT-400", planningRole: "context" as const };
    env.state.stories.push(parent, { ...parent, id: "a", ref: "", title: "Throttle per key", parentId: "split", planningRole: "planning", estimate: "3" });
    renderApp(<PokerRoom env={env} me={me} />);
    expect(ticket().getAttribute("data-fan-strip")).toBe("ticket");
    await userEvent.click(screen.getByRole("button", { name: "Show the split of Earlier ticket" }));
    expect(within(ticket()).getByRole("heading", { name: "Earlier ticket" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "On the table" })).getByRole("heading", { name: "Rate-limit the join endpoint" })).toBeTruthy();
    expect(hand().hasAttribute("data-tucked")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Back to the table" }));
    expect(ticket().getAttribute("data-fan-strip")).toBe("ticket");
  });

  it("has no axe violations mid-split for the facilitator", async () => {
    const view = renderApp(<PokerRoom env={envelope({ facilitatorId: me.id })} me={me} />);
    view.rerender(<PokerRoom env={{ ...drafted(), facilitatorId: me.id, version: 2 }} me={me} />);
    expect(composer()).toBeTruthy();
    expect(hand().hasAttribute("data-tucked")).toBe(true);
    await expectNoViolations(view.container);
  });

  function parked(over: Partial<Envelope> = {}) {
    const env = { ...drafted(), ...over };
    env.state.stories[0].draftsParked = true;
    return env;
  }
  const parkRequests = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls
      .filter((call) => String(call[0]).includes("/actions/park-drafts"))
      .map((call) => JSON.parse((call[1] as RequestInit).body as string));

  it("gives everyone a votable round when a story is dealt with drafts already under it, and keeps the drafts one press away", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const env = parked({ facilitatorId: me.id });
    env.state.stories[0].votedUserIds = ["dana"];
    const view = renderApp(<PokerRoom env={env} me={me} />);
    expect(hand().hasAttribute("data-tucked")).toBe(false);
    expect(hand().hasAttribute("inert")).toBe(false);
    expect(ticket().getAttribute("data-fan-strip")).toBe("ticket");
    expect(within(ticket()).getByRole("heading", { name: "Rate-limit the join endpoint" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reveal" })).toBeTruthy();
    await openRoomMenu();
    expect(screen.getByRole("button", { name: "Vote again" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Round actions" }));
    expect(screen.getByText("2 draft stories")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull();
    await expectNoViolations(view.container);

    await userEvent.click(screen.getByRole("button", { name: "Continue splitting" }));
    await waitFor(() => expect(parkRequests(spy)).toEqual([{ parentId: "story-1", parked: false }]));
    spy.mockRestore();
  });

  it("puts a tucked split back behind the round for everyone when the facilitator goes back to the table", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<PokerRoom env={{ ...drafted(), facilitatorId: me.id }} me={me} />);
    expect(hand().hasAttribute("data-tucked")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Back to the table" }));
    await waitFor(() => expect(parkRequests(spy)).toEqual([{ parentId: "story-1", parked: true }]));
    spy.mockRestore();
  });

  it("says in the room's error row when the drafts could not be brought back", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(
      answering(new Response(JSON.stringify({ error: "this story is not an active planning unit" }), { status: 409 })),
    );
    renderApp(<PokerRoom env={parked({ facilitatorId: me.id })} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue splitting" }));
    expect(await screen.findByText("this story is not an active planning unit")).toBeTruthy();
    expect(screen.getByText("2 draft stories")).toBeTruthy();
    spy.mockRestore();
  });

  it("shows a participant the dealt story and its hand, with the drafts as a count and nothing to press for them", () => {
    renderApp(<PokerRoom env={parked()} me={me} />);
    expect(hand().hasAttribute("data-tucked")).toBe(false);
    expect(screen.getByText("2 draft stories")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue splitting" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Back to the table" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull();
  });

  it("keeps a split that is being drafted on the table tucked for someone who opens the room partway through", () => {
    renderApp(<PokerRoom env={drafted()} me={me} />);
    expect(hand().hasAttribute("data-tucked")).toBe(true);
    expect(screen.getByRole("list", { name: "Stories in this split" })).toBeTruthy();
    expect(screen.queryByText("2 draft stories")).toBeNull();
    expect(screen.queryByRole("button", { name: "Back to the table" })).toBeNull();
  });

  function undoneBesideAFlatStory(): Envelope {
    const env = committedBesideAFlatStory();
    env.version += 1;
    env.state.currentStoryId = "flat";
    env.state.stories = env.state.stories.map((story) =>
      story.id === "story-1"
        ? { ...story, planningRole: "planning" as const, draftsParked: true }
        : story.parentId === "story-1"
          ? { ...story, planningRole: "proposed" as const }
          : story,
    );
    return env;
  }
  function servingUndo(after: Envelope) {
    return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (String(input).includes("/plugins/panels")) return Promise.resolve(new Response("[]", { status: 200 }));
      if (init?.method === "POST") return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(new Response(JSON.stringify(after), { status: 200 }));
    });
  }
  const queue = () => screen.getByRole("complementary", { name: /Story queue/ });

  it("leaves the split view when a split shown from the queue is undone, and says the ticket is one story with its drafts kept", async () => {
    const env = committedBesideAFlatStory();
    env.state.currentStoryId = "flat";
    const spy = servingUndo(undoneBesideAFlatStory());
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Show the split of Rate-limit the join endpoint" }));
    await userEvent.click(screen.getByRole("button", { name: "Undo split" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Undo this split?" })).getByRole("button", { name: "Undo split" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull());
    expect(ticket().getAttribute("data-fan-strip")).toBe("ticket");
    expect(within(ticket()).getByRole("heading", { name: "Unrelated ticket" })).toBeTruthy();
    expect(composer()).toBeNull();
    expect(screen.queryByText("Splitting")).toBeNull();
    expect(within(queue()).queryByText(/splitting/i)).toBeNull();
    expect(within(queue()).queryByRole("button", { name: /Show the split of Rate-limit/ })).toBeNull();
    expect(within(queue()).getByRole("button", { name: "Continue splitting Rate-limit the join endpoint, 2 draft stories" })).toBeTruthy();
    expect(await screen.findByText("Split undone. PLAT-412 is one story again. 2 draft stories are kept.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(queue()).getByRole("button", { name: "Deal Rate-limit the join endpoint" })));
    spy.mockRestore();
  });

  it("lands on the ticket's Deal after an undo also when the ticket keeps a total that needs review", async () => {
    const env = committedBesideAFlatStory();
    env.state.currentStoryId = "flat";
    const undone = undoneBesideAFlatStory();
    Object.assign(undone.state.stories[0], { estimate: "16", estimateProvenance: "story-total", estimateNeedsReview: true, splitRevision: 7 });
    const spy = servingUndo(undone);
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Show the split of Rate-limit the join endpoint" }));
    await userEvent.click(screen.getByRole("button", { name: "Undo split" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Undo this split?" })).getByRole("button", { name: "Undo split" }));
    await waitFor(() => expect(document.activeElement).toBe(within(queue()).getByRole("button", { name: "Deal Rate-limit the join endpoint" })));
    spy.mockRestore();
  });

  it("names the rename when Back to the table is held back by one that is not saved", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<PokerRoom env={{ ...drafted(), facilitatorId: me.id }} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Rename or add notes to Throttle per key" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Title for Throttle per key" }), " v2");
    await userEvent.click(screen.getByRole("button", { name: "Back to the table" }));
    expect(await screen.findByText("Save or cancel the rename first")).toBeTruthy();
    expect(parkRequests(spy)).toEqual([]);
    spy.mockRestore();
  });

  it("does not let text typed before the undo hold the split open", async () => {
    const env = committedBesideAFlatStory();
    env.state.currentStoryId = "flat";
    const spy = servingUndo(undoneBesideAFlatStory());
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Show the split of Rate-limit the join endpoint" }));
    await userEvent.click(screen.getByRole("button", { name: "More for Throttle per key" }));
    await userEvent.click(screen.getByRole("button", { name: "Rename or add notes" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Notes for Throttle per key" }), "half a thought");
    await userEvent.click(screen.getByRole("button", { name: "Undo split" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Undo this split?" })).getByRole("button", { name: "Undo split" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull());
    spy.mockRestore();
  });

  it("never puts a story whose drafts are set aside on stage by itself", () => {
    const env = undoneBesideAFlatStory();
    env.state.currentStoryId = null;
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull();
    expect(screen.queryByText("Splitting")).toBeNull();
    expect(screen.getByText("Nothing on the table")).toBeTruthy();
  });

  it("reopens set-aside drafts from the queue for everyone, and shows the split once the room says so", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const env = undoneBesideAFlatStory();
    const view = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(within(queue()).getByRole("button", { name: "Continue splitting Rate-limit the join endpoint, 2 draft stories" }));
    await waitFor(() => expect(parkRequests(spy)).toEqual([{ parentId: "story-1", parked: false }]));
    const reopened: Envelope = {
      ...env,
      version: env.version + 1,
      state: { ...env.state, stories: env.state.stories.map((story) => (story.id === "story-1" ? { ...story, draftsParked: false } : story)) },
    };
    view.rerender(<PokerRoom env={reopened} me={me} />);
    await waitFor(() => expect(screen.getByRole("list", { name: "Stories in this split" })).toBeTruthy());
    expect(composer()).toBeTruthy();
    spy.mockRestore();
  });

  it("shows a participant set-aside drafts in the queue as a count, with no split on stage and nothing to press", () => {
    const env = { ...undoneBesideAFlatStory(), facilitatorId: "dana" };
    renderApp(<PokerRoom env={env} me={me} />);
    expect(within(queue()).getByText("2 draft stories")).toBeTruthy();
    expect(within(queue()).queryByRole("button", { name: /draft stor/ })).toBeNull();
    expect(within(queue()).queryByText(/splitting/i)).toBeNull();
    expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull();
  });

  function committedBesideAFlatStory() {
    const env = envelope({ facilitatorId: me.id });
    const parent = { ...env.state.stories[0], planningRole: "context" as const };
    env.state.stories = [
      parent,
      { ...parent, id: "a", ref: "", title: "Throttle per key", parentId: parent.id, planningRole: "planning", estimate: "3" },
      { ...parent, id: "b", ref: "", title: "Shared counter", parentId: parent.id, planningRole: "planning" },
      { ...parent, id: "flat", ref: "PLAT-9", title: "Unrelated ticket", planningRole: "planning" },
      { ...parent, id: "flat-two", ref: "PLAT-10", title: "Second unrelated ticket", planningRole: "planning" },
    ];
    env.state.currentStoryId = "b";
    return env;
  }
  const dealtElsewhere = (env: Envelope, storyId: string): Envelope => ({ ...env, version: env.version + 1, state: { ...env.state, currentStoryId: storyId } });

  it("keeps a split that opened by itself, and the text typed into it, when another story is dealt from elsewhere", async () => {
    const env = committedBesideAFlatStory();
    const view = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Show the split" }));
    await userEvent.click(screen.getByRole("button", { name: "More for Throttle per key" }));
    await userEvent.click(screen.getByRole("button", { name: "Rename or add notes" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Notes for Throttle per key" }), "half a thought");
    view.rerender(<PokerRoom env={dealtElsewhere(env, "flat")} me={me} />);
    await waitFor(() => expect(within(screen.getByRole("region", { name: "On the table" })).getByRole("heading", { name: "Unrelated ticket" })).toBeTruthy());
    expect((screen.getByRole("textbox", { name: "Notes for Throttle per key" }) as HTMLTextAreaElement).value).toBe("half a thought");
  });

  it("keeps a split opened from the queue, and the text typed into it, when the table changes", async () => {
    const env = committedBesideAFlatStory();
    env.state.currentStoryId = "flat";
    const view = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Show the split of Rate-limit the join endpoint" }));
    await userEvent.click(screen.getByRole("button", { name: "More for Throttle per key" }));
    await userEvent.click(screen.getByRole("button", { name: "Rename or add notes" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Notes for Throttle per key" }), "half a thought");
    view.rerender(<PokerRoom env={dealtElsewhere(env, "flat-two")} me={me} />);
    await waitFor(() => expect(within(screen.getByRole("region", { name: "On the table" })).getByRole("heading", { name: "Second unrelated ticket" })).toBeTruthy());
    expect((screen.getByRole("textbox", { name: "Notes for Throttle per key" }) as HTMLTextAreaElement).value).toBe("half a thought");
  });

  it("opens a split whose stories were all removed, so they can be restored", async () => {
    const env = envelope({ facilitatorId: me.id });
    const parent = { ...env.state.stories[0], id: "split", title: "Earlier ticket", ref: "PLAT-400" };
    env.state.stories.push(parent, { ...parent, id: "a", ref: "", title: "Throttle per key", parentId: "split", planningRole: "proposed", removedAt: "2026-10-10" });
    const seat = renderApp(<PokerRoom env={{ ...env, facilitatorId: "dana" }} me={me} />);
    expect(within(queue()).queryByText(/splitting|drafted/i)).toBeNull();
    expect(within(queue()).queryByRole("button", { name: /removed stor/ })).toBeNull();
    seat.unmount();
    renderApp(<PokerRoom env={env} me={me} />);
    expect(within(queue()).queryByText(/splitting|drafted/i)).toBeNull();
    expect(within(queue()).getByRole("button", { name: "Deal Earlier ticket" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Show the removed story of Earlier ticket" }));
    expect(within(ticket()).getByRole("heading", { name: "Earlier ticket" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo removal of Throttle per key" })).toBeTruthy();
  });

  it("sends the round it ends when an estimate is set from the card whose round is live", async () => {
    const env = committedBesideAFlatStory();
    env.state.roundVersion = 9;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (String(input).includes("/plugins/panels")) return Promise.resolve(new Response("[]", { status: 200 }));
      if (init?.method === "PATCH") return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(new Response(JSON.stringify(env), { status: 200 }));
    });
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Show the split" }));
    await userEvent.click(screen.getByRole("button", { name: "More for Shared counter" }));
    await userEvent.click(screen.getByRole("button", { name: "Set estimate for Shared counter" }));
    await userEvent.click(screen.getByRole("button", { name: "Estimate Shared counter at 5" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm estimating Shared counter at 5" }));
    await waitFor(() => expect(fetchSpy.mock.calls.some((call) => call[1]?.method === "PATCH")).toBe(true));
    const sent = JSON.parse(fetchSpy.mock.calls.find((call) => call[1]?.method === "PATCH")![1]!.body as string);
    expect(sent).toMatchObject({ storyId: "b", estimate: "5", endRound: true, expectedCurrentStoryId: "b", expectedRoundVersion: 9 });
    await userEvent.click(screen.getByRole("button", { name: "More for Throttle per key" }));
    await userEvent.click(screen.getByRole("button", { name: "Change estimate for Throttle per key" }));
    await userEvent.click(screen.getByRole("button", { name: "Estimate Throttle per key at 5" }));
    await waitFor(() => expect(fetchSpy.mock.calls.filter((call) => call[1]?.method === "PATCH").length).toBe(2));
    const offTable = JSON.parse(fetchSpy.mock.calls.filter((call) => call[1]?.method === "PATCH")[1][1]!.body as string);
    expect(offTable.endRound).toBeUndefined();
    fetchSpy.mockRestore();
  });

  it("shows a refused estimate on the card it was set on, not in the room's error row", async () => {
    const env = committedBesideAFlatStory();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (String(input).includes("/plugins/panels")) return Promise.resolve(new Response("[]", { status: 200 }));
      if (init?.method === "PATCH") {
        return Promise.resolve(new Response(JSON.stringify({ error: "story or split changed; review latest and your input before saving" }), { status: 409 }));
      }
      return Promise.resolve(new Response(JSON.stringify(env), { status: 200 }));
    });
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Show the split" }));
    await userEvent.click(screen.getByRole("button", { name: "More for Throttle per key" }));
    await userEvent.click(screen.getByRole("button", { name: "Change estimate for Throttle per key" }));
    await userEvent.click(screen.getByRole("button", { name: "Estimate Throttle per key at 5" }));
    const refusal = await screen.findByRole("alert");
    expect(refusal.textContent).toBe("story or split changed; review latest and your input before saving");
    expect(refusal.closest("[data-story-id]")?.getAttribute("data-story-id")).toBe("a");
    fetchSpy.mockRestore();
  });

  it("names the story on the table by its place in its own split while another split is shown", async () => {
    const env = committedBesideAFlatStory();
    const other = { ...env.state.stories[0], id: "split", title: "Earlier ticket", ref: "PLAT-400", planningRole: "context" as const };
    env.state.stories.push(
      other,
      { ...other, id: "x", ref: "", title: "First half", parentId: "split", planningRole: "planning" },
      { ...other, id: "y", ref: "", title: "Second half", parentId: "split", planningRole: "planning" },
    );
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Show the split of Earlier ticket" }));
    const table = screen.getByRole("region", { name: "On the table" });
    expect(within(table).getByRole("heading", { name: "Shared counter" })).toBeTruthy();
    expect(within(table).getByText("2 of 2")).toBeTruthy();
    expect(within(table).queryByText(/ad hoc/)).toBeNull();
  });

  it("puts focus on the round after a story is dealt from its card", async () => {
    const env = committedBesideAFlatStory();
    env.state.currentStoryId = null;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const view = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Deal Shared counter" }));
    view.rerender(<PokerRoom env={dealtElsewhere(env, "b")} me={me} />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "On the table" })));
    spy.mockRestore();
  });

  it("puts focus on the ticket heading after Back to the table, not on the control that would bring the drafts back", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const env = { ...drafted(), facilitatorId: me.id };
    const view = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Back to the table" }));
    await waitFor(() => expect(parkRequests(spy)).toEqual([{ parentId: "story-1", parked: true }]));
    view.rerender(<PokerRoom env={{ ...parked({ facilitatorId: me.id }), version: env.version + 1 }} me={me} />);
    await screen.findByRole("button", { name: "Continue splitting" });
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));
    spy.mockRestore();
  });

  it("keeps Back to the table in view while text is typed, and asks for the text to be added or cleared instead of leaving", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<PokerRoom env={{ ...drafted(), facilitatorId: me.id }} me={me} />);
    await userEvent.type(composer()!, "half a thought");
    await userEvent.click(screen.getByRole("button", { name: "Back to the table" }));
    expect(await screen.findByText("Add or clear what you typed first")).toBeTruthy();
    expect(parkRequests(spy)).toEqual([]);
    expect(composer()!.value).toBe("half a thought");
    spy.mockRestore();
  });

  it("goes back to the table on Escape from an empty input, and only clears typed text on the first one", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<PokerRoom env={{ ...drafted(), facilitatorId: me.id }} me={me} />);
    await userEvent.type(composer()!, "half{Escape}");
    expect(composer()!.value).toBe("");
    expect(parkRequests(spy)).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(parkRequests(spy)).toEqual([{ parentId: "story-1", parked: true }]));
    expect(spy.mock.calls.some((call) => String(call[0]).includes("/actions/remove-child"))).toBe(false);
    spy.mockRestore();
  });

  it("brings the split back for everyone when a story is added to drafts that were set aside from another tab", async () => {
    const env = { ...drafted(), facilitatorId: me.id };
    const setAside = { ...parked({ facilitatorId: me.id }), version: env.version + 1 };
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (String(input).includes("/plugins/panels")) return Promise.resolve(new Response("[]", { status: 200 }));
      if (String(input).includes("/actions/child")) return Promise.resolve(new Response(JSON.stringify({ storyId: "c", contentRevision: 0, splitRevision: 3 }), { status: 201 }));
      if (init?.method === "POST") return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(new Response(JSON.stringify(setAside), { status: 200 }));
    });
    const view = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.type(composer()!, "Third story");
    view.rerender(<PokerRoom env={setAside} me={me} />);
    expect(composer()!.value).toBe("Third story");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(parkRequests(spy)).toEqual([{ parentId: "story-1", parked: false }]));
    expect(screen.getByRole("list", { name: "Stories in this split" })).toBeTruthy();
    expect(composer()).toBeTruthy();
    spy.mockRestore();
  });

  it("tells a participant when a split is undone, since the split view they were reading goes away", async () => {
    const env = { ...committedBesideAFlatStory(), facilitatorId: "dana" };
    const view = renderApp(<PokerRoom env={env} me={me} />);
    view.rerender(<PokerRoom env={{ ...undoneBesideAFlatStory(), facilitatorId: "dana" }} me={me} />);
    expect(await screen.findByText("Split undone. PLAT-412 is one story again. 2 draft stories are kept.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Stories in this split" })).toBeNull();
  });

  it("scrolls the round's controls clear of the hand tray when a story is dealt under a tall split", async () => {
    const env = committedBesideAFlatStory();
    const scrolled = vi.fn();
    const originalScrollBy = window.scrollBy;
    window.scrollBy = scrolled as unknown as typeof window.scrollBy;
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const isTable = this.getAttribute("aria-label") === "On the table";
      const top = this.hasAttribute("data-poker-hand") ? 800 : isTable ? 760 : this.tagName === "BUTTON" ? 770 : 0;
      const height = isTable ? 120 : this.tagName === "BUTTON" ? 44 : 0;
      return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Show the split" }));
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ top: 124 }), { timeout: 2000 });
    rectSpy.mockRestore();
    window.scrollBy = originalScrollBy;
    window.sessionStorage.clear();
  });
});

describe("estimating a committed split one story after another", () => {
  const ROUND = 21;
  const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);
  const actionCalls = (spy: { mock: { calls: unknown[][] } }) => roomCalls(spy).filter((call) => String(call[0]).includes("/actions/"));
  function committed(over: { viewer?: Me; current?: string | null; revealed?: boolean } = {}) {
    const viewer = over.viewer ?? me;
    const env = envelope({ facilitatorId: me.id, facilitatorConnected: true, revealed: over.revealed ?? true });
    const base = env.state.stories[0];
    env.state.roundVersion = ROUND;
    env.state.currentStoryId = over.current === undefined ? "a" : over.current;
    env.state.stories = [
      { ...base, id: "other", ref: "PLAT-1", title: "Other ticket", position: 0, estimate: null },
      { ...base, id: "parent", ref: "PAR-150", title: "Checkout", position: 1, planningRole: "context", estimate: null, contentRevision: 4, splitRevision: 3, coverage: "full" },
      { ...base, id: "a", ref: "", title: "Cart", parentId: "parent", planningRole: "planning", position: 2, estimate: "3", acceptedRoundVersion: ROUND, contentRevision: 2 },
      { ...base, id: "b", ref: "", title: "Payment", parentId: "parent", planningRole: "planning", position: 3, estimate: null, contentRevision: 1 },
      { ...base, id: "c", ref: "", title: "Address", parentId: "parent", planningRole: "planning", position: 4, estimate: null, contentRevision: 1 },
    ] as Envelope["state"]["stories"];
    return { env, viewer };
  }
  const story = (env: Envelope, id: string) => env.state.stories.find((candidate) => candidate.id === id)!;
  const settle = (env: Envelope, ...ids: string[]) => ids.forEach((id) => Object.assign(story(env, id), { estimate: "5" }));
  const question = () => screen.queryByRole("group", { name: "All 3 stories are estimated. What about PAR-150?" });

  it("goes from a saved story to the next story of the same split without a review, never to another ticket", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed();
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Next story: Payment" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(String(actionCalls(spy)[0][0])).toBe("/api/sessions/sess-1/actions/select");
    expect(bodyOf(actionCalls(spy)[0])).toEqual({ storyId: "b", expectedCurrentStoryId: "a", expectedRoundVersion: ROUND });
  });

  it("wraps past the stories that are settled and stays in the split while one is open", () => {
    const { env } = committed({ current: "c" });
    Object.assign(story(env, "c"), { estimate: "5", acceptedRoundVersion: ROUND });
    Object.assign(story(env, "a"), { acceptedRoundVersion: 3 });
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.getByRole("button", { name: "Next story: Payment" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Next story: .*Other ticket$/ })).toBeNull();
  });

  it("asks about a fresh round only when the next story holds earlier votes, and talks about that story", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed();
    story(env, "b").votedUserIds = ["dana"];
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Next story: Payment" }));
    const dialog = screen.getByRole("dialog", { name: "Start a fresh round on Payment?" });
    expect(dialog.textContent).toContain("Payment still holds votes from an earlier round");
    expect(dialog.textContent).not.toMatch(/children|child/i);
    expect(actionCalls(spy).length).toBe(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Start fresh round" }));
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(bodyOf(actionCalls(spy)[0])).toMatchObject({ storyId: "b", freshRound: true, expectedCurrentStoryId: "a", expectedRoundVersion: ROUND });
  });

  it("offers the next story after a round that produced no estimate to save", () => {
    const { env } = committed();
    Object.assign(story(env, "a"), { estimate: null, acceptedRoundVersion: null, votes: [{ userId: "dana", value: "?" }], results: { histogram: [{ value: "?", count: 1 }], consensus: true } });
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Next story: Payment" })).toBeTruthy();
  });

  it("keeps a way forward when the round was closed and nothing is on the table", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed({ current: null, revealed: false });
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Next story: Payment" }));
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(bodyOf(actionCalls(spy)[0])).toEqual({ storyId: "b", expectedCurrentStoryId: "", expectedRoundVersion: ROUND });
  });

  it("asks what to do about the ticket once the last story is settled, with focus on the question itself and on none of its answers", async () => {
    const { env } = committed({ current: "c" });
    settle(env, "b", "c");
    Object.assign(story(env, "c"), { acceptedRoundVersion: ROUND });
    renderApp(<PokerRoom env={env} me={me} />);
    const group = question()!;
    expect(group).toBeTruthy();
    expect(within(group).getByRole("button", { name: "Use the total: 13" })).toBeTruthy();
    expect(within(group).getByRole("button", { name: "Estimate PAR-150 with the team" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(group));
    expect(group.getAttribute("tabindex")).toBe("-1");
    expect(group.getAttribute("aria-labelledby")).toBe("parent-estimate-question");
    await userEvent.tab();
    expect(document.activeElement).toBe(within(group).getByRole("button", { name: "Use the total: 13" }));
    expect(screen.queryByRole("button", { name: /^Next story/ })).toBeNull();
    await waitFor(() => expect(document.querySelector("[data-question-announcement]")?.textContent).toContain("All 3 stories are estimated. What about PAR-150?"));
  });

  it("records the total it showed with the revisions it saw", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(within(question()!).getByRole("button", { name: "Use the total: 13" }));
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(String(actionCalls(spy)[0][0])).toBe("/api/sessions/sess-1/actions/parent-estimate");
    expect(bodyOf(actionCalls(spy)[0])).toEqual({ parentId: "parent", answer: "total", expectedRevision: 4, expectedSplitRevision: 3, expectedTotal: "13", children: { a: 2, b: 1, c: 1 } });
  });

  it("leaves the ticket without an estimate on Escape from the question itself, and records nothing on Enter there", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    renderApp(<PokerRoom env={env} me={me} />);
    await waitFor(() => expect(document.activeElement).toBe(question()));
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(actionCalls(spy).length).toBe(0);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(bodyOf(actionCalls(spy)[0])).toEqual({ parentId: "parent", answer: "none", expectedSplitRevision: 3 });
  });

  it("focuses the answer that writes nothing when the facilitator asks the question again from the strip", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    story(env, "parent").parentEstimateAnsweredRevision = 3;
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Estimate PAR-150" }));
    await waitFor(() => expect(document.activeElement).toBe(within(question()!).getByRole("button", { name: "Leave it without an estimate" })));
  });

  it.each(["button", "Escape"])("records that the ticket is left without an estimate (%s)", async (way) => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    renderApp(<PokerRoom env={env} me={me} />);
    const leave = within(question()!).getByRole("button", { name: "Leave it without an estimate" });
    if (way === "button") await userEvent.click(leave);
    else {
      leave.focus();
      await userEvent.keyboard("{Escape}");
    }
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(bodyOf(actionCalls(spy)[0])).toEqual({ parentId: "parent", answer: "none", expectedSplitRevision: 3 });
  });

  it("moves focus to the table region when the question closes, never to a control that deals or saves", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    const first = renderApp(<PokerRoom env={env} me={me} />);
    within(question()!).getByRole("button", { name: "Leave it without an estimate" }).focus();
    await userEvent.keyboard("{Escape}");
    const answered = structuredClone(env);
    answered.state.stories.find((story) => story.id === "parent")!.parentEstimateAnsweredRevision = 3;
    first.rerender(<PokerRoom env={answered} me={me} />);
    await waitFor(() => expect(question()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "On the table" })));
    expect(screen.getByRole("button", { name: /^Next story: .*Other ticket$/ })).toBeTruthy();
  });

  it("deals the ticket itself for a team round, reviewing a fresh round only when it holds votes", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    const first = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(within(question()!).getByRole("button", { name: "Estimate PAR-150 with the team" }));
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(bodyOf(actionCalls(spy)[0])).toEqual({ storyId: "parent", expectedCurrentStoryId: "", expectedRoundVersion: ROUND });
    first.unmount();
    spy.mockClear();

    story(env, "parent").votedUserIds = ["dana"];
    renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(within(question()!).getByRole("button", { name: "Estimate PAR-150 with the team" }));
    expect(actionCalls(spy).length).toBe(0);
    await userEvent.click(within(screen.getByRole("dialog", { name: "Start a fresh round on Checkout?" })).getByRole("button", { name: "Start fresh round" }));
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(bodyOf(actionCalls(spy)[0])).toMatchObject({ storyId: "parent", freshRound: true });
  });

  it("offers no total when a deck is not numeric", () => {
    const { env } = committed({ current: null, revealed: false });
    env.state.deck = { name: "tshirt", values: ["S", "M", "L"], ordinal: true };
    for (const id of ["a", "b", "c"]) story(env, id).estimate = "M";
    renderApp(<PokerRoom env={env} me={me} />);
    const group = question()!;
    expect(within(group).queryByRole("button", { name: /^Use the total/ })).toBeNull();
    expect(within(group).getByRole("button", { name: "Estimate PAR-150 with the team" })).toBeTruthy();
  });

  it("never shows the question to a participant", () => {
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    env.facilitatorId = "dana";
    renderApp(<PokerRoom env={env} me={me} />);
    expect(question()).toBeNull();
    expect(screen.queryByRole("button", { name: /^Use the total|with the team$|^Estimate PAR-150$/ })).toBeNull();
  });

  it("does not ask again once the question was answered for this split, and reopens it from the ticket strip", async () => {
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    story(env, "parent").parentEstimateAnsweredRevision = 3;
    renderApp(<PokerRoom env={env} me={me} />);
    expect(question()).toBeNull();
    expect(screen.getByRole("button", { name: /^Next story: .*Other ticket$/ })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Estimate PAR-150" }));
    expect(question()).toBeTruthy();
  });

  it("holds back other tickets until the question about this one is answered", () => {
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    renderApp(<PokerRoom env={env} me={me} />);
    expect(question()).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Next story/ })).toBeNull();
  });

  it("shows everyone the total with where it came from, and offers the facilitator a refresh when it is out of date", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    Object.assign(story(env, "parent"), { estimate: "13", estimateProvenance: "story-total", parentEstimateAnsweredRevision: 3 });
    const fresh = renderApp(<PokerRoom env={{ ...env, facilitatorId: "dana" }} me={me} />);
    expect(screen.getByText((_, node) => node?.textContent === "13 · Sum of parts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Refresh the total/ })).toBeNull();
    fresh.unmount();

    Object.assign(story(env, "parent"), { estimate: "11", estimateNeedsReview: true });
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.getByText((_, node) => node?.textContent === "Needs review · previous 11")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Refresh the total: 13" }));
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(bodyOf(actionCalls(spy)[0])).toMatchObject({ parentId: "parent", answer: "total", expectedTotal: "13" });
  });

  it("asks about the split whose story was last on the table, not another finished split", () => {
    const { env } = committed({ current: "c" });
    settle(env, "b", "c");
    const base = story(env, "other");
    env.state.stories.push(
      { ...base, id: "later", ref: "PAR-151", title: "Search", position: 9, planningRole: "context", estimate: "8", estimateProvenance: "story-total", splitRevision: 2, parentEstimateAnsweredRevision: 2 },
      { ...base, id: "x", ref: "", title: "Facets", parentId: "later", planningRole: "planning", position: 10, estimate: "3" },
      { ...base, id: "y", ref: "", title: "Sorting", parentId: "later", planningRole: "planning", position: 11, estimate: "5" },
    );
    story(env, "other").estimate = "2";
    const view = renderApp(<PokerRoom env={env} me={me} />);
    const closed = { ...env, revealed: false, state: { ...env.state, currentStoryId: null, stories: env.state.stories.map((candidate) => (candidate.id === "c" ? { ...candidate, acceptedRoundVersion: 3 } : candidate)) } };
    view.rerender(<PokerRoom env={closed} me={me} />);
    expect(question()).toBeTruthy();
  });

  it("presents the question without accessibility violations", async () => {
    const { env } = committed({ current: null, revealed: false });
    settle(env, "b", "c");
    const { container } = renderApp(<PokerRoom env={env} me={me} />);
    expect(question()).toBeTruthy();
    await expectNoViolations(container);
  });

  it("runs an ordinary round on a committed ticket that is on the table, saved as a Poker result", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const { env } = committed({ current: "parent" });
    settle(env, "b", "c");
    Object.assign(story(env, "parent"), { parentEstimateAnsweredRevision: 3, votedUserIds: ["dana"], votes: [{ userId: "dana", value: "8" }], results: { histogram: [{ value: "8", count: 1 }], median: 8, average: 8, consensus: true } });
    renderApp(<PokerRoom env={env} me={me} />);
    const table = screen.getByRole("region", { name: "On the table" });
    expect(within(table).getByRole("heading", { name: "Checkout" })).toBeTruthy();
    expect(within(table).queryByRole("button", { name: "Set estimate" })).toBeNull();
    expect(question()).toBeNull();
    await userEvent.click(within(table).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(actionCalls(spy).length).toBe(1));
    expect(bodyOf(actionCalls(spy)[0])).toMatchObject({ storyId: "parent", estimate: "8", acceptanceMode: "poker", expectedRoundVersion: ROUND });
  });

  it("offers no override on a committed ticket, before or after its Poker save", () => {
    const { env } = committed({ current: "parent" });
    settle(env, "b", "c");
    Object.assign(story(env, "parent"), { parentEstimateAnsweredRevision: 3, votedUserIds: ["dana"], votes: [{ userId: "dana", value: "8" }], results: { histogram: [{ value: "8", count: 1 }], median: 8, average: 8, consensus: true } });
    const { rerender } = renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.getByRole("button", { name: /^Save .*8/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save a different value" })).toBeNull();
    const saved = structuredClone(env);
    Object.assign(story(saved, "parent"), { estimate: "8", status: "estimated", estimateProvenance: "poker", acceptedRoundVersion: ROUND });
    rerender(<PokerRoom env={saved} me={me} />);
    expect(screen.getAllByText(/^Saved 8 to/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Change the saved value" })).toBeNull();
  });

  describe("after the QA gate", () => {
    const pending = () =>
      vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) => {
        if (String(input).includes("/actions/")) return new Promise<Response>(() => {});
        return Promise.resolve(new Response("[]", { status: 200 }));
      });
    function due() {
      const { env } = committed({ current: null, revealed: false });
      settle(env, "b", "c");
      return env;
    }

    it("sends one answer to the ticket question however often and whichever answers are pressed while it is on its way", async () => {
      const spy = pending();
      renderApp(<PokerRoom env={due()} me={me} />);
      const total = within(question()!).getByRole("button", { name: "Use the total: 13" });
      await userEvent.click(total);
      await userEvent.click(total);
      await userEvent.click(within(question()!).getByRole("button", { name: "Estimate PAR-150 with the team" }));
      await userEvent.click(within(question()!).getByRole("button", { name: "Leave it without an estimate" }));
      expect(actionCalls(spy).length).toBe(1);
      expect(String(actionCalls(spy)[0][0])).toContain("/actions/parent-estimate");
      expect(document.activeElement).toBe(within(question()!).getByRole("button", { name: "Leave it without an estimate" }));
    });

    it("deals the next story once however often the advance button is pressed", async () => {
      const spy = pending();
      const { env } = committed();
      renderApp(<PokerRoom env={env} me={me} />);
      const next = screen.getByRole("button", { name: "Next story: Payment" });
      await userEvent.click(next);
      await userEvent.click(next);
      expect(actionCalls(spy).length).toBe(1);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("refreshes a total once however often it is pressed", async () => {
      const spy = pending();
      const { env } = committed({ current: null, revealed: false });
      settle(env, "b", "c");
      Object.assign(story(env, "parent"), { estimate: "11", estimateProvenance: "story-total", estimateNeedsReview: true, parentEstimateAnsweredRevision: 3 });
      renderApp(<PokerRoom env={env} me={me} />);
      const refresh = screen.getByRole("button", { name: "Refresh the total: 13" });
      await userEvent.click(refresh);
      await userEvent.click(refresh);
      expect(actionCalls(spy).length).toBe(1);
    });

    it("announces the ticket question without taking focus out of a field the facilitator is typing in", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const { env } = committed({ current: null, revealed: false });
      settle(env, "b");
      const view = renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "More for Cart" }));
      await userEvent.click(screen.getByRole("button", { name: "Rename or add notes" }));
      const title = screen.getByRole("textbox", { name: "Title for Cart" });
      await userEvent.type(title, " v2");
      const settled = structuredClone(env);
      settle(settled, "c");
      view.rerender(<PokerRoom env={settled} me={me} />);
      expect(question()).toBeTruthy();
      await waitFor(() => expect(document.querySelector("[data-question-announcement]")?.textContent).toContain("What about PAR-150?"));
      expect(document.querySelector("[data-toast]")?.textContent ?? "").not.toContain("What about PAR-150?");
      expect(document.activeElement).toBe(title);
    });

    it("moves focus to the table region after Reveal and after Save, never to the next control that would commit", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const { env } = committed({ current: "b", revealed: false });
      story(env, "b").votedUserIds = ["dana"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const reveal = screen.getByRole("button", { name: "Reveal votes for Payment" });
      reveal.focus();
      await userEvent.keyboard("{Enter}");
      const revealed = structuredClone(env);
      revealed.revealed = true;
      Object.assign(story(revealed, "b"), { votes: [{ userId: "dana", value: "5" }], results: { histogram: [{ value: "5", count: 1 }], median: 5, average: 5, consensus: true } });
      view.rerender(<PokerRoom env={revealed} me={me} />);
      const save = await screen.findByRole("button", { name: "Save Poker estimate 5 to Payment" });
      const table = () => screen.getByRole("region", { name: "On the table" });
      await waitFor(() => expect(document.activeElement).toBe(table()));
      save.focus();
      await userEvent.keyboard("{Enter}");
      const saved = structuredClone(revealed);
      Object.assign(story(saved, "b"), { estimate: "5", acceptedRoundVersion: ROUND });
      view.rerender(<PokerRoom env={saved} me={me} />);
      await screen.findByRole("button", { name: "Next story: Address" });
      await waitFor(() => expect(document.activeElement).toBe(table()));
    });

    it("keeps focus on something rendered when another tab sets the drafts aside under the field being typed in", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const { env } = committed({ current: "parent-flat", revealed: false });
      const flat = { ...story(env, "other"), id: "parent-flat", ref: "PLAT-9", title: "Being split", position: 9, splitRevision: 2 };
      const draft = { ...story(env, "b"), id: "draft-1", parentId: "parent-flat", planningRole: "proposed" as const, title: "Draft one", estimate: null };
      env.state.stories = [...env.state.stories, flat, draft] as Envelope["state"]["stories"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const input = screen.getByRole("textbox", { name: "Name a story, then press Enter" });
      input.focus();
      const setAside = structuredClone(env);
      story(setAside, "parent-flat").draftsParked = true;
      view.rerender(<PokerRoom env={setAside} me={me} />);
      await waitFor(() => expect(screen.queryByRole("textbox", { name: "Name a story, then press Enter" })).toBeNull());
      await waitFor(() => expect(document.activeElement).not.toBe(document.body));
      expect(document.activeElement?.tagName).not.toBe("BUTTON");
      expect(screen.getByRole("button", { name: "Continue splitting" })).toBeTruthy();
    });

    it("keeps focus on something rendered after the total is chosen with the mouse", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const env = due();
      env.state.stories = env.state.stories.filter((candidate) => candidate.id !== "other");
      const view = renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(within(question()!).getByRole("button", { name: "Use the total: 13" }));
      const totaled = structuredClone(env);
      Object.assign(story(totaled, "parent"), { estimate: "13", estimateProvenance: "story-total", parentEstimateAnsweredRevision: 3 });
      view.rerender(<PokerRoom env={totaled} me={me} />);
      await waitFor(() => expect(question()).toBeNull());
      await waitFor(() => expect(document.activeElement).not.toBe(document.body));
      expect(document.activeElement?.tagName).not.toBe("BUTTON");
    });

    it("offers no refreshed total while the ticket itself is on the table", () => {
      const { env } = committed({ current: "parent", revealed: false });
      settle(env, "b", "c");
      Object.assign(story(env, "parent"), { estimate: "11", estimateProvenance: "story-total", estimateNeedsReview: true, parentEstimateAnsweredRevision: 3 });
      renderApp(<PokerRoom env={env} me={me} />);
      expect(screen.queryByRole("button", { name: /^Refresh the total/ })).toBeNull();
    });

    it("always leaves a way forward when a settled story is voted again to a tie and every story is estimated", async () => {
      const { env } = committed({ current: "a" });
      settle(env, "b", "c");
      Object.assign(story(env, "a"), { acceptedRoundVersion: 3, votes: [{ userId: "dana", value: "3" }, { userId: "marcus", value: "5" }], results: { histogram: [{ value: "3", count: 1 }, { value: "5", count: 1 }], median: 4, average: 4, consensus: false } });
      renderApp(<PokerRoom env={env} me={me} />);
      expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
      expect(screen.getByRole("button", { name: "Vote again" })).toBeTruthy();
      expect(question()).toBeTruthy();
    });

    it("does not call a story current or on the table once the session has ended", () => {
      const { env } = committed({ current: "a", revealed: false });
      env.endedAt = "2026-10-10T10:00:00.000Z";
      renderApp(<PokerRoom env={env} me={me} />);
      expect(screen.queryByRole("region", { name: "On the table" })).toBeNull();
      expect(screen.queryByText("current")).toBeNull();
      expect(screen.queryByText(/On the table:/)).toBeNull();
      expect(document.querySelector('[data-story-id][aria-current="true"], [data-fan-rail] [aria-current="true"]')).toBeNull();
    });

    it("offers a plain way out of the fresh-round question when nothing is on the table, focused first", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const { env } = committed({ current: null, revealed: false });
      story(env, "b").votedUserIds = ["dana"];
      renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Next story: Payment" }));
      const dialog = screen.getByRole("dialog", { name: "Start a fresh round on Payment?" });
      expect(within(dialog).queryByRole("button", { name: "Keep working on this round" })).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" })));
    });

    it("focuses the choice that changes nothing when the fresh-round question is asked over a live round", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const { env } = committed();
      story(env, "b").votedUserIds = ["dana"];
      renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Next story: Payment" }));
      const dialog = screen.getByRole("dialog", { name: "Start a fresh round on Payment?" });
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep working on this round" })));
    });

    it("stops announcing the ticket question once it has been answered", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const env = due();
      const view = renderApp(<PokerRoom env={env} me={me} />);
      await waitFor(() => expect(document.querySelector("[data-question-announcement]")?.textContent).toContain("What about PAR-150?"));
      const answered = structuredClone(env);
      story(answered, "parent").parentEstimateAnsweredRevision = 3;
      view.rerender(<PokerRoom env={answered} me={me} />);
      await waitFor(() => expect(question()).toBeNull());
      await waitFor(() => expect(document.querySelector("[data-question-announcement]")?.textContent ?? "").toBe(""));
    });

    it("brings the ticket question clear of the hand tray when it appears", async () => {
      const scrolled = vi.fn();
      const originalScrollBy = window.scrollBy;
      window.scrollBy = scrolled as unknown as typeof window.scrollBy;
      const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const isTray = this.hasAttribute("data-poker-hand");
        const isQuestion = this.getAttribute("data-fan-item") === "question";
        const top = isTray ? 600 : isQuestion ? 560 : this.tagName === "BUTTON" ? 200 : 0;
        const height = isQuestion ? 140 : isTray ? 170 : this.tagName === "BUTTON" ? 44 : 0;
        return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
      });
      const { env } = committed({ current: "c" });
      settle(env, "b", "c");
      Object.assign(story(env, "c"), { acceptedRoundVersion: ROUND });
      renderApp(<PokerRoom env={env} me={me} />);
      expect(question()).toBeTruthy();
      await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ top: 112 }), { timeout: 2000 });
      rectSpy.mockRestore();
      window.scrollBy = originalScrollBy;
    });

    it("says a server failure in plain words and clears it when the room reconnects", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) =>
        Promise.resolve(
          String(input).includes("/actions/")
            ? new Response(JSON.stringify({ error: "internal error" }), { status: 500 })
            : new Response("[]", { status: 200 }),
        ),
      );
      const { env } = committed({ current: "b", revealed: false });
      story(env, "b").votedUserIds = ["dana"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Reveal votes for Payment" }));
      expect(await screen.findByText("The server had a problem and that may not have gone through. Check the room, then try again.")).toBeTruthy();
      expect(screen.queryByText("internal error")).toBeNull();
      view.rerender(<PokerRoom env={env} me={me} status="reconnecting" />);
      view.rerender(<PokerRoom env={env} me={me} status="live" />);
      await waitFor(() => expect(screen.queryByText(/The server had a problem/)).toBeNull());
    });
  });

  describe("the split as a rail while one of its stories is on the table", () => {
    const rail = () => screen.getByRole("list", { name: "Stories in this split" });
    const toggle = (name: string) => screen.getByRole("button", { name });
    afterEach(() => window.sessionStorage.clear());

    /** Records every WAAPI call, and lays rail items 220px apart so the marker has somewhere to travel. */
    function recordMotion() {
      const calls: { el: Element; frames: Keyframe[] }[] = [];
      Element.prototype.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null) {
        calls.push({ el: this, frames: (frames ?? []) as Keyframe[] });
        return { id: "", cancel() {}, finished: Promise.resolve(), effect: null } as unknown as Animation;
      };
      Element.prototype.getAnimations = () => [];
      const offsetLeft = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetLeft")!;
      Object.defineProperty(HTMLElement.prototype, "offsetLeft", {
        configurable: true,
        get(this: HTMLElement) {
          const item = this.parentElement;
          return this.hasAttribute("data-split-marker") && item ? [...item.parentElement!.children].indexOf(item) * 220 : 0;
        },
      });
      const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
      // Items widen along the rail, so the marker has to stretch as it travels: 200px, 225px, 250px.
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
        configurable: true,
        get(this: HTMLElement) {
          const item = this.parentElement;
          return this.hasAttribute("data-split-marker") && item ? 200 + [...item.parentElement!.children].indexOf(item) * 25 : 0;
        },
      });
      const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
      // And grow taller along it: 100px, 112.5px, 125px.
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
        configurable: true,
        get(this: HTMLElement) {
          const item = this.parentElement;
          return this.hasAttribute("data-split-marker") && item ? 100 + [...item.parentElement!.children].indexOf(item) * 12.5 : 0;
        },
      });
      onTestFinished(() => {
        Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
        delete (Element.prototype as Partial<Element>).animate;
        delete (Element.prototype as Partial<Element>).getAnimations;
        Object.defineProperty(HTMLElement.prototype, "offsetLeft", offsetLeft);
        Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidth);
      });
      return calls;
    }
    const nextRoom = (env: Envelope, state: Partial<Envelope["state"]>): Envelope => ({ ...env, version: env.version + 1, state: { ...env.state, ...state } });

    it.each([false, true])("opens the full story on the table from its slip for a voter who cannot deal (guest %s)", async (guest) => {
      const { env } = committed({ revealed: false });
      const current = env.state.currentStoryId;
      const stories = env.state.stories.map((row) => (row.id === current ? { ...row, notes: "Rotate the vault keys first." } : row));
      renderApp(<PokerRoom env={{ ...env, facilitatorId: "someone-else", state: { ...env.state, stories } }} me={me} guest={guest} />);
      const slip = within(rail()).getAllByRole("listitem").find((item) => item.getAttribute("aria-current") === "true")!;
      const trigger = within(slip).getByRole("button", { name: "Story details" });
      const panel = document.getElementById(trigger.getAttribute("popovertarget")!)!;
      expect(panel.getAttribute("popover")).toBe("auto");
      expect(within(panel).getByText("Rotate the vault keys first.")).toBeTruthy();
      expect(within(rail()).getAllByRole("button", { name: "Story details" }).length).toBe(1);
    });

    it("carries the one table marker from the story on the table to the story dealt next, on the marker spring", async () => {
      const calls = recordMotion();
      const { env } = committed({ revealed: false });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      expect(rail().querySelectorAll("[data-split-marker]").length).toBe(1);
      await Promise.resolve();
      view.rerender(<PokerRoom env={nextRoom(env, { currentStoryId: "c" })} me={me} />);
      expect(rail().querySelectorAll("[data-split-marker]").length).toBe(1);
      const travel = calls.filter((call) => call.el.hasAttribute("data-split-marker"));
      expect(travel.length).toBe(1);
      // From the first item (0px) to the third (440px); 600 ms of the 250/21 spring is 36 frames plus the start.
      expect(travel[0].frames.length).toBe(37);
      // Starts as wide and as tall as the first item's marker: 200 / 250 and 100 / 125.
      expect(travel[0].frames[0].transform).toBe("translate(-440px, 0px) scale(0.8, 0.8)");
      expect(travel[0].frames[36].transform).toBe("translate(0px, 0px) scale(1, 1)");
    });

    it("drops an estimate onto its card under gravity when it is accepted, and wipes its words in after the landing", () => {
      const calls = recordMotion();
      const { env } = committed({ current: "b", revealed: false });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const stories = env.state.stories.map((row) => (row.id === "c" ? { ...row, estimate: "5", estimateProvenance: "poker" as const } : row));
      view.rerender(<PokerRoom env={nextRoom(env, { stories })} me={me} />);
      const card = within(rail()).getAllByRole("listitem")[2].querySelector("[data-est]");
      const landing = calls.filter((call) => call.el === card);
      expect(landing.length).toBe(1);
      expect(landing[0].frames[0].transform).toBe("translateY(-34px) rotate(-7deg)");
      // Lands on its low corner still tilted, stretched along its 630.7 px/s fall (snappy, 7 frames), then lies flat.
      expect(landing[0].frames[7].transform).toBe("translateY(0px) rotate(90.0deg) scale(1.158, 0.864) rotate(-90.0deg) rotate(-7deg)");
      expect(landing[0].frames[8].transform).toBe("translateY(0px) rotate(0deg)");
      const words = calls.filter((call) => call.el === card?.nextElementSibling);
      expect(words.map((call) => call.frames[0].clipPath)).toEqual(["inset(0 100% 0 0)"]);
    });

    it("lands the estimate at once, with no motion at all, when reduced motion is asked for", () => {
      const calls = recordMotion();
      const media = window.matchMedia;
      vi.stubGlobal("matchMedia", (query: string) => ({ ...media(query), matches: query.includes("min-width") || query.includes("reduce") }));
      const { env } = committed({ current: "b", revealed: false });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const stories = env.state.stories.map((row) => (row.id === "c" ? { ...row, estimate: "5", estimateProvenance: "poker" as const } : row));
      view.rerender(<PokerRoom env={nextRoom(env, { stories })} me={me} />);
      const card = within(rail()).getAllByRole("listitem")[2].querySelector("[data-est]");
      expect(card?.textContent).toBe("5");
      expect(calls.filter((call) => call.el === card || call.el === card?.nextElementSibling)).toEqual([]);
    });

    it("shows one compact item per story instead of the cards, with the story on the table marked and not pressable", () => {
      const { env } = committed({ revealed: false });
      env.state.dependencies = [{ id: "edge", parentId: "parent", blockerId: "a", dependentId: "c", reviewState: "planning", retiredAt: null }];
      renderApp(<PokerRoom env={env} me={me} />);
      expect(rail().hasAttribute("data-fan-rail")).toBe(true);
      expect(document.querySelectorAll("[data-story-id]").length).toBe(0);
      const items = within(rail()).getAllByRole("listitem");
      expect(items.map((item) => item.textContent)).toEqual([
        expect.stringContaining("Cart"),
        expect.stringContaining("Payment"),
        expect.stringContaining("Address"),
      ]);
      expect(items[0].getAttribute("aria-current")).toBe("true");
      // The slip on the table is not dealable; its only control opens its details.
      expect(within(items[0]).getAllByRole("button").map((b) => b.textContent)).toEqual(["Story details"]);
      expect(items[0].textContent).toContain("3");
      expect(items[1].textContent).toContain("Not estimated");
      expect(items[2].textContent).toContain("waits on Cart");
      expect(within(rail()).queryByRole("button", { name: /^More for / })).toBeNull();
      expect(within(screen.getByRole("region", { name: "On the table" })).getByRole("heading", { name: "Cart" })).toBeTruthy();
    });

    it("names a story with no number by whether it was dealt, in the rail as in the queue", () => {
      const { env } = committed({ revealed: false });
      env.state.stories = env.state.stories.map((row) =>
        row.id === "b" ? { ...row, estimate: null, status: "voting" } : row.id === "c" ? { ...row, estimate: null, status: "pending" } : row,
      );
      renderApp(<PokerRoom env={env} me={me} />);
      const items = within(rail()).getAllByRole("listitem");
      // Payment was dealt and left; Address has never been on the table.
      expect(items[1].textContent).toContain("Not estimated");
      expect(items[1].textContent).not.toContain("To go");
      expect(items[2].textContent).toContain("To go");
      expect(items[2].textContent).not.toContain("Not estimated");
    });

    it("deals another story from the rail at once when it holds no votes, and through the fresh-round question when it does", async () => {
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const { env } = committed({ revealed: false });
      story(env, "c").votedUserIds = ["dana"];
      renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(within(rail()).getByRole("button", { name: /^Deal Payment/ }));
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(actionCalls(spy).length).toBe(1));
      expect(bodyOf(actionCalls(spy)[0])).toEqual({ storyId: "b", expectedCurrentStoryId: "a", expectedRoundVersion: ROUND });
      spy.mockClear();
      await userEvent.click(within(rail()).getByRole("button", { name: /^Deal Address/ }));
      expect(actionCalls(spy).length).toBe(0);
      expect(screen.getByRole("dialog", { name: "Start a fresh round on Address?" })).toBeTruthy();
    });

    it("gives a participant the same rail with nothing to press in it, and the control that shows the split", async () => {
      const { env, viewer } = committed({ viewer: { ...me, id: "someone-else" }, revealed: false });
      renderApp(<PokerRoom env={env} me={viewer} />);
      expect(within(rail()).getAllByRole("listitem").length).toBe(3);
      expect(within(rail()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Story details"]);
      await userEvent.click(toggle("Show the split"));
      expect(document.querySelectorAll("[data-story-id]").length).toBe(3);
    });

    it("shows the whole split in place from one control, keeps focus on it, and remembers the choice for this browser", async () => {
      const { env } = committed({ revealed: false });
      const first = renderApp(<PokerRoom env={env} me={me} />);
      const show = toggle("Show the split");
      expect(show.getAttribute("aria-expanded")).toBe("false");
      expect(document.getElementById(show.getAttribute("aria-controls")!)).toBeTruthy();
      show.focus();
      await userEvent.keyboard("{Enter}");
      const hide = toggle("Hide the split");
      expect(hide.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(hide);
      expect(document.querySelectorAll("[data-story-id]").length).toBe(3);
      expect(screen.getByRole("button", { name: "More for Payment" })).toBeTruthy();
      first.unmount();
      renderApp(<PokerRoom env={env} me={me} />);
      expect(toggle("Hide the split")).toBeTruthy();
      expect(document.querySelectorAll("[data-story-id]").length).toBe(3);
      await userEvent.click(toggle("Hide the split"));
      expect(document.querySelectorAll("[data-story-id]").length).toBe(0);
      expect(document.activeElement).toBe(toggle("Show the split"));
    });

    it("keeps the whole split when nothing is on the table, while stories are being added, and while the ticket question is asked", async () => {
      const { env } = committed({ current: null, revealed: false });
      const idle = renderApp(<PokerRoom env={env} me={me} />);
      expect(document.querySelectorAll("[data-story-id]").length).toBe(3);
      expect(screen.queryByRole("button", { name: "Show the split" })).toBeNull();
      idle.unmount();

      const asked = committed();
      settle(asked.env, "b", "c");
      const asking = renderApp(<PokerRoom env={asked.env} me={me} />);
      expect(question()).toBeTruthy();
      expect(document.querySelectorAll("[data-story-id]").length).toBe(3);
      asking.unmount();

      const adding = committed({ revealed: false });
      renderApp(<PokerRoom env={adding.env} me={me} />);
      expect(document.querySelectorAll("[data-story-id]").length).toBe(0);
      await userEvent.click(screen.getByRole("button", { name: "Split options" }));
      await userEvent.click(screen.getByRole("button", { name: "Add stories" }));
      expect(document.querySelectorAll("[data-story-id]").length).toBe(3);
      expect(screen.getByRole("textbox", { name: "Name a story, then press Enter" })).toBeTruthy();
    });

    it("keeps removed stories one press away in the split header, by showing the split where they can be brought back", async () => {
      const { env } = committed({ revealed: false });
      env.state.stories.push({ ...story(env, "b"), id: "gone", title: "Dropped", removedAt: "2026-10-01T00:00:00Z" });
      renderApp(<PokerRoom env={env} me={me} />);
      expect(screen.queryByRole("button", { name: "Undo removal of Dropped" })).toBeNull();
      await userEvent.click(within(document.querySelector("header") as HTMLElement).getByRole("button", { name: "Split options" }));
      await userEvent.click(screen.getByRole("button", { name: "Show the split and its 1 removed story" }));
      expect(document.querySelectorAll("[data-story-id]").length).toBe(3);
      expect(screen.queryByRole("button", { name: /removed stor/ })).toBeNull();
      expect(screen.getByRole("button", { name: "Undo removal of Dropped" })).toBeTruthy();
    });

    it("keeps the ticket card for the split's own parent on the table, which has no slip in the rail", () => {
      const { env } = committed({ current: "parent", revealed: false });
      renderApp(<PokerRoom env={env} me={me} />);
      const heading = within(screen.getByRole("region", { name: "On the table" })).getByRole("heading", { name: "Checkout" });
      expect(heading.classList.contains("sr-only")).toBe(false);
    });

    it("lands focus on the split menu after its removed stories are opened on a phone, where Hide the split lives in that menu", async () => {
      vi.spyOn(window, "matchMedia").mockImplementation(
        (q) => ({ matches: q.includes("max-width: 760px"), media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
      );
      const { env } = committed({ revealed: false });
      env.state.stories.push({ ...story(env, "b"), id: "gone", title: "Dropped", removedAt: "2026-10-01T00:00:00Z" });
      renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Split options" }));
      await userEvent.click(screen.getByRole("button", { name: "Show the split and its 1 removed story" }));
      expect(screen.getByRole("button", { name: "Undo removal of Dropped" })).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Split options" })));
    });

    it("keeps the removed stories control from a participant, whose state still lists them", () => {
      const { env } = committed({ revealed: false });
      env.facilitatorId = "dana";
      env.state.stories.push({ ...story(env, "b"), id: "gone", title: "Dropped", removedAt: "2026-10-01T00:00:00Z" });
      renderApp(<PokerRoom env={env} me={me} />);
      expect(rail()).toBeTruthy();
      expect(screen.queryByRole("button", { name: /removed stor/ })).toBeNull();
      expect(within(rail()).getAllByRole("listitem")).toHaveLength(3);
    });

    it("puts focus on the control that hides the split after the removed stories are opened from the header by keyboard", async () => {
      const { env } = committed({ revealed: false });
      story(env, "a").votedUserIds = ["dana"];
      env.state.stories.push({ ...story(env, "b"), id: "gone", title: "Dropped", removedAt: "2026-10-01T00:00:00Z" });
      renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(within(document.querySelector("header") as HTMLElement).getByRole("button", { name: "Split options" }));
      screen.getByRole("button", { name: "Show the split and its 1 removed story" }).focus();
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Hide the split" })));
      await new Promise((resolve) => window.setTimeout(resolve, 50));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Hide the split" }));
    });

    it("presents the rail without accessibility violations", async () => {
      const { env } = committed({ revealed: false });
      env.state.dependencies = [{ id: "edge", parentId: "parent", blockerId: "a", dependentId: "c", reviewState: "planning", retiredAt: null }];
      const { container } = renderApp(<PokerRoom env={env} me={me} />);
      expect(rail()).toBeTruthy();
      await expectNoViolations(container);
    });

    // The card on the table starts at 426 in a 300-wide rail; every box reads as in view, as mid-FLIP it can.
    const withWideRail = async (run: (scrollTo: ReturnType<typeof vi.fn>) => Promise<void> | void) => {
      const onTable = (el: HTMLElement) => el.getAttribute("aria-current") === "true";
      const spies = [
        vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300),
        vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return onTable(this) ? 426 : 0; }),
        vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return onTable(this) ? 264 : 208; }),
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, right: 264 } as DOMRect),
      ];
      const scrollTo = vi.fn();
      Object.defineProperty(HTMLElement.prototype, "scrollTo", { value: scrollTo, configurable: true, writable: true });
      try {
        await run(scrollTo);
      } finally {
        delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
        for (const spy of spies) spy.mockRestore();
      }
    };

    it("scrolls a rail that does not fit so the story on the table is in it", () =>
      withWideRail((scrollTo) => {
        const { env } = committed({ current: "c", revealed: false });
        renderApp(<PokerRoom env={env} me={me} />);
        expect(scrollTo).toHaveBeenCalledTimes(1);
        expect(scrollTo.mock.contexts[0]).toBe(rail());
        expect(scrollTo.mock.calls[0][0]).toMatchObject({ left: 426 });
      }));

    it("scrolls the rail to the story on the table again after the split is shown and hidden", () =>
      withWideRail(async (scrollTo) => {
        const { env } = committed({ current: "c", revealed: false });
        renderApp(<PokerRoom env={env} me={me} />);
        await userEvent.click(screen.getByRole("button", { name: "Show the split" }));
        scrollTo.mockClear();
        await userEvent.click(screen.getByRole("button", { name: "Hide the split" }));
        expect(scrollTo).toHaveBeenCalledTimes(1);
        expect(scrollTo.mock.contexts[0]).toBe(rail());
        expect(scrollTo.mock.calls[0][0]).toMatchObject({ left: 426 });
      }));

    it("puts focus on the table when the room shows the dealt story before the request answers", async () => {
      let answerDeal: (response: Response) => void = () => {};
      vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) => {
        if (String(input).includes("/actions/select")) return new Promise<Response>((resolve) => (answerDeal = resolve));
        return Promise.resolve(new Response("[]", { status: 200 }));
      });
      const { env } = committed({ revealed: false });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const dealPayment = within(rail()).getByRole("button", { name: /^Deal Payment/ });
      dealPayment.focus();
      await userEvent.keyboard("{Enter}");
      const dealt = structuredClone(env);
      dealt.state.currentStoryId = "b";
      view.rerender(<PokerRoom env={dealt} me={me} />);
      await waitFor(() => expect(within(rail()).queryByRole("button", { name: /^Deal Payment/ })).toBeNull());
      answerDeal(new Response(null, { status: 204 }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "On the table" })));
    });

    it("brings the results clear of the hand tray after a reveal, without pushing the round's controls off the top", async () => {
      const { env } = committed({ revealed: false });
      const scrolled = vi.fn();
      const originalScrollBy = window.scrollBy;
      window.scrollBy = scrolled as unknown as typeof window.scrollBy;
      const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const isTray = this.hasAttribute("data-poker-hand");
        const isResults = this.hasAttribute("data-poker-results");
        const isTable = this.getAttribute("aria-label") === "On the table";
        const top = isTray ? 800 : isResults ? 700 : isTable ? 300 : this.tagName === "BUTTON" ? 320 : this.tagName === "H2" ? 330 : 0;
        const height = isResults ? 260 : isTable ? 120 : this.tagName === "BUTTON" ? 44 : 0;
        return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
      });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const revealed = structuredClone(env);
      revealed.revealed = true;
      Object.assign(story(revealed, "a"), { votes: [{ userId: "dana", value: "3" }], results: { histogram: [{ value: "3", count: 1 }], median: 3, average: 3, consensus: true } });
      view.rerender(<PokerRoom env={revealed} me={me} />);
      await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ top: 204, behavior: "smooth" }), { timeout: 2000 });
      rectSpy.mockRestore();
      window.scrollBy = originalScrollBy;
    });
  });
  describe("after the QA re-test", () => {
    const rail = () => screen.getByRole("list", { name: "Stories in this split" });
    afterEach(() => window.sessionStorage.clear());
    function trackScrolling(placeOf: (element: HTMLElement) => { top: number; height: number } | null) {
      const scrolled = vi.fn();
      const originalScrollBy = window.scrollBy;
      window.scrollBy = scrolled as unknown as typeof window.scrollBy;
      const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const placed = placeOf(this) ?? { top: 0, height: 0 };
        return { top: placed.top, bottom: placed.top + placed.height, left: 0, right: 0, width: 0, height: placed.height, x: 0, y: placed.top, toJSON: () => ({}) } as DOMRect;
      });
      return {
        scrolled,
        restore() {
          rectSpy.mockRestore();
          window.scrollBy = originalScrollBy;
        },
      };
    }
    const revealOf = (env: Envelope, id: string) => {
      const revealed = structuredClone(env);
      revealed.revealed = true;
      Object.assign(story(revealed, id), { votes: [{ userId: "dana", value: "3" }], results: { histogram: [{ value: "3", count: 1 }], median: 3, average: 3, consensus: true } });
      return revealed;
    };

    // A draft typed in another tab mid-round no longer opens the split (#1266): the rail
    // stays, the focused item with it, and the toggle names the waiting draft.
    it("keeps the rail and its focused item when another tab's draft lands mid-round, and names the draft on the toggle", async () => {
      const { env } = committed({ revealed: false });
      story(env, "a").votedUserIds = ["dana"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      within(rail()).getByRole("button", { name: /^Deal Payment/ }).focus();
      const drafted = structuredClone(env);
      drafted.state.stories.push({ ...story(drafted, "b"), id: "draft", title: "Added elsewhere", planningRole: "proposed", estimate: null });
      view.rerender(<PokerRoom env={drafted} me={me} />);
      const toggle = await screen.findByRole("button", { name: "Show the split · 1 draft story" });
      expect(document.activeElement).toBe(within(rail()).getByRole("button", { name: /^Deal Payment/ }));
      expect(document.querySelector("[data-split-composer]")).toBeNull();
      await userEvent.click(toggle);
      await waitFor(() => expect(document.querySelector("[data-split-composer]")).not.toBeNull());
      expect(screen.getAllByText("Added elsewhere").length).toBeGreaterThan(0);
    });

    it("lands on a neutral place, not on a button, when a live update replaces the focused rail", async () => {
      const { env } = committed({ revealed: false });
      story(env, "a").votedUserIds = ["dana"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      within(rail()).getByRole("button", { name: /^Deal Payment/ }).focus();
      view.rerender(<PokerRoom env={{ ...env, version: env.version + 1, state: { ...env.state, currentStoryId: "other" } }} me={me} />);
      await waitFor(() => expect(document.querySelector("[data-fan-rail]")).toBeNull());
      await waitFor(() => expect(document.activeElement).not.toBe(document.body));
      expect(document.activeElement?.tagName).not.toBe("BUTTON");
      expect(document.activeElement?.tagName).not.toBe("INPUT");
    });

    describe("Reveal before the first vote (#1266)", () => {
      it.each([
        ["desktop", false],
        ["phone", true],
      ])("says why it waits on a click and on Enter, and sends nothing: %s", async (_, phone) => {
        phoneView(phone);
        const spy = vi.spyOn(globalThis, "fetch");
        const { env } = committed({ revealed: false });
        renderApp(<PokerRoom env={env} me={me} />);
        spy.mockClear();
        await userEvent.click(screen.getAllByRole("button", { name: /^Reveal/ })[0]);
        expect(await screen.findByText("No votes to reveal yet")).toBeTruthy();
        cleanup();
        // A fresh render, so the Enter's status cannot be the click's.
        renderApp(<PokerRoom env={env} me={me} />);
        expect(screen.queryByText("No votes to reveal yet")).toBeNull();
        screen.getAllByRole("button", { name: /^Reveal/ })[0].focus();
        await userEvent.keyboard("{Enter}");
        expect(await screen.findByText("No votes to reveal yet")).toBeTruthy();
        expect(spy.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
      });

      it("says nothing while another answer is pending", async () => {
        const spy = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
        const { env } = committed({ revealed: false });
        story(env, "a").votedUserIds = ["dana"];
        const view = renderApp(<PokerRoom env={env} me={me} />);
        await userEvent.click(screen.getAllByRole("button", { name: /^Reveal/ })[0]);
        await waitFor(() => expect(screen.getAllByRole("button", { name: /^Reveal/ })[0].getAttribute("aria-disabled")).toBe("true"));
        const retracted = structuredClone(env);
        story(retracted, "a").votedUserIds = [];
        view.rerender(<PokerRoom env={retracted} me={me} />);
        const posts = spy.mock.calls.filter(([, init]) => init?.method === "POST").length;
        await userEvent.click(screen.getAllByRole("button", { name: /^Reveal/ })[0]);
        expect(screen.queryByText("No votes to reveal yet")).toBeNull();
        expect(spy.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(posts);
      });
    });

    it("lets a held Enter or Space activate Reveal, Save, Next story and the ticket answers once", async () => {
      const isRepeatIgnored = (control: HTMLElement) =>
        [" ", "Enter"].every((key) => !fireEvent.keyDown(control, { key, repeat: true })) && fireEvent.keyDown(control, { key: "Enter" });
      const { env } = committed({ current: "b", revealed: false });
      story(env, "b").votedUserIds = ["dana"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      expect(isRepeatIgnored(screen.getByRole("button", { name: "Reveal votes for Payment" }))).toBe(true);
      const revealed = revealOf(env, "b");
      view.rerender(<PokerRoom env={revealed} me={me} />);
      expect(isRepeatIgnored(await screen.findByRole("button", { name: "Save Poker estimate 3 to Payment" }))).toBe(true);
      const saved = structuredClone(revealed);
      Object.assign(story(saved, "b"), { estimate: "3", acceptedRoundVersion: ROUND });
      view.rerender(<PokerRoom env={saved} me={me} />);
      expect(isRepeatIgnored(await screen.findByRole("button", { name: "Next story: Address" }))).toBe(true);
      const settled = structuredClone(saved);
      Object.assign(story(settled, "c"), { estimate: "5" });
      view.rerender(<PokerRoom env={settled} me={me} />);
      await waitFor(() => expect(question()).toBeTruthy());
      for (const answer of within(question()!).getAllByRole("button")) expect(isRepeatIgnored(answer)).toBe(true);
    });

    it("refuses to hide the split while a rename holds typed text, and says why", async () => {
      const { env } = committed({ current: "b", revealed: false });
      renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Show the split" }));
      await userEvent.click(screen.getByRole("button", { name: "More for Cart" }));
      await userEvent.click(screen.getByRole("button", { name: "Rename or add notes" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Title for Cart" }), " v2");
      await userEvent.click(screen.getByRole("button", { name: "Hide the split" }));
      expect(document.querySelector("[data-fan-rail]")).toBeNull();
      expect((screen.getByRole("textbox", { name: "Title for Cart" }) as HTMLInputElement).value).toBe("Cart v2");
      expect(await screen.findByText("Save or cancel the rename first")).toBeTruthy();
    });

    it("keeps the split open, with the rename and what was typed, when a story is dealt from elsewhere", async () => {
      const { env } = committed({ current: null, revealed: false });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "More for Cart" }));
      await userEvent.click(screen.getByRole("button", { name: "Rename or add notes" }));
      await userEvent.type(screen.getByRole("textbox", { name: "Title for Cart" }), " v2");
      const dealt = structuredClone(env);
      dealt.state.currentStoryId = "b";
      view.rerender(<PokerRoom env={dealt} me={me} />);
      await screen.findByRole("region", { name: "On the table" });
      expect(document.querySelector("[data-fan-rail]")).toBeNull();
      expect((screen.getByRole("textbox", { name: "Title for Cart" }) as HTMLInputElement).value).toBe("Cart v2");
    });

    it("asks about a fresh round before dealing a ticket that was split once and still holds votes, and not for a plain story", async () => {
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const { env } = committed({ current: null, revealed: false });
      const undone = { ...story(env, "other"), id: "undone", ref: "PLAT-7", title: "Undone ticket", position: 7, splitRevision: 4, estimate: "13", votedUserIds: ["dana"] };
      env.state.stories = [...env.state.stories, undone] as Envelope["state"]["stories"];
      story(env, "other").votedUserIds = ["dana"];
      renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Deal Undone ticket" }));
      expect(actionCalls(spy).length).toBe(0);
      await userEvent.click(within(screen.getByRole("dialog", { name: "Start a fresh round on Undone ticket?" })).getByRole("button", { name: "Start fresh round" }));
      await waitFor(() => expect(actionCalls(spy).length).toBe(1));
      expect(bodyOf(actionCalls(spy)[0])).toMatchObject({ storyId: "undone", freshRound: true });
      spy.mockClear();
      await userEvent.click(screen.getByRole("button", { name: "Deal Other ticket" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(actionCalls(spy).length).toBe(1));
      expect(bodyOf(actionCalls(spy)[0])).not.toHaveProperty("freshRound");
    });

    it("closes a ticket question that was reopened once it no longer applies", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const { env } = committed({ current: null, revealed: false });
      settle(env, "b", "c");
      story(env, "parent").parentEstimateAnsweredRevision = 3;
      const view = renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Estimate PAR-150" }));
      expect(question()).toBeTruthy();
      const dealt = structuredClone(env);
      dealt.state.currentStoryId = "parent";
      view.rerender(<PokerRoom env={dealt} me={me} />);
      await waitFor(() => expect(question()).toBeNull());
    });

    it("announces the save without a toast over the ticket question that follows the last save", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const { env } = committed({ current: "c", revealed: false });
      settle(env, "b");
      story(env, "c").votedUserIds = ["dana"];
      const revealed = revealOf(env, "c");
      const view = renderApp(<PokerRoom env={revealed} me={me} />);
      await userEvent.click(await screen.findByRole("button", { name: "Save Poker estimate 3 to Address" }));
      await waitFor(() => expect(document.querySelector("[data-question-announcement]")?.textContent).toContain("Estimate 3 saved"));
      expect(document.querySelector("[data-toast]")?.textContent ?? "").toBe("");
      const saved = structuredClone(revealed);
      Object.assign(story(saved, "c"), { estimate: "3", acceptedRoundVersion: ROUND });
      view.rerender(<PokerRoom env={saved} me={me} />);
      await waitFor(() => expect(question()).toBeTruthy());
      await waitFor(() => expect(document.querySelector("[data-toast]")?.textContent ?? "").toBe(""));
    });

    it("takes the total as recorded when its answer was lost but the room shows it", async () => {
      const { env } = committed({ current: null, revealed: false });
      settle(env, "b", "c");
      const totaled = structuredClone(env);
      totaled.version = env.version + 1;
      Object.assign(story(totaled, "parent"), { estimate: "13", estimateProvenance: "story-total", parentEstimateAnsweredRevision: 3, contentRevision: 5 });
      vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/actions/parent-estimate")) return Promise.reject(new TypeError("Failed to fetch"));
        if (url.endsWith("/api/sessions/sess-1") && (!init?.method || init.method === "GET")) return Promise.resolve(new Response(JSON.stringify(totaled), { status: 200, headers: { "Content-Type": "application/json" } }));
        return Promise.resolve(new Response("[]", { status: 200 }));
      });
      renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(within(question()!).getByRole("button", { name: "Use the total: 13" }));
      await waitFor(() => expect(question()).toBeNull());
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(screen.getAllByText(/Sum of parts/).length).toBeGreaterThan(0);
    });

    it("takes the open split out of the page after the handover, and brings it back clean on reopen", async () => {
      const { env } = committed({ current: "a", revealed: false });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      expect(document.getElementById("story-tree-parent")).toBeTruthy();
      const over = { ...structuredClone(env), endedAt: "2026-10-12T10:00:00Z", version: env.version + 1 };
      view.rerender(<PokerRoom env={over} me={me} />);
      await waitFor(() => expect(document.querySelector("[data-room-leaving]")).toBeNull());
      expect(document.getElementById("story-tree-parent")).toBeNull();
      expect(screen.queryByRole("button", { name: /Payment/ })).toBeNull();
      view.rerender(<PokerRoom env={{ ...structuredClone(env), version: env.version + 2 }} me={me} />);
      expect(document.getElementById("story-tree-parent")).toBeTruthy();
    });

    it("hands the queue over in one render: ended, nothing current, no facilitator controls", async () => {
      const { env } = committed({ current: "a", revealed: false });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const queue = screen.getByRole("complementary", { name: /Story queue/ });
      expect(within(queue).getByRole("button", { name: "Add story" })).toBeTruthy();
      view.rerender(<PokerRoom env={{ ...structuredClone(env), endedAt: "2026-10-12T10:00:00Z", version: env.version + 1 }} me={me} />);
      // The summary lays over the stage while the room still leaves.
      await waitFor(() => expect(document.querySelector("[data-summary][data-enter]")).toBeTruthy());
      expect(document.querySelector("[data-room-leaving]")).toBeTruthy();
      expect(queue.querySelector("[data-seg-legend]")!.textContent).toContain("To go");
      expect(queue.querySelector('[aria-current="true"]')).toBeNull();
      expect(within(queue).queryByRole("button", { name: "Add story" })).toBeNull();
    });

    it("marks no queue row as current once the session has ended", () => {
      const { env } = committed({ current: "a", revealed: false });
      env.endedAt = "2026-10-12T10:00:00Z";
      renderApp(<PokerRoom env={env} me={me} />);
      const queue = screen.getByRole("complementary", { name: /Story queue/ });
      expect(queue.querySelector('[aria-current="true"]')).toBeNull();
      expect(queue.querySelector(".bg-felt-deep")).toBeNull();
    });

    it.each([
      [140, 108],
      // The story title above Save stops the scroll first: 60 less 12 clearance is 48.
      [60, 48],
    ])("wider than a phone, keeps Save and the story title (top %i) on screen when the whole result would push them off", async (headingTop, wanted) => {
      const page = trackScrolling((element) =>
        element.hasAttribute("data-poker-hand")
          ? { top: 600, height: 170 }
          : element.hasAttribute("data-poker-results")
            ? { top: 560, height: 240 }
            : element.tagName === "BUTTON" && element.closest("[data-round-verdict]")
              ? { top: 120, height: 44 }
              : element.tagName === "H2"
                ? { top: headingTop, height: 28 }
                : null,
      );
      const env = envelope({ facilitatorId: me.id, facilitatorConnected: true, revealed: false });
      env.state.stories[0].votedUserIds = ["dana"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const revealed = structuredClone(env);
      revealed.revealed = true;
      Object.assign(revealed.state.stories[0], { votes: [{ userId: "dana", value: "3" }], results: { histogram: [{ value: "3", count: 1 }], median: 3, average: 3, consensus: true } });
      view.rerender(<PokerRoom env={revealed} me={me} />);
      await screen.findByRole("button", { name: "Save 3 to story" });
      await waitFor(() => expect(page.scrolled).toHaveBeenCalled(), { timeout: 2000 });
      expect(page.scrolled).toHaveBeenCalledTimes(1);
      // 212 would show the whole result; Save's top at 120 less 12 clearance caps it at 108.
      expect(page.scrolled).toHaveBeenCalledWith({ top: wanted, behavior: "smooth" });
      page.restore();
    });

    it("on a phone, scrolls Save out of view when that is what it takes to show the whole result", async () => {
      const realMatch = window.matchMedia;
      window.matchMedia = ((q: string) => ({ ...realMatch(q), matches: q === "(max-width: 639px)" })) as typeof window.matchMedia;
      const page = trackScrolling((element) =>
        element.hasAttribute("data-poker-hand")
          ? { top: 600, height: 170 }
          : element.hasAttribute("data-poker-results")
            ? { top: 560, height: 240 }
            : element.tagName === "BUTTON" && element.closest("[data-round-verdict]")
              ? { top: 120, height: 44 }
              : null,
      );
      const env = envelope({ facilitatorId: me.id, facilitatorConnected: true, revealed: false });
      env.state.stories[0].votedUserIds = ["dana"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const revealed = structuredClone(env);
      revealed.revealed = true;
      Object.assign(revealed.state.stories[0], { votes: [{ userId: "dana", value: "3" }], results: { histogram: [{ value: "3", count: 1 }], median: 3, average: 3, consensus: true } });
      view.rerender(<PokerRoom env={revealed} me={me} />);
      await screen.findByRole("button", { name: "Save 3 to story" });
      await waitFor(() => expect(page.scrolled).toHaveBeenCalled(), { timeout: 2000 });
      expect(page.scrolled).toHaveBeenCalledTimes(1);
      // The result ends at 800, the hand starts at 600: 200 hidden + 12 clearance,
      // not the 108 that would keep Save (top 120) on screen.
      expect(page.scrolled).toHaveBeenCalledWith({ top: 212, behavior: "smooth" });
      page.restore();
      window.matchMedia = realMatch;
    });

    it("scrolls the whole strip clear of the page bottom even when its headline already shows", async () => {
      const page = trackScrolling((element) =>
        element.hasAttribute("data-poker-hand")
          ? { top: 800, height: 56 }
          : element.hasAttribute("data-poker-results")
            ? { top: 560, height: 240 }
            : element.tagName === "H2"
              ? { top: 200, height: 30 }
              : element.tagName === "BUTTON" && element.closest("[data-round-verdict]")
              ? { top: 120, height: 44 }
              : null,
      );
      const env = envelope({ facilitatorId: me.id, facilitatorConnected: true, revealed: false });
      env.state.stories[0].votedUserIds = ["dana"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const revealed = structuredClone(env);
      revealed.revealed = true;
      Object.assign(revealed.state.stories[0], { votes: [{ userId: "dana", value: "3" }], results: { histogram: [{ value: "3", count: 1 }], median: 3, average: 3, consensus: true } });
      view.rerender(<PokerRoom env={revealed} me={me} />);
      await screen.findByRole("button", { name: "Save 3 to story" });
      await new Promise((resolve) => window.setTimeout(resolve, 600));
      // jsdom's window is 768 tall and the hand starts below it, so the free
      // area ends at 768; the strip ends at 560 + 240 = 800: 32 hidden + 12 clearance,
      // the full 44, which Save (top 120) leaves room for.
      expect(page.scrolled).toHaveBeenCalledWith(expect.objectContaining({ top: 44 }));
      page.restore();
    });

    it("brings the round into view when a story is dealt from further down the page in a room with no split", async () => {
      const page = trackScrolling((element) =>
        element.hasAttribute("data-poker-hand")
          ? { top: 600, height: 170 }
          : element.tagName === "H2"
            ? { top: -420, height: 30 }
            : element.tagName === "BUTTON" && element.closest("[data-round-verdict]")
              ? { top: -380, height: 44 }
              : null,
      );
      const idle = envelope({ facilitatorId: me.id, facilitatorConnected: true, revealed: false });
      const tabledId = idle.state.currentStoryId;
      idle.state.currentStoryId = null;
      const view = renderApp(<PokerRoom env={idle} me={me} />);
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      page.scrolled.mockClear();
      const dealt = structuredClone(idle);
      dealt.state.currentStoryId = tabledId;
      view.rerender(<PokerRoom env={dealt} me={me} />);
      await waitFor(() => expect(page.scrolled).toHaveBeenCalledWith({ top: -432 }), { timeout: 2000 });
      page.restore();
    });

    it("leaves the page where it is when a story is dealt and the round is already in view in a room with no split", async () => {
      const page = trackScrolling((element) =>
        element.hasAttribute("data-poker-hand")
          ? { top: 600, height: 170 }
          : element.tagName === "H2"
            ? { top: 90, height: 30 }
            : element.tagName === "BUTTON" && element.closest("[data-round-verdict]")
              ? { top: 130, height: 44 }
              : null,
      );
      const idle = envelope({ facilitatorId: me.id, facilitatorConnected: true, revealed: false });
      const tabledId = idle.state.currentStoryId;
      idle.state.currentStoryId = null;
      const view = renderApp(<PokerRoom env={idle} me={me} />);
      const dealt = structuredClone(idle);
      dealt.state.currentStoryId = tabledId;
      view.rerender(<PokerRoom env={dealt} me={me} />);
      await new Promise((resolve) => window.setTimeout(resolve, 600));
      expect(page.scrolled).not.toHaveBeenCalled();
      page.restore();
    });

    it("leaves the page alone on a reveal while the facilitator is typing", async () => {
      const page = trackScrolling((element) =>
        element.hasAttribute("data-poker-hand")
          ? { top: 600, height: 170 }
          : element.hasAttribute("data-poker-results")
            ? { top: 560, height: 240 }
            : element.tagName === "BUTTON" || element.getAttribute("aria-label") === "On the table"
              ? { top: 300, height: 44 }
              : null,
      );
      const { env } = committed({ current: "b", revealed: false });
      story(env, "b").votedUserIds = ["dana"];
      const view = renderApp(<PokerRoom env={env} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Show the split" }));
      await userEvent.click(screen.getByRole("button", { name: "More for Cart" }));
      await userEvent.click(screen.getByRole("button", { name: "Rename or add notes" }));
      const title = screen.getByRole("textbox", { name: "Title for Cart" });
      await userEvent.type(title, " v2");
      page.scrolled.mockClear();
      view.rerender(<PokerRoom env={revealOf(env, "b")} me={me} />);
      await screen.findByRole("button", { name: "Save Poker estimate 3 to Payment" });
      await new Promise((resolve) => window.setTimeout(resolve, 500));
      expect(page.scrolled).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(title);
      page.restore();
    });

    it("comes back up to the ticket strip when the next story is dealt, and brings Reveal into view when it was above", async () => {
      const page = trackScrolling((element) =>
        element.hasAttribute("data-poker-hand")
          ? { top: 600, height: 170 }
          : element.hasAttribute("data-fan-strip")
            ? { top: -400, height: 60 }
            : element.getAttribute("aria-label") === "On the table"
              ? { top: -300, height: 120 }
              : element.tagName === "BUTTON" && element.closest("[data-round-verdict]")
                ? { top: -260, height: 44 }
                : null,
      );
      const { env } = committed({ current: "a" });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      page.scrolled.mockClear();
      const next = structuredClone(env);
      next.revealed = false;
      next.state.currentStoryId = "b";
      view.rerender(<PokerRoom env={next} me={me} />);
      await waitFor(() => expect(page.scrolled).toHaveBeenCalledWith({ top: -412 }), { timeout: 2000 });
      page.restore();
    });
  });
});

describe("after the third QA gate", () => {
  const ticket = () => document.querySelector("header") as HTMLElement;
  const hand = () => document.querySelector("[data-poker-hand]") as HTMLElement;
  const composer = () => screen.queryByRole("textbox", { name: "Name a story, then press Enter" }) as HTMLInputElement | null;
  const REMOVED_AT = "2026-10-12T00:00:00Z";

  function simulatedRoom(start: Envelope) {
    let room: Envelope = { ...structuredClone(start), version: 1 };
    const sent: { name: string; body: Record<string, unknown> }[] = [];
    let createdCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.includes("/plugins/panels")) return Promise.resolve(new Response("[]", { status: 200 }));
      if (!init?.method || init.method === "GET") return Promise.resolve(new Response(JSON.stringify(room), { status: 200 }));
      const name = url.split("/actions/")[1] ?? url;
      const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
      sent.push({ name, body });
      const next = structuredClone(room);
      next.version = (room.version ?? 1) + 1;
      const stories = next.state.stories;
      let answer = new Response(null, { status: 204 });
      if (name === "child") {
        const parent = stories.find((story) => story.id === body.parentId)!;
        createdCount += 1;
        parent.splitRevision = (parent.splitRevision ?? 0) + 1;
        stories.push({
          ...parent,
          id: `draft-${createdCount}`,
          ref: "",
          title: String(body.title),
          parentId: parent.id,
          planningRole: "proposed",
          votedUserIds: [],
          creationOperation: String(body.operationId),
          contentRevision: 0,
          splitRevision: 0,
        });
        answer = new Response(JSON.stringify({ storyId: `draft-${createdCount}`, contentRevision: 0, splitRevision: parent.splitRevision }), { status: 201 });
      }
      if (name === "remove-child") {
        const removed = stories.find((story) => story.id === body.storyId)!;
        removed.removedAt = REMOVED_AT;
        const parent = stories.find((story) => story.id === removed.parentId)!;
        parent.splitRevision = (parent.splitRevision ?? 0) + 1;
      }
      room = next;
      return Promise.resolve(answer);
    });
    return { sent, room: () => room };
  }

  function liveRound() {
    const env = envelope({ facilitatorId: me.id, facilitatorConnected: true, version: 1 });
    env.state.roundVersion = 4;
    env.state.stories[0].votedUserIds = ["dana", "marcus"];
    return env;
  }

  async function draft(...titles: string[]) {
    await userEvent.click(screen.getByRole("button", { name: "Split this story" }));
    for (const title of titles) {
      await userEvent.type(composer()!, `${title}{Enter}`);
      await screen.findByRole("button", { name: `Remove ${title}` });
    }
  }

  async function expectBackAtTheTable(server: ReturnType<typeof simulatedRoom>, expectedRequests: string[]) {
    await waitFor(() => expect(composer()).toBeNull());
    await waitFor(() => expect(ticket().getAttribute("data-fan-strip")).toBe("ticket"));
    expect(screen.queryByText("Splitting")).toBeNull();
    expect(hand().hasAttribute("data-tucked")).toBe(false);
    expect(hand().hasAttribute("inert")).toBe(false);
    const reveal = screen.getByRole("button", { name: "Reveal" }) as HTMLButtonElement;
    expect(reveal.disabled).toBe(false);
    expect(server.sent.map((request) => request.name)).toEqual(expectedRequests);
    const tabled = server.room().state.stories[0];
    expect(tabled.votedUserIds).toEqual(["dana", "marcus"]);
    expect(server.room().state.currentStoryId).toBe("story-1");
    expect(server.room().state.roundVersion).toBe(4);
  }

  describe("leaving a first split always returns the facilitator to the round that is still live", () => {
    it("after the drafts are discarded", async () => {
      const server = simulatedRoom(liveRound());
      renderApp(<PokerRoom env={liveRound()} me={me} />);
      await draft("One", "Two");
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await userEvent.click(screen.getByRole("button", { name: "Discard drafts" }));
      await expectBackAtTheTable(server, ["child", "child", "remove-child", "remove-child"]);
      await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    });

    it("after Cancel with no draft left, though something had been typed", async () => {
      const server = simulatedRoom(liveRound());
      renderApp(<PokerRoom env={liveRound()} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Split this story" }));
      await userEvent.type(composer()!, "half a thought");
      await userEvent.clear(composer()!);
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await expectBackAtTheTable(server, []);
    });

    it("after Escape in the empty composer once the only draft is gone", async () => {
      const server = simulatedRoom(liveRound());
      renderApp(<PokerRoom env={liveRound()} me={me} />);
      await draft("One");
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await expectBackAtTheTable(server, ["child", "remove-child"]);
      await userEvent.click(screen.getByRole("button", { name: "Split this story" }));
      await userEvent.type(composer()!, "again");
      await userEvent.clear(composer()!);
      await userEvent.keyboard("{Escape}");
      await expectBackAtTheTable(server, ["child", "remove-child"]);
    });

    it("after every draft is removed one by one from its own card", async () => {
      const server = simulatedRoom(liveRound());
      renderApp(<PokerRoom env={liveRound()} me={me} />);
      await draft("One", "Two");
      await userEvent.click(screen.getByRole("button", { name: "Remove One" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Remove One" })).toBeNull());
      expect(composer()).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Remove Two" }));
      await expectBackAtTheTable(server, ["child", "child", "remove-child", "remove-child"]);
      await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    });

    it("after another tab discards the drafts", async () => {
      const server = simulatedRoom(liveRound());
      const view = renderApp(<PokerRoom env={liveRound()} me={me} />);
      await draft("One", "Two");
      const discarded = structuredClone(server.room());
      discarded.version = (discarded.version ?? 1) + 1;
      for (const story of discarded.state.stories) if (story.parentId) story.removedAt = REMOVED_AT;
      view.rerender(<PokerRoom env={discarded} me={me} />);
      await expectBackAtTheTable(server, ["child", "child"]);
    });
  });
  describe("another tab committing the split", () => {
    function committedElsewhere(room: Envelope, hasDealtFirstStory = false) {
      const committed = structuredClone(room);
      committed.version = (committed.version ?? 1) + 1;
      for (const story of committed.state.stories) {
        if (story.parentId) story.planningRole = "planning";
        else story.planningRole = "context";
      }
      committed.state.currentStoryId = hasDealtFirstStory ? committed.state.stories.find((story) => story.parentId)!.id : null;
      committed.state.roundVersion = 5;
      return committed;
    }

    it("never turns the control that had focus into one that deals, and an Enter there sends nothing", async () => {
      const server = simulatedRoom(liveRound());
      const view = renderApp(<PokerRoom env={liveRound()} me={me} />);
      await draft("One", "Two", "Three");
      const pencil = screen.getByRole("button", { name: "Rename or add notes to Two" });
      pencil.focus();
      const sentBefore = server.sent.length;
      view.rerender(<PokerRoom env={committedElsewhere(server.room())} me={me} />);
      await waitFor(() => expect(screen.queryByRole("button", { name: "Rename or add notes to Two" })).toBeNull());
      expect(pencil.isConnected).toBe(false);
      const focused = document.activeElement as HTMLElement;
      expect(focused.tagName).not.toBe("BUTTON");
      expect(focused.getAttribute("aria-label") ?? "").not.toMatch(/^Deal /);
      await userEvent.keyboard("{Enter}");
      await userEvent.keyboard(" ");
      expect(server.sent.length).toBe(sentBefore);
    });

    it("never turns a draft's remove control into the committed story's menu control or back", async () => {
      const server = simulatedRoom(liveRound());
      const view = renderApp(<PokerRoom env={liveRound()} me={me} />);
      await draft("One", "Two", "Three");
      const remove = screen.getByRole("button", { name: "Remove Two" });
      remove.focus();
      view.rerender(<PokerRoom env={committedElsewhere(server.room())} me={me} />);
      await waitFor(() => expect(screen.queryByRole("button", { name: "Remove Two" })).toBeNull());
      expect(remove.isConnected).toBe(false);
      expect((document.activeElement as HTMLElement).tagName).not.toBe("BUTTON");
    });

    it("closes the composer here, so there is no second Split to press", async () => {
      const server = simulatedRoom(liveRound());
      const view = renderApp(<PokerRoom env={liveRound()} me={me} />);
      await draft("One", "Two", "Three");
      expect(screen.getByRole("button", { name: "Split into 3 stories" })).toBeTruthy();
      view.rerender(<PokerRoom env={committedElsewhere(server.room(), true)} me={me} />);
      await waitFor(() => expect(screen.queryByRole("button", { name: /^Split into/ })).toBeNull());
      expect(composer()).toBeNull();
      expect(server.sent.some((request) => request.name === "adopt")).toBe(false);
    });
  });
  describe("a stray or held key never writes twice, or at all", () => {
    function committedSplit(over: { current?: string | null; revealed?: boolean } = {}) {
      const env = envelope({ facilitatorId: me.id, facilitatorConnected: true, version: 1, revealed: over.revealed ?? false });
      const base = env.state.stories[0];
      env.state.roundVersion = 4;
      env.state.currentStoryId = over.current ?? null;
      env.state.stories = [
        { ...base, id: "parent", ref: "PAR-9", title: "Ticket", planningRole: "context", contentRevision: 3, splitRevision: 2, coverage: "full" },
        { ...base, id: "a", ref: "", title: "Alpha", parentId: "parent", planningRole: "planning", estimate: "8", estimateProvenance: "poker", contentRevision: 1, scopeRevision: 0, acceptedScopeRevision: 0 },
        { ...base, id: "b", ref: "", title: "Beta", parentId: "parent", planningRole: "planning", estimate: null, contentRevision: 1 },
      ] as Envelope["state"]["stories"];
      return env;
    }
    function holdEnter(times: number) {
      for (let press = 0; press < times; press += 1) {
        const target = document.activeElement as HTMLElement;
        const isAllowed = fireEvent.keyDown(target, { key: "Enter", repeat: true });
        if (isAllowed && (target.tagName === "BUTTON" || target.tagName === "A")) fireEvent.click(target);
      }
    }
    const requestsNamed = (server: ReturnType<typeof simulatedRoom>, name: string) => server.sent.filter((request) => request.name === name);

    it("opens the estimate menu with focus on the menu itself and the current estimate marked, so Enter, Enter after Escape sends nothing", async () => {
      const server = simulatedRoom(committedSplit());
      renderApp(<PokerRoom env={committedSplit()} me={me} />);
      // The estimate opens from the card's one menu, by keyboard all the way, and hands focus back to it.
      const opener = screen.getByRole("button", { name: "More for Alpha" });
      const openEstimate = async () => {
        opener.focus();
        await userEvent.keyboard("{Enter}");
        screen.getByRole("button", { name: "Change estimate for Alpha" }).focus();
        await userEvent.keyboard("{Enter}");
        return screen.getByRole("group", { name: "Estimate for Alpha" });
      };
      const menu = await openEstimate();
      expect(document.activeElement).toBe(menu);
      expect(within(menu).getByRole("button", { name: "Estimate Alpha at 8" }).getAttribute("aria-current")).toBe("true");
      expect(within(menu).getByRole("button", { name: "Estimate Alpha at 5" }).hasAttribute("aria-current")).toBe(false);
      await userEvent.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(within(screen.getByRole("group", { name: "Estimate for Alpha" })).getByRole("button", { name: "Estimate Alpha at 1" }));
      await userEvent.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(within(screen.getByRole("group", { name: "Estimate for Alpha" })).getByRole("button", { name: "Estimate Alpha at 2" }));
      await userEvent.keyboard("{ArrowUp}");
      expect(document.activeElement).toBe(within(screen.getByRole("group", { name: "Estimate for Alpha" })).getByRole("button", { name: "Estimate Alpha at 1" }));
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(opener));
      // Back in through the keyboard: Enter, Enter on the reopened estimate menu itself picks no card.
      const reopened = await openEstimate();
      expect(document.activeElement).toBe(reopened);
      await userEvent.keyboard("{Enter}");
      await userEvent.keyboard("{Enter}");
      expect(screen.getByRole("group", { name: "Estimate for Alpha" })).toBeTruthy();
      expect(server.sent).toEqual([]);
    });

    it("sends one estimate when Enter is held on a card in the estimate menu", async () => {
      const server = simulatedRoom(committedSplit());
      renderApp(<PokerRoom env={committedSplit()} me={me} />);
      const opener = screen.getByRole("button", { name: "More for Alpha" });
      await userEvent.click(opener);
      await userEvent.click(screen.getByRole("button", { name: "Change estimate for Alpha" }));
      screen.getByRole("button", { name: "Estimate Alpha at 5" }).focus();
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(document.activeElement).toBe(opener));
      holdEnter(6);
      await waitFor(() => expect(requestsNamed(server, "story").length).toBe(1));
      await new Promise((resolve) => window.setTimeout(resolve, 60));
      holdEnter(6);
      expect(requestsNamed(server, "story").map((request) => request.body.estimate)).toEqual(["5"]);
    });

    it("sends one estimate when Enter is held on the live-round confirmation", async () => {
      const server = simulatedRoom(committedSplit({ current: "a" }));
      renderApp(<PokerRoom env={committedSplit({ current: "a" })} me={me} />);
      await userEvent.click(screen.getByRole("button", { name: "Show the split" }));
      await userEvent.click(screen.getByRole("button", { name: "More for Alpha" }));
      await userEvent.click(screen.getByRole("button", { name: "Change estimate for Alpha" }));
      await userEvent.click(screen.getByRole("button", { name: "Estimate Alpha at 5" }));
      const confirm = screen.getByRole("button", { name: "Confirm estimating Alpha at 5" });
      confirm.focus();
      await userEvent.keyboard("{Enter}");
      holdEnter(6);
      await new Promise((resolve) => window.setTimeout(resolve, 60));
      holdEnter(6);
      await waitFor(() => expect(requestsNamed(server, "story").length).toBe(1));
      expect(requestsNamed(server, "story")[0].body).toMatchObject({ estimate: "5", endRound: true });
    });

    it("sends nothing when Enter is held on a card's More", async () => {
      const server = simulatedRoom(committedSplit());
      renderApp(<PokerRoom env={committedSplit()} me={me} />);
      screen.getByRole("button", { name: "More for Alpha" }).focus();
      await userEvent.keyboard("{Enter}");
      holdEnter(8);
      await new Promise((resolve) => window.setTimeout(resolve, 60));
      holdEnter(8);
      expect(server.sent).toEqual([]);
      expect(screen.queryByRole("textbox", { name: "Title for Alpha" })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("group", { name: "Alpha" }));
    });

    it("links nothing on Enter, Enter, Space, Space after the Blocked by menu is closed with Escape", async () => {
      const server = simulatedRoom(committedSplit());
      renderApp(<PokerRoom env={committedSplit()} me={me} />);
      const opener = screen.getByRole("button", { name: "More for Alpha" });
      const openBlockedBy = async () => {
        opener.focus();
        await userEvent.keyboard("{Enter}");
        screen.getByRole("button", { name: "Set what Alpha is blocked by" }).focus();
        await userEvent.keyboard("{Enter}");
        return screen.getByRole("group", { name: "Alpha is blocked by" });
      };
      const first = await openBlockedBy();
      expect(document.activeElement).toBe(first);
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(opener));
      // Back in through the keyboard: the keys land on the reopened Blocked by menu and tick nothing.
      const menu = await openBlockedBy();
      expect(document.activeElement).toBe(menu);
      await userEvent.keyboard("{Enter}");
      await userEvent.keyboard("{Enter}");
      await userEvent.keyboard(" ");
      await userEvent.keyboard(" ");
      expect(within(menu).getAllByRole("checkbox").every((box) => !(box as HTMLInputElement).checked)).toBe(true);
      expect(server.sent).toEqual([]);
    });

    it("ignores a repeated Enter or Space on every kind of control in the room, and leaves text fields their key repeat", async () => {
      const isRepeatIgnored = (control: Element) => [" ", "Enter"].every((key) => !fireEvent.keyDown(control, { key, repeat: true }));
      const tabled = committedSplit({ current: "b", revealed: true });
      tabled.state.stories.push({ ...tabled.state.stories[0], id: "flat", ref: "PLAT-9", title: "Unrelated ticket", parentId: undefined, planningRole: "planning", coverage: undefined, splitRevision: 0 });
      Object.assign(tabled.state.stories[2], { votes: [{ userId: "dana", value: "3" }], results: { histogram: [{ value: "3", count: 1 }], median: 3, average: 3, consensus: true } });
      simulatedRoom(tabled);
      renderApp(<PokerRoom env={tabled} me={me} />);
      expect(isRepeatIgnored(screen.getByRole("button", { name: /^Deal Alpha/ }))).toBe(true);
      expect(isRepeatIgnored(screen.getByRole("button", { name: "Deal Unrelated ticket" }))).toBe(true);
      await openRoomMenu();
      expect(isRepeatIgnored(screen.getByRole("button", { name: "Vote again" }))).toBe(true);
      await userEvent.click(screen.getByRole("button", { name: "Vote again" }));
      expect(isRepeatIgnored(screen.getByRole("button", { name: "Vote again" }))).toBe(true);
      await userEvent.click(screen.getByRole("button", { name: "Keep votes" }));
      await userEvent.click(screen.getByRole("button", { name: "Show the split" }));
      expect(isRepeatIgnored(screen.getByRole("button", { name: "More for Alpha" }))).toBe(true);
      await userEvent.click(screen.getByRole("button", { name: "More for Alpha" }));
      await userEvent.click(screen.getByRole("button", { name: "Set what Alpha is blocked by" }));
      expect(isRepeatIgnored(within(screen.getByRole("group", { name: "Alpha is blocked by" })).getAllByRole("checkbox")[0])).toBe(true);
      await userEvent.keyboard("{Escape}");
      await userEvent.click(screen.getByRole("button", { name: "Add stories" }));
      const field = composer()!;
      expect(fireEvent.keyDown(field, { key: " ", repeat: true })).toBe(true);
    });

    it("sends one request however fast Reveal, Save or Reset is pressed twice", async () => {
      const hidden = committedSplit({ current: "b" });
      hidden.state.stories[2].votedUserIds = ["dana"];
      const server = simulatedRoom(hidden);
      const view = renderApp(<PokerRoom env={hidden} me={me} />);
      await openRoomMenu();
      const reveal = screen.getByRole("button", { name: "Reveal votes for Beta" });
      fireEvent.click(reveal);
      fireEvent.click(reveal);
      const reset = screen.getByRole("button", { name: "Vote again" });
      fireEvent.click(reset);
      fireEvent.click(reset);
      await waitFor(() => expect(server.sent.length).toBeGreaterThan(0));
      await new Promise((resolve) => window.setTimeout(resolve, 60));
      expect(server.sent.map((request) => request.name)).toEqual(["reveal"]);

      const revealed = structuredClone(hidden);
      revealed.version = 9;
      revealed.revealed = true;
      Object.assign(revealed.state.stories[2], { votes: [{ userId: "dana", value: "3" }], results: { histogram: [{ value: "3", count: 1 }], median: 3, average: 3, consensus: true } });
      view.rerender(<PokerRoom env={revealed} me={me} />);
      const save = await screen.findByRole("button", { name: "Save Poker estimate 3 to Beta" });
      fireEvent.click(save);
      fireEvent.click(save);
      await waitFor(() => expect(requestsNamed(server, "story").length).toBe(1));
      await new Promise((resolve) => window.setTimeout(resolve, 60));
      expect(requestsNamed(server, "story").length).toBe(1);
    });
  });
  describe("the round is brought into view from wherever the page was", () => {
    function trackScrolling(placeOf: (element: HTMLElement) => { top: number; height: number } | null) {
      const scrolled = vi.fn();
      const originalScrollBy = window.scrollBy;
      window.scrollBy = scrolled as unknown as typeof window.scrollBy;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const placed = placeOf(this) ?? { top: 0, height: 0 };
        return { top: placed.top, bottom: placed.top + placed.height, left: 0, right: 0, width: 0, height: placed.height, x: 0, y: placed.top, toJSON: () => ({}) } as DOMRect;
      });
      const computedStyleOf = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((element: Element, pseudo?: string | null) => {
        const style = computedStyleOf(element, pseudo);
        if (!element.hasAttribute("data-poker-hand")) return style;
        return new Proxy(style, { get: (target, property) => (property === "position" ? "sticky" : Reflect.get(target, property)) });
      });
      return {
        scrolled,
        restore() {
          window.scrollBy = originalScrollBy;
        },
      };
    }

    it("shows the title and Reveal after a deal from the bottom of a long queue, where the sticky tray is itself out of view", async () => {
      const page = trackScrolling((element) =>
        element.hasAttribute("data-poker-hand")
          ? { top: -210, height: 170 }
          : element.tagName === "H2"
            ? { top: -817, height: 30 }
            : element.tagName === "BUTTON" && element.closest("[data-round-verdict]")
              ? { top: -725, height: 44 }
              : element.hasAttribute("data-queue-deal")
                ? { top: 500, height: 44 }
                : null,
      );
      const idle = envelope({ facilitatorId: me.id, facilitatorConnected: true, version: 1 });
      const tabledId = idle.state.currentStoryId;
      idle.state.currentStoryId = null;
      idle.state.stories.push({ ...idle.state.stories[0], id: "last", ref: "PLAT-99", title: "Last in the queue" });
      const view = renderApp(<PokerRoom env={idle} me={me} />);
      screen.getByRole("button", { name: "Deal Last in the queue" }).focus();
      const dealt = structuredClone(idle);
      dealt.version = 2;
      dealt.state.currentStoryId = tabledId;
      view.rerender(<PokerRoom env={dealt} me={me} />);
      await waitFor(() => expect(page.scrolled).toHaveBeenCalledWith({ top: -829 }), { timeout: 2000 });
      page.restore();
    });

    it("shows the title of a story dealt in a room with no split when only the title was cut off at the top", async () => {
      const page = trackScrolling((element) =>
        element.hasAttribute("data-poker-hand")
          ? { top: 600, height: 170 }
          : element.tagName === "H2"
            ? { top: -20, height: 30 }
            : element.tagName === "BUTTON" && element.closest("[data-round-verdict]")
              ? { top: 40, height: 44 }
              : null,
      );
      const idle = envelope({ facilitatorId: me.id, facilitatorConnected: true, version: 1 });
      const tabledId = idle.state.currentStoryId;
      idle.state.currentStoryId = null;
      const view = renderApp(<PokerRoom env={idle} me={me} />);
      const dealt = structuredClone(idle);
      dealt.version = 2;
      dealt.state.currentStoryId = tabledId;
      view.rerender(<PokerRoom env={dealt} me={me} />);
      await waitFor(() => expect(page.scrolled).toHaveBeenCalledWith({ top: -32 }), { timeout: 2000 });
      page.restore();
    });

    it("brings Next story into view after the ticket question is answered, when it was above the top", async () => {
      const page = trackScrolling((element) =>
        element.getAttribute("data-fan-item") === "now"
          ? { top: -230, height: 90 }
          : element.tagName === "BUTTON" && element.closest("[data-round-verdict]")
            ? { top: -200, height: 44 }
            : null,
      );
      const asked = envelope({ facilitatorId: me.id, facilitatorConnected: true, version: 1 });
      const base = asked.state.stories[0];
      asked.state.currentStoryId = null;
      asked.state.stories = [
        { ...base, id: "parent", ref: "PAR-9", title: "Ticket", planningRole: "context", contentRevision: 3, splitRevision: 2, coverage: "full" },
        { ...base, id: "a", ref: "", title: "Alpha", parentId: "parent", planningRole: "planning", estimate: "8", estimateProvenance: "poker" },
        { ...base, id: "b", ref: "", title: "Beta", parentId: "parent", planningRole: "planning", estimate: "5", estimateProvenance: "poker" },
        { ...base, id: "other", ref: "PLAT-7", title: "Other ticket" },
      ] as Envelope["state"]["stories"];
      vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
      const view = renderApp(<PokerRoom env={asked} me={me} />);
      expect(screen.getByRole("group", { name: "All 2 stories are estimated. What about PAR-9?" })).toBeTruthy();
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      page.scrolled.mockClear();
      const answered = structuredClone(asked);
      answered.version = 2;
      answered.state.stories[0].parentEstimateAnsweredRevision = 2;
      view.rerender(<PokerRoom env={answered} me={me} />);
      expect(await screen.findByRole("button", { name: /^Next story: .*Other ticket$/ })).toBeTruthy();
      await waitFor(() => expect(page.scrolled).toHaveBeenCalledWith({ top: -242 }), { timeout: 2000 });
      page.restore();
    });
  });
});

describe("PokerRoom empty table", () => {
  it("tells a seat who the round is waiting on instead of facilitator instructions", () => {
    const env = envelope();
    env.state.currentStoryId = null;
    env.state.stories = [];
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.getByText("Waiting on Dana Whitfield")).toBeTruthy();
    expect(screen.queryByText("Deal the first story")).toBeNull();
  });

  it("still gives the facilitator the deal instructions", () => {
    const env = envelope({ facilitatorId: me.id });
    env.state.currentStoryId = null;
    env.state.stories = [];
    renderApp(<PokerRoom env={env} me={me} />);
    expect(screen.getByText("Deal the first story")).toBeTruthy();
  });

  // The room's roster is already on the envelope when no story is dealt.
  // The empty state used to replace the table, so those names never reached
  // the screen. A space member who has not been in the room is not in
  // `participants` and must not appear here.
  it("draws the room roster when a story is queued but not dealt", () => {
    const env = envelope({ facilitatorId: me.id, facilitatorConnected: true });
    env.state.currentStoryId = null;
    renderApp(<PokerRoom env={env} me={me} />);
    const seats = screen.getByTestId("table-field");
    expect(within(seats).getByText(/^Dana Whitfield/)).toBeTruthy();
    expect(within(seats).getByText(/^Marcus Okonjo/)).toBeTruthy();
    expect(within(seats).queryByText(/^Priya/)).toBeNull();
    expect(screen.getByText("Nothing on the table")).toBeTruthy();
    expect(screen.getByText("Pick a story from the queue and the table opens for votes.")).toBeTruthy();
    expect(screen.queryByTestId("waiting-count")).toBeNull();
  });

  it("draws the room roster before the first story exists", () => {
    const env = envelope({ facilitatorId: me.id, facilitatorConnected: true });
    env.state.currentStoryId = null;
    env.state.stories = [];
    renderApp(<PokerRoom env={env} me={me} />);
    const seats = screen.getByTestId("table-field");
    expect(within(seats).getByText(/^Dana Whitfield/)).toBeTruthy();
    expect(within(seats).getByText(/^Marcus Okonjo/)).toBeTruthy();
    expect(screen.getByText("Deal the first story")).toBeTruthy();
    expect(screen.getByText("Add a story to the queue and start pointing. Keep the numbers wherever you already track them.")).toBeTruthy();
    expect(screen.queryByTestId("waiting-count")).toBeNull();
  });
});

describe("PokerRoom own vote after a reload", () => {
  // The pre-reveal envelope says that you voted, never what: the card has to come back from this tab.
  it("lifts the card you played when the page comes back mid-round", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    const first = renderApp(<PokerRoom env={envelope()} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(window.sessionStorage.length).toBe(1));
    first.unmount();

    const voted = envelope();
    voted.state.stories[0].votedUserIds = ["marcus"];
    renderApp(<PokerRoom env={voted} me={me} />);
    expect(screen.getByRole("button", { name: "5" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("drops the remembered card once the room no longer counts your vote", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering({ status: 204, ok: true, text: async () => "" } as Response));
    const first = renderApp(<PokerRoom env={envelope()} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(window.sessionStorage.length).toBe(1));
    first.unmount();

    renderApp(<PokerRoom env={envelope()} me={me} />);
    expect(screen.getByRole("button", { name: "5" }).getAttribute("aria-pressed")).toBe("false");
  });
});

describe("PokerRoom Tabletop table", () => {
  /** Every WAAPI animation as a promise the test settles, so a flight can be caught mid-air. */
  function holdAnimations() {
    const anims: { el: Element; frames: Keyframe[]; finish: () => void }[] = [];
    Element.prototype.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null) {
      let finish!: () => void;
      let cancel!: (e: Error) => void;
      const finished = new Promise<void>((res, rej) => ((finish = res), (cancel = rej)));
      finished.catch(() => {});
      anims.push({ el: this, frames: (frames ?? []) as Keyframe[], finish });
      return { finished, cancel: () => cancel(new Error("cancelled")) } as unknown as Animation;
    };
    Element.prototype.getAnimations = () => [];
    onTestFinished(() => {
      delete (Element.prototype as Partial<Element>).animate;
      delete (Element.prototype as Partial<Element>).getAnimations;
    });
    return anims;
  }
  const flyer = () => document.querySelector<HTMLElement>("[data-flyer]");
  const mySlot = () => document.querySelector<HTMLElement>('[data-seat-user="marcus"] [data-seat-slot]')!;
  const voteBodies = (spy: { mock: { calls: unknown[][] } }) =>
    roomCalls(spy)
      .filter((c) => String(c[0]).endsWith("/actions/vote"))
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)).value);

  it("puts the room on the felt in the Tabletop world", () => {
    renderApp(<PokerRoom env={envelope()} me={me} />);
    expect(screen.getByTestId("table-field").closest("[data-felt]")?.closest('[data-world="tabletop"]')).toBeTruthy();
  });

  it("sends the vote at click time and throws the card to your seat; a new story drops the flight", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    holdAnimations();
    const { rerender } = renderApp(<PokerRoom env={envelope()} me={me} />);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(voteBodies(spy)).toEqual(["5"]));
    expect(flyer()?.textContent).toBe("5");
    expect(mySlot().hasAttribute("data-throwing")).toBe(true);

    const next = envelope({ version: 2 });
    next.state.stories[0] = { ...next.state.stories[0], id: "story-2", title: "Rotate the passcodes" };
    next.state.currentStoryId = "story-2";
    rerender(<PokerRoom env={next} me={me} />);
    await waitFor(() => expect(flyer()).toBeNull());
    expect(mySlot().hasAttribute("data-throwing")).toBe(false);
  });

  const flyers = () => [...document.querySelectorAll<HTMLElement>("[data-flyer]")];
  const settleAll = async (anims: { finish: () => void }[]) =>
    waitFor(() => {
      anims.forEach((a) => a.finish());
      expect(flyers()).toHaveLength(0);
    });

  it("lands the thrown card at the slot card's own angle", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const anims = holdAnimations();
    renderApp(<PokerRoom env={envelope()} me={me} />);
    // Marcus is the second seat: ROTATIONS[1] = 3deg.
    expect(mySlot().dataset.rot).toBe("3");
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(flyer()).toBeTruthy());
    const flight = anims.find((a) => a.el === flyer() && a.frames.some((f) => "translate" in f))!;
    expect(flight.frames[flight.frames.length - 1].rotate).toBe("3deg");
  });

  it("sends the old card home and the new one out together when you change a landed vote", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const anims = holdAnimations();
    renderApp(<PokerRoom env={envelope()} me={me} />);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(flyer()?.textContent).toBe("5"));
    await settleAll(anims);
    expect(mySlot().hasAttribute("data-throwing")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "3" }));
    await waitFor(() => expect(voteBodies(spy)).toEqual(["5", "3"]));
    // The 5 leaves the slot face-down at once; the 3 launches a beat later while it is still in the air.
    expect(flyers().map((f) => f.dataset.flyer)).toEqual(["back"]);
    await waitFor(() => expect(flyers()).toHaveLength(2));
    expect(flyers().map((f) => `${f.dataset.flyer}:${f.textContent}`)).toEqual(["back:", ":3"]);
    await settleAll(anims);
    expect(mySlot().hasAttribute("data-throwing")).toBe(false);
  });

  it("retargets the card in the air on a re-pick, so the first pick never lands", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const anims = holdAnimations();
    renderApp(<PokerRoom env={envelope()} me={me} />);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(flyer()?.textContent).toBe("5"));
    const live = flyer();
    fireEvent.click(screen.getByRole("button", { name: "3" }));
    fireEvent.click(screen.getByRole("button", { name: "8" }));
    await waitFor(() => expect(voteBodies(spy)).toEqual(["5", "3", "8"]));
    // The same card, carrying the 8: no repaint of its face, it turns face-down instead.
    expect(flyers()).toEqual([live]);
    expect(live?.textContent).toBe("5");
    await waitFor(() => {
      anims.forEach((a) => a.finish());
      expect(live?.dataset.flyer).toBe("back");
    });
    await settleAll(anims);
    // Landed as the 8: picking 8 again throws nothing.
    fireEvent.click(screen.getByRole("button", { name: "8" }));
    expect(flyers()).toHaveLength(0);
  });

  it("throws no copy under reduced motion: nothing appears at the hand, the seat shows the vote", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    holdAnimations();
    const seen: string[] = [];
    const watch = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement && n.hasAttribute("data-flyer")) seen.push(`${n.dataset.flyer}:${n.textContent}`);
    });
    renderApp(<PokerRoom env={envelope()} me={me} />);
    // After render: the motion preference hook mirrors the OS setting onto <html> as it mounts.
    document.documentElement.classList.add("reduce");
    onTestFinished(() => document.documentElement.classList.remove("reduce"));
    watch.observe(document.body, { childList: true, subtree: true });
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    fireEvent.click(screen.getByRole("button", { name: "3" }));
    await waitFor(() => expect(voteBodies(spy)).toEqual(["5", "3"]));
    watch.disconnect();
    expect(seen).toEqual([]);
    expect(mySlot().hasAttribute("data-throwing")).toBe(false);
  });

  function trayScrolls(phone: boolean) {
    const scrolled = vi.fn();
    const originalScrollBy = window.scrollBy;
    window.scrollBy = scrolled as unknown as typeof window.scrollBy;
    const realMatch = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...realMatch(q), matches: q.includes("min-width") && !phone })) as typeof window.matchMedia;
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const top = this.hasAttribute("data-poker-hand") ? 600 : this.hasAttribute("data-seat-slot") ? 620 : 0;
      const height = this.hasAttribute("data-poker-hand") ? 200 : this.hasAttribute("data-seat-slot") ? 80 : 0;
      return { top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    onTestFinished(() => {
      rectSpy.mockRestore();
      window.scrollBy = originalScrollBy;
      window.matchMedia = realMatch;
    });
    return scrolled;
  }

  it("never scrolls the page on a pick at desktop sizes, where the hand is docked in the flow", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    holdAnimations();
    const scrolled = trayScrolls(false);
    renderApp(<PokerRoom env={envelope()} me={me} />);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(voteBodies(spy)).toEqual(["5"]));
    await waitFor(() => expect(flyer()).toBeTruthy());
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("on a phone brings your seat above the fixed hand tray before the throw", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    holdAnimations();
    const scrolled = trayScrolls(true);
    renderApp(<PokerRoom env={envelope()} me={me} />);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    // Seat bottom 700 under tray top 600, plus a 16px gap.
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ top: 116 }));
  });

  it("turns the card in the air face-up when the round is revealed under it", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const anims = holdAnimations();
    const { rerender } = renderApp(<PokerRoom env={envelope()} me={me} />);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(flyer()).toBeTruthy());
    const live = flyer()!;
    // Let the in-air turn finish: it is face-down.
    await waitFor(() => {
      anims.filter((a) => !a.frames.some((f) => "translate" in f)).forEach((a) => a.finish());
      expect(live.dataset.flyer).toBe("back");
    });
    rerender(<PokerRoom env={envelope({ revealed: true, version: 2 })} me={me} />);
    await waitFor(() => {
      anims.filter((a) => !a.frames.some((f) => "translate" in f)).forEach((a) => a.finish());
      expect(live.dataset.flyer).toBe("");
    });
    expect(live.textContent).toBe("5");
  });

  it("lets a card already thrown finish its flight when the cards are revealed", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    const anims = holdAnimations();
    const { rerender } = renderApp(<PokerRoom env={envelope()} me={me} />);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(flyer()).toBeTruthy());
    const live = flyer();
    rerender(<PokerRoom env={envelope({ revealed: true, version: 2 })} me={me} />);
    expect(flyer()).toBe(live);
    await settleAll(anims);
    expect(mySlot().hasAttribute("data-throwing")).toBe(false);
  });

  it("drops the flight when the round version moves on", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    holdAnimations();
    const env = envelope();
    env.state.roundVersion = 1;
    const { rerender } = renderApp(<PokerRoom env={env} me={me} />);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    await waitFor(() => expect(flyer()).toBeTruthy());
    const next = envelope({ version: 2 });
    next.state.roundVersion = 2;
    rerender(<PokerRoom env={next} me={me} />);
    await waitFor(() => expect(flyer()).toBeNull());
    expect(mySlot().hasAttribute("data-throwing")).toBe(false);
  });

  it("offers a link guest no Export CSV in the room options", async () => {
    renderApp(<PokerRoom env={envelope()} me={me} guest />);
    await userEvent.click(screen.getByRole("button", { name: "Room options" }));
    expect(screen.queryByRole("menuitem", { name: "Export CSV" })).toBeNull();
  });

  it("marks the facilitator's seat with the puck and in words", () => {
    renderApp(<PokerRoom env={envelope()} me={me} />);
    const dana = document.querySelector<HTMLElement>('[data-seat-user="dana"]')!;
    expect(dana.querySelector("[data-facilitator-dot]")).toBeTruthy();
    expect(dana.querySelector("[data-seat-name]")?.textContent).toBe("Dana Whitfield, facilitator");
    expect(document.querySelector('[data-seat-user="marcus"] [data-facilitator-dot]')).toBeNull();
  });

  function revealedWith(votes: [string, string][], opt: { deck?: Envelope["state"]["deck"]; participants?: Envelope["participants"]; guest?: boolean } = {}) {
    const env = envelope({ revealed: true });
    if (opt.deck) env.state.deck = opt.deck;
    if (opt.participants) env.participants = opt.participants;
    const histogram = [...new Set(votes.map(([, v]) => v))].map((value) => ({ value, count: votes.filter(([, v]) => v === value).length }));
    Object.assign(env.state.stories[0], {
      votedUserIds: votes.map(([u]) => u),
      votes: votes.map(([userId, value]) => ({ userId, value })),
      results: { histogram, consensus: histogram.length === 1 },
    });
    const view = renderApp(<PokerRoom env={env} me={me} guest={opt.guest} />);
    const strip = document.querySelector<HTMLElement>("[data-poker-results] [data-vote-distribution]")!;
    return {
      env,
      view,
      strip,
      axis: [...strip.querySelectorAll("[data-vd-axis] > div")].map((d) => d.textContent),
      kind: strip.dataset.kind,
      hero: strip.querySelector("[data-vd-hero]")?.textContent ?? null,
      lab: strip.querySelector("[data-vd-hero-lab]")?.textContent ?? "",
      said: strip.querySelector("[data-vd-sr]")?.textContent ?? "",
    };
  }

  it("draws the result as the people strip, Spread when no card repeats", () => {
    const r = revealedWith([["dana", "3"], ["marcus", "8"]]);
    expect(r.kind).toBe("Spread");
    expect(r.hero).toBeNull();
    expect(r.lab).toBe("Most No repeatsSpread");
    expect(r.said).toBe("No repeats. Median 5.5, mean 5.5, min 3, max 8. 3: 1 vote, 8: 1 vote.");
    // Each voter sits on their own card's column, marigold ring on mine only.
    const cols = [...r.strip.querySelectorAll("[data-vd-col]")].map((c) => c.querySelectorAll("[data-vd-dot]").length);
    expect(cols).toEqual([0, 0, 1, 0, 1]);
    expect(r.strip.querySelectorAll("[data-vd-dot][data-me]").length).toBe(1);
    expect(document.querySelector("[data-result-stats]")).toBeNull();
  });

  it("labels a unanimous round Most, with no sentence", () => {
    const r = revealedWith([["dana", "5"], ["marcus", "5"]]);
    expect(r.kind).toBe("Consensus");
    expect(r.hero).toBe("5");
    expect(r.lab).toBe("Most 2 of 2Consensus");
    expect(r.said).toBe("Most 5, 2 of 2 votes. 5: 2 votes.");
  });

  const carrie = makePerson({ userId: "carrie", name: "Carrie Lawson" });
  const derek = makePerson({ userId: "derek", name: "Derek Holt" });
  const room = [makePerson({ userId: "dana", name: "Dana Whitfield" }), makePerson({ userId: "marcus", name: "Marcus Okonjo" })];

  it("matches 1 and 1.0 by label, so the badge and the stats agree", () => {
    const deck = { name: "custom", values: ["1", "1.0", "2", "3"], ordinal: false };
    const r = revealedWith([["dana", "1.0"], ["marcus", "1"], ["carrie", "1"]], { deck, participants: [...room, carrie] });
    // Two faces: 1 twice, 1.0 once. No consensus, and no sentence saying otherwise.
    expect(r.kind).toBe("No consensus");
    expect(r.lab).toBe("Most 2 of 3No consensus");
    expect(r.said).toBe("Most 1, 2 of 3 votes. 1: 2 votes, 1.0: 1 vote.");
  });

  it("puts Min on 1 and Max on 1.0 on an ordinal deck", () => {
    const deck = { name: "custom", values: ["1", "1.0", "2"], ordinal: true };
    const r = revealedWith([["dana", "1"], ["marcus", "1.0"]], { deck });
    expect(r.axis).toEqual(["1Min", "1.0Max", "2"]);
  });

  it("names a range's ends by their faces and keeps Median and Mean inside it", () => {
    const deck = { name: "custom", values: ["0.124", "0.125", "1"], ordinal: false };
    const r = revealedWith([["dana", "0.124"], ["marcus", "0.125"], ["carrie", "0.125"]], { deck, participants: [...room, carrie] });
    // Median 0.125; mean 0.374 / 3 = 0.12466…, which two decimals round to 0.12,
    // under the Min, so three: 0.125.
    expect(r.axis).toEqual(["0.124Min", "0.125Max", "1"]);
    expect(r.said).toBe("Most 0.125, 2 of 3 votes. Median 0.125, mean 0.125, min 0.124, max 0.125. 0.124: 1 vote, 0.125: 2 votes.");
  });

  it("calls unanimous ballots Consensus whoever else is on the roster, and notes who sat out", () => {
    // Carrie is seated but offline with no card: a guest's roster would not name her.
    const r = revealedWith([["dana", "5"], ["marcus", "5"]], { participants: [...room, carrie] });
    expect(r.kind).toBe("Consensus");
    expect(r.said).toBe("Most 5, 2 of 2 votes. 5: 2 votes. no card from Carrie.");
  });

  it("keeps Median and Mean in range for tiny and huge cards", () => {
    const tiny = revealedWith([["dana", "1e-10"], ["marcus", "2e-10"]], { deck: { name: "custom", values: ["1e-10", "2e-10"], ordinal: false } });
    // (1e-10 + 2e-10) / 2 = 1.5e-10: eight decimals round it to 0, under the Min.
    expect(tiny.said).toBe("No repeats. Median 1.5e-10, mean 1.5e-10, min 1e-10, max 2e-10. 1e-10: 1 vote, 2e-10: 1 vote.");
    tiny.view.unmount();
    const huge = revealedWith([["dana", "1e307"], ["marcus", "2e307"]], { deck: { name: "custom", values: ["1e307", "2e307"], ordinal: false } });
    // Two decimals multiply 1.5e307 by 100, which overflows to Infinity; twelve significant digits instead.
    expect(huge.said).toBe("No repeats. Median 1.5e+307, mean 1.5e+307, min 1e307, max 2e307. 1e307: 1 vote, 2e307: 1 vote.");
  });

  it("keeps Median and Mean in range at the extremes of a double", () => {
    const wide = revealedWith([["dana", "-1e308"], ["marcus", "1e308"]], { deck: { name: "custom", values: ["-1e308", "1e308"], ordinal: false } });
    // The sum is 0, finite, so both are 0 / 2 = 0; a running mean overflowed to Infinity.
    expect(wide.said).toBe("No repeats. Median 0, mean 0, min -1e308, max 1e308. -1e308: 1 vote, 1e308: 1 vote.");
    wide.view.unmount();
    const deck = { name: "custom", values: ["5e-324", "1e-323"], ordinal: false };
    const tiny = revealedWith([["dana", "5e-324"], ["marcus", "5e-324"], ["carrie", "5e-324"], ["derek", "1e-323"]], { deck, participants: [...room, carrie, derek] });
    // Median (5e-324 + 5e-324) / 2 = 5e-324; halving first rounded each half to 0.
    // Mean 2.5e-323 / 4 rounds to the nearest double, 5e-324.
    expect(tiny.said).toBe("Most 5e-324, 3 of 4 votes. Median 5e-324, mean 5e-324, min 5e-324, max 1e-323. 5e-324: 3 votes, 1e-323: 1 vote.");
  });

  it("orders faces by the deck, never by object key order", () => {
    const deck = { name: "custom", values: ["01", "1", "2"], ordinal: false };
    const r = revealedWith([["dana", "1"], ["marcus", "01"], ["carrie", "2"]], { deck, participants: [...room, carrie] });
    expect(r.axis).toEqual(["01Min", "1", "2Max"]);
    expect(r.said).toContain("min 01, max 2.");
    r.view.unmount();
    // Off the deck, 10 and 2 sort by label in the strip and the tally alike.
    const off = revealedWith([["dana", "2"], ["marcus", "10"]], { deck: { name: "custom", values: ["1"], ordinal: false } });
    expect(off.axis).toEqual(["1", "10Max", "2Min"]);
    expect(off.said).toContain("10: 1 vote, 2: 1 vote.");
  });

  it("treats a face named toString as a face", () => {
    const r = revealedWith([["dana", "toString"], ["marcus", "toString"]], { deck: { name: "custom", values: ["toString", "M"], ordinal: false } });
    expect(r.kind).toBe("Consensus");
    expect(r.lab).toBe("Most 2 of 2Consensus");
  });

  it("names a tied endpoint by its deck order, not by who voted first", () => {
    const deck = { name: "custom", values: ["0.5", "0.50", "2"], ordinal: false };
    const r = revealedWith([["dana", "0.50"], ["marcus", "0.5"], ["carrie", "2"]], { deck, participants: [...room, carrie] });
    expect(r.axis).toEqual(["0.5Min", "0.50", "2Max"]);
    expect(r.said).toContain("min 0.5, max 2.");
  });

  it("announces the result once, not again when a seat joins after the reveal", async () => {
    const r = revealedWith([["dana", "3"], ["marcus", "8"]]);
    const said = "No repeats. Median 5.5, mean 5.5, min 3, max 8. 3: 1 vote, 8: 1 vote.";
    expect(r.said).toBe(said);
    r.view.rerender(<PokerRoom env={{ ...r.env, participants: [...r.env.participants, carrie] }} me={me} />);
    await act(async () => new Promise((done) => setTimeout(done, 20)));
    expect(r.strip.querySelector("[data-vd-sr]")?.textContent).toBe(said);
  });

  it("gives a link guest the same result as a member when a voter has left the guest's roster", () => {
    const votes: [string, string][] = [["dana", "5"], ["marcus", "5"], ["derek", "8"]];
    // The guest's roster is redacted to who is present: Derek left before the reveal.
    const guest = revealedWith(votes, { guest: true });
    const seen = { kind: guest.kind, lab: guest.lab, said: guest.said };
    guest.view.unmount();
    const member = revealedWith(votes, { participants: [...room, derek] });
    expect(seen).toEqual({ kind: "No consensus", lab: "Most 2 of 3No consensus", said: "Most 5, 2 of 3 votes. Median 5, mean 6, min 5, max 8. 5: 2 votes, 8: 1 vote." });
    expect({ kind: member.kind, lab: member.lab, said: member.said }).toEqual(seen);
  });

  it("animates the Median and Mean on a phone axis that collapses once measured", () => {
    vi.stubGlobal("ResizeObserver", class {
      cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe() { this.cb(); }
      disconnect() {}
      unobserve() {}
    });
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 294 } as DOMRect);
    const proto = Element.prototype as unknown as { animate?: unknown };
    const had = proto.animate;
    const moved: Element[] = [];
    proto.animate = vi.fn(function (this: Element) {
      moved.push(this);
      return { cancel() {}, finish() {}, pause() {}, play() {}, finished: new Promise(() => {}), playState: "running" };
    });
    try {
      // At 390 the seven-card deck (7 × 46px > 294px) collapses to the voted 1 and 5.
      const env = envelope({ state: { ...envelope().state, deck: { name: "custom", values: ["8", "0", "1", "2", "3", "4", "5"], ordinal: false } } });
      const view = renderApp(<PokerRoom env={env} me={me} />);
      const revealed = structuredClone(env);
      revealed.revealed = true;
      Object.assign(revealed.state.stories[0], {
        votedUserIds: ["dana", "marcus"],
        votes: [{ userId: "dana", value: "1" }, { userId: "marcus", value: "5" }],
        results: { histogram: [{ value: "1", count: 1 }, { value: "5", count: 1 }], consensus: false },
      });
      view.rerender(<PokerRoom env={revealed} me={me} />);
      const marks = [...document.querySelectorAll("[data-poker-results] [data-vd-mk]")];
      expect(marks.map((m) => m.textContent)).toEqual(["Median 3", "Mean 3"]);
      expect(marks.every((m) => moved.includes(m))).toBe(true);
    } finally {
      proto.animate = had;
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("leaves an unsure card out of the math, draws it apart and counts it for a screen reader", () => {
    const r = revealedWith([["dana", "5"], ["marcus", "?"]]);
    expect(r.hero).toBe("5");
    expect(r.lab).toBe("Most 1 of 2No consensus");
    expect(r.strip.querySelector("[data-vd-extras]")?.textContent).toBe("?unsure ×1");
    // One number played is Most alone: no Median or Mean marker on the 5.
    expect(r.strip.querySelector("[data-vd-marks]")).toBeNull();
    expect(r.said).toBe("Most 5, 1 of 2 votes. 5: 1 vote. 1 unsure.");
  });

  it("gives 0 and ? Most alone, with no marker stacked on the 0", () => {
    const r = revealedWith([["dana", "0"], ["marcus", "?"]], { deck: { name: "custom", values: ["0", "1", "2", "?"], ordinal: false } });
    expect(r.strip.querySelector("[data-vd-marks]")).toBeNull();
    expect(r.said).toBe("Most 0, 1 of 2 votes. 0: 1 vote. 1 unsure.");
  });

  it("puts the result on the table felt, and draws no strip before the reveal", () => {
    const env = envelope();
    // Even a story carrying results draws nothing until the room is revealed.
    Object.assign(env.state.stories[0], {
      votedUserIds: ["dana", "marcus"],
      votes: [{ userId: "dana", value: "3" }, { userId: "marcus", value: "8" }],
      results: { histogram: [{ value: "3", count: 1 }, { value: "8", count: 1 }], consensus: false },
    });
    const { unmount } = renderApp(<PokerRoom env={env} me={me} />);
    expect(document.querySelector("[data-vote-distribution]")).toBeNull();
    expect(document.querySelector("[data-table-center]")).toBeNull();
    unmount();
    revealedWith([["dana", "3"], ["marcus", "8"]]);
    expect(document.querySelector('[data-testid="table-field"] [data-table-center] [data-vote-distribution]')).toBeTruthy();
  });

  it("opens the room tools from the shared toolbar", async () => {
    renderApp(<PokerRoom env={envelope()} me={me} />);
    expect(screen.getByRole("link", { name: "Present on a shared screen (opens a new tab)" }).getAttribute("href")).toBe("/session/sess-1/present?kind=poker");
    expect(screen.queryByRole("button", { name: "Sounds" })).toBeNull();
  });
});

describe("PokerRoom seats", () => {
  it("every seat at the table is a throw target inside a room with throws", () => {
    const env = envelope();
    renderApp(
      <ThrowsProvider sessionId={env.id} meId={me.id} people={env.participants} reactions={[]} live>
        <PokerRoom env={env} me={me} />
      </ThrowsProvider>,
    );
    const seats = document.querySelectorAll("[data-seat] button[data-seat-av]");
    expect(seats.length).toBe(env.participants.filter((p) => !p.spectator).length);
    for (const b of seats) expect(b.getAttribute("aria-haspopup")).toBe("menu");
  });

  it("your seat says you once: \"Carrie Nakamura, you\"", () => {
    const env = envelope();
    env.participants.find((p) => p.userId === me.id)!.name = "Carrie Nakamura";
    renderApp(
      <ThrowsProvider sessionId={env.id} meId={me.id} people={env.participants} reactions={[]} live>
        <PokerRoom env={env} me={{ ...me, name: "Carrie Nakamura" }} />
      </ThrowsProvider>,
    );
    expect(screen.getByRole("button", { name: "Carrie Nakamura, you" })).toBeTruthy();
  });
});

describe("PokerRoom leave timing", () => {
  it("waits for the last of every stage piece to land, and brings the summary in 200ms before", () => {
    // 420ms fall; seven pieces start 50ms apart, so the last lands at 420 + 6 * 50 = 720ms, unmounted 34ms later.
    expect(leaveTimes(7, false)).toEqual({ overlap: 554, done: 754 });
    expect(leaveTimes(1, false)).toEqual({ overlap: 254, done: 454 });
    expect(leaveTimes(7, true)).toEqual({ overlap: 0, done: 194 });
  });
});

it("moves keyboard focus from Reveal to Save once the votes are up", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
  const env = envelope({ facilitatorId: me.id, facilitatorConnected: true });
  env.state.stories[0].votedUserIds = ["dana", "marcus"];
  const view = renderApp(<PokerRoom env={env} me={me} />);
  screen.getByRole("button", { name: "Reveal" }).focus();
  await userEvent.keyboard("{Enter}");
  const revealed = structuredClone(env);
  revealed.revealed = true;
  Object.assign(revealed.state.stories[0], {
    votes: [{ userId: "dana", value: "5" }, { userId: "marcus", value: "5" }],
    results: { histogram: [{ value: "5", count: 2 }], median: 5, average: 5, consensus: true },
  });
  view.rerender(<PokerRoom env={revealed} me={me} />);
  const save = await screen.findByRole("button", { name: "Save 5 to story" });
  await waitFor(() => expect(document.activeElement).toBe(save));
});

it("hands keyboard focus to Save in the settled dock on a phone", async () => {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (q) => ({ matches: q.includes("max-width: 760px"), media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
  );
  vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
  try {
    const env = envelope({ facilitatorId: me.id, facilitatorConnected: true });
    env.state.stories[0].votedUserIds = ["dana", "marcus"];
    const view = renderApp(<PokerRoom env={env} me={me} />);
    screen.getByRole("button", { name: "Reveal" }).focus();
    await userEvent.keyboard("{Enter}");
    const revealed = structuredClone(env);
    revealed.revealed = true;
    Object.assign(revealed.state.stories[0], {
      votes: [{ userId: "dana", value: "5" }, { userId: "marcus", value: "5" }],
      results: { histogram: [{ value: "5", count: 2 }], median: 5, average: 5, consensus: true },
    });
    view.rerender(<PokerRoom env={revealed} me={me} />);
    await waitFor(() => {
      const el = document.activeElement as HTMLElement;
      expect(el.textContent).toMatch(/Save 5 to story/);
      expect(el.closest("[data-dock-act]")).not.toBeNull();
    }, { timeout: 3000 });
  } finally {
    vi.restoreAllMocks();
  }
});

it("gives the strip the deck's ordinal flag, so it shows only what the screen reader hears", () => {
  const env = envelope({ facilitatorId: me.id, revealed: true });
  env.state.deck = { name: "Sizes", values: ["1", "2", "3", "5"], ordinal: true };
  Object.assign(env.state.stories[0], {
    votedUserIds: ["dana", "marcus"],
    votes: [{ userId: "dana", value: "1" }, { userId: "marcus", value: "3" }],
    results: { histogram: [{ value: "1", count: 1 }, { value: "3", count: 1 }], consensus: false, range: "1–3" },
  });
  renderApp(<PokerRoom env={env} me={me} />);
  const strip = document.querySelector("[data-vote-distribution]")!;
  expect(strip.querySelector("[data-vd-marks]")).toBeNull();
  expect(strip.querySelector("[data-vd-sr]")?.textContent).toBe("No repeats. Min 1, max 3. 1: 1 vote, 3: 1 vote.");
});

it("moves keyboard focus from Reveal to Vote again when an unfinished round has no saveable result", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
  const env = envelope({ facilitatorId: me.id, facilitatorConnected: true });
  const base = env.state.stories[0];
  base.votedUserIds = ["dana", "marcus"];
  env.state.stories.push({ ...base, id: "story-2", ref: "PLAT-413", title: "Cache the session lookup", position: 2, status: "pending", votedUserIds: [] });
  const view = renderApp(<PokerRoom env={env} me={me} />);
  screen.getByRole("button", { name: "Reveal" }).focus();
  await userEvent.keyboard("{Enter}");
  const revealed = structuredClone(env);
  revealed.revealed = true;
  // 3 and 8: median 5.5 is no card, so Save is not offered.
  Object.assign(revealed.state.stories[0], {
    votes: [{ userId: "dana", value: "3" }, { userId: "marcus", value: "8" }],
    results: { histogram: [{ value: "3", count: 1 }, { value: "8", count: 1 }], median: 5.5, average: 5.5, consensus: false },
  });
  view.rerender(<PokerRoom env={revealed} me={me} />);
  const again = await screen.findByRole("button", { name: "Vote again" });
  expect(screen.queryByRole("button", { name: /^Next story: / })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(again));
});

describe("the page's reserve for the phone hand", () => {
  it("follows the hand's measured height and drops it when the hand leaves", () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class {
      cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe() { observers.push(this.cb); }
      disconnect() {}
      unobserve() {}
    });
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(132);
    try {
      const seat = renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={me} />);
      const page = () => document.querySelector('[data-world="tabletop"]') as HTMLElement;
      act(() => observers.forEach((cb) => cb()));
      expect(page().style.getPropertyValue("--hand-reserve")).toBe("132px");
      const cleared = envelope({ facilitatorConnected: true });
      cleared.state.currentStoryId = null;
      seat.rerender(<PokerRoom env={cleared} me={me} />);
      expect(document.querySelector("[data-poker-hand]")).toBeNull();
      expect(page().style.getPropertyValue("--hand-reserve")).toBe("0px");
    } finally {
      height.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it("puts the revealed hand after the results in the flow, reserving nothing over the chart", () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class {
      cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe() { observers.push(this.cb); }
      disconnect() {}
      unobserve() {}
    });
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(132);
    try {
      const env = envelope({ facilitatorConnected: true });
      env.revealed = true;
      renderApp(<PokerRoom env={env} me={me} />);
      act(() => observers.forEach((cb) => cb()));
      const hand = document.querySelector<HTMLElement>("[data-poker-hand]")!;
      expect(hand.className.split(" ")).toContain("static");
      expect(hand.className.split(" ")).not.toContain("fixed");
      expect((document.querySelector('[data-world="tabletop"]') as HTMLElement).style.getPropertyValue("--hand-reserve")).toBe("0px");
    } finally {
      height.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe("a phone poker room", () => {
  it("shows the table or the queue, and docks Reveal in the hand", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (q) => ({ matches: q.includes("max-width: 760px"), media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
    );
    try {
      renderApp(<PokerRoom env={envelope({ facilitatorId: me.id })} me={me} />);
      const queue = screen.getByRole("button", { name: "Queue" });
      const reveal = screen.getByRole("button", { name: "Reveal" });
      expect(reveal.closest("[data-hand]")).not.toBeNull();
      const stage = () => document.querySelector("[data-fan-scope]") as HTMLElement;
      const queuePane = () => screen.getByText("Story queue").closest("[hidden], .contents") as HTMLElement;
      expect(stage().hidden).toBe(false);
      expect(queuePane().hidden).toBe(true);
      await userEvent.click(queue);
      expect(queue.getAttribute("aria-pressed")).toBe("true");
      expect(stage().hidden).toBe(true);
      expect(queuePane().hidden).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

it("sets the ad hoc header in sans, with no ticket line above it", () => {
  const env = envelope({ facilitatorId: me.id });
  env.state.stories = [
    { id: "q", ref: "", title: "", notes: "", position: 0, status: "pending", votedUserIds: [], estimate: null },
  ] as unknown as Envelope["state"]["stories"];
  env.state.currentStoryId = "q";
  const { container } = renderApp(<PokerRoom env={env} me={me} />);
  // No Eyebrow: nothing stacks above the title when there is no ticket.
  expect(container.querySelector("[data-ticket-line]")).toBeNull();
  expect(screen.queryByText(/no ticket/i)).toBeNull();
  expect(screen.getByRole("heading", { name: "ad hoc round" }).className).not.toMatch(/font-mono/);
});

describe("PokerRoom Jira import", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 10 };
  function jiraFetch(connected: boolean) {
    return vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      const json = (v: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(v), { status }));
      if (url.includes("/plugins/panels")) return json([]);
      if (url.includes("/jira/connection")) return connected ? json({ connected: true, sites: [], needsReconnect: false }) : json({ error: "not found" }, 404);
      if (url.endsWith("/jira/search")) return json({ issues: [{ key: "PLAT-500", summary: "Imported from Jira" }], nextPageToken: "", siteBinding: "site-one" });
      if (url.endsWith("/jira/import")) return json({ imported: 1, skipped: [] });
      return json({ error: "unexpected" }, 500);
    });
  }

  it("is hidden when Jira is off or not connected", async () => {
    const spy = jiraFetch(false);
    renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={dana} />);
    await waitFor(() => expect(spy.mock.calls.some((c) => String(c[0]).includes("/api/orgs/acme/jira/connection"))).toBe(true));
    expect(screen.queryByRole("button", { name: "Import from Jira" })).toBeNull();
  });

  it("sends the chosen keys and search site, says what the copy means, and the queue shows the imported story", async () => {
    const spy = jiraFetch(true);
    const env = envelope({ facilitatorConnected: true });
    const { rerender } = renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(await screen.findByRole("button", { name: "Import from Jira" }));
    expect(screen.getByText(/stored copies in this room\. Everyone in it can read them, guests included\. Disconnecting Jira does not delete them/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Find issues"), "project = PLAT");
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    await userEvent.click(await screen.findByRole("checkbox", { name: /PLAT-500/ }));
    await userEvent.click(screen.getByRole("button", { name: "Import 1" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Import from Jira" })).toBeNull());
    const sent = spy.mock.calls.find((c) => String(c[0]).endsWith("/jira/import"))!;
    expect(JSON.parse(String((sent[1] as RequestInit).body))).toEqual({ keys: ["PLAT-500"], siteBinding: "site-one" });

    // The server's broadcast carries the stored copy back into the queue.
    const after = envelope({ facilitatorConnected: true, version: 2 });
    after.state.stories = [...env.state.stories, { id: "story-2", ref: "PLAT-500", title: "Imported from Jira", notes: "", position: 2, estimate: null, status: "pending", votedUserIds: [] }];
    rerender(<PokerRoom env={after} me={dana} />);
    const queue = screen.getByRole("complementary", { name: /Story queue/ });
    expect(within(queue).getByText("PLAT-500")).toBeTruthy();
    expect(within(queue).getByText("Imported from Jira")).toBeTruthy();
  });
});

describe("PokerRoom Jira write", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 10 };
  const target = { key: "PLAT-9", site: "cloud-1", field: "customfield_1" };
  const item = { storyId: "story-9", ref: "PLAT-9", estimate: "8", contentRevision: 4, scopeRevision: 2 };
  type Answer = (body: { items: (typeof item & { replace?: unknown; confirm?: unknown; retry?: unknown; review?: unknown })[] }) => [number, unknown];
  const conflictThenReplace: Answer = (body) => [200, { results: [{ storyId: "story-9", outcome: body.items?.[0]?.replace ? "replaced" : "conflict", current: 5, ...target }] }];
  function writeFetch(answer: Answer = conflictThenReplace, beforeAnswer?: () => Promise<void>) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (url.includes("/jira/connection")) return json({ connected: true, sites: [], needsReconnect: false });
      if (url.endsWith("/jira/write")) {
        await beforeAnswer?.();
        const [status, v] = answer(JSON.parse(String(init!.body)));
        return json(v, status);
      }
      return json([]);
    });
  }
  const withSaved = (endedAt: string | null) => {
    const env = envelope({ facilitatorConnected: true, endedAt });
    env.state.stories = [...env.state.stories, { id: "story-9", ref: "PLAT-9", title: "Saved", notes: "", position: 9, estimate: "8", contentRevision: 4, scopeRevision: 2, status: "estimated", votedUserIds: [] }];
    return env;
  };
  const sent = (spy: ReturnType<typeof writeFetch>) =>
    spy.mock.calls.filter((c) => String(c[0]).endsWith("/api/sessions/sess-1/jira/write")).map((c) => JSON.parse(String((c[1] as RequestInit).body)));

  for (const [room, endedAt] of [["a live room", null], ["an ended room", "2026-08-18T10:00:10.000Z"]] as const) {
    it(`writes saved estimates from ${room}, and a conflict asks before replacing`, async () => {
      const spy = writeFetch();
      renderApp(<PokerRoom env={withSaved(endedAt)} me={dana} />);
      await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
      await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
      expect(await screen.findByText("cloud-1 · customfield_1")).toBeTruthy();
      await userEvent.click(await screen.findByRole("button", { name: "Replace with 8" }));
      expect(await screen.findByText("Replaced")).toBeTruthy();
      expect(sent(spy)).toEqual([{ items: [item] }, { items: [{ ...item, replace: { ...target, current: 5 } }] }]);
    });
  }

  it("asks before writing a legacy story, confirms its resolved destination, and moves focus to the result", async () => {
    const spy = writeFetch((body) => [200, { results: [body.items?.[0]?.confirm
      ? { storyId: "story-9", outcome: "written", key: "PLAT-10" }
      : { storyId: "story-9", outcome: "needs_confirm", ...target, key: "PLAT-10", summary: "Moved issue" }] }]);
    renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    expect(await screen.findByText("Moved issue")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Write 8 to PLAT-10" }));
    // Jira answered with another key, so the row names it.
    await screen.findByText("Written to PLAT-10");
    await waitFor(() => expect(document.activeElement?.id).toBe("jira-result-story-9"));
    expect(sent(spy)[1]).toEqual({ items: [{ ...item, confirm: { ...target, key: "PLAT-10" } }] });
  });

  it("drops an in-flight result and a saved result when the ref changes", async () => {
    let finish!: () => void;
    const delay = new Promise<void>((resolve) => { finish = resolve; });
    const spy = writeFetch(({ items }) => [200, { results: [{ storyId: "story-9", outcome: "written", ...target, key: items[0].ref }] }], () => delay);
    const env = withSaved(null);
    const { rerender } = renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    function changeRef(ref: string, version: number) {
      const updated = { ...env, version, state: { ...env.state, stories: env.state.stories.map((s) => s.id === "story-9" ? { ...s, ref } : s) } };
      rerender(<PokerRoom env={updated} me={dana} />);
    }
    changeRef("PLAT-10", 2);
    finish();
    const next = await screen.findByRole("button", { name: "Write PLAT-10" });
    expect(screen.queryByText("All written")).toBeNull();
    await userEvent.click(next);
    expect(await screen.findByText("All written")).toBeTruthy();
    changeRef("PLAT-11", 3);
    expect(screen.queryByText("All written")).toBeNull();
    expect(screen.getByRole("button", { name: "Write PLAT-11" })).toBeTruthy();
    expect(sent(spy)).toHaveLength(2);
  });

  it("continues 101 estimates in batches without resending successes after a deadline and a rate limit", async () => {
    let attempts = 0;
    const spy = writeFetch(({ items }) => {
      attempts++;
      return [200, { results: items.map(({ storyId }, i) => {
        if (attempts === 1 && i >= 49) return { storyId, outcome: "later" };
        if (attempts === 2 && i >= 1) return { storyId, outcome: "try_again", retryAfter: 1, ...(i === 1 && { ...target, key: "PLAT-50" }) };
        if (attempts === 4 && i === 0) return { storyId, outcome: "later" };
        return { storyId, outcome: "written" };
      }) }];
    });
    const env = withSaved(null);
    const row = env.state.stories[env.state.stories.length - 1];
    env.state.stories = Array.from({ length: 101 }, (_, i) => ({ ...row, id: `story-${i}`, ref: `PLAT-${i}`, position: i }));
    env.state.currentStoryId = null;
    renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write next 50" }));
    await screen.findByText("49 of 101 written");
    await userEvent.click(screen.getByRole("button", { name: "Write next 50" }));
    await screen.findByText("50 of 101 written");
    const next = screen.getByRole("button", { name: "Write next 2" });
    expect(next.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(next);
    expect(sent(spy)).toHaveLength(2);
    await waitFor(() => expect(next.getAttribute("aria-disabled")).toBeNull(), { timeout: 2000 });
    await userEvent.click(next);
    await screen.findByText("52 of 101 written");
    await userEvent.click(screen.getByRole("button", { name: "Write the other 49" }));
    await screen.findByText("100 of 101 written");
    await userEvent.click(screen.getByRole("button", { name: "Write 8 to PLAT-50" }));
    await screen.findByText("All written");
    const requests = sent(spy) as Parameters<Answer>[0][];
    expect(requests.map((r) => r.items.length)).toEqual([50, 50, 2, 49, 1]);
    expect(requests.map((r) => r.items[0].storyId)).toEqual(["story-0", "story-49", "story-99", "story-50", "story-50"]);
    expect(requests.slice(3).map((r) => r.items[0].retry)).toEqual(Array(2).fill({ ...target, key: "PLAT-50" }));
  });

  for (const [outcome, status] of [["refused", "Not written"], ["not_applied", "Jira kept nothing"], ["try_again", "Jira did not confirm the write"]] as const) {
    it(`rechecks a ${outcome} result and reports when Jira already matches`, async () => {
      let first = true;
      const spy = writeFetch(() => {
        const result = first ? outcome : "matched";
        first = false;
        return [200, { results: [{ storyId: "story-9", outcome: result, ...target, ...(result === "try_again" && { reason: status }) }] }];
      });
      renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
      await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
      await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
      await screen.findByText(status);
      await userEvent.click(screen.getByRole("button", { name: outcome === "try_again" ? "Write PLAT-9" : "Recheck and write" }));
      expect(await screen.findByText("Already matches")).toBeTruthy();
      expect(screen.queryByText("All written")).toBeNull();
      expect(sent(spy)[1]).toEqual({ items: [outcome === "refused" ? item : { ...item, retry: target }] });
    });
  }

  it.each([{}, { site: target.site, field: "customfield_2" }])("keeps an uncertain retry bound through a refusal %j", async (destination) => {
    let attempt = 0;
    const spy = writeFetch(() => [200, { results: [{ storyId: item.storyId, ...[
      { outcome: "try_again", ...target },
      { outcome: "refused", reason: "reconnect Jira", ...destination },
      { outcome: "matched", ...target },
    ][attempt++] }] }]);
    renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    await screen.findByText("Jira was busy");
    await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    await screen.findByText("Not written: reconnect Jira");
    await userEvent.click(screen.getByRole("button", { name: "Recheck and write" }));
    await screen.findByText("Already matches");
    expect(sent(spy).slice(1)).toEqual(Array(2).fill({ items: [{ ...item, retry: target }] }));
  });

  it.each([null, 0])("requires review of a late Jira write with current value %s", async (current) => {
    const destination = { ...target, key: "PLAT-10" };
    const reviewId = "review-one";
    const spy = writeFetch(({ items }) => [200, { results: [{
      storyId: item.storyId, ...destination, ...(current === null ? {} : { current }),
      ...(items[0].review ? { outcome: "written" } : { outcome: "uncertain", reviewId }),
    }] }]);
    renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    const button = await screen.findByRole("button", { name: "Write 8 after review" });
    expect(screen.getByText("PLAT-10 · cloud-1 · customfield_1")).toBeTruthy();
    expect(screen.getByText(current === null ? "Jira reported an empty field." : "Jira reported 0.")).toBeTruthy();
    expect(screen.getByText(/earlier write may still arrive/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Write PLAT-9" })).toBeNull();
    expect(sent(spy)).toEqual([{ items: [item] }]);
    await userEvent.click(button);
    await screen.findByText("Written to PLAT-10");
    expect(sent(spy)[1]).toEqual({ items: [{ ...item, review: { ...destination, reviewId, current } }] });
  });

  it("keeps the destination and requires fresh review after losing the review response", async () => {
    const oldReview = { ...target, current: 1, reviewId: "review-one" };
    const newReview = { ...target, current: 2, reviewId: "review-two" };
    let tries = 0;
    const spy = writeFetch(() => {
      tries++;
      if (tries === 2) throw new TypeError("Failed to fetch");
      const result = tries === 4 ? { ...target, outcome: "replaced" } :
        { ...(tries === 1 ? oldReview : newReview), outcome: "uncertain" };
      return [200, { results: [{
        storyId: item.storyId, ...result,
      }] }];
    });
    renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    const write = () => userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    const review = async () => userEvent.click(await screen.findByRole("button", { name: "Write 8 after review" }));
    await write();
    await review();
    await screen.findByText("Review result unavailable");
    expect(screen.queryByRole("button", { name: "Write 8 after review" })).toBeNull();
    await write();
    await screen.findByText("Jira reported 2.");
    await review();
    await screen.findByText("Replaced");
    expect(sent(spy).slice(1)).toEqual([
      { items: [{ ...item, review: oldReview }] },
      { items: [{ ...item, retry: target }] },
      { items: [{ ...item, review: newReview }] },
    ]);
  });

  it("confirms a matching half-point estimate after review", async () => {
    const review = { ...target, current: 0.5, reviewId: "review-one" };
    const spy = writeFetch(({ items }) => [200, { results: [{
      storyId: item.storyId, ...review, outcome: items[0].review ? "matched" : "uncertain",
    }] }]);
    const env = withSaved(null);
    env.state.stories.at(-1)!.estimate = "½";
    renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm matching estimate" }));
    await screen.findByText("Already matches");
    expect(sent(spy)[1]).toEqual({ items: [{ ...item, estimate: "½", review }] });
  });

  it.each([{ connected: false }, { canWrite: false }, { needsReconnect: true }, { cloudId: "cloud-2" }, { connectionRevision: "new-grant" }])(
    "discards an old Jira review when the connection changes to %j",
    async (changed) => {
      const spy = writeFetch(() => [200, { results: [{
        storyId: item.storyId, ...target, outcome: "uncertain", reviewId: "review-one",
      }] }]);
      const ready = { connected: true, canWrite: true, needsReconnect: false, cloudId: target.site, sites: [], connectionRevision: "original-grant" };
      const { queryClient } = renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
      await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
      await act(() => { queryClient.setQueryData(["jira", "acme"], ready); });
      await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
      await screen.findByRole("button", { name: "Write 8 after review" });

      await act(() => { queryClient.setQueryData(["jira", "acme"], { ...ready, ...changed }); });
      await waitFor(() => expect(screen.queryByRole("button", { name: "Write 8 after review" })).toBeNull());
      await act(() => { queryClient.setQueryData(["jira", "acme"], ready); });
      expect(await screen.findByRole("button", { name: "Write PLAT-9" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Write 8 after review" })).toBeNull();
      expect(sent(spy)).toEqual([{ items: [item] }]);
    },
  );

  it("discards a refused retry only on request and does not write until a new press", async () => {
    let attempt = 0;
    const spy = writeFetch(() => [200, { results: [{ storyId: item.storyId, ...[
      { outcome: "try_again", ...target },
      { outcome: "refused", site: target.site, field: "customfield_2" },
      { outcome: "matched", ...target, field: "customfield_2" },
    ][attempt++] }] }]);
    renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    const write = () => userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    await write();
    await screen.findByText("Jira was busy");
    await write();
    await userEvent.click(await screen.findByRole("button", { name: "Clear retry for PLAT-9" }));
    expect(sent(spy)).toHaveLength(2);
    await write();
    await screen.findByText("Already matches");
    expect(sent(spy)[2]).toEqual({ items: [item] });
  });

  it("shows the field a receipt applies to and clears receipts without sending a write", async () => {
    const spy = writeFetch(() => [200, { results: [{ storyId: item.storyId, outcome: "written", ...target }] }]);
    renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    expect(await screen.findByText("cloud-1 · customfield_1")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear completed results" }));
    expect(screen.queryByText("All written")).toBeNull();
    expect(screen.getByRole("button", { name: "Write PLAT-9" })).toBeTruthy();
    expect(sent(spy)).toHaveLength(1);
  });

  it("clears an earlier field's receipt after Jira answers for a different field", async () => {
    const spy = writeFetch(({ items }) => [200, { results: items.map((row) => ({
      ...target, storyId: row.storyId, key: row.ref, outcome: "written", field: row.ref === "PLAT-9" ? target.field : "customfield_2",
    })) }]);
    const env = withSaved(null);
    env.state.stories.push({ ...env.state.stories.at(-1)!, id: "story-10", ref: "PLAT-10", position: 10 });
    renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write 8 to PLAT-9" }));
    await screen.findByText("1 of 2 written");
    await userEvent.click(screen.getByRole("button", { name: "Write 8 to PLAT-10" }));
    expect(await screen.findByRole("button", { name: "Write 8 to PLAT-9" })).toBeTruthy();
    expect(screen.queryByText("All written")).toBeNull();
    expect(sent(spy)).toHaveLength(2);
  });

  it.each([
    [{ outcome: "uncertain", reviewId: "review-one" }, "Write 8 after review"],
    [{ outcome: "conflict", current: 5 }, "Replace with 8"],
    [{ outcome: "needs_confirm", summary: "Moved issue", key: "PLAT-99" }, "Write 8 to PLAT-99"],
  ])("drops an outstanding %j approval when another story reveals a changed field", async (approval, control) => {
    const spy = writeFetch(({ items: [row] }) => [200, { results: [{
      ...target, storyId: row.storyId, key: row.ref,
      ...(row.storyId === item.storyId
        ? row.retry ? { outcome: "refused" } : approval
        : { outcome: "written", field: "customfield_2" }),
    }] }]);
    const env = withSaved(null);
    env.state.stories.push({ ...env.state.stories.at(-1)!, id: "story-10", ref: "PLAT-10", position: 10 });
    renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write 8 to PLAT-9" }));
    await screen.findByRole("button", { name: control });
    await userEvent.click(screen.getByRole("button", { name: "Write 8 to PLAT-10" }));
    await screen.findByText("1 of 2 written");
    expect(screen.queryByRole("button", { name: control })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Recheck and write" }));
    expect(sent(spy)[2]).toEqual({ items: [{ ...item, retry: { ...target, key: "key" in approval ? approval.key : target.key } }] });
  });

  it.each([null, "2026-12-15T12:00:00Z"])("pauses an open Jira disclosure while the room reconnects (endedAt %s)", async (endedAt) => {
    const spy = writeFetch();
    const env = withSaved(endedAt);
    const { rerender } = renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    rerender(<PokerRoom env={env} me={dana} status="reconnecting" />);
    const button = screen.getByRole("button", { name: "Write PLAT-9" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(button);
    expect(sent(spy)).toEqual([]);
    rerender(<PokerRoom env={env} me={dana} status="live" />);
    await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    expect(sent(spy)).toEqual([{ items: [item] }]);
  });

  it("names the missing field and links to the space's settings", async () => {
    writeFetch(() => [409, { error: "no field", reason: "noField" }]);
    renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.click(screen.getByRole("button", { name: "Write PLAT-9" }));
    expect((await screen.findByRole("link", { name: "Space settings › Integrations" })).getAttribute("href")).toBe("/o/acme/s/platform-team/settings#integrations");
  });

  it("is the facilitator's alone", async () => {
    const spy = writeFetch();
    renderApp(<PokerRoom env={withSaved(null)} me={{ id: "carrie", name: "Carrie Lawson", avatarHue: 20 }} />);
    await screen.findByRole("complementary", { name: /Story queue/ });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Write to Jira", { selector: "summary *" })).toBeNull();
    expect(sent(spy)).toEqual([]);
  });

  it("sends one request for a double click", async () => {
    const spy = writeFetch(conflictThenReplace, () => new Promise((resolve) => setTimeout(resolve, 50)));
    renderApp(<PokerRoom env={withSaved(null)} me={dana} />);
    await userEvent.click(await screen.findByText("Write to Jira", { selector: "summary *" }));
    await userEvent.dblClick(screen.getByRole("button", { name: "Write PLAT-9" }));
    await screen.findByRole("button", { name: "Replace with 8" });
    expect(sent(spy)).toHaveLength(1);
  });
});

it("retries a failed Jira status check instead of hiding Import for the session", async () => {
  let first = true;
  vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/jira/connection")) {
      const bad = first;
      first = false;
      return Promise.resolve(new Response(JSON.stringify(bad ? { error: "x" } : { connected: true, sites: [], needsReconnect: false }), { status: bad ? 503 : 200 }));
    }
    return Promise.resolve(new Response("[]", { status: 200 }));
  });
  renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={{ id: "dana", name: "Dana Whitfield", avatarHue: 10 }} />);
  expect(await screen.findByRole("button", { name: "Import from Jira" }, { timeout: 4000 })).toBeTruthy();
});

describe("PokerRoom live state tells the truth (#1371)", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
  const jira = (connected: boolean) =>
    vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/plugins/panels")) return Promise.resolve(new Response("[]", { status: 200 }));
      if (url.includes("/jira/connection"))
        return Promise.resolve(connected ? new Response(JSON.stringify({ connected: true, sites: [], needsReconnect: false }), { status: 200 }) : new Response(JSON.stringify({ error: "not found" }), { status: 404 }));
      return Promise.resolve(new Response(JSON.stringify({ error: "unexpected" }), { status: 500 }));
    });

  it("draws an estimated story on the table as estimated, matching the count", () => {
    const env = envelope({ facilitatorConnected: true });
    const base = env.state.stories[0];
    env.state.stories = [
      { ...base, id: "a", title: "First", estimate: "3", status: "pending" },
      { ...base, id: "b", title: "Second", estimate: "5", status: "voting" },
    ];
    env.state.currentStoryId = "b";
    renderApp(<PokerRoom env={env} me={dana} />);
    const bar = document.querySelector("[data-segbar]")!;
    expect(bar.getAttribute("aria-label")).toBe("2 estimated, 0 to go");
    expect(Array.from(bar.querySelectorAll("[data-seg]")).map((s) => s.getAttribute("data-seg")).join(" ")).toBe("done done");
    expect(document.querySelector("[data-seg-legend]")!.textContent).toBe("EstimatedTo go");
  });

  it("groups Add story and Import in one cluster and names Jira in the empty queue when connected", async () => {
    jira(true);
    const env = envelope({ facilitatorConnected: true });
    env.state.stories = [];
    env.state.currentStoryId = null;
    renderApp(<PokerRoom env={env} me={dana} />);
    const queue = screen.getByRole("complementary", { name: "Story queue" });
    const imp = await within(queue).findByRole("button", { name: "Import from Jira" });
    expect(imp.textContent).toBe("Import");
    const add = within(queue).getByRole("button", { name: "Add story" });
    expect(add.parentElement === imp.parentElement).toBe(true);
    expect(imp.compareDocumentPosition(add) === Node.DOCUMENT_POSITION_PRECEDING).toBe(true);
    expect(imp.hasAttribute("data-lead")).toBe(false);
    expect(within(queue).getByText("Nothing queued yet. Add a story or import one from Jira.")).toBeTruthy();
  });

  it("has no Import and no Jira in the empty queue when Jira is not connected", async () => {
    const spy = jira(false);
    const env = envelope({ facilitatorConnected: true });
    env.state.stories = [];
    env.state.currentStoryId = null;
    renderApp(<PokerRoom env={env} me={dana} />);
    await waitFor(() => expect(spy.mock.calls.some((c) => String(c[0]).includes("/jira/connection"))).toBe(true));
    const queue = screen.getByRole("complementary", { name: "Story queue" });
    expect(within(queue).queryByRole("button", { name: "Import from Jira" })).toBeNull();
    expect(/Jira/.test(queue.textContent ?? "")).toBe(false);
    expect(within(queue).getByText("Nothing queued yet. Add a story.")).toBeTruthy();
  });

  it("shows Reveal as disabled with a reason while reconnecting", () => {
    const env = envelope({ facilitatorConnected: true });
    env.state.stories[0].votedUserIds = ["marcus"];
    renderApp(<PokerRoom env={env} me={dana} status="reconnecting" />);
    expect(screen.getByRole("button", { name: "Reveal" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getAllByText("Reconnecting…").length > 0).toBe(true);
  });

  it("names a failed save, keeps the Save, and offers Try again", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response("{}", { status: 500 })));
    const env = envelope({ facilitatorConnected: true, revealed: true });
    env.state.stories[0].results = { histogram: [{ value: "3", count: 2 }], median: 3, average: 3, consensus: true };
    renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Save 3 to story" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent!.startsWith("Couldn't save 3 to PLAT-412.")).toBe(true);
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save 3 to story" })).toBeTruthy();
  });

  it("names a refused deal and offers Try again on a phone", async () => {
    phoneView(true);
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(JSON.stringify({ error: "deal refused" }), { status: 500 })));
    renderApp(<PokerRoom env={emptyTable([{ id: "a", title: "Set up CI" }])} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Deal Set up CI" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent!.startsWith("Couldn't deal Set up CI.")).toBe(true);
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("hides provenance for a team vote and says who set it otherwise", () => {
    const env = envelope({ facilitatorConnected: true });
    env.state.stories[0].estimate = "5";
    env.state.stories[0].estimateProvenance = "poker";
    const { rerender } = renderApp(<PokerRoom env={env} me={dana} />);
    expect(screen.getByText("Accepted 5")).toBeTruthy();
    const set = envelope({ facilitatorConnected: true, version: 2 });
    set.state.stories[0].estimate = "5";
    set.state.stories[0].estimateProvenance = "facilitator-set";
    rerender(<PokerRoom env={set} me={dana} />);
    expect(screen.getByText("Accepted 5 · Set by the facilitator")).toBeTruthy();
  });
});

describe("PokerRoom round 2 (#1371)", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  it("still names the save when a retried save fails again", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response("{}", { status: 500 })));
    const env = envelope({ facilitatorConnected: true, revealed: true });
    env.state.stories[0].results = { histogram: [{ value: "3", count: 2 }], median: 3, average: 3, consensus: true };
    renderApp(<PokerRoom env={env} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Save 3 to story" }));
    const first = await screen.findByRole("alert");
    vi.mocked(globalThis.fetch).mockImplementation(answering(new Response("{}", { status: 500 })));
    await userEvent.click(within(first).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(vi.mocked(globalThis.fetch).mock.calls.filter((c) => String(c[0]).endsWith("/actions/story")).length).toBe(2));
    expect(screen.getByRole("alert").textContent!.startsWith("Couldn't save 3 to PLAT-412.")).toBe(true);
  });

  it("still names the deal when a retried deal fails again on a phone", async () => {
    phoneView(true);
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => answering(new Response(JSON.stringify({ error: "deal refused" }), { status: 500 }))(input));
    renderApp(<PokerRoom env={emptyTable([{ id: "a", title: "Set up CI" }])} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Deal Set up CI" }));
    const first = await screen.findByRole("alert");
    await userEvent.click(within(first).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(vi.mocked(globalThis.fetch).mock.calls.filter((c) => String(c[0]).endsWith("/actions/select")).length).toBe(2));
    expect(screen.getByRole("alert").textContent!.startsWith("Couldn't deal Set up CI.")).toBe(true);
  });

  it("ties Reconnecting to Reveal and says it politely", () => {
    renderApp(<PokerRoom env={envelope({ facilitatorConnected: true })} me={dana} status="reconnecting" />);
    const reveal = screen.getByRole("button", { name: "Reveal" });
    const reason = document.getElementById(reveal.getAttribute("aria-describedby") ?? "");
    expect(reason?.textContent).toBe("Reconnecting…");
    expect(reason?.closest("[aria-live=polite]") !== null).toBe(true);
  });

  it("keeps the facilitator's queue controls visible and disabled while reconnecting", () => {
    const env = envelope({ facilitatorConnected: true });
    env.state.currentStoryId = null;
    env.state.stories = [
      { ...env.state.stories[0], id: "a", title: "Set up CI", status: "pending" },
      { ...env.state.stories[0], id: "b", title: "Ship the deck", status: "pending", position: 2 },
    ];
    renderApp(<PokerRoom env={env} me={dana} status="reconnecting" />);
    const queue = screen.getByRole("complementary", { name: "Story queue" });
    for (const name of ["Add story", "Deal Set up CI", "Reorder Set up CI"]) {
      const b = within(queue).getByRole("button", { name });
      expect(`${name}:${b.getAttribute("aria-disabled")}`).toBe(`${name}:true`);
      expect(document.getElementById(b.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Reconnecting…");
    }
    expect(queue.querySelectorAll("[data-lead]").length).toBe(0);
  });

  it("never shows the facilitator the member copy while reconnecting", () => {
    const env = envelope({ facilitatorConnected: true });
    env.state.currentStoryId = null;
    env.state.stories = [];
    renderApp(<PokerRoom env={env} me={dana} status="reconnecting" />);
    const queue = screen.getByRole("complementary", { name: "Story queue" });
    expect(/the facilitator deals/.test(queue.textContent ?? "")).toBe(false);
    expect(within(queue).getByText("Nothing queued yet. Add a story.")).toBeTruthy();
  });
});

describe("PokerRoom story creation while reconnecting (#1415)", () => {
  const storyWrites = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.filter(([url]) => /\/(actions\/stories|jira\/import)$/.test(String(url)));

  async function activate(button: HTMLElement) {
    await userEvent.click(button);
    button.focus();
    await userEvent.keyboard("{Enter} ");
  }

  function connectedJira() {
    return vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/jira/connection")) return Promise.resolve(Response.json({ connected: true }));
      if (url.endsWith("/jira/search")) return Promise.resolve(Response.json({ issues: [{ key: "PLAT-412", summary: "Rate limiting" }], siteBinding: "site" }));
      return answering(new Response(null, { status: 204 }))(input);
    });
  }

  it("holds the empty table and queue entry points for click and keyboard", async () => {
    const fetchSpy = connectedJira();
    renderApp(<PokerRoom env={emptyTable([])} me={me} status="reconnecting" />);
    await screen.findByRole("button", { name: "Import from Jira" });
    for (const name of ["Add a story", "Add story", "Import from Jira"]) {
      const button = screen.getByRole("button", { name });
      await activate(button);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.hasAttribute("data-lead")).toBe(false);
      expect(document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Reconnecting…");
    }
    expect(storyWrites(fetchSpy)).toHaveLength(0);
  });

  it("holds the finished split's Add a story on the phone table", async () => {
    phoneView(true);
    const fetchSpy = connectedJira();
    const env = emptyTable([
      { id: "parent", title: "Checkout", planningRole: "context", estimate: "8", splitRevision: 3 },
      { id: "a", title: "Cart", parentId: "parent", planningRole: "planning", estimate: "3" },
      { id: "b", title: "Payment", parentId: "parent", planningRole: "planning", estimate: "5" },
    ]);
    renderApp(<PokerRoom env={env} me={me} status="reconnecting" />);
    const add = within(screen.getByRole("region", { name: "On the table" })).getByRole("button", { name: "Add a story" });
    await activate(add);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(add.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Reconnecting…");
    expect(add.hasAttribute("data-lead")).toBe(false);
    expect(storyWrites(fetchSpy)).toHaveLength(0);
  });

  it("keeps an open composer and holds Add to queue and Add and deal", async () => {
    const fetchSpy = connectedJira();
    const env = emptyTable([]);
    const view = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Add a story" }));
    const dialog = within(screen.getByRole("dialog", { name: "Add a story" }));
    const title = dialog.getByRole<HTMLInputElement>("textbox", { name: "Story title" });
    await userEvent.type(title, "Draft story");
    view.rerender(<PokerRoom env={env} me={me} status="reconnecting" />);
    expect(dialog.getByRole("status").textContent).toMatch(/Reconnecting/);
    await activate(dialog.getByRole("button", { name: "Add to queue" }));
    await activate(dialog.getByRole("button", { name: "Add and deal" }));
    title.focus();
    await userEvent.keyboard("{Enter}");
    expect(storyWrites(fetchSpy)).toHaveLength(0);
    expect(title.value).toBe("Draft story");
    view.rerender(<PokerRoom env={env} me={me} />);
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(storyWrites(fetchSpy).map(([url]) => String(url))).toEqual([expect.stringMatching(/\/actions\/stories$/)]));
  });

  it("keeps an open Jira import's query and selection and holds Search and Import", async () => {
    const fetchSpy = connectedJira();
    const env = emptyTable([]);
    const view = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(await screen.findByRole("button", { name: "Import from Jira" }));
    const dialog = within(screen.getByRole("dialog", { name: "Import from Jira" }));
    const query = dialog.getByRole<HTMLInputElement>("textbox", { name: "Find issues" });
    await userEvent.type(query, "project = PLAT{Enter}");
    await userEvent.click(await dialog.findByRole("checkbox", { name: /PLAT-412/ }));
    view.rerender(<PokerRoom env={env} me={me} status="reconnecting" />);
    expect(dialog.getByText("Waiting for the room to reconnect.")).toBeTruthy();
    await activate(dialog.getByRole("button", { name: "Search" }));
    await activate(dialog.getByRole("button", { name: "Import 1" }));
    expect(storyWrites(fetchSpy)).toHaveLength(0);
    expect(roomCalls(fetchSpy).filter(([url]) => String(url).endsWith("/jira/search"))).toHaveLength(1);
    expect(query.value).toBe("project = PLAT");
    view.rerender(<PokerRoom env={env} me={me} />);
    expect(query.value).toBe("project = PLAT");
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Import 1" }).disabled).toBe(false);
  });

  it("holds a failed deal during reconnect and retries the same creation", async () => {
    const env = emptyTable([]);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input) =>
      String(input).endsWith("/actions/add-and-deal")
        ? Promise.resolve(Response.json({error: "Could not deal"}, {status: 500}))
        : answering(new Response(null, {status: 204}))(input));
    const view = renderApp(<PokerRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", {name: "Add story"}));
    await userEvent.type(screen.getByLabelText("Story title"), "Invoices");
    await userEvent.type(screen.getByLabelText("Notes or link"), "USD");
    const deal = screen.getByRole("button", {name: "Add and deal"});
    await userEvent.click(deal);
    await screen.findByRole("alert");
    view.rerender(<PokerRoom env={env} me={me} status="reconnecting" />);
    await activate(deal);
    const writes = () => fetchSpy.mock.calls.filter(([url]) => String(url).endsWith("/actions/add-and-deal")).map(([,init]) => JSON.parse(String(init?.body)));
    expect(writes()).toHaveLength(1);
    view.rerender(<PokerRoom env={env} me={me} />);
    await userEvent.click(deal);
    expect(writes()).toEqual([expect.objectContaining({title:"Invoices",notes:"USD",operationId:expect.any(String)}),writes()[0]]);
  });
});

// Each row runs with and without the prop: a control the demo hides has to be there in the app.
describe.each([
  ["in the app", false],
  ["in the demo", true],
])("PokerRoom %s", (_, demo) => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
  const room = (over: Partial<Envelope> = {}) =>
    renderApp(<PokerRoom env={envelope({ facilitatorConnected: true, presence: ["dana", "marcus"], ...over })} me={dana} demo={demo} />);
  const shown = (role: string, names: string[]) => names.filter((name) => screen.queryByRole(role, { name }));
  const only = (names: string[]) => (demo ? [] : names);

  it("offers only what works without a server or another page on the table", () => {
    phoneView(false);
    room();
    const extras = ["Add story", "Remove Marcus Okonjo", "Spectate", "Split this story"];
    expect(shown("button", extras)).toEqual(only(extras));
    const present = ["Present on a shared screen (opens a new tab)"];
    expect(shown("link", present)).toEqual(only(present));
    expect(screen.getByRole("button", { name: "Reveal" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Your vote" })).toBeTruthy();
  });

  it("keeps End room and Vote again in the menus", async () => {
    phoneView(false);
    room();
    await openRoomMenu("Room options");
    const items = ["Present", "Export CSV", "Hand off the room…"];
    expect(shown("menuitem", items)).toEqual(only(items));
    expect(shown("menuitemcheckbox", ["Table effects"])).toEqual(only(["Table effects"]));
    expect(screen.getByRole("menuitem", { name: "End room" })).toBeTruthy();
    await openRoomMenu();
    expect(shown("button", ["Leave unestimated"])).toEqual(only(["Leave unestimated"]));
    const switches = ["Auto-reveal", "Wait for absent voters"];
    expect(shown("switch", switches)).toEqual(only(switches));
    expect(screen.getByRole("button", { name: "Vote again" })).toBeTruthy();
  });

  it("offers Split this story in a phone's round menu only with a server", async () => {
    phoneView(true);
    room();
    await openRoomMenu();
    expect(shown("button", ["Split this story"])).toEqual(only(["Split this story"]));
    expect(screen.getByRole("button", { name: "Vote again" })).toBeTruthy();
  });

  it("offers Add a story on an empty table only where the queue can grow", () => {
    phoneView(false);
    room({ state: emptyTable([]).state });
    expect(shown("button", ["Add a story", "Add story"])).toEqual(only(["Add a story", "Add story"]));
  });

  it("ends the room, promising only what is there afterwards", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    room();
    await openRoomMenu("Room options");
    await userEvent.click(screen.getByRole("menuitem", { name: "End room" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryAllByText(/stay in the space and you can reopen the room/)).toHaveLength(demo ? 0 : 1);
    expect(dialog.queryAllByText(/shows what you estimated/)).toHaveLength(demo ? 1 : 0);
    await userEvent.click(dialog.getByRole("button", { name: "End room" }));
    expect(await screen.findByText(demo ? "Room ended" : "Room ended — members can still open the results")).toBeTruthy();
    expect(roomCalls(fetchSpy)).toEqual([["/api/sessions/sess-1", expect.objectContaining({ method: "DELETE" })]]);
  });

  it("links the summary to nothing the demo lacks", () => {
    room({ endedAt: "2026-08-18T10:00:10.000Z" });
    expect(screen.getByRole("heading", { level: 1, name: "Sprint 12" })).toBeTruthy();
    expect(shown("link", ["Download CSV", "Back to the space"])).toEqual(only(["Download CSV", "Back to the space"]));
    expect(shown("button", ["Reopen it"])).toEqual(only(["Reopen it"]));
  });
});

it("protects hidden ballots and drops a reset confirmation on a new round", async () => {
  const env = emptyTable([{id:"a",title:"Invoices",votedUserIds:["sam"]}, {id:"b",title:"Refunds"}]);
  env.state.currentStoryId = "a";
  env.state.roundVersion = 4;
  const view = renderApp(<PokerRoom env={env} me={me} />);
  expect(screen.getByRole("button", {name:"Deal Refunds"}).getAttribute("aria-disabled")).toBe("true");
  await openRoomMenu();
  await userEvent.click(screen.getByRole("button", {name:"Vote again"}));
  expect(screen.getByRole("dialog").textContent).toContain("1 submitted vote");
  expect(document.activeElement).toBe(screen.getByRole("button", {name:"Keep votes"}));
  const next = structuredClone(env);
  next.version++;
  next.state.roundVersion = 5;
  next.state.currentStoryId = "b";
  view.rerender(<PokerRoom env={next} me={me} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", {name:"Reveal"}).getAttribute("aria-disabled")).toBe("true");
});

it("keeps the dealer's compact hand choice through a remount", async () => {
  const env = envelope({facilitatorId:me.id});
  const view = renderApp(<PokerRoom env={env} me={me} />);
  await userEvent.click(screen.getByRole("button", {name:"Compact hand"}));
  expect(screen.queryByRole("button", {name:"5"})).toBeNull();
  view.unmount();
  renderApp(<PokerRoom env={env} me={me} />);
  await userEvent.click(screen.getByRole("button", {name:"Show hand"}));
  expect(screen.getByRole("button", {name:"5"})).toBeTruthy();
});

it("returns to the phone table after a successful queue Deal retry", async () => {
  phoneView(true);
  let attempts = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/actions/select") && ++attempts === 1) return Response.json({error:"Busy"}, {status:500});
    return new Response(null, {status:204});
  });
  renderApp(<PokerRoom env={emptyTable([{id:"a",title:"Invoices"}])} me={me} />);
  await userEvent.click(screen.getByRole("button", {name:"Queue"}));
  await userEvent.click(screen.getByRole("button", {name:"Deal Invoices"}));
  await userEvent.click(await screen.findByRole("button", {name:"Try again"}));
  await waitFor(() => expect(screen.getByRole("button", {name:"Table", pressed:true})).toBeTruthy());
  expect(attempts).toBe(2);
});
