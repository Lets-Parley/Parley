import { StrictMode, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Cutoff, StandupRoom, Timer } from "./StandupRoom";
import { makePerson, pageStatus, pageStatuses, renderApp } from "../test/render";
import { setBearer, type Envelope, type Me } from "../lib/api";
import type { StandupEntry } from "./StandupRoom";
import type { Commitment } from "../components/Commitments";
import { expectNoViolations } from "../test/axe";
import { clearSessionMemory } from "../lib/sessionMemory";

afterEach(() => window.dispatchEvent(new Event("parley:session-cleared")));

function roomCalls(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter((c) => !String(c[0]).includes("/plugins/panels"));
}

function answering(response: Response) {
  return (input: RequestInfo | URL) => {
    if (String(input).includes("/plugins/panels")) {
      return Promise.resolve(new Response("[]", { status: 200 }));
    }
    return Promise.resolve(response.clone());
  };
}

describe("StandupRoom recoverable drafts", () => {
  const answerSave = (response: Response) => (input: RequestInfo | URL) =>
    Promise.resolve(String(input).endsWith("/actions/standup") ? response.clone() : new Response("[]", { status: 200 }));
  beforeEach(() => {
    window.dispatchEvent(new Event("parley:session-cleared"));
    vi.useFakeTimers();
  });
  afterEach(() => {
    window.dispatchEvent(new Event("parley:session-cleared"));
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps pending text across navigation and warns before unloading", () => {
    const first = renderApp(<StandupRoom env={envelope({ phase: "gathering", state: { ...filledState(null), mode: "async", commitments: [] } as unknown as Envelope["state"] })} me={me} />);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Still writing" } });
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    first.unmount();
    renderApp(<StandupRoom env={envelope({ phase: "gathering", state: { ...filledState(null), mode: "async", commitments: [] } as unknown as Envelope["state"] })} me={me} />);
    expect((screen.getByLabelText("today") as HTMLTextAreaElement).value).toBe("Still writing");
  });

  it("retries the retained failed update without another edit", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(answerSave(new Response(JSON.stringify({ error: "offline" }), { status: 500 })));
    renderApp(<StandupRoom env={envelope({ phase: "gathering", state: { ...filledState(null), mode: "async", commitments: [] } as unknown as Envelope["state"] })} me={me} />);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Please save this" } });
    await advance(900);
    fetchSpy.mockImplementation(answerSave(new Response(null, { status: 204 })));
    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await act(async () => {});
    expect(screen.getByTestId("save-state").textContent).toContain("Saved");
    expect(screen.queryByText(/Could not save/)).toBeNull();
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
  });

  it("does not call a newer edit saved when an older request completes", async () => {
    let complete: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      if (String(input).endsWith("/actions/standup")) return new Promise((resolve) => { complete = resolve; });
      return Promise.resolve(new Response("[]", { status: 200 }));
    });
    renderApp(<StandupRoom env={envelope({ phase: "gathering", state: { ...filledState(null), mode: "async", commitments: [] } as unknown as Envelope["state"] })} me={me} />);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "First edit" } });
    await advance(900);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Latest edit" } });
    await act(async () => complete!(new Response(null, { status: 204 })));
    expect(screen.getByTestId("save-state").textContent).toContain("Saving");
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
  });

  it("orders saves across leaving and reopening the same session", async () => {
    const pending: (() => void)[] = [];
    let stored = "";
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (!String(input).endsWith("/actions/standup")) return Promise.resolve(new Response("[]", { status: 200 }));
      return new Promise((resolve) => pending.push(() => {
        stored = JSON.parse(init!.body as string).today;
        resolve(new Response(null, { status: 204 }));
      }));
    });
    const env = envelope({ phase: "gathering", state: { ...filledState(null), mode: "async", commitments: [] } as unknown as Envelope["state"] });
    const first = renderApp(<StandupRoom env={env} me={me} />);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Older update" } });
    await advance(900);
    first.unmount();
    renderApp(<StandupRoom env={env} me={me} />);
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Latest update" } });
    await advance(900);
    expect(pending).toHaveLength(1);
    await act(async () => pending.shift()!());
    await act(async () => pending.shift()!());
    await act(async () => pending.shift()!());
    expect(stored).toBe("Latest update");
    expect(screen.getByTestId("save-state").textContent).toContain("Saved");
  });

  it("cancels queued saves when the account is cleared", async () => {
    let complete: () => void;
    const writes: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (!String(input).endsWith("/actions/standup")) return Promise.resolve(new Response("[]", { status: 200 }));
      writes.push(JSON.parse(init!.body as string).today);
      return new Promise((resolve) => { complete = () => resolve(new Response(null, { status: 204 })); });
    });
    const env = envelope({ phase: "gathering", state: { ...filledState(null), mode: "async", commitments: [] } as unknown as Envelope["state"] });
    const first = renderApp(<StandupRoom env={env} me={me} />);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "First account update" } });
    await advance(900);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Queued private update" } });
    await advance(900);
    first.unmount();
    clearSessionMemory();
    await act(async () => complete!());
    expect(writes).toEqual(["First account update"]);
  });

  it("clears retained drafts when the account is cleared", () => {
    const first = renderApp(<StandupRoom env={envelope({ phase: "gathering", state: { ...filledState(null), mode: "async", commitments: [] } as unknown as Envelope["state"] })} me={me} />);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Private draft" } });
    first.unmount();
    clearSessionMemory();
    renderApp(<StandupRoom env={envelope({ phase: "gathering", state: { ...filledState(null), mode: "async", commitments: [] } as unknown as Envelope["state"] })} me={me} />);
    expect((screen.getByLabelText("today") as HTMLTextAreaElement).value).not.toBe("Private draft");
  });

  it("retries an unsaved update on reconnect, while leaving an ended room alone", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(answerSave(new Response(JSON.stringify({ error: "offline" }), { status: 500 })));
    const env = envelope({ phase: "gathering", state: { ...filledState(null), mode: "async", commitments: [] } as unknown as Envelope["state"] });
    const first = renderApp(<StandupRoom env={env} me={me} status="stale" />);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Reconnect me" } });
    await advance(900);
    fetchSpy.mockImplementation(answerSave(new Response(null, { status: 204 })));
    first.rerender(<StandupRoom env={env} me={me} status="live" />);
    await act(async () => {});
    expect(screen.getByTestId("save-state").textContent).toContain("Saved");
    first.unmount();
    const ended = renderApp(<StandupRoom env={env} me={me} status="stale" />);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "Do not send after end" } });
    fetchSpy.mockClear();
    ended.rerender(<StandupRoom env={{ ...env, endedAt: START }} me={me} status="live" />);
    await advance(900);
    expect(roomCalls(fetchSpy).filter((call) => String(call[0]).endsWith("/actions/standup"))).toHaveLength(0);
  });
});

function openSessionActions() {
  const trigger = screen.queryByRole("button", { name: "Session actions" });
  if (trigger?.getAttribute("aria-expanded") === "false" && !screen.queryByRole("dialog")) fireEvent.click(trigger);
}

const START = "2026-08-18T10:00:00.000Z";

function readClock() {
  return screen.getByText(/^\d+:\d{2}$/);
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("StandupRoom Timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(START));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts down between WebSocket frames instead of freezing", async () => {
    // The shipped bug recomputed the server offset on every render, so the two
    // Date.now() calls canceled and the countdown showed the same number until
    // the next frame landed. Nothing here changes serverTime — only wall clock
    // moves — so a frozen clock fails this test.
    render(<Timer startedAt={START} seconds={90} serverTime={START} live />);
    expect(readClock().textContent).toBe("1:30");

    await advance(12_000);
    expect(readClock().textContent).toBe("1:18");

    await advance(12_000);
    expect(readClock().textContent).toBe("1:06");
  });

  it("holds the clock and says so while the socket is down", async () => {
    // The biggest element on a projected screen was also the one that kept
    // counting confidently against a frozen server frame. A stale reading is
    // shown as stale rather than blanked — a missing timer misleads as much as
    // a wrong one.
    const { rerender } = render(
      <Timer startedAt={START} seconds={90} serverTime={START} live />,
    );
    await advance(12_000);
    expect(readClock().textContent).toBe("1:18");

    rerender(<Timer startedAt={START} seconds={90} serverTime={START} live={false} />);
    expect(screen.getByText(/reconnecting/i)).toBeTruthy();
    await advance(30_000);
    expect(readClock().textContent).toBe("1:18");
  });

  it("re-syncs to the server clock when a new frame arrives", async () => {
    const { rerender } = render(<Timer startedAt={START} seconds={90} serverTime={START} live />);
    await advance(10_000);
    expect(readClock().textContent).toBe("1:20");

    // The server says 40s have elapsed while our wall clock saw 10 — the frame
    // wins, because every screen in the room must show the same number.
    rerender(
      <Timer startedAt={START} seconds={90} serverTime="2026-08-18T10:00:40.000Z" live />,
    );
    // The offset is refreshed in an effect, so the corrected number appears on
    // the next tick rather than in the same commit.
    await advance(500);
    expect(readClock().textContent).toBe("0:50");
  });

  it("clamps the display at 0:00 but keeps the overrun tone", async () => {
    render(
      <Timer startedAt={START} seconds={90} serverTime="2026-08-18T10:01:40.000Z" live />,
    );
    const el = readClock();
    // Display is clamped, tone is not — an overrun must still read as stopped
    // rather than quietly parking at a calm 0:00.
    expect(el.textContent).toBe("0:00");
    expect(el.className).toContain("text-stop");
  });

  it("warns inside the last quarter without wearing brass", () => {
    // Brass means the facilitator and nothing else (DESIGN.md, the One Brass
    // Rule). A turn running short is urgency, not authority, so the warning
    // escalates by weight and ink rather than borrowing the facilitator's hue.
    render(
      <Timer startedAt={START} seconds={90} serverTime="2026-08-18T10:01:10.000Z" live />,
    );
    const el = readClock();
    expect(el.textContent).toBe("0:20");
    expect(el.className).not.toContain("brass");
    expect(el.className).not.toContain("text-stop");
    expect(el.className).toContain("text-ink");
    expect(el.className).toContain("font-bold");
  });

  it("reads at the scale a projected room needs", () => {
    // It shipped at text-3xl in the corner of the header, after an Export CSV
    // link. This is the one number six people read from across a room.
    render(<Timer startedAt={START} seconds={90} serverTime={START} live />);
    expect(readClock().className).toContain("var(--text-num-result)");
  });

  it("is calm for the bulk of the turn", () => {
    render(<Timer startedAt={START} seconds={90} serverTime={START} live />);
    expect(readClock().className).toContain("text-ink-soft");
  });

  it("formats minutes and seconds, zero-padding the seconds", () => {
    render(
      <Timer startedAt={START} seconds={125} serverTime="2026-08-18T10:00:02.000Z" live />,
    );
    expect(readClock().textContent).toBe("2:03");
  });

  it("stops its interval on unmount", async () => {
    const { unmount } = render(<Timer startedAt={START} seconds={90} serverTime={START} live />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("StandupRoom Cutoff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(START));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const line = () => document.querySelector("time")?.closest("p")?.textContent ?? "";
  const at = (ms: number) => new Date(Date.parse(START) + ms).toISOString();

  it("changes tense when a cutoff a minute out passes", async () => {
    // Nothing re-renders the line here: only its own timer can flip it, so a
    // timer whose callback does nothing leaves "Closes" standing.
    render(<Cutoff at={at(60_000)} serverTime={START} />);
    expect(line()).toMatch(/^Closes /);
    await advance(59_000);
    expect(line()).toMatch(/^Closes /);
    await advance(2_000);
    expect(line()).toMatch(/^Cutoff was /);
  });

  it("still flips a cutoff further out than setTimeout can wait in one go", async () => {
    // The delay is capped at 2^31-1 ms (about 24.8 days). A capped timer that
    // fires early has to schedule the next check, or a 30-day cutoff never
    // turns over.
    const day = 86_400_000;
    render(<Cutoff at={at(30 * day)} serverTime={START} />);
    await advance(29 * day);
    expect(line()).toMatch(/^Closes /);
    await advance(2 * day);
    expect(line()).toMatch(/^Cutoff was /);
  });

  it("flips at the server's moment, not the skewed client clock's", async () => {
    // The client runs ten minutes slow. The server says it is 10:10, and the
    // cutoff is 10:11 by the server clock: one minute of real time away, not
    // eleven.
    const serverNow = at(10 * 60_000);
    render(<Cutoff at={at(11 * 60_000)} serverTime={serverNow} />);
    expect(line()).toMatch(/^Closes /);
    await advance(59_000);
    expect(line()).toMatch(/^Closes /);
    await advance(2_000);
    expect(line()).toMatch(/^Cutoff was /);
  });

  it("reads a cutoff the server clock has already passed as passed", () => {
    // The client runs ten minutes slow; the cutoff was five minutes ago by
    // the server clock, and five minutes ahead by the client's.
    render(<Cutoff at={at(5 * 60_000)} serverTime={at(10 * 60_000)} />);
    expect(line()).toMatch(/^Cutoff was /);
  });
});

const me: Me = { id: "marcus", name: "Marcus Okonjo", avatarHue: 40 };

function entry(over: Partial<StandupEntry> = {}): StandupEntry {
  return { userId: "dana", yesterday: "", today: "", blockers: "", position: 1, skipped: false, ready: false, postedAt: "2026-08-18T09:55:00Z", ...over };
}

function standupState(currentSpeakerId: string | null = "dana"): Envelope["state"] {
  return {
    entries: [
      entry({ userId: "dana", position: 1 }),
      entry({ userId: "marcus", position: 2 }),
      entry({ userId: "priya", position: 3, skipped: true }),
    ],
    currentSpeakerId,
    speakerStartedAt: START,
    secondsPerPerson: 90,
    kudos: [],
  } as unknown as Envelope["state"];
}

/** Dana speaks first, Marcus second, Priya was skipped. */
function envelope(over: Partial<Envelope> = {}): Envelope {
  return {
    id: "sess-1",
    kind: "standup",
    title: "Daily",
    phase: "speaking",
    revealed: false,
    version: 1,
    facilitatorId: "dana",
    facilitatorConnected: true,
    endedAt: null,
    presence: ["marcus"],
    orgSlug: "acme",
    spaceSlug: "platform-team",
    participants: [
      makePerson({ userId: "dana", name: "Dana Whitfield" }),
      makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
      makePerson({ userId: "priya", name: "Priya Raman" }),
    ],
    serverTime: "2026-08-18T10:00:00.000Z",
    state: standupState(),
    ...over,
  };
}

/** Dana ready, Marcus not — so the roster has exactly one name to print. */
function readyState(): Envelope["state"] {
  const st = standupState(null) as unknown as { entries: StandupEntry[] };
  st.entries[0].ready = true;
  return st as unknown as Envelope["state"];
}
function allReadyState(): Envelope["state"] {
  const st = standupState(null) as unknown as { entries: StandupEntry[] };
  for (const e of st.entries) e.ready = true;
  return st as unknown as Envelope["state"];
}
function noSkipState(): Envelope["state"] {
  const st = standupState(null) as unknown as { entries: StandupEntry[] };
  for (const e of st.entries) e.skipped = false;
  return st as unknown as Envelope["state"];
}

const announcer = () => pageStatus();
const seat = (name: string) =>
  screen.getAllByRole("listitem").find((li) => li.textContent?.includes(name))!;

describe("StandupRoom turn accessibility", () => {
  it("marks the current speaker with aria-current and a text equivalent", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    const dana = seat("Dana Whitfield");
    expect(dana.getAttribute("aria-current")).toBe("true");
    expect(dana.textContent).toMatch(/speaking now/i);
    expect(seat("Marcus Okonjo").getAttribute("aria-current")).toBe(null);
  });

  it("says skipped in text, not only in opacity and a line-through", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    expect(seat("Priya Raman").textContent).toMatch(/skipped/i);
    expect(seat("Marcus Okonjo").textContent).not.toMatch(/skipped/i);
  });

  it("de-emphasizes a skipped seat without dimming its text below AA", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    const priya = seat("Priya Raman");
    // A group opacity wrapper multiplies through the name and drops it to
    // 2.38:1 on the felt. The dimming lives on the avatar instead.
    expect(priya.className).not.toMatch(/\bopacity-/);
    const name = screen.getByText("Priya Raman");
    expect(name.className).toMatch(/text-ink-faint/);
    expect(name.className).not.toMatch(/line-through/);
    expect(screen.getByText("Marcus Okonjo").className).not.toMatch(/text-ink-faint/);
  });

  it("keeps the countdown out of the announcement and out of the a11y tree", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(START));
    try {
      renderApp(<StandupRoom env={envelope()} me={me} />);
      const before = announcer().textContent;
      expect(before).not.toMatch(/\d+:\d{2}/);
      expect(screen.getAllByText(/^\d+:\d{2}$/)[0].closest("[aria-hidden='true']")).not.toBe(null);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(announcer().textContent).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("announces a turn change exactly once, naming only the new speaker", () => {
    const { rerender } = renderApp(<StandupRoom env={envelope()} me={me} />);
    expect(announcer().textContent).toBe("Dana Whitfield is speaking now, 1 of 3.");
    rerender(
      <StandupRoom
        env={envelope({ state: standupState("marcus") })}
        me={me}
      />,
    );
    expect(pageStatuses()).toHaveLength(1);
    expect(announcer().textContent).toBe("Marcus Okonjo is speaking now, 2 of 3.");
  });

  it("names a guest speaker with a text tell, matching the plain member's name elsewhere", () => {
    // A guest may redeem under any display name, a member's included, and the
    // seat's visual " · guest" mark has no screen-reader equivalent unless the
    // announcement spells it out too. The existing "announces a turn change"
    // test above already covers a plain member's name staying unmarked.
    renderApp(
      <StandupRoom
        env={envelope({
          participants: [
            makePerson({ userId: "dana", name: "Dana Whitfield", guest: true }),
            makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
            makePerson({ userId: "priya", name: "Priya Raman" }),
          ],
        })}
        me={me}
      />,
    );
    expect(announcer().textContent).toBe("Dana Whitfield (guest) is speaking now, 1 of 3.");
  });

  it("announces the end of the session", () => {
    renderApp(
      <StandupRoom env={envelope({ phase: "done", state: standupState(null) })} me={me} />,
    );
    expect(announcer().textContent).toMatch(/wrapped up|complete|over/i);
  });

  it("stays silent while the connection is not live, so it doesn't queue behind the banner", () => {
    renderApp(<StandupRoom env={envelope()} me={me} status="stale" />);
    expect(announcer().textContent).toBe("");
  });
});

/** Everyone has written something, so a re-read has something to show. */
function filledState(currentSpeakerId: string | null = "dana"): Envelope["state"] {
  return {
    entries: [
      entry({ userId: "dana", position: 1, yesterday: "dana yesterday", today: "dana today", blockers: "dana blocked" }),
      entry({ userId: "marcus", position: 2, yesterday: "my yesterday", today: "my today", blockers: "" }),
      entry({ userId: "priya", position: 3, skipped: true, yesterday: "priya yesterday", today: "priya today", blockers: "" }),
    ],
    currentSpeakerId,
    speakerStartedAt: START,
    secondsPerPerson: 90,
    kudos: [],
  } as unknown as Envelope["state"];
}

describe("StandupRoom yesterday suggestion", () => {
  function setup(mode: "sync" | "async", hasEntry = false, guest = false) {
    const env = envelope({ phase: "gathering", state: {
      ...filledState(null),
      mode,
      entries: hasEntry ? [entry({ userId: me.id })] : [],
    } as unknown as Envelope["state"] });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const path = String(input);
      if (path.endsWith("/standup-suggestion")) return Promise.resolve(Response.json({ yesterday: "Review the release checklist" }));
      if (path.endsWith("/actions/standup")) return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(Response.json([]));
    });
    renderApp(<StandupRoom env={env} me={me} guest={guest} />);
    return fetch;
  }

  afterEach(() => vi.restoreAllMocks());

  it.each(["sync", "async"] as const)("leaves a %s suggestion unsaved until selected", async (mode) => {
    const fetch = setup(mode);
    const yesterday = screen.getByLabelText<HTMLTextAreaElement>("yesterday");
    const useSuggestion = await screen.findByRole("button", { name: "Use as yesterday" });
    expect(screen.getByText("Review the release checklist")).toBeTruthy();
    expect(yesterday.value).toBe("");
    const saves = () => fetch.mock.calls.filter(([path]) => String(path).endsWith("/actions/standup"));
    expect(saves()).toHaveLength(0);
    await userEvent.click(useSuggestion);
    expect(yesterday.value).toBe("Review the release checklist");
    expect(document.activeElement).toBe(yesterday);
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 2000 });
    expect(JSON.parse(saves()[0][1]!.body as string).yesterday).toBe("Review the release checklist");
  });

  it.each([[true, false], [false, true]])("does not load prior text with an existing entry (%s) or guest (%s)", async (hasEntry, guest) => {
    const fetch = setup("sync", hasEntry, guest);
    await act(async () => {});
    expect(fetch.mock.calls.some(([path]) => String(path).endsWith("/standup-suggestion"))).toBe(false);
  });
  it("keeps the suggestion out of an embedded session", async () => {
    setBearer("embedded");
    try {
      const fetch = setup("async");
      await act(async () => {});
      expect(fetch.mock.calls.some(([path]) => String(path).endsWith("/standup-suggestion"))).toBe(false);
    } finally {
      setBearer("");
    }
  });

  it("does not offer the suggestion again after the author clears Yesterday", async () => {
    setup("sync");
    await screen.findByRole("button", { name: "Use as yesterday" });
    const yesterday = screen.getByLabelText<HTMLTextAreaElement>("yesterday");
    fireEvent.change(yesterday, { target: { value: "My own update" } });
    fireEvent.change(yesterday, { target: { value: "" } });
    expect(yesterday.value).toBe("");
    expect(screen.queryByRole("button", { name: "Use as yesterday" })).toBeNull();
  });
});

const seatButton = (name: string) => screen.getByRole("button", { name });

describe("StandupRoom re-reading entries", () => {
  it("groups session utilities behind one labeled disclosure", async () => {
    renderApp(<StandupRoom env={envelope()} me={{ ...me, id: "dana" }} />);
    expect(screen.queryByRole("button", { name: "End session" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Session actions" }));
    expect(screen.getByRole("link", { name: "Present" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "End session" }).className).toContain("text-stop");
  });
  it("keeps Present beside the narrow session menu and returns focus when it closes", async () => {
    const original = window.matchMedia;
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...original(query),
      matches: query === "(width < 640px)" || original(query).matches,
    }));
    try {
      const user = userEvent.setup();
      renderApp(<StandupRoom env={envelope()} me={{ ...me, id: "dana" }} />);
      expect(screen.getByRole("link", { name: "Present" }).getAttribute("href")).toBe("/session/sess-1/present");
      const more = screen.getByRole("button", { name: "More session actions" });
      expect(more.textContent).toBe("More");
      expect(screen.queryByRole("link", { name: "Export CSV" })).toBeNull();
      await user.click(more);
      expect(screen.getAllByRole("link", { name: "Present" })).toHaveLength(1);
      expect(document.activeElement).toBe(screen.getByRole("link", { name: "Export CSV" }));
      expect(screen.getByRole("button", { name: "Hand off" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "End session" })).toBeTruthy();
      await user.keyboard("{Escape}");
      expect(document.activeElement).toBe(more);
      expect(screen.queryByRole("button", { name: "End session" })).toBeNull();
    } finally {
      media.mockRestore();
    }
  });

  it.each([false, true])("retains Present focus across the narrow breakpoint (guest: %s)", (guest) => {
    let narrow = true;
    const viewport = new EventTarget();
    const original = window.matchMedia;
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => query === "(width < 640px)" ? {
      ...original(query),
      get matches() { return narrow; },
      addEventListener: viewport.addEventListener.bind(viewport),
      removeEventListener: viewport.removeEventListener.bind(viewport),
    } : original(query));
    try {
      renderApp(<StandupRoom env={envelope()} me={me} guest={guest} />);
      const present = screen.getByRole("link", { name: "Present" });
      present.focus();
      act(() => {
        narrow = false;
        viewport.dispatchEvent(new Event("change"));
      });
      const expected = guest ? present : screen.getByRole("button", { name: "Session actions" });
      expect(document.activeElement).toBe(expected);
      if (guest) {
        act(() => {
          narrow = true;
          viewport.dispatchEvent(new Event("change"));
        });
        expect(document.activeElement).toBe(present);
      }
    } finally {
      media.mockRestore();
    }
  });

  it("omits session actions when an async guest has no tools", () => {
    const env = envelope();
    Object.assign(env.state, { mode: "async" });
    renderApp(<StandupRoom env={env} me={me} guest />);
    expect(screen.queryByRole("button", { name: "Session actions" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Present" })).toBeNull();
  });

  it("names the live control target while browsing, and explicitly resumes following", async () => {
    renderApp(<StandupRoom env={envelope({ state: filledState("dana") })} me={{ ...me, id: "dana" }} />);
    await userEvent.click(seatButton("Priya Raman"));
    expect(screen.getByTestId("speaker-card").textContent).toContain("Viewing Priya Raman’s update");
    expect(screen.getByRole("button", { name: "Skip Dana Whitfield’s turn" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Follow live speaker" }));
    expect(screen.getByText("dana yesterday")).toBeTruthy();
    expect(screen.queryByText("priya yesterday")).toBeNull();
  });
  it("shows whoever you pick in the rail, not only the current speaker", () => {
    renderApp(<StandupRoom env={envelope({ state: filledState("dana") })} me={me} />);
    expect(screen.getByText("dana yesterday")).toBeTruthy();

    act(() => seatButton("Priya Raman").click());
    expect(screen.getByText("priya yesterday")).toBeTruthy();
    expect(screen.getByText("priya today")).toBeTruthy();
    expect(screen.queryByText("dana yesterday")).toBeNull();
  });

  it("keeps a chosen entry while the turn moves on underneath", () => {
    const { rerender } = renderApp(
      <StandupRoom env={envelope({ state: filledState("dana") })} me={me} />,
    );
    act(() => seatButton("Priya Raman").click());
    rerender(<StandupRoom env={envelope({ state: filledState("marcus") })} me={me} />);
    expect(screen.getByText("priya yesterday")).toBeTruthy();
  });

  it("keeps every entry reachable after the standup is done", () => {
    renderApp(
      <StandupRoom env={envelope({ phase: "done", state: filledState(null) })} me={me} />,
    );
    act(() => seatButton("Dana Whitfield").click());
    expect(screen.getByText("dana yesterday")).toBeTruthy();
    expect(screen.getByText("dana blocked")).toBeTruthy();
  });

  it("opens a skipped person's entry too, and still says they were skipped", () => {
    renderApp(<StandupRoom env={envelope({ state: filledState("dana") })} me={me} />);
    act(() => seatButton("Priya Raman").click());
    expect(screen.getByText("priya today")).toBeTruthy();
    expect(seat("Priya Raman").textContent).toMatch(/turn skipped/i);
  });

  it("marks the picked seat in more than color, and keeps aria-current on the row", () => {
    renderApp(<StandupRoom env={envelope({ state: filledState("dana") })} me={me} />);
    act(() => seatButton("Priya Raman").click());
    expect(seatButton("Priya Raman").getAttribute("aria-pressed")).toBe("true");
    expect(seatButton("Dana Whitfield").getAttribute("aria-pressed")).toBe("false");
    // The current-speaker pin stays on the <li>, where the a11y tests read it.
    expect(seat("Dana Whitfield").getAttribute("aria-current")).toBe("true");
  });

  it("leaves the edit form bound to the viewer when someone else is picked", async () => {
    renderApp(<StandupRoom env={envelope({ state: filledState("marcus") })} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit my update" }));
    const mine = screen.getAllByRole("textbox") as HTMLTextAreaElement[];
    expect(mine[0].value).toBe("my yesterday");

    act(() => seatButton("Priya Raman").click());
    // Priya's words are read-only prose — never loaded into the viewer's own
    // autosaving draft, which would write them onto the viewer's row.
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.getByText("priya yesterday")).toBeTruthy();

    // An edit does not follow you to another seat: back on your own card it is
    // prose again, and Edit reopens the form with your words.
    act(() => seatButton("Marcus Okonjo").click());
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Edit my update" }));
    expect((screen.getAllByRole("textbox")[0] as HTMLTextAreaElement).value).toBe("my yesterday");
  });

  it("lets go of a held seat when you click it again, and follows the round once more", () => {
    // The hold is otherwise a one-way door: without this, picking anybody stops
    // the panel following the speaker for the rest of the session.
    const { rerender } = renderApp(
      <StandupRoom env={envelope({ state: filledState("dana") })} me={me} />,
    );
    act(() => seatButton("Priya Raman").click());
    expect(screen.getByText("priya yesterday")).toBeTruthy();

    act(() => seatButton("Priya Raman").click());
    expect(seatButton("Priya Raman").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("dana yesterday")).toBeTruthy();

    // Released means released: the panel tracks the next turn again.
    rerender(<StandupRoom env={envelope({ state: filledState("marcus") })} me={me} />);
    expect(screen.getByText("my yesterday")).toBeTruthy();
  });

  it("keeps your own past entry read-only once the round is done", () => {
    // During `speaking` your own row is the live edit form. After the round
    // ends it must be prose — the form coming back would offer an edit the
    // server has already closed off.
    renderApp(
      <StandupRoom env={envelope({ phase: "done", state: filledState(null) })} me={me} />,
    );
    act(() => seatButton("Marcus Okonjo").click());
    // Scoped to the update itself: the closing beat's kudos field is a textbox
    // on this page too, and that one is meant to be there.
    for (const field of ["yesterday", "today", "blockers"]) {
      expect(screen.queryByLabelText(field)).toBeNull();
    }
    expect(within(screen.getByTestId("speaker-card")).queryByRole("textbox")).toBeNull();
    expect(screen.getByText("my yesterday")).toBeTruthy();
  });

  it("still shows the entry panel in the done phase", () => {
    renderApp(
      <StandupRoom env={envelope({ phase: "done", state: filledState(null) })} me={me} />,
    );
    act(() => seatButton("Priya Raman").click());
    expect(screen.getByRole("heading", { name: "Priya Raman" })).toBeTruthy();
    expect(screen.getByText("priya yesterday")).toBeTruthy();
  });

  it("does not leak Next and Skip into the done phase", () => {
    // `done` still carries a currentSpeakerId in the wild if the round was
    // ended mid-turn, so the facilitator controls need the phase guard too.
    renderApp(
      <StandupRoom
        env={envelope({ phase: "done", facilitatorId: "marcus", state: filledState("dana") })}
        me={me}
      />,
    );
    expect(screen.queryByRole("button", { name: /^next$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /skip/i })).toBeNull();
  });
});

describe("StandupRoom ending the session", () => {
  // A test that fakes timers and then fails would otherwise leave them faked
  // for every test after it, so the reset is unconditional.
  afterEach(() => vi.useRealTimers());

  const endButton = () => { openSessionActions(); return screen.queryByRole("button", { name: /end session/i }); };
  /** End session opens a confirm now; ending means going through it. */
  async function endNow() {
    openSessionActions();
    await act(async () => {
      screen.getByRole("button", { name: "End session" }).click();
    });
    await act(async () => {
      screen.getByRole("button", { name: "End standup" }).click();
    });
  }

  it("starts the End confirm on the safe choice", async () => {
    renderApp(<StandupRoom env={envelope({ facilitatorId: "marcus" })} me={me} />);
    openSessionActions();
    await act(async () => {
      endButton()!.click();
    });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep going" }));
  });

  it("is not offered to anyone but the facilitator", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    expect(endButton()).toBeNull();
  });

  it("is offered to the facilitator", () => {
    renderApp(<StandupRoom env={envelope({ facilitatorId: "marcus" })} me={me} />);
    expect(endButton()).toBeTruthy();
  });

  it("deletes the session", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<StandupRoom env={envelope({ facilitatorId: "marcus" })} me={me} />);
    await endNow();
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/sessions/sess-1",
      expect.objectContaining({ method: "DELETE" }),
    );
    fetchSpy.mockRestore();
  });

  it("confirms the close inline while waiting for the ended room update", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(null, { status: 204 })));
    try {
      const env = envelope({ phase: "done", facilitatorId: "marcus" });
      const { rerender, container } = renderApp(<StandupRoom env={env} me={me} />);
      expect(screen.getByRole("button", { name: "Give kudos" })).toBeTruthy();
      openSessionActions();
      await userEvent.click(screen.getByRole("button", { name: "End session" }));
      await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "End standup" }));

      const closed = await screen.findByText("Session closed — members can still open the results");
      expect(closed.closest("[aria-live='polite']")).toBeTruthy();
      expect(container.querySelector("[data-toast]")?.textContent).toBe("");
      expect(screen.getByRole("button", { name: "Give kudos" })).toBeTruthy();

      rerender(<StandupRoom env={{ ...env, version: 2, endedAt: "2026-08-18T10:30:00.000Z" }} me={me} />);
      expect(screen.getByRole("heading", { name: "This session has ended" })).toBe(document.activeElement);
      expect(screen.queryByRole("button", { name: "Give kudos" })).toBeNull();
      expect(screen.queryByText("Session closed — members can still open the results")).toBeNull();
      rerender(<StandupRoom env={{ ...env, version: 3 }} me={me} />);
      expect(screen.queryByText("Session closed — members can still open the results")).toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("ignores a delayed close response after the room has reopened", async () => {
    let acknowledge!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { acknowledge = resolve; });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (String(input) === "/api/sessions/sess-1" && init?.method === "DELETE") return pending;
      return Promise.resolve(new Response("[]", { status: 200 }));
    });
    try {
      const env = envelope({ phase: "done", facilitatorId: "marcus" });
      const { rerender } = renderApp(<StandupRoom env={env} me={me} />);
      openSessionActions();
      fireEvent.click(screen.getByRole("button", { name: "End session" }));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "End standup" }));
      await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/sessions/sess-1", expect.objectContaining({ method: "DELETE" })));

      rerender(<StandupRoom env={{ ...env, version: 2, endedAt: "2026-08-18T10:30:00.000Z" }} me={me} />);
      rerender(<StandupRoom env={{ ...env, version: 3 }} me={me} />);
      await act(async () => acknowledge(new Response(null, { status: 204 })));

      expect(screen.getByRole("button", { name: "Give kudos" })).toBeTruthy();
      expect(screen.queryByText("Session closed — members can still open the results")).toBeNull();
    } finally {
      acknowledge(new Response(null, { status: 204 }));
      fetchSpy.mockRestore();
    }
  });

  it("stops being offered once the session has already ended", () => {
    renderApp(
      <StandupRoom
        env={envelope({ facilitatorId: "marcus", endedAt: "2026-08-18T10:30:00.000Z" })}
        me={me}
      />,
    );
    expect(endButton()).toBeNull();
  });

  it("sends the last keystrokes before closing the session", async () => {
    // Autosave is debounced by 800ms, and the server refuses writes to an ended
    // session. Ending without flushing first throws away whatever the
    // facilitator typed in the final second, as an unretryable "Could not save".
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(
      <StandupRoom env={envelope({ phase: "", facilitatorId: "marcus" })} me={me} />,
    );

    const yesterday = screen.getByLabelText("yesterday");
    fireEvent.change(yesterday, { target: { value: "the very last thing I typed" } });
    // No timer advance: the point is that ending does not wait out the debounce.
    await endNow();

    const calls = fetchSpy.mock.calls;
    const saveAt = calls.findIndex(
      ([url, init]) =>
        url === "/api/sessions/sess-1/actions/standup" &&
        (init as RequestInit).method === "PUT" &&
        String((init as RequestInit).body).includes("the very last thing I typed"),
    );
    const deleteAt = calls.findIndex(
      ([url, init]) => url === "/api/sessions/sess-1" && (init as RequestInit).method === "DELETE",
    );
    expect(saveAt).toBeGreaterThanOrEqual(0);
    expect(deleteAt).toBeGreaterThanOrEqual(0);
    expect(saveAt).toBeLessThan(deleteAt);
    fetchSpy.mockRestore();
  });

  it("waits for the final save to land before issuing the DELETE", async () => {
    // The PUT is held open, so ordering is observable rather than incidental:
    // dropping the await on flush() lets the DELETE go out while the save is
    // still in flight, which this asserts against directly.
    let releasePut: () => void = () => {};
    const held = new Promise<void>((r) => {
      releasePut = r;
    });
    const ok = { status: 204, ok: true, text: async () => "" } as Response;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).includes("/plugins/panels")) return new Response("[]", { status: 200 });
      if (String(url).endsWith("/actions/standup") && (init as RequestInit)?.method === "PUT") {
        await held;
      }
      return ok;
    });
    renderApp(<StandupRoom env={envelope({ phase: "", facilitatorId: "marcus" })} me={me} />);

    fireEvent.change(screen.getByLabelText("yesterday"), { target: { value: "held open" } });
    openSessionActions();
    act(() => {
      endButton()!.click();
    });
    const ended = act(async () => {
      screen.getByRole("button", { name: "End standup" }).click();
    });
    await act(async () => {});
    const deletes = () =>
      fetchSpy.mock.calls.filter(([u, i]) => u === "/api/sessions/sess-1" && (i as RequestInit)?.method === "DELETE");
    // Recorded, not asserted, until the act() scope is closed: throwing while
    // the held promise is outstanding would leave act entered for every later test.
    const whileHeld = deletes().length;

    releasePut();
    await ended;
    expect(whileHeld).toBe(0);
    expect(deletes()).toHaveLength(1);
    fetchSpy.mockRestore();
  });

  it("keeps the session open when the final save fails", async () => {
    // Ending is irreversible from the facilitator's side and retrying is not,
    // so a failed last save must stop the DELETE rather than close over it.
    // "Could not save" and "Session closed" must never both be true.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).includes("/plugins/panels")) return new Response("[]", { status: 200 });
      if (String(url).endsWith("/actions/standup") && (init as RequestInit)?.method === "PUT") {
        throw new Error("network down");
      }
      return { status: 204, ok: true, text: async () => "" } as Response;
    });
    renderApp(<StandupRoom env={envelope({ phase: "", facilitatorId: "marcus" })} me={me} />);

    fireEvent.change(screen.getByLabelText("yesterday"), { target: { value: "never made it" } });
    await endNow();

    expect(
      fetchSpy.mock.calls.filter(([u, i]) => u === "/api/sessions/sess-1" && (i as RequestInit)?.method === "DELETE"),
    ).toHaveLength(0);
    // The form's own "Could not save" alert stands beside this one.
    expect(screen.getAllByRole("alert").some((a) => /still open/i.test(a.textContent ?? ""))).toBe(true);
    expect(screen.queryByText(/session closed/i)).toBeNull();
    fetchSpy.mockRestore();
  });

  it("offers End again after a failed save, so the retry it promises is reachable", async () => {
    // The failure message tells the facilitator to try again. If the in-flight
    // guard stayed set on that path, the button would be disabled forever and
    // the advice would be a lie.
    let failNext = true;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).includes("/plugins/panels")) return new Response("[]", { status: 200 });
      if (String(url).endsWith("/actions/standup") && (init as RequestInit)?.method === "PUT" && failNext) {
        throw new Error("network down");
      }
      return { status: 204, ok: true, text: async () => "" } as Response;
    });
    renderApp(<StandupRoom env={envelope({ phase: "", facilitatorId: "marcus" })} me={me} />);

    fireEvent.change(screen.getByLabelText("yesterday"), { target: { value: "first go" } });
    await endNow();
    // The form's own "Could not save" alert stands beside this one.
    expect(screen.getAllByRole("alert").some((a) => /still open/i.test(a.textContent ?? ""))).toBe(true);
    expect(endButton()).toBeTruthy();
    expect((endButton() as HTMLButtonElement).disabled).toBe(false);

    failNext = false;
    fireEvent.change(screen.getByLabelText("yesterday"), { target: { value: "second go" } });
    await endNow();
    expect(
      fetchSpy.mock.calls.filter(([u, i]) => u === "/api/sessions/sess-1" && (i as RequestInit)?.method === "DELETE"),
    ).toHaveLength(1);
    fetchSpy.mockRestore();
  });

  it("issues one DELETE however fast End is clicked twice", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).includes("/plugins/panels")) return new Response("[]", { status: 200 });
      if (String(url).endsWith("/actions/standup") && (init as RequestInit)?.method === "PUT") {
        await held;
      }
      return { status: 204, ok: true, text: async () => "" } as Response;
    });
    renderApp(<StandupRoom env={envelope({ phase: "", facilitatorId: "marcus" })} me={me} />);

    fireEvent.change(screen.getByLabelText("yesterday"), { target: { value: "one save" } });
    // The second click used to land while the flush was still held. It cannot
    // any more: confirming unmounts the modal and disables End session for the
    // duration, so the race is closed structurally rather than only by the ref.
    // The ref guard stays as defense for any caller that is not the modal.
    openSessionActions();
    act(() => {
      endButton()!.click();
    });
    act(() => {
      screen.getByRole("button", { name: "End standup" }).click();
    });
    expect(screen.queryByRole("button", { name: "End standup" })).toBeNull();
    expect((endButton() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      release();
      await held;
    });

    expect(
      fetchSpy.mock.calls.filter(([u, i]) => u === "/api/sessions/sess-1" && (i as RequestInit)?.method === "DELETE"),
    ).toHaveLength(1);
    fetchSpy.mockRestore();
  });

  it("flushes a save that is already in flight, not just a pending debounce", async () => {
    // send() clears the pending draft before it awaits, so a request already on
    // the wire is invisible to pending.current. Without the chain, End would
    // fire the DELETE past an unfinished PUT and lose that write.
    vi.useFakeTimers();
    let releaseFirst: () => void = () => {};
    const held = new Promise<void>((r) => {
      releaseFirst = r;
    });
    let puts = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).includes("/plugins/panels")) return new Response("[]", { status: 200 });
      if (String(url).endsWith("/actions/standup") && (init as RequestInit)?.method === "PUT") {
        puts += 1;
        if (puts === 1) await held;
      }
      return { status: 204, ok: true, text: async () => "" } as Response;
    });
    renderApp(<StandupRoom env={envelope({ phase: "", facilitatorId: "marcus" })} me={me} />);

    fireEvent.change(screen.getByLabelText("yesterday"), { target: { value: "in flight" } });
    // Let the debounce fire, so the PUT is out and nothing is left pending.
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
    const putsBeforeEnd = puts;

    openSessionActions();
    act(() => {
      endButton()!.click();
    });
    const ended = act(async () => {
      screen.getByRole("button", { name: "End standup" }).click();
    });
    await act(async () => {});
    const deletes = () =>
      fetchSpy.mock.calls.filter(([u, i]) => u === "/api/sessions/sess-1" && (i as RequestInit)?.method === "DELETE");
    const whileHeld = deletes().length;

    releaseFirst();
    await ended;
    expect(putsBeforeEnd).toBe(1);
    expect(whileHeld).toBe(0);
    expect(deletes()).toHaveLength(1);
    fetchSpy.mockRestore();
  });
});

/** A standup still gathering: nobody is speaking and the entry form is open. */
function gathering(over: Partial<Envelope> = {}, entries?: Partial<StandupEntry>[]): Envelope {
  const rows = entries ?? [
    { userId: "dana", position: 1 },
    { userId: "marcus", position: 2 },
    { userId: "priya", position: 3 },
  ];
  return envelope({
    phase: "",
    state: {
      entries: rows.map((r) => entry(r)),
      currentSpeakerId: null,
      speakerStartedAt: null,
      secondsPerPerson: 90,
    } as unknown as Envelope["state"],
    ...over,
  });
}

const startButton = () => screen.getByRole("button", { name: /start the round/i });

function mockFetch() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(
    answering(new Response(null, { status: 204 })),
  );
}

describe("StandupRoom readiness", () => {
  afterEach(() => vi.restoreAllMocks());

  it("round-trips the ready toggle through the ready action", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={gathering()} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: /i'm ready/i }));
    expect(roomCalls(f)).toHaveLength(1);
    const [path, init] = roomCalls(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/ready");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ ready: true });
  });

  it("sends ready:false to stand back down rather than a blind toggle", async () => {
    const f = mockFetch();
    renderApp(
      <StandupRoom
        env={gathering({}, [
          { userId: "dana", position: 1 },
          { userId: "marcus", position: 2, ready: true },
          { userId: "priya", position: 3 },
        ])}
        me={me}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Mark not ready" }));
    const [, init] = roomCalls(f)[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ ready: false });
  });

  it("says who is ready in text, not color alone", () => {
    renderApp(
      <StandupRoom
        env={gathering({}, [
          { userId: "dana", position: 1, ready: true },
          { userId: "marcus", position: 2 },
          { userId: "priya", position: 3 },
        ])}
        me={me}
      />,
    );
    // The roster names who the room is waiting on rather than listing every
    // speaker with one bit each. Readiness is still carried in words: the
    // heading says what the names mean, and color is never the only copy.
    const who = screen.getByTestId("ready-roster");
    expect(who.textContent).toMatch(/still writing/i);
    expect(who.textContent).toMatch(/Marcus Okonjo/);
    expect(who.textContent).toMatch(/Priya Raman/);
    // Dana is ready, so the room is not waiting on her and she is not named.
    expect(who.textContent).not.toMatch(/Dana Whitfield/);
  });

  it("counts the ready signals in the facilitator's button", () => {
    renderApp(
      <StandupRoom
        env={gathering({ facilitatorId: "marcus" }, [
          { userId: "dana", position: 1, ready: true },
          { userId: "marcus", position: 2, ready: true },
          { userId: "priya", position: 3 },
        ])}
        me={me}
      />,
    );
    expect(startButton().textContent).toMatch(/2 of 3 ready/);
  });

  it("still fires the start request with nobody ready — advisory, never a gate", async () => {
    // Asserted on the REQUEST rather than toBeEnabled(): a button gated by
    // aria-disabled, hidden, or an early return in onClick passes that check
    // and still refuses to start the round.
    const f = mockFetch();
    renderApp(<StandupRoom env={gathering({ facilitatorId: "marcus" })} me={me} />);
    expect(startButton().textContent).toMatch(/0 of 3 ready/);
    await userEvent.click(startButton());
    const call = f.mock.calls.find(([p]) => String(p).endsWith("/actions/start"));
    expect(call).toBeDefined();
    expect((call![1] as RequestInit).method).toBe("POST");
  });

  it("keeps readiness out of the round once it has started", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    expect(screen.queryByRole("button", { name: /i'm ready/i })).toBe(null);
    expect(screen.queryByTestId("ready-roster")).toBe(null);
  });

  it("does not count a live guest, who has no entry row, toward the ready denominator", () => {
    // A link guest is seated as a non-spectator participant (#304), but the
    // server only ever creates a standup_entries row for a member — a guest
    // has no members row at all, so it can never appear in st.entries. Until
    // guests get an actual seat in the round, counting them here makes the
    // denominator permanently unreachable and leaves them stuck in
    // waitingOn forever.
    renderApp(
      <StandupRoom
        env={gathering(
          {
            facilitatorId: "marcus",
            participants: [
              makePerson({ userId: "dana", name: "Dana Whitfield" }),
              makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
              makePerson({ userId: "priya", name: "Priya Raman" }),
              makePerson({ userId: "guest-1", name: "Gabe Guest" }),
            ],
          },
          [
            { userId: "dana", position: 1, ready: true },
            { userId: "marcus", position: 2, ready: true },
            { userId: "priya", position: 3, ready: true },
          ],
        )}
        me={me}
      />,
    );
    expect(startButton().textContent).toMatch(/3 of 3 ready/);
    expect(screen.getByTestId("ready-roster").textContent).toMatch(/everyone is ready/i);
    expect(screen.getByTestId("ready-roster").textContent).not.toMatch(/Gabe Guest/);
  });

  it("still counts a real non-spectator member toward the ready denominator", () => {
    renderApp(
      <StandupRoom
        env={gathering({ facilitatorId: "marcus" }, [
          { userId: "dana", position: 1, ready: true },
          { userId: "marcus", position: 2, ready: true },
          { userId: "priya", position: 3 },
        ])}
        me={me}
      />,
    );
    expect(startButton().textContent).toMatch(/2 of 3 ready/);
    const who = screen.getByTestId("ready-roster");
    expect(who.textContent).toMatch(/Priya Raman/);
  });
});

describe("StandupRoom audit D-007..D-010", () => {
  it("does not claim everyone is ready when nobody is in the round", () => {
    renderApp(<StandupRoom env={gathering({ facilitatorId: "marcus" }, [])} me={me} />);
    const roster = screen.getByTestId("ready-roster").textContent ?? "";
    expect(roster).not.toMatch(/everyone is ready/i);
    expect(roster).toMatch(/nobody has written an update yet/i);
  });

  it("keeps 'waiting for people to join' for a room nobody is in", () => {
    renderApp(<StandupRoom env={gathering({ facilitatorId: "marcus", presence: [] }, [])} me={me} />);
    expect(screen.getByTestId("ready-roster").textContent).toMatch(/waiting for people to join/i);
  });

  it("does not say everyone is ready when the viewer is alone and not ready", () => {
    renderApp(
      <StandupRoom
        env={gathering({ participants: [makePerson({ userId: "dana", name: "Dana Whitfield" })] }, [{ userId: "dana", position: 1 }])}
        me={{ id: "dana", name: "Dana Whitfield", avatarHue: 12 }}
      />,
    );
    const roster = screen.getByTestId("ready-roster").textContent ?? "";
    expect(roster).not.toMatch(/everyone is ready/i);
    expect(roster).toMatch(/still writing/i);
  });

  it("says everyone is ready for a lone ready speaker", () => {
    renderApp(
      <StandupRoom
        env={gathering({ participants: [makePerson({ userId: "dana", name: "Dana Whitfield" })] }, [{ userId: "dana", position: 1, ready: true }])}
        me={{ id: "dana", name: "Dana Whitfield", avatarHue: 12 }}
      />,
    );
    expect(screen.getByTestId("ready-roster").textContent).toMatch(/everyone is ready/i);
  });

  it("marks overtime in the phone chip and the room announces it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-18T10:02:00.000Z"));
    renderApp(
      <StandupRoom
        env={envelope({
          serverTime: "2026-08-18T10:02:00.000Z",
          state: standupState(),
        })}
        me={me}
      />,
    );
    const chip = screen.getByTestId("timer-chip");
    expect(within(chip).getByText("Time").className).toContain("motion-safe:animate-[pulse_600ms_ease-out_1]");
    expect(screen.getAllByText("Time is up").length).toBeGreaterThan(0);
    vi.useRealTimers();
  });

  it("lets only the facilitator request one server-synchronized wrap-up for an expired turn", async () => {
    const serverTime = "2026-08-18T10:02:00.000Z";
    const env = envelope({ serverTime });
    const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    const fetchSpy = mockFetch();
    const view = renderApp(<StandupRoom env={env} me={me} />);
    const bar = screen.getByTestId("round-bar");
    expect(bar.querySelector("[data-overtime]")).toBeTruthy();
    expect(within(bar).queryByRole("button", { name: "Wrap up (+30s)" })).toBeNull();

    view.rerender(<StandupRoom env={env} me={dana} />);
    fireEvent.click(within(bar).getByRole("button", { name: "Wrap up (+30s)" }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(
      "/api/sessions/sess-1/actions/wrap-up",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ speakerStartedAt: START }) }),
    ));
    const state = { ...env.state, speakerWrapUntil: "2026-08-18T10:02:30.000Z" } as Envelope["state"];
    view.rerender(<StandupRoom env={{ ...env, state }} me={dana} />);
    expect(within(bar).getByText("0:30")).toBeTruthy();
    expect(bar.querySelector("[data-overtime]")).toBeNull();
    expect(within(bar).queryByRole("button", { name: "Wrap up (+30s)" })).toBeNull();
  });

  it("holds-clock marker shows in the phone chip", () => {
    renderApp(<StandupRoom env={envelope()} me={me} status="reconnecting" />);
    expect(within(screen.getByTestId("timer-chip")).getByText(/clock held/i)).toBeTruthy();
  });

  it("speaks the turn length once, outside the chip and the bar clock", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    const labels = screen.getAllByText(/Each turn is 90 seconds/);
    expect(labels).toHaveLength(1);
    expect(labels[0].closest("[data-testid='timer-chip']")).toBeNull();
    expect(labels[0].closest(".hidden")).toBeNull();
  });

  it("says Time in words once the clock runs out, and not before", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-18T10:01:31.000Z"));
    const { rerender } = render(<Timer startedAt={START} seconds={90} serverTime="2026-08-18T10:01:31.000Z" live />);
    expect(screen.getByText("Time")).toBeTruthy();
    expect(screen.getByText("Time").className).toContain("motion-safe:");
    vi.setSystemTime(new Date("2026-08-18T10:01:00.000Z"));
    rerender(<Timer startedAt={START} seconds={90} serverTime="2026-08-18T10:01:00.000Z" live />);
    expect(screen.queryByText("Time")).toBeNull();
    vi.useRealTimers();
  });

  it("keeps a sticky timer chip with the speaker's name while speaking", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    const chip = screen.getByTestId("timer-chip");
    expect(chip.className).toContain("sticky");
    expect(chip.textContent).toMatch(/Dana Whitfield/);
    expect(chip.textContent).toMatch(/\d+:\d{2}/);
  });
});

describe("StandupRoom round composition", () => {
  it("puts the round's position on screen, big, and says it once", () => {
    // "How long do I have" and "am I next" are the two questions a standup
    // asks. The second was answerable only by counting wrapped chips.
    renderApp(<StandupRoom env={envelope()} me={me} />);
    const progress = screen.getByTestId("round-progress");
    expect(progress.textContent).toBe("1 / 3speaking");
    expect(progress.className).toContain("tabular-nums");
    // The live region is the single voice for this, as on the poker field.
    expect(progress.getAttribute("aria-hidden")).toBe("true");
    expect(announcer().textContent).toMatch(/1 of 3/);
  });

  // The speaker change used to swap the card in one frame.
  it("re-runs the entrance inside a solid panel for each new speaker", () => {
    const { rerender } = renderApp(<StandupRoom env={envelope()} me={me} />);
    const card = screen.getByTestId("speaker-card");
    const first = screen.getByTestId("speaker-body");
    expect(first.className).toContain("speaker-in");
    expect(card.style.animation).toBe("");
    rerender(<StandupRoom env={envelope({ state: standupState("marcus") })} me={me} />);
    expect(screen.getByTestId("speaker-card")).toBe(card);
    expect(screen.getByTestId("speaker-body")).not.toBe(first);
  });

  // Remounting the panel dropped focus from Next on every turn.
  it("keeps focus on Next when the speaker changes", () => {
    const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    const { rerender } = renderApp(<StandupRoom env={envelope()} me={dana} />);
    const next = screen.getByRole("button", { name: "Next" });
    next.focus();
    rerender(<StandupRoom env={envelope({ state: standupState("marcus") })} me={dana} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^(Next|Finish round)$/ }));
    expect(document.activeElement).toBe(next);
  });

  it("names who is up next, skipping a seat that was marked absent", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    expect(screen.getByTestId("next-speaker").textContent).toBe("Next: Marcus Okonjo");
  });

  it("says it is the last turn rather than naming nobody", () => {
    // Marcus is second of three and Priya is skipped, so nobody follows him.
    const env = envelope({ state: standupState("marcus") });
    renderApp(<StandupRoom env={env} me={me} />);
    expect(screen.getByTestId("next-speaker").textContent).toBe("Last turn");
  });

  it("keeps the facilitator's Next where their hand left it", () => {
    // Next and Skip sat at the bottom of a card whose height varies with how
    // much the speaker typed, so the button moved between speakers.
    const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    renderApp(<StandupRoom env={envelope()} me={dana} />);
    const bar = screen.getByTestId("facilitator-bar");
    expect(bar.className).toContain("sticky");
    expect(bar.contains(screen.getByRole("button", { name: "Next" }))).toBe(true);
  });

  it("does not spend a whole panel on two tertiary links", () => {
    // The title moved to the shell header in #225 and the countdown moved to
    // the round bar, so the chrome panel was left bordered, padded and empty
    // but for Export CSV and End session.
    const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    renderApp(<StandupRoom env={envelope()} me={dana} />);
    openSessionActions();
    const group = screen.getByTestId("session-actions");
    expect(group.contains(screen.getByRole("link", { name: "Export CSV" }))).toBe(true);
    expect(group.contains(screen.getByRole("button", { name: "End session" }))).toBe(true);
    const chrome = group.closest("header")!;
    expect(chrome.className).not.toContain("bg-surface");
    expect(chrome.className).not.toContain("shadow-rest");
    expect(chrome.className).not.toContain("border-line");
  });

  // 53x20 and 78x20 links beside a destructive button: a slip ended the meeting.
  it("gives each session action a 44px target", () => {
    const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
    renderApp(<StandupRoom env={envelope()} me={dana} />);
    openSessionActions();
    for (const el of [
      screen.getByRole("link", { name: "Present" }),
      screen.getByRole("link", { name: "Export CSV" }),
      screen.getByRole("button", { name: "End session" }),
    ]) {
      expect(el.className).toContain("touch-hit");
    }
  });

  it("houses the speaking order inside the round bar, not between panels", () => {
    // The rail is the round. Left loose between the chrome and the speaker
    // card it read as an orphan strip with no housing.
    renderApp(<StandupRoom env={envelope()} me={me} />);
    const bar = screen.getByTestId("round-bar");
    expect(bar.contains(screen.getByTestId("round-progress"))).toBe(true);
    expect(bar.contains(seat("Dana Whitfield"))).toBe(true);
  });

  it("does not put the round bar on the gathering screen", () => {
    renderApp(<StandupRoom env={envelope({ phase: "gathering" })} me={me} />);
    expect(screen.queryByTestId("round-progress")).toBeNull();
  });
});

describe("StandupRoom Daybreak", () => {
  it("carries the round's progress in the field, the way the poker table does", () => {
    // Same metaphor, same accumulator, keyed to turns taken rather than votes
    // cast: the room's morning gets lighter as the round goes round.
    renderApp(<StandupRoom env={envelope()} me={me} />);
    // Dana is first of three, so no turn is behind us yet.
    expect(screen.getByTestId("round-bar").getAttribute("data-cue")).toBe("overcast");
  });

  it("reaches full day once the round is done", () => {
    const env = envelope({ phase: "done", state: standupState(null) });
    renderApp(<StandupRoom env={env} me={me} />);
    expect(screen.getByTestId("round-bar").getAttribute("data-cue")).toBe("day");
  });

  it("numbers the seats so the order is read, not counted", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    // The rail is an <ol> that rendered no ordinals at all.
    expect(seat("Marcus Okonjo").textContent).toMatch(/^2/);
    expect(seat("Dana Whitfield").textContent).toMatch(/^1/);
  });

  it("tells a skipped seat apart from one that simply said nothing", () => {
    // Both rendered an identical em dash, though the rail knew the difference.
    const env = envelope({ state: standupState("priya") });
    renderApp(<StandupRoom env={env} me={me} />);
    const body = screen.getByTestId("entry-body");
    expect(body.textContent).toMatch(/skipped|absent/i);
    // An unwritten field said its nothing with a bare em dash, identical to
    // what a skipped seat showed. It says which nothing it is now.
    // Blockers are left out when empty, so two fields remain.
    expect(body.querySelectorAll("dd").length).toBe(2);
    for (const dd of body.querySelectorAll("dd")) {
      expect(dd.textContent).toBe("Nothing written");
    }
    // And a skipped person's words are still readable — that is the point of
    // being able to open their seat at all.
    expect(body.querySelector("dl")).not.toBeNull();
  });

  it("says nothing was in the way with the round's own art, not a bare line", () => {
    const env = envelope({ phase: "done", state: standupState(null) });
    renderApp(<StandupRoom env={env} me={me} />);
    expect(screen.getByText(/No blockers today/i)).toBeTruthy();
    // The art is the daybreak horizon, not the poker card stack — a standup
    // has never had a deck in it.
    expect(screen.getByTestId("daybreak-art")).toBeTruthy();
  });
});

describe("StandupRoom hardening", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  it("asks before ending the standup for everyone", async () => {
    // It fired a DELETE from a bare 13px label in the chrome, a cursor-width
    // from Export CSV, with nothing in between.
    const del = vi.spyOn(globalThis, "fetch").mockImplementation(
      answering(new Response("nope", { status: 500 })),
    );
    renderApp(<StandupRoom env={envelope()} me={dana} />);
    openSessionActions();
    screen.getByRole("button", { name: "End session" }).click();
    expect(await screen.findByText("End this standup?")).toBeTruthy();
    expect(roomCalls(del)).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Keep going" }));
    expect(roomCalls(del)).toHaveLength(0);
    del.mockRestore();
  });

  it("lets you fix your own update after your turn has passed", async () => {
    // The form rendered only while it was your turn, so a blocker remembered
    // during someone else's turn had nowhere to go — and the roundup at the
    // end is built from exactly that field.
    const env = envelope({ state: standupState("dana") });
    renderApp(<StandupRoom env={env} me={me} />);
    // Marcus is not speaking; his seat is not the one on show.
    await userEvent.click(screen.getByRole("button", { name: "Edit my update" }));
    expect(screen.getAllByRole("textbox").length).toBe(3);
  });

  it("does not offer the edit shortcut once the session has ended", () => {
    const env = envelope({ phase: "done", state: standupState(null) });
    renderApp(<StandupRoom env={env} me={me} />);
    expect(screen.queryByRole("button", { name: "Edit my update" })).toBeNull();
  });

  it("says so when the clipboard refuses, instead of looking broken", async () => {
    // navigator.clipboard is undefined on an insecure origin, which is exactly
    // where a self-hoster on plain HTTP lives.
    const env = envelope({ phase: "done", state: filledState(null) });
    const write = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    renderApp(<StandupRoom env={env} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Copy blockers" }));
    expect(await screen.findByText(/could not copy/i)).toBeTruthy();
  });
});

describe("StandupRoom clarity", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  it("names what Skip acts on, since there is only one thing it can do", async () => {
    // "Skip / absent" read as two actions over one boolean. internal/standup
    // has a single facilitator-only `skip` and a single `skipped` column, so
    // the second half of that label described a state that does not exist.
    renderApp(<StandupRoom env={envelope()} me={dana} />);
    expect(screen.queryByRole("button", { name: "Skip / absent" })).toBeNull();
    expect(screen.getByRole("button", { name: "Skip turn" })).toBeTruthy();
  });

  it("says the same thing about a skipped seat everywhere it says anything", () => {
    renderApp(<StandupRoom env={envelope({ state: standupState("priya") })} me={me} />);
    expect(seat("Ben Alvarez") ?? seat("Priya Raman")).toBeTruthy();
    expect(screen.getByTestId("entry-body").textContent).toMatch(/turn skipped/i);
    expect(screen.getByTestId("entry-body").textContent).not.toMatch(/absent/i);
  });

  it("shows how long a turn is, not only to a screen reader", () => {
    // The Timer's sr-only text already said it. Nothing on screen did, and the
    // length is a session setting with no UI to change it.
    renderApp(<StandupRoom env={envelope()} me={me} />);
    expect(screen.getByTestId("turn-length").textContent).toBe("90s each");
  });

  it("gives every field a prompt, not just blockers", () => {
    renderApp(<StandupRoom env={envelope({ phase: "gathering" })} me={me} />);
    for (const box of screen.getAllByRole("textbox")) {
      expect((box as HTMLTextAreaElement).placeholder).not.toBe("");
    }
  });
});

describe("StandupRoom polish", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };

  it("reports a failed round action beside the control that raised it", async () => {
    // One `error` string at the foot of the page received failures from ready,
    // start, next, skip and end alike — the poker room fixed the same shape in
    // #223 and this page kept it.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        answering(new Response(JSON.stringify({ error: "Could not move to the next turn." }), { status: 500 })),
      );
    renderApp(<StandupRoom env={envelope()} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Could not move to the next turn/);
    expect(screen.getByTestId("facilitator-bar").parentElement!.contains(alert)).toBe(true);
    fetchSpy.mockRestore();
  });

  it("offers Try again on a failed turn advance, and lets it be dismissed", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        answering(new Response(JSON.stringify({ error: "Could not move to the next turn." }), { status: 500 })),
      );
    renderApp(<StandupRoom env={envelope()} me={dana} />);
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
    await userEvent.click(within(alert).getByRole("button", { name: "Dismiss error" }));
    expect(screen.queryByRole("alert")).toBeNull();
    fetchSpy.mockRestore();
  });

  it("names only who the room is still waiting on", async () => {
    // Six speakers meant six rows carrying one bit each, five of which said
    // the thing nobody is waiting to hear.
    const env = envelope();
    (env.state as unknown as { entries: StandupEntry[] }).entries[0].ready = true;
    renderApp(<StandupRoom env={envelope({ phase: "gathering", state: readyState() })} me={me} />);
    const roster = screen.getByTestId("ready-roster");
    expect(roster.textContent).toMatch(/Marcus Okonjo/);
    expect(roster.textContent).not.toMatch(/Dana Whitfield/);
  });

  it("says so plainly when the whole room is ready", () => {
    renderApp(<StandupRoom env={envelope({ phase: "gathering", state: allReadyState() })} me={me} />);
    expect(screen.getByTestId("ready-roster").textContent).toMatch(/everyone is ready/i);
  });

  it("recaps who never got a turn when the round is done", () => {
    // The blockers roundup carried the round's other outcome and this one went
    // unsaid, though the rail knew it all along.
    const env = envelope({ phase: "done", state: standupState(null) });
    renderApp(<StandupRoom env={env} me={me} />);
    const recap = screen.getByTestId("skipped-recap");
    expect(recap.textContent).toMatch(/Priya Raman/);
    // It belongs to the round's summary, not loose on the page beside it.
    expect(recap.closest("section")!.textContent).toMatch(/Blockers roundup/);
  });

  it("closes the ended round: no Present, no kudos prompt, updates and a summary", () => {
    const st = standupState(null) as unknown as { entries: StandupEntry[] };
    st.entries[0].today = "ship the export";
    st.entries[2].today = "pair on search";
    renderApp(
      <StandupRoom
        env={envelope({ phase: "done", endedAt: "2026-08-18T10:30:00.000Z", state: st as unknown as Envelope["state"] })}
        me={me}
      />,
    );
    expect(screen.queryByRole("link", { name: "Present" })).toBeNull();
    expect(screen.queryByLabelText(/thank/i)).toBeNull();
    const rows = within(screen.getByRole("list", { name: "Updates" })).getAllByRole("listitem");
    expect(rows.map((li) => li.textContent)).toEqual(["Dana Whitfield — ship the export"]);
    expect(screen.getByRole("button", { name: "Copy summary" })).toBeTruthy();
    expect(screen.getByTestId("skipped-recap").textContent).toBe("Skipped: Priya Raman (update on file)");
    expect(screen.getByRole("heading", { name: "This session has ended" })).toBeTruthy();
    expect(screen.getByText(/^Ended Aug 18, /)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the space" })).toBeTruthy();
  });

  for (const phase of ["gathering", "speaking"]) {
    it(`retires the round's controls when ended mid-round (${phase})`, () => {
      renderApp(
        <StandupRoom
          env={envelope({ phase, facilitatorId: "marcus", endedAt: "2026-08-18T10:30:00.000Z", state: standupState(phase === "speaking" ? "dana" : null) })}
          me={me}
        />,
      );
      expect(screen.queryByRole("button", { name: /start the round/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /i'm ready/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /^next/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /skip turn/i })).toBeNull();
      expect(screen.queryByTestId("timer-chip")).toBeNull();
      expect(screen.queryByText(/Each turn is/)).toBeNull();
      expect(screen.getByRole("heading", { name: phase === "speaking" ? "Round ended early" : "Updates on file" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Reopen it" })).toBeTruthy();
      expect(screen.queryByText(/Round complete/)).toBeNull();
      expect(screen.queryByTestId("round-bar")).toBeNull();
      expect(screen.queryByText(/speaking now|is speaking/i)).toBeNull();
      expect(screen.queryByText(/Blockers roundup/)).toBeNull();
    });
  }

  it("announces the end and hands focus to the banner when the room ends live", () => {
    const { rerender } = renderApp(<StandupRoom env={envelope({ phase: "speaking", facilitatorId: "marcus" })} me={me} />);
    rerender(<StandupRoom env={envelope({ phase: "speaking", facilitatorId: "marcus", endedAt: "2026-08-18T10:30:00.000Z" })} me={me} />);
    const heading = screen.getByRole("heading", { name: "This session has ended" });
    expect(document.activeElement).toBe(heading);
    expect(screen.getAllByRole("status").some((el) => el.textContent === "This session has ended.")).toBe(true);
  });

  it("says nothing about skips when nobody was skipped", () => {
    renderApp(<StandupRoom env={envelope({ phase: "done", state: noSkipState() })} me={me} />);
    expect(screen.queryByTestId("skipped-recap")).toBeNull();
  });

  it("houses the gathering screen like every other state", () => {
    // It floated on bare felt while the round bar and the speaker card both
    // sat in panels.
    renderApp(<StandupRoom env={envelope({ phase: "gathering" })} me={me} />);
    const form = screen.getByLabelText("yesterday");
    const panel = form.closest("section")!;
    expect(panel.className).toContain("rounded-panel");
    expect(panel.className).toContain("bg-surface");
  });
});

describe("StandupRoom link guest", () => {
  it("never offers facilitator controls to a guest, even when the guest id matches the facilitator id", () => {
    // The pathological coincidence: a guest whose id happens to equal the
    // room's facilitatorId. `env.facilitatorId === me.id` alone would read
    // true here — only the `!guest &&` guard keeps it refused.
    const guestMe: Me = { id: "dana", name: "Priya Raman", avatarHue: 200 };
    renderApp(
      <StandupRoom env={envelope({ phase: "gathering" })} me={guestMe} guest />,
    );
    expect(screen.queryByRole("button", { name: /start the round/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "End session" })).toBeNull();
    expect(screen.queryByText("Export CSV")).toBeNull();
    // The ordinary participant affordance stays — a guest still gets to
    // mark itself ready for its own turn.
    expect(screen.getByRole("button", { name: "I'm ready" })).toBeTruthy();
  });
});

describe("StandupRoom facilitator controls", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 200 };

  it("hands the chair to a named participant in one action", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<StandupRoom env={envelope()} me={dana} />);

    openSessionActions();
    await userEvent.click(screen.getByRole("button", { name: /hand off/i }));
    const roster = screen.getByRole("dialog");
    await userEvent.click(within(roster).getByRole("button", { name: /Priya Raman/ }));

    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/sessions/sess-1/facilitator",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ userId: "priya" }) }),
    );
    fetchSpy.mockRestore();
  });

  it("never offers the handoff to an ordinary seat or a link guest", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    expect(screen.queryByRole("button", { name: /hand off/i })).toBeNull();

    renderApp(<StandupRoom env={envelope()} me={dana} guest />);
    expect(screen.queryByRole("button", { name: /hand off/i })).toBeNull();
  });

  it("offers the chair once the stranded facilitator's grace period is over", () => {
    renderApp(
      <StandupRoom
        env={envelope({
          facilitatorConnected: false,
          facilitatorOfflineSince: "2026-08-18T09:58:00.000Z",
        })}
        me={me}
      />,
    );
    const btn = screen.getByRole("button", { name: /^Claim/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
  });

  it("keeps the claim inert while the facilitator is still connected", () => {
    renderApp(<StandupRoom env={envelope()} me={me} />);
    expect(screen.queryByRole("button", { name: /^Claim/ })).toBeNull();
  });

  it("announces the new facilitator to everyone in the room", async () => {
    const { rerender } = renderApp(<StandupRoom env={envelope()} me={me} />);
    rerender(<StandupRoom env={envelope({ facilitatorId: "marcus", version: 2 })} me={me} />);
    await waitFor(() =>
      expect(
        screen.getAllByRole("status").some((n) => n.textContent === "You're the facilitator now"),
      ).toBe(true),
    );
  });
});

/** A gathering standup carrying some open commitments. */
function carrying(cs: Partial<Commitment>[], over: Partial<Envelope> = {}): Envelope {
  const env = gathering(over);
  const st = env.state as unknown as { commitments: Commitment[] };
  st.commitments = cs.map((c, i) => ({
    id: `c${i + 1}`,
    userId: "marcus",
    text: `commitment ${i + 1}`,
    carried: 0,
    stuck: false,
    openedHere: false,
    ...c,
  }));
  return env;
}

const section = () => screen.getByTestId("carrying-over");
const row = (text: string) =>
  screen.getAllByRole("listitem").find((li) => li.textContent?.includes(text))!;

function commitmentActions(text: string) {
  return within(row(text)).getByRole("button", { name: "Commitment actions" });
}

async function askToRemove(text: string) {
  await userEvent.click(commitmentActions(text));
  await userEvent.click(within(row(text)).getByRole("button", { name: "Remove" }));
}

describe("StandupRoom carrying over", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows the section with an empty state on a first-ever standup", () => {
    // No commitments key at all: the very first standup in a space renders the
    // block with words in it rather than a blank gap above the fields.
    renderApp(<StandupRoom env={gathering()} me={me} />);
    expect(section().textContent).toMatch(/carrying over/i);
    expect(screen.getByTestId("carrying-over-empty").textContent).toMatch(/nothing carrying over/i);
  });

  it("lists only your own commitments — somebody else's are not yours to answer", () => {
    renderApp(
      <StandupRoom
        env={carrying([{ text: "mine" }, { userId: "dana", text: "dana's thing" }])}
        me={me}
      />,
    );
    expect(section().textContent).toMatch(/mine/);
    expect(section().textContent).not.toMatch(/dana's thing/);
  });

  it("says a commitment is stuck in prose about the work, with the count as data", () => {
    renderApp(
      <StandupRoom
        env={carrying([
          { text: "stalled thing", carried: 2, stuck: true },
          { text: "fresh thing", carried: 1, stuck: false },
        ])}
        me={me}
      />,
    );
    const badge = within(row("stalled thing")).getByTestId("stuck-badge");
    expect(badge.textContent).toMatch(/stuck/i);
    expect(badge.textContent).toMatch(/carried over/i);
    // About the work, never about the person keeping it.
    expect(badge.textContent).not.toMatch(/\byou\b/i);
    // The numeral is the only data in the sentence, so it is mono and tabular
    // while the words around it stay sans.
    const count = within(badge).getByText("2");
    expect(count.className).toMatch(/font-mono/);
    expect(count.className).toMatch(/tabular-nums/);
    // Not stop, and not any state hue at all: stop is reserved for destructive
    // and stop actions, and this is quiet prose rather than a pill.
    expect(badge.className).not.toMatch(/\btext-stop\b/);
    expect(badge.className).not.toMatch(/\btext-accent\b/);
    expect(within(row("fresh thing")).queryByTestId("stuck-badge")).toBe(null);
  });

  it("drops the last-time subtitle when there was no last time", () => {
    renderApp(<StandupRoom env={gathering()} me={me} />);
    expect(section().textContent).not.toMatch(/what you took on last time/i);
  });

  it("keeps the last-time subtitle once something is carrying over", () => {
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    expect(section().textContent).toMatch(/what you took on last time/i);
  });

  it("never lets a departed member's stale entry push position past the count", async () => {
    // st.entries keeps a row for everyone who ever had one; speakers counts
    // only current, non-spectator participants. Reading the numerator from
    // the first set and the denominator from the second could print "3 / 2".
    // Priya is third in st.entries but has left, so she is not a speaker.
    // With her as the current speaker the old numerator read 3 while the
    // denominator counted the two who remain: "3 / 2".
    renderApp(
      <StandupRoom
        env={envelope({
          participants: [
            makePerson({ userId: "dana", name: "Dana Whitfield" }),
            makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
          ],
          state: standupState("priya"),
        })}
        me={me}
      />,
    );
    const progress = screen.getByTestId("round-progress");
    const [num, denom] = (progress.textContent ?? "").match(/\d+/g)!.map(Number);
    expect(denom).toBe(2);
    expect(num).toBeLessThanOrEqual(denom);
  });

  it("holds the round clock through the whole page when the socket drops", async () => {
    // The Timer's own held-clock branch is unit-tested; this pins the wiring
    // that decides when to use it, which an inverted condition passed.
    renderApp(<StandupRoom env={envelope()} me={me} status="reconnecting" />);
    expect(screen.getAllByText(/clock held/i).length).toBeGreaterThan(0);
  });

  it("runs the round clock normally while the socket is live", async () => {
    renderApp(<StandupRoom env={envelope()} me={me} status="live" />);
    expect(screen.queryByText(/clock held/i)).toBeNull();
  });

  it("keeps never-answered apart from answered no", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }, { text: "beta" }])} me={me} />);
    // Both start unanswered: neither says "not yet".
    expect(row("alpha").textContent).not.toMatch(/not yet/i);
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /^still on it$/i }));
    await waitFor(() => expect(row("alpha").textContent).toMatch(/not yet/i));
    // Beta was never answered, so it must not be rendered as a No.
    expect(row("beta").textContent).not.toMatch(/not yet/i);
    expect(within(row("beta")).getByRole("button", { name: /^still on it$/i })).toBeDefined();
    const [path, init] = roomCalls(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/answer");
    expect(JSON.parse(init.body as string)).toEqual({ id: "c1", done: false });
  });

  it("keeps a no recoverable, instead of a dead sentence", async () => {
    // Swapping the buttons for static text made a misclick in the ninety
    // seconds before your turn unrecoverable for the rest of the sitting. The
    // way back is Change rather than a permanently live pair: a no leaves the
    // commitment open, so re-answering it is a real action.
    mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /^still on it$/i }));
    await waitFor(() => expect(row("alpha").textContent).toMatch(/not yet/i));
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /change/i }));
    expect(within(row("alpha")).getByRole("button", { name: /^done$/i })).toBeDefined();
    expect(within(row("alpha")).getByRole("button", { name: /^still on it$/i })).toBeDefined();
    expect(row("alpha").textContent).not.toMatch(/not yet/i);
  });

  it("drops through the drop action before the round too", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /^dropped$/i }));
    const [path, init] = roomCalls(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/drop");
    expect(JSON.parse(init.body as string)).toEqual({ id: "c1", undoReceipt: true });
  });

  it("sends done:true for yes, and never a userId", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /^done$/i }));
    const [path, init] = roomCalls(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/answer");
    expect(JSON.parse(init.body as string)).toEqual({ id: "c1", done: true, undoReceipt: true });
  });

  it("adds a commitment through the add action and clears the box", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={gathering()} me={me} />);
    const box = screen.getByLabelText(/add a commitment/i) as HTMLInputElement;
    await userEvent.type(box, "ship the thing");
    await userEvent.click(within(section()).getByRole("button", { name: /^add$/i }));
    const [path, init] = roomCalls(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/add");
    expect(JSON.parse(init.body as string)).toEqual({ text: "ship the thing" });
    await waitFor(() => expect(box.value).toBe(""));
  });

  it("removes a commitment through the remove action, once it is confirmed", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    // Destructive and unrecoverable, so the first click only asks.
    await askToRemove("alpha");
    expect(roomCalls(f)).toHaveLength(0);
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /remove it/i }));
    const [path, init] = roomCalls(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/remove");
    expect(JSON.parse(init.body as string)).toEqual({ id: "c1" });
  });

  it("gives a keyboard two real steps: Enter on Remove twice does not delete", async () => {
    // The confirming and non-confirming states used to render the same element
    // types with no key, so React reconciled in place: the focused button stayed
    // the focused button while its accessible name silently mutated from Remove
    // to "Remove it". Two Enter presses then deleted the commitment with no
    // second step at all for anyone not watching the label change.
    const f = mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    commitmentActions("alpha").focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");
    // The safe choice leads, and it is where focus went — so a repeated Enter
    // cannot land on the destructive one.
    const labels = within(row("alpha"))
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(labels.indexOf("Keep it")).toBeLessThan(labels.indexOf("Remove it"));
    expect(document.activeElement?.textContent).toBe("Keep it");
    // And the change is announced through the page's one polite region.
    expect(pageStatus().textContent).toMatch(/remove this commitment/i);

    await userEvent.keyboard("{Enter}");
    expect(roomCalls(f)).toHaveLength(0);
    // Back to the first step, not deleted.
    expect(commitmentActions("alpha")).toBeDefined();
  });

  it("dismisses the remove confirm on Escape", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    await askToRemove("alpha");
    expect(within(row("alpha")).getByRole("button", { name: /remove it/i })).toBeDefined();
    await userEvent.keyboard("{Escape}");
    expect(roomCalls(f)).toHaveLength(0);
    expect(within(row("alpha")).queryByRole("button", { name: /remove it/i })).toBe(null);
    expect(commitmentActions("alpha")).toBeDefined();
  });

  it("returns focus to the commitment actions after the confirm is canceled", async () => {
    mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    commitmentActions("alpha").focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        commitmentActions("alpha"),
      ),
    );
    // And the Keep it path lands in the same place.
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        commitmentActions("alpha"),
      ),
    );
  });

  it("backs out of a remove without sending anything", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    await askToRemove("alpha");
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /keep it/i }));
    expect(roomCalls(f)).toHaveLength(0);
    expect(commitmentActions("alpha")).toBeDefined();
  });

  it("resolves a yes in place instead of leaving the button looking dead", async () => {
    mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /^done$/i }));
    await waitFor(() => expect(row("alpha").textContent).toMatch(/landed/i));
    expect(within(row("alpha")).queryByRole("button", { name: /^done$/i })).toBe(null);
    // No "Change" on the yes path: the server has already closed the
    // commitment and will not reopen it, so a control offering to take the
    // answer back could only produce a 404.
    expect(within(row("alpha")).queryByRole("button", { name: /change/i })).toBe(null);
  });

  it("holds a landed row for a beat after the broadcast sweeps it away", async () => {
    mockFetch();
    const { rerender } = renderApp(
      <StandupRoom env={carrying([{ text: "alpha" }, { text: "beta" }])} me={me} />,
    );
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /^done$/i }));
    await waitFor(() => expect(row("alpha").textContent).toMatch(/landed/i));
    // Yes closes the commitment server-side, so the very next broadcast no
    // longer carries it. Without the hold the acknowledgment is a flash.
    rerender(<StandupRoom env={carrying([{ id: "c2", text: "beta" }])} me={me} />);
    expect(row("alpha").textContent).toMatch(/landed/i);
    // And it does leave: the hold is a beat, not a cache.
    await waitFor(
      () =>
        expect(
          screen.queryAllByRole("listitem").some((li) => li.textContent?.includes("alpha")),
        ).toBe(false),
      { timeout: 3000 },
    );
    // The row that stayed open is untouched by any of it.
    expect(row("beta").textContent).toMatch(/beta/);
  });

  it("keeps the commitment actions separate from the follow-through choices", () => {
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    const answers = within(row("alpha")).getByTestId("answer-group");
    expect(within(answers).getByRole("button", { name: /^done$/i })).toBeDefined();
    expect(within(answers).getByRole("button", { name: /^still on it$/i })).toBeDefined();
    expect(within(answers).queryByRole("button", { name: "Commitment actions" })).toBe(null);
    // Still on the row, just not in the group that answers the question.
    expect(commitmentActions("alpha")).toBeDefined();
  });

  it("lets a mis-clicked answer be changed back", async () => {
    mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /^still on it$/i }));
    await waitFor(() => expect(row("alpha").textContent).toMatch(/not yet/i));
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /change/i }));
    expect(row("alpha").textContent).not.toMatch(/not yet/i);
    expect(within(row("alpha")).getByRole("button", { name: /^done$/i })).toBeDefined();
  });

  it("keeps focus in the row after an answer instead of dropping it on the body", async () => {
    mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /^still on it$/i }));
    await waitFor(() => expect(document.activeElement).toBe(row("alpha")));
  });

  it("announces an answer through the one polite region the page already has", async () => {
    mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    await userEvent.click(within(row("alpha")).getByRole("button", { name: /^done$/i }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("status").some((n) => /landed/i.test(n.textContent ?? "")),
      ).toBe(true),
    );
  });

  it("sends one answer for a double click", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={carrying([{ text: "alpha" }])} me={me} />);
    const yes = within(row("alpha")).getByRole("button", { name: /^done$/i });
    fireEvent.click(yes);
    fireEvent.click(yes);
    await waitFor(() => expect(row("alpha").textContent).toMatch(/landed/i));
    expect(roomCalls(f)).toHaveLength(1);
  });
});

describe("StandupRoom gathering panel and fresh commitments", () => {
  afterEach(() => vi.restoreAllMocks());

  // The action bar is pulled out to the panel's edges with negative margins and
  // paints its own bg-surface. Square corners there sit on top of the parent's
  // rounded-panel and put a squared-off block back in both bottom corners.
  it("carries the panel's bottom radius on the pulled-out action bar", () => {
    renderApp(<StandupRoom env={gathering()} me={me} />);
    const bar = screen.getByTestId("gathering-actions");
    expect(bar.className).toContain("bg-surface");
    expect(bar.className).toContain("-mb-5");
    expect(bar.className).toContain("rounded-b-panel");
  });

  // A commitment opened in this very sitting has carried from nowhere, so
  // "What you took on last time. Did that land?" is the wrong question about
  // it — and answering No would move a carry count it never earned.
  it("keeps a commitment made in this sitting out of the carry-over list", () => {
    renderApp(
      <StandupRoom
        env={carrying([
          { text: "from yesterday", openedHere: false },
          { text: "typed just now", openedHere: true },
        ])}
        me={me}
      />,
    );
    const over = screen.getByTestId("carrying-over-list");
    expect(over.textContent).toMatch(/from yesterday/);
    expect(over.textContent).not.toMatch(/typed just now/);

    const now = screen.getByTestId("taking-on-now");
    expect(now.textContent).toMatch(/typed just now/);
    // No question is asked about it, so there is nothing to answer.
    expect(within(row("typed just now")).queryByRole("button", { name: /^done/i })).toBe(null);
    expect(within(row("typed just now")).queryByRole("button", { name: /^still on it/i })).toBe(null);
    // It is still yours to withdraw.
    expect(commitmentActions("typed just now")).toBeDefined();
  });

  // With nothing carried in, the carry-over block must say so rather than
  // quietly listing this sitting's new commitment under last time's heading.
  it("says nothing is carrying over when everything open was made just now", () => {
    renderApp(<StandupRoom env={carrying([{ text: "typed just now", openedHere: true }])} me={me} />);
    expect(screen.getByTestId("carrying-over-empty").textContent).toMatch(/nothing carrying over/i);
  });
});


/** The closing beat: kudos given in the room, and the form that gives them. */
type WireKudo = { id: string; fromUserId: string; toUserId: string; text: string; answer?: string };
function kudoState(kudos: WireKudo[]): Envelope["state"] {
  const st = standupState(null) as unknown as { kudos: WireKudo[] };
  st.kudos = kudos;
  return st as unknown as Envelope["state"];
}
const doneEnv = (kudos: WireKudo[] = [], over: Partial<Envelope> = {}) =>
  envelope({ phase: "done", state: kudoState(kudos), ...over });

describe("StandupRoom kudos", () => {
  it("gives a kudo through the round's own action", async () => {
    // The whole page, driven the way a person drives it: pick a name, say what
    // they did, submit. A test that hands the panel a kudo proves the markup
    // renders, not that the room can produce one.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<StandupRoom env={doneEnv()} me={me} />);

    await userEvent.selectOptions(screen.getByLabelText(/thank/i), "dana");
    await userEvent.type(screen.getByLabelText(/for what/i), "unstuck the deploy");
    await userEvent.click(screen.getByRole("button", { name: /give kudos/i }));

    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.filter(
          ([url, init]) =>
            url === "/api/sessions/sess-1/actions/kudo" &&
            (init as RequestInit).method === "POST" &&
            (init as RequestInit).body ===
              JSON.stringify({ to: "dana", text: "unstuck the deploy" }),
        ),
      ).toHaveLength(1),
    );
    fetchSpy.mockRestore();
  });

  it("keeps Shift+Enter as a line break and sends the note with Enter", async () => {
    const f = mockFetch();
    const user = userEvent.setup();
    renderApp(<StandupRoom env={doneEnv()} me={me} />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Thank" }), "dana");
    const message = screen.getByRole("textbox", { name: "For what" }) as HTMLTextAreaElement;
    await user.type(message, "First line{Shift>}{Enter}{/Shift}Second line");
    expect(message.value).toBe("First line\nSecond line");
    expect(roomCalls(f)).toHaveLength(0);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(roomCalls(f)).toHaveLength(1));
    const [path, init] = roomCalls(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/kudo");
    expect(JSON.parse(init.body as string)).toEqual({ to: "dana", text: "First line\nSecond line" });
    const status = await within(message.closest("form")!).findByText("Kudos sent to Dana Whitfield.");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(screen.getAllByText("Kudos sent to Dana Whitfield.")).toEqual([status]);
  });

  it("preserves line breaks in the sender's note", () => {
    renderApp(<StandupRoom env={doneEnv([
      { id: "k1", fromUserId: "marcus", toUserId: "dana", text: "First line\nSecond line" },
    ])} me={me} />);

    const note = within(screen.getByTestId("standup-kudos")).getByText(/First line/);
    expect(note.textContent).toBe("First line\nSecond line");
    expect(note.classList.contains("whitespace-pre-line")).toBe(true);
  });

  it("counts the kudo text in runes, not UTF-16 units", () => {
    // The server counts runes too ([...text].length), and an emoji is a
    // surrogate pair: one rune, two UTF-16 code units. fireEvent.change (not
    // userEvent.type, which drives one keystroke per UTF-16 unit and is both
    // slow and wrong here) sets the value in one shot so the pair lands intact.
    renderApp(<StandupRoom env={doneEnv()} me={me} />);

    const field = screen.getByLabelText(/for what/i);
    fireEvent.change(field, { target: { value: "🎉" } });

    expect(screen.getByText("279").textContent).toBe("279");
  });

  it("disables submission and marks the field invalid past 280 runes", () => {
    renderApp(<StandupRoom env={doneEnv()} me={me} />);

    const field = screen.getByLabelText(/for what/i);
    fireEvent.change(field, { target: { value: "🎉".repeat(281) } });

    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(
      (screen.getByRole("button", { name: /give kudos/i }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("shows a kudo another client gave, on the broadcast alone", () => {
    // The second connected client: no refetch of its own, just the next
    // envelope the room was pushed. The panel has to read the kudo out of
    // state rather than out of a response it never saw.
    const { rerender } = renderApp(<StandupRoom env={doneEnv()} me={me} />);
    expect(screen.queryByTestId("standup-kudos")).toBeNull();

    rerender(
      <StandupRoom
        env={doneEnv([{ id: "k1", fromUserId: "dana", toUserId: "priya", text: "unstuck the deploy" }], {
          version: 2,
        })}
        me={me}
      />,
    );

    const panel = screen.getByTestId("standup-kudos");
    expect(panel.textContent).toContain("Dana Whitfield");
    expect(panel.textContent).toContain("Priya Raman");
    expect(panel.textContent).toContain("unstuck the deploy");
  });

  it("addresses a kudo to the viewer, and only to the viewer", () => {
    renderApp(
      <StandupRoom
        env={doneEnv([
          // Oldest first on the wire; the list shows newest first.
          { id: "k3", fromUserId: "dana", toUserId: "priya", text: "neither" },
          { id: "k2", fromUserId: "marcus", toUserId: "priya", text: "from me" },
          { id: "k1", fromUserId: "dana", toUserId: "marcus", text: "to me" },
        ])}
        me={me}
      />,
    );
    const rows = screen.getByTestId("standup-kudos").querySelectorAll("li");
    expect(rows[0].textContent).toContain("Dana Whitfield thanked you");
    expect(rows[0].getAttribute("data-to-me")).toBe("true");
    const note = rows[0].querySelector<HTMLElement>("[data-testid=kudo-note]")!;
    expect(note).not.toBe(null);
    expect(note.textContent).toContain("to me");
    expect(note.querySelector("[data-testid=kudo-sign]")).toBeNull();
    expect(rows[0].className).not.toContain("bg-accent-soft");
    expect(rows[1].textContent).toContain("You thanked Priya Raman");
    expect(rows[1].getAttribute("data-to-me")).toBe(null);
    expect(rows[1].querySelector("[data-testid=kudo-note]")).toBe(null);
    expect(rows[2].textContent).toContain("Dana Whitfield thanked Priya Raman");
    expect(rows[2].getAttribute("data-to-me")).toBe(null);
    expect(rows[2].querySelector("[data-testid=kudo-note]")).toBe(null);
  });

  describe("a kudo arriving", () => {
    const old = { id: "k0", fromUserId: "dana", toUserId: "marcus", text: "an old one" };
    const arrive = (k: WireKudo, guest = false) => {
      const { rerender } = renderApp(<StandupRoom env={doneEnv([old])} me={me} guest={guest} />);
      rerender(<StandupRoom env={doneEnv([old, k], { version: 2 })} me={me} guest={guest} />);
    };
    const row = (id: string) =>
      screen.getByTestId("standup-kudos").querySelector<HTMLElement>(`li[data-kudo="${id}"]`)!;
    const animated = (id: string) =>
      row(id).className.includes("set-down") || row(id).outerHTML.includes("note-set-down");
    const reduce = (on: boolean) => {
      const real = window.matchMedia;
      window.matchMedia = ((q: string) => ({ ...real(q), matches: on && q.includes("reduce") ? true : real(q).matches })) as typeof window.matchMedia;
      return () => (window.matchMedia = real);
    };

    it("replays nothing on the initial load", () => {
      renderApp(<StandupRoom env={doneEnv([old])} me={me} />);
      expect(animated("k0")).toBe(false);
      expect(pageStatus().textContent).not.toContain("thanked");
    });

    it("sets the note down for its recipient, at the top, and tells them what it says", async () => {
      arrive({ id: "k1", fromUserId: "dana", toUserId: "marcus", text: "unstuck the deploy" });
      const rows = screen.getByTestId("standup-kudos").querySelectorAll("li");
      expect(rows[0].getAttribute("data-kudo")).toBe("k1");
      expect(row("k1").outerHTML).toContain("note-set-down");
      expect(animated("k0")).toBe(false);
      await waitFor(() => expect(pageStatus().textContent).toBe("Dana Whitfield thanked you: unstuck the deploy"));
    });

    it("sets a witness's row down quietly and names both people once", async () => {
      arrive({ id: "k1", fromUserId: "dana", toUserId: "priya", text: "paired on the flake" });
      expect(row("k1").className).toContain("set-down");
      expect(row("k1").outerHTML).not.toContain("note-set-down");
      await waitFor(() => expect(pageStatus().textContent).toBe("Dana Whitfield thanked Priya Raman."));
    });

    it("never gives a link guest the recipient treatment", async () => {
      arrive({ id: "k1", fromUserId: "dana", toUserId: "marcus", text: "to a member" }, true);
      expect(row("k1").outerHTML).not.toContain("note-set-down");
      expect(row("k1").className).toContain("set-down");
      await waitFor(() => expect(pageStatus().textContent).toBe("Dana Whitfield thanked Marcus Okonjo."));
    });

    it("simply appears under reduced motion, still announced", async () => {
      const restore = reduce(true);
      try {
        arrive({ id: "k1", fromUserId: "dana", toUserId: "marcus", text: "unstuck the deploy" });
        expect(animated("k1")).toBe(false);
        await waitFor(() => expect(pageStatus().textContent).toContain("thanked you"));
      } finally {
        restore();
      }
    });

    it("simply appears in a hidden tab", () => {
      const spy = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      try {
        arrive({ id: "k1", fromUserId: "dana", toUserId: "priya", text: "x" });
        expect(animated("k1")).toBe(false);
      } finally {
        spy.mockRestore();
      }
    });

    it("replays no kudo across a reconnect, but animates the next one that arrives live", async () => {
      // K1 was already on the wall before the drop; K2 arrived during the gap,
      // invisible to this client until the reconnect frame. Per the worker
      // (seenKudos.current reset on any non-"live" status), both are backdrop
      // on the first live render after a reconnect — only a kudo that arrives
      // while already live gets the arrival treatment. Deleting the reset
      // line makes K1 replay as "arriving" on reconnect, which this pins.
      const k1 = { id: "k1", fromUserId: "dana", toUserId: "marcus", text: "unstuck the deploy" };
      const k2 = { id: "k2", fromUserId: "priya", toUserId: "marcus", text: "covered the standup" };
      const k3 = { id: "k3", fromUserId: "dana", toUserId: "marcus", text: "fixed the flake" };

      const { rerender } = renderApp(
        <StandupRoom env={doneEnv([k1], { version: 1 })} me={me} status="live" />,
      );
      expect(row("k1").outerHTML).not.toContain("note-set-down");

      rerender(
        <StandupRoom env={doneEnv([k1], { version: 1 })} me={me} status="reconnecting" />,
      );

      rerender(
        <StandupRoom env={doneEnv([k1, k2], { version: 2 })} me={me} status="live" />,
      );
      expect(row("k1").outerHTML).not.toContain("note-set-down");
      expect(animated("k1")).toBe(false);
      expect(row("k2").outerHTML).not.toContain("note-set-down");
      expect(animated("k2")).toBe(false);
      expect(pageStatus().textContent).not.toContain("thanked");

      rerender(
        <StandupRoom env={doneEnv([k1, k2, k3], { version: 3 })} me={me} status="live" />,
      );
      expect(row("k3").outerHTML).toContain("note-set-down");
      await waitFor(() =>
        expect(pageStatus().textContent).toBe("Dana Whitfield thanked you: fixed the flake"),
      );
    });

    it("carries the fall on the first frame the note is in the document", async () => {
      // A kudo reaches the room over the socket, not inside act(), so the
      // update is delivered here as a plain state change with the act
      // environment off. The observer's microtask runs after React's commit
      // and before any later task — which is where a passive effect runs, and
      // where the browser paints. A class added there is added a frame late.
      const k1 = { id: "k1", fromUserId: "dana", toUserId: "marcus", text: "unstuck the deploy" };
      const socket: { push?: (e: Envelope) => void } = {};
      function Harness() {
        const [env, setEnv] = useState(doneEnv([old]));
        useEffect(() => {
          socket.push = setEnv;
        }, []);
        return <StandupRoom env={env} me={me} status="live" />;
      }
      renderApp(<Harness />);
      const list = screen.getByTestId("standup-kudos");
      const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
      const was = g.IS_REACT_ACT_ENVIRONMENT;
      g.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        const firstSeen = new Promise<string>((resolve) => {
          const mo = new MutationObserver(() => {
            const li = list.querySelector<HTMLElement>('li[data-kudo="k1"]');
            if (!li) return;
            mo.disconnect();
            resolve(li.outerHTML);
          });
          mo.observe(list, { childList: true, subtree: true, attributes: true });
        });
        socket.push!(doneEnv([old, k1], { version: 2 }));
        expect(await firstSeen).toContain("note-set-down");
      } finally {
        g.IS_REACT_ACT_ENVIRONMENT = was;
      }
    });

    it("does not repeat the wrap-up line once a kudo's announcement clears", async () => {
      vi.useFakeTimers();
      try {
        const { rerender } = renderApp(<StandupRoom env={doneEnv([old])} me={me} status="live" />);
        expect(pageStatus().textContent).toBe("The standup has wrapped up.");
        rerender(
          <StandupRoom
            env={doneEnv([old, { id: "k1", fromUserId: "dana", toUserId: "marcus", text: "unstuck the deploy" }], {
              version: 2,
            })}
            me={me}
            status="live"
          />,
        );
        await advance(0);
        expect(pageStatus().textContent).toBe("Dana Whitfield thanked you: unstuck the deploy");
        await advance(4000);
        expect(pageStatus().textContent).not.toContain("wrapped up");
      } finally {
        vi.useRealTimers();
      }
    });

    it("announces a kudo to the viewer exactly once under StrictMode's double render", async () => {
      // StrictMode intentionally double-invokes render (and, in dev, effects)
      // to surface impure work. A commit-time set mutation read back on the
      // same pass — rather than through the ref-then-effect order the arrival
      // effect uses — would double the announcement here.
      const { rerender } = renderApp(
        <StrictMode>
          <StandupRoom env={doneEnv([old])} me={me} status="live" />
        </StrictMode>,
      );
      rerender(
        <StrictMode>
          <StandupRoom
            env={doneEnv([old, { id: "k1", fromUserId: "dana", toUserId: "marcus", text: "unstuck the deploy" }], {
              version: 2,
            })}
            me={me}
            status="live"
          />
        </StrictMode>,
      );
      await waitFor(() =>
        expect(pageStatus().textContent).toBe("Dana Whitfield thanked you: unstuck the deploy"),
      );
      expect(
        pageStatuses().filter((el) => (el.textContent ?? "").includes("thanked")),
      ).toHaveLength(1);
    });
  });

  it("offers Answer on the viewer's own note alone, through the round's action", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(
      <StandupRoom
        env={doneEnv([
          { id: "k2", fromUserId: "dana", toUserId: "priya", text: "not mine", answer: "Thanks!" },
          { id: "k1", fromUserId: "dana", toUserId: "marcus", text: "to me" },
        ])}
        me={me}
      />,
    );
    expect(screen.getAllByRole("button", { name: /^answer/i })).toHaveLength(1);
    expect(screen.getByTestId("standup-kudos").textContent).toContain("Priya Raman: Thanks!");
    await userEvent.click(screen.getByRole("button", { name: /^Answer Dana Whitfield/ }));
    await userEvent.type(screen.getByLabelText("Your answer to Dana Whitfield"), "Any time{Enter}");
    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.filter(
          ([url, init]) =>
            url === "/api/sessions/sess-1/actions/answerKudo" &&
            (init as RequestInit).body === JSON.stringify({ id: "k1", text: "Any time" }),
        ),
      ).toHaveLength(1),
    );
    fetchSpy.mockRestore();
  });

  it("closes the answer field once a retried answer lands, so a later withdrawal starts clean", async () => {
    let status = 500;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input) =>
      answering(
        status === 204
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify({ error: "could not save your answer" }), { status }),
      )(input),
    );
    const kudo = { id: "k1", fromUserId: "dana", toUserId: "marcus", text: "to me" };
    const { rerender } = renderApp(<StandupRoom env={doneEnv([kudo])} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: /^Answer Dana Whitfield/ }));
    await userEvent.type(screen.getByLabelText("Your answer to Dana Whitfield"), "Any time{Enter}");
    status = 204;
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    rerender(<StandupRoom env={doneEnv([{ ...kudo, answer: "Any time" }])} me={me} />);
    expect(await screen.findByText(/Any time/)).toBeTruthy();
    // Withdrawn — from another tab, say — the note offers Answer again, not
    // the old field still holding the old words.
    rerender(<StandupRoom env={doneEnv([kudo])} me={me} />);
    expect(screen.queryByLabelText("Your answer to Dana Whitfield")).toBe(null);
    expect(screen.getByRole("button", { name: /^Answer Dana Whitfield/ })).toBeTruthy();
    fetchSpy.mockRestore();
  });

  it("shows an answer read-only once the session has ended", () => {
    const kudo = { id: "k1", fromUserId: "dana", toUserId: "marcus", text: "to me", answer: "Any time" };
    renderApp(<StandupRoom env={doneEnv([kudo], { endedAt: "2026-08-18T10:30:00.000Z" })} me={me} />);
    expect(screen.getByTestId("kudo-answer").textContent).toContain("Any time");
    expect(screen.queryByRole("button", { name: /answer/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /withdraw/i })).toBeNull();
  });

  it("closes the field on an answer already given, keeps the words, and shows the answer when it lands", async () => {
    // The room's copy was stale: the answer was given on the wall, say.
    const error = "this kudo already has an answer; withdraw it first";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(JSON.stringify({ error }), { status: 409 })));
    const kudo = { id: "k1", fromUserId: "dana", toUserId: "marcus", text: "to me" };
    const { rerender } = renderApp(<StandupRoom env={doneEnv([kudo])} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: /^Answer Dana Whitfield/ }));
    await userEvent.type(screen.getByLabelText("Your answer to Dana Whitfield"), "Typed in the room{Enter}");
    await waitFor(() => expect(screen.queryByLabelText("Your answer to Dana Whitfield")).toBe(null));
    const note = screen.getByTestId("answer-unsent");
    expect(note.textContent).toContain("You already answered this");
    expect(note.textContent).toContain("Typed in the room");
    expect(note.closest('[aria-live="polite"]')).not.toBe(null);
    // Nothing offers a send the server will refuse again, and nothing raw.
    expect(screen.queryByRole("button", { name: /^Answer Dana Whitfield/ })).toBe(null);
    expect(screen.queryByRole("button", { name: "Try again" })).toBe(null);
    expect(document.body.textContent).not.toMatch(/withdraw it first/);
    rerender(<StandupRoom env={doneEnv([{ ...kudo, answer: "Said on the wall" }], { version: 2 })} me={me} />);
    expect(screen.getByTestId("kudo-answer").textContent).toContain("You: Said on the wall");
    expect(screen.getByTestId("answer-unsent").textContent).toContain("Typed in the room");
    fetchSpy.mockRestore();
  });

  it("says plainly that the thank-you was withdrawn, and closes the field", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(JSON.stringify({ error: "no such kudo" }), { status: 404 })));
    renderApp(<StandupRoom env={doneEnv([{ id: "k1", fromUserId: "dana", toUserId: "marcus", text: "to me" }])} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: /^Answer Dana Whitfield/ }));
    await userEvent.type(screen.getByLabelText("Your answer to Dana Whitfield"), "Any time{Enter}");
    expect(await screen.findByText("Dana Whitfield withdrew this thank-you.")).toBeTruthy();
    expect(screen.queryByLabelText("Your answer to Dana Whitfield")).toBe(null);
    expect(screen.queryByRole("button", { name: /^Answer Dana Whitfield/ })).toBe(null);
    expect(screen.queryByRole("button", { name: "Try again" })).toBe(null);
    expect(document.body.textContent).not.toMatch(/no such kudo/);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Kudos" }));
    fetchSpy.mockRestore();
  });

  it("shows a guest the answer and never the control", () => {
    renderApp(
      <StandupRoom
        env={doneEnv([{ id: "k1", fromUserId: "dana", toUserId: "marcus", text: "to a member", answer: "Cheers" }])}
        me={me}
        guest
      />,
    );
    expect(screen.getByTestId("standup-kudos").textContent).toContain("Marcus Okonjo: Cheers");
    expect(screen.queryByRole("button", { name: /answer/i })).toBeNull();
  });

  it("never gives a link guest the \"you\" treatment", () => {
    // A guest is never a recipient; even an id collision must not mark a row.
    renderApp(
      <StandupRoom
        env={doneEnv([{ id: "k1", fromUserId: "dana", toUserId: "marcus", text: "to a member" }])}
        me={me}
        guest
      />,
    );
    const row = screen.getByTestId("standup-kudos").querySelector("li")!;
    expect(row.textContent).toContain("Dana Whitfield thanked Marcus Okonjo");
    expect(row.getAttribute("data-to-me")).toBe(null);
    expect(row.querySelector("[data-testid=kudo-note]")).toBe(null);
  });

  it("skips the closing panel entirely rather than empty-stating it", () => {
    // A guest can neither send nor receive, so with nothing given there is
    // nothing for it in the beat at all — and nowhere does a "no kudos yet"
    // line appear for anybody.
    renderApp(<StandupRoom env={doneEnv()} me={me} guest />);
    expect(screen.queryByTestId("standup-kudos")).toBeNull();
    expect(screen.queryByText(/no kudos/i)).toBeNull();
  });

  it("shows a guest the beat but never the form", () => {
    // Said plainly: the envelope reaches every socket in the room, so a guest
    // reads what was said in the room it is in. It just cannot say it.
    renderApp(
      <StandupRoom
        env={doneEnv([{ id: "k1", fromUserId: "dana", toUserId: "priya", text: "unstuck the deploy" }])}
        me={me}
        guest
      />,
    );
    expect(screen.getByTestId("standup-kudos").textContent).toContain("unstuck the deploy");
    expect(screen.queryByRole("button", { name: /give kudos/i })).toBeNull();
  });

  it("does not offer a guest as a recipient", () => {
    renderApp(
      <StandupRoom
        env={doneEnv([], {
          participants: [
            makePerson({ userId: "dana", name: "Dana Whitfield" }),
            makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
            makePerson({ userId: "vic", name: "Visiting Vic", guest: true }),
          ],
        })}
        me={me}
      />,
    );
    const names = Array.from(
      screen.getByLabelText(/thank/i).querySelectorAll("option"),
    ).map((o) => o.textContent);
    expect(names).toContain("Dana Whitfield");
    expect(names).not.toContain("Visiting Vic");
    // Nor yourself: the server answers 400.
    expect(names).not.toContain("Marcus Okonjo");
  });

  it("keeps the beat out of the round until it is over", () => {
    renderApp(
      <StandupRoom
        env={envelope({
          phase: "speaking",
          state: kudoState([{ id: "k1", fromUserId: "dana", toUserId: "priya", text: "unstuck the deploy" }]),
        })}
        me={me}
      />,
    );
    expect(screen.queryByTestId("standup-kudos")).toBeNull();
  });
});

describe("StandupRoom async mode", () => {
  function asyncEnvelope(over: Partial<Envelope> = {}): Envelope {
    return envelope({
      phase: "",
      state: {
        entries: [entry({ userId: "marcus", position: 1, today: "review", postedAt: "2026-08-18T10:00:00Z" })],
        commitments: [],
        kudos: [],
        currentSpeakerId: null,
        speakerStartedAt: null,
        secondsPerPerson: 90,
        mode: "async",
        closesAt: "2099-08-18T17:00:00Z",
      } as unknown as Envelope["state"],
      ...over,
    });
  }

  it("replaces the speaker controls with the answer form and the digest", () => {
    renderApp(<StandupRoom env={asyncEnvelope()} me={me} />);
    expect(screen.queryByRole("button", { name: /start the round/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /i'm ready/i })).toBeNull();
    expect(screen.getByRole("heading", { name: "Your update" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Not yet" }).textContent).toContain("Dana Whitfield");
    expect(
      screen.getByText((_, el) => el?.tagName === "P" && /^Closes /.test(el.textContent ?? "")),
    ).toBeTruthy();
  });

  it("hides the answer form from a spectator", () => {
    const env = asyncEnvelope({
      participants: [
        makePerson({ userId: "dana", name: "Dana Whitfield" }),
        makePerson({ userId: "marcus", name: "Marcus Okonjo", spectator: true }),
        makePerson({ userId: "priya", name: "Priya Raman" }),
      ],
    });
    renderApp(<StandupRoom env={env} me={me} />);
    expect(screen.queryByRole("heading", { name: "Answer when you can" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Your update" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy();
  });

  it("names the calendar date the standup closes", () => {
    renderApp(<StandupRoom env={asyncEnvelope()} me={me} />);
    const closes = document.querySelector('time[datetime="2099-08-18T17:00:00Z"]');
    const formatted = new Date("2099-08-18T17:00:00Z").toLocaleString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(closes?.textContent).toBe(formatted);
  });

  it("says a passed cutoff has passed, and that a late answer still goes in", () => {
    // It read "Closes Tue, 9:48 PM" an hour after that time: future tense for
    // a cutoff already gone, and nothing telling a late answerer the form is
    // still worth filling in.
    // An hour before the frame's serverTime: the line reads the server clock.
    const env = asyncEnvelope();
    const past = new Date(Date.parse(env.serverTime) - 3600_000).toISOString();
    renderApp(
      <StandupRoom
        env={{ ...env, state: { ...(env.state as object), closesAt: past } as unknown as Envelope["state"] }}
        me={me}
      />,
    );
    const line = document.querySelector(`time[datetime="${past}"]`)?.closest("p");
    expect(line?.textContent).toMatch(/^Cutoff was /);
    expect(line?.textContent).toMatch(/late answers are still added/i);
    expect(screen.queryByText((_, el) => el?.tagName === "P" && /^Closes /.test(el.textContent ?? ""))).toBeNull();
  });

  it("says out loud when an answer could not be saved", async () => {
    // The only word of a failed autosave was small gray text beside the
    // form, which a screen reader never hears: the answer is lost silently.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(answering(new Response(JSON.stringify({ error: "nope" }), { status: 500 })));
    renderApp(<StandupRoom env={asyncEnvelope()} me={me} />);
    fireEvent.change(screen.getByLabelText("today"), { target: { value: "shipping the thing" } });
    await waitFor(() => expect(screen.queryAllByRole("alert").some((alert) => /could not save/i.test(alert.textContent ?? ""))).toBe(true), { timeout: 3000 });
    fetchSpy.mockRestore();
  });

  it("announces a failing autosave once, not after every pause, until a save lands", async () => {
    // Offline, every keystroke went back to "Saving…", which unmounted the
    // alert, and every failed save mounted a fresh one: a screen reader heard
    // the assertive alert again after each pause in typing. The alert now
    // stays mounted, unchanged, for as long as saving keeps failing.
    vi.useFakeTimers();
    let ok = false;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).includes("/plugins/panels")) return new Response("[]", { status: 200 });
      return ok
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ error: "nope" }), { status: 500 });
    });
    try {
      renderApp(<StandupRoom env={asyncEnvelope()} me={me} />);
      const today = screen.getByLabelText("today");
      const settle = () =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(900);
        });

      fireEvent.change(today, { target: { value: "one" } });
      await settle();
      const alerts = () => screen.queryAllByRole("alert").filter((alert) => /could not save/i.test(alert.textContent ?? ""));
      expect(alerts()).toHaveLength(1);
      const first = alerts()[0];
      expect(first.textContent).toMatch(/could not save/i);

      // Typing again while still failing: the same node, same words, while
      // the retry is pending and after it fails too.
      fireEvent.change(today, { target: { value: "one two" } });
      expect(alerts()).toEqual([first]);
      expect(first.isConnected).toBe(true);
      await settle();
      expect(alerts()).toEqual([first]);
      expect(first.textContent).toMatch(/could not save/i);

      // A save that lands clears it.
      ok = true;
      fireEvent.change(today, { target: { value: "one two three" } });
      await settle();
      expect(alerts()).toHaveLength(0);
      expect(screen.getByText("Saved").getAttribute("aria-live")).toBe("polite");

      // And the next failure after a success is news again.
      ok = false;
      fireEvent.change(today, { target: { value: "four" } });
      await settle();
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]).not.toBe(first);
    } finally {
      fetchSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("drops the answer form and the not-yet list once ended", () => {
    renderApp(<StandupRoom env={asyncEnvelope({ endedAt: "2026-08-18T18:00:00Z" })} me={me} />);
    expect(screen.queryByRole("heading", { name: "Your update" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Not yet" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy();
  });
});

describe("StandupRoom async follow-through and mentions", () => {
  afterEach(() => vi.restoreAllMocks());

  function asyncRoom(over: Partial<Envelope> = {}, commitments: Partial<Commitment>[] = []): Envelope {
    return envelope({
      phase: "",
      state: {
        entries: [
          entry({ userId: "dana", position: 1, today: "review", blockers: "need the staging keys" }),
        ],
        commitments: commitments.map((c, i) => ({
          id: `c${i + 1}`,
          userId: "marcus",
          text: `commitment ${i + 1}`,
          carried: 1,
          stuck: false,
          openedHere: false,
          ...c,
        })),
        changes: [],
        kudos: [],
        currentSpeakerId: null,
        speakerStartedAt: null,
        secondsPerPerson: 90,
        mode: "async",
        closesAt: null,
      } as unknown as Envelope["state"],
      ...over,
    });
  }

  function serveRoom() {
    return vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      if (url.includes("/plugins/panels")) return json([]);
      if (url === "/api/sessions/sess-1/mentions") return json({ needsYou: ["dana"], asked: ["priya"] });
      if (url === "/api/orgs/acme/spaces/platform-team") {
        return json({
          members: [
            { userId: "dana", name: "Dana Whitfield" },
            { userId: "marcus", name: "Marcus Okonjo" },
            { userId: "priya", name: "Priya Raman" },
            { userId: "omar", name: "Omar Absent" },
          ],
        });
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
  }

  const writes = (f: ReturnType<typeof serveRoom>) =>
    f.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method && (c[1] as RequestInit).method !== "GET");

  it("reads needs you for the caller alone and puts it at the top of the digest", async () => {
    const f = serveRoom();
    renderApp(<StandupRoom env={asyncRoom()} me={me} />);
    const needs = await screen.findByRole("region", { name: "Needs you" });
    expect(needs.textContent).toContain("Dana Whitfield");
    expect(needs.textContent).toContain("need the staging keys");
    expect(f.mock.calls.some((c) => String(c[0]) === "/api/sessions/sess-1/mentions")).toBe(true);
  });

  it("asks a space member for help from a labeled picker", async () => {
    const f = serveRoom();
    const user = userEvent.setup();
    renderApp(<StandupRoom env={asyncRoom()} me={me} />);
    const picker = await screen.findByRole("group", { name: /who do you need/i });
    // Every member of the space, including one who has not opened the room —
    // and never yourself.
    const boxes = await within(picker).findAllByRole("checkbox");
    expect(boxes.map((b) => (b as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      "Dana Whitfield",
      "Omar Absent",
      "Priya Raman",
    ]);
    await waitFor(() =>
      expect((within(picker).getByRole("checkbox", { name: "Priya Raman" }) as HTMLInputElement).checked).toBe(true),
    );

    within(picker).getByRole("checkbox", { name: "Dana Whitfield" }).focus();
    await user.keyboard(" ");
    const [path, init] = writes(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/mention");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ to: "dana", needed: true });
  });

  it("drops a carried-over commitment through the drop action", async () => {
    const f = serveRoom();
    const user = userEvent.setup();
    renderApp(<StandupRoom env={asyncRoom({}, [{ text: "alpha" }])} me={me} />);
    await user.click(screen.getByRole("button", { name: "Dropped" }));
    const [path, init] = writes(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/sessions/sess-1/actions/drop");
    expect(JSON.parse(init.body as string)).toEqual({ id: "c1", undoReceipt: true });
  });

  it("gives a link guest neither a picker nor a needs-you read", async () => {
    const f = serveRoom();
    renderApp(<StandupRoom env={asyncRoom({ orgSlug: "", spaceSlug: "" })} me={me} guest />);
    expect(screen.getByRole("heading", { name: "Your update" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: /who do you need/i })).toBeNull();
    await act(async () => {});
    expect(f.mock.calls.some((c) => String(c[0]).includes("/mentions"))).toBe(false);
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  });

  it("has no axe violations with the picker and needs you showing", async () => {
    serveRoom();
    const { container } = renderApp(<StandupRoom env={asyncRoom({}, [{ text: "alpha" }])} me={me} />);
    await screen.findByRole("region", { name: "Needs you" });
    await screen.findAllByRole("checkbox");
    await expectNoViolations(container);
  });
});

describe("StandupRoom away days", () => {
  afterEach(() => vi.restoreAllMocks());

  // Marcus (the viewer) has answered; Priya set herself away today; Dana has
  // not answered and is not away.
  function awayRoom(over: Partial<Envelope> = {}, away: string[] = ["priya"]): Envelope {
    return envelope({
      phase: "",
      state: {
        entries: [entry({ userId: "marcus", position: 1, today: "review" })],
        commitments: [],
        changes: [],
        kudos: [],
        currentSpeakerId: null,
        speakerStartedAt: null,
        secondsPerPerson: 90,
        mode: "async",
        closesAt: null,
        away,
      } as unknown as Envelope["state"],
      ...over,
    });
  }

  function serveAway(ranges: { id: string; startsOn: string; endsOn: string }[] = []) {
    return vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const json = (body: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(body), { status }));
      if (url.includes("/plugins/panels")) return json([]);
      if (url === "/api/me/away" && method === "GET") return json({ ranges });
      if (url === "/api/me/away" && method === "POST") {
        const b = JSON.parse(init!.body as string);
        return json({ id: "a9", ...b }, 201);
      }
      if (url.endsWith("/mentions")) return json({ needsYou: [], asked: [] });
      if (url === "/api/orgs/acme/spaces/platform-team") return json({ members: [] });
      return Promise.resolve(new Response(null, { status: 204 }));
    });
  }

  const writes = (f: ReturnType<typeof serveAway>) =>
    f.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method && (c[1] as RequestInit).method !== "GET");

  it("lists an away person under Away rather than Not yet", () => {
    serveAway();
    renderApp(<StandupRoom env={awayRoom()} me={me} />);
    const notYet = screen.getByRole("group", { name: "Not yet" });
    expect(notYet.textContent).toContain("Dana Whitfield");
    expect(notYet.textContent).not.toContain("Priya Raman");
    expect(screen.getByRole("group", { name: "Away" }).textContent).toContain("Priya Raman");
  });

  it("shows no Away section when nobody is away", () => {
    serveAway();
    renderApp(<StandupRoom env={awayRoom({}, [])} me={me} />);
    expect(screen.queryByRole("group", { name: "Away" })).toBeNull();
    expect(screen.getByRole("group", { name: "Not yet" }).textContent).toContain("Priya Raman");
  });

  it("serves neither Not yet nor Away once the standup has ended", () => {
    serveAway();
    renderApp(<StandupRoom env={awayRoom({ endedAt: "2026-08-18T18:00:00Z" })} me={me} />);
    expect(screen.queryByRole("group", { name: "Not yet" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Away" })).toBeNull();
  });

  it("sets away days from labeled date fields, keyboard only", async () => {
    const f = serveAway();
    const user = userEvent.setup();
    renderApp(<StandupRoom env={awayRoom()} me={me} />);
    const first = await screen.findByLabelText("First day away");
    await user.click(first);
    await user.keyboard("2026-10-05");
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText("Last day away"));
    await user.keyboard("2026-10-09");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(writes(f)).toHaveLength(1));
    const [path, init] = writes(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/me/away");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ startsOn: "2026-10-05", endsOn: "2026-10-09" });
  });

  it("lists your own away ranges and removes one", async () => {
    const f = serveAway([{ id: "a1", startsOn: "2026-10-05", endsOn: "2026-10-09" }]);
    const user = userEvent.setup();
    renderApp(<StandupRoom env={awayRoom()} me={me} />);
    const remove = await screen.findByRole("button", { name: "Remove away days 2026-10-05 to 2026-10-09" });
    await user.click(remove);
    await waitFor(() => expect(writes(f)).toHaveLength(1));
    const [path, init] = writes(f)[0] as [string, RequestInit];
    expect(path).toBe("/api/me/away/a1");
    expect(init.method).toBe("DELETE");
  });

  it("gives a link guest no away controls and no away read", async () => {
    const f = serveAway();
    renderApp(<StandupRoom env={awayRoom({ orgSlug: "", spaceSlug: "" })} me={me} guest />);
    await act(async () => {});
    expect(screen.queryByLabelText("First day away")).toBeNull();
    expect(f.mock.calls.some((c) => String(c[0]).includes("/api/me/away"))).toBe(false);
  });

  it("has no axe violations with away showing", async () => {
    serveAway([{ id: "a1", startsOn: "2026-10-05", endsOn: "2026-10-09" }]);
    const { container } = renderApp(<StandupRoom env={awayRoom()} me={me} />);
    await screen.findByRole("button", { name: /remove away days/i });
    await expectNoViolations(container);
  });
});

describe("StandupRoom present link", () => {
  it("opens the presenter view in a new tab", () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response("{}", { status: 200 })));
    renderApp(<StandupRoom env={envelope()} me={me} />);
    openSessionActions();
    const link = screen.getByRole("link", { name: "Present" });
    expect(link.getAttribute("href")).toBe("/session/sess-1/present");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener");
  });
});

describe("StandupRoom who an async standup waits on", () => {
  afterEach(() => vi.restoreAllMocks());

  function asyncRoom(state: Record<string, unknown>, over: Partial<Envelope> = {}): Envelope {
    return envelope({
      phase: "",
      state: {
        entries: [entry({ userId: "marcus", position: 1, today: "review", name: "Marcus Okonjo" })],
        commitments: [],
        changes: [],
        kudos: [],
        currentSpeakerId: null,
        speakerStartedAt: null,
        secondsPerPerson: 90,
        mode: "async",
        closesAt: null,
        away: [],
        ...state,
      } as unknown as Envelope["state"],
      ...over,
    });
  }

  it("waits on a member who never opened the room, and not on an unattached link", () => {
    // The roster seats Gabe (a live link nobody has attached with) and not
    // Ruth (a member who has never opened the room). The server's expected
    // list is the other way round, and it is the one that decides.
    const env = asyncRoom(
      {
        expected: [
          { userId: "dana", name: "Dana Whitfield", guest: false },
          { userId: "marcus", name: "Marcus Okonjo", guest: false },
          { userId: "priya", name: "Priya Raman", guest: false },
          { userId: "ruth", name: "Ruth Okafor", guest: false },
        ],
      },
      {
        participants: [
          makePerson({ userId: "dana", name: "Dana Whitfield" }),
          makePerson({ userId: "marcus", name: "Marcus Okonjo" }),
          makePerson({ userId: "priya", name: "Priya Raman" }),
          makePerson({ userId: "gabe", name: "Gabe Guest", guest: true }),
        ],
      },
    );
    renderApp(<StandupRoom env={env} me={me} />);
    const notYet = screen.getByRole("group", { name: "Not yet" }).textContent ?? "";
    expect(notYet).toContain("Ruth Okafor");
    expect(notYet).toContain("Dana Whitfield");
    expect(notYet).not.toContain("Gabe");
    expect(notYet).not.toContain("Marcus");
  });

  it("files an expected member who is away under Away, even unseated", () => {
    const env = asyncRoom({
      expected: [
        { userId: "marcus", name: "Marcus Okonjo", guest: false },
        { userId: "ruth", name: "Ruth Okafor", guest: false },
      ],
      away: ["ruth"],
    });
    renderApp(<StandupRoom env={env} me={me} />);
    expect(screen.getByRole("group", { name: "Not yet" }).textContent).not.toContain("Ruth");
    expect(screen.getByRole("group", { name: "Away" }).textContent).toContain("Ruth Okafor");
  });

  it("marks an attached guest the room waits on as a guest", () => {
    const env = asyncRoom({
      expected: [
        { userId: "marcus", name: "Marcus Okonjo", guest: false },
        { userId: "gus", name: "Dana Whitfield", guest: true },
      ],
    });
    renderApp(<StandupRoom env={env} me={me} />);
    expect(screen.getByRole("group", { name: "Not yet" }).textContent).toContain("Dana Whitfield (guest)");
  });

  it("names, for a link guest, the author of an update whose seat it cannot see", async () => {
    // The guest's roster is presence plus the facilitator: Priya answered and
    // left, so only her entry still says who she is.
    const guestMe: Me = { id: "gus", name: "Gus", avatarHue: 200 };
    const env = asyncRoom(
      { entries: [entry({ userId: "priya", position: 1, today: "shipped", name: "Priya Raman" })] },
      {
        participants: [
          makePerson({ userId: "dana", name: "Dana Whitfield" }),
          makePerson({ userId: "gus", name: "Gus", guest: true }),
        ],
        presence: ["gus"],
      },
    );
    const { container } = renderApp(<StandupRoom env={env} me={guestMe} guest />);
    const updates = screen.getByRole("region", { name: "Updates" }).textContent ?? "";
    expect(updates).toContain("Priya Raman");
    expect(updates).not.toContain("Someone");
    expect(screen.getByRole("group", { name: "Answered" }).textContent).toContain("Priya Raman");
    await expectNoViolations(container);
  });
});

describe("StandupRoom audit polish (#879)", () => {
  const dana: Me = { id: "dana", name: "Dana Whitfield", avatarHue: 12 };
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("D-024: wraps long unbroken strings in the card, the roundup and the updates", () => {
    const long = "x".repeat(150);
    const st = filledState(null) as unknown as { entries: StandupEntry[] };
    st.entries[0].blockers = long;
    st.entries[0].today = long;
    renderApp(<StandupRoom env={envelope({ phase: "done", state: st as never })} me={me} />);
    const roundup = screen.getAllByText(new RegExp(`— ${long}`));
    expect(roundup.length).toBeGreaterThan(0);
    for (const n of roundup) expect(n.closest("li")!.className).toMatch(/wrap-anywhere/);
    act(() => seatButton("Dana Whitfield").click());
    for (const dd of screen.getByTestId("entry-body").querySelectorAll("dd")) {
      expect(dd.className).toMatch(/wrap-anywhere/);
    }
  });

  it("D-043: the last speaker's primary button says Finish round", () => {
    renderApp(<StandupRoom env={envelope({ state: standupState("marcus") })} me={dana} />);
    expect(screen.getByRole("button", { name: "Finish round" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("D-023: Edit sits in the card header, away from Next and Skip", () => {
    const env = envelope({ state: standupState("dana") });
    renderApp(<StandupRoom env={env} me={{ id: "marcus", name: "Marcus Okonjo", avatarHue: 40 }} />);
    const edit = screen.getByRole("button", { name: "Edit my update" });
    expect(screen.getByTestId("speaker-head").contains(edit)).toBe(true);
  });

  it("D-023: holds Next and Skip for a beat after the turn changes", () => {
    vi.useFakeTimers();
    const { rerender } = renderApp(<StandupRoom env={envelope()} me={dana} />);
    expect(screen.getByRole("button", { name: "Next" }).getAttribute("aria-disabled")).toBeNull();
    rerender(<StandupRoom env={envelope({ state: standupState("marcus"), version: 2 })} me={dana} />);
    const locked = (n: string) => screen.getByRole("button", { name: n }).getAttribute("aria-disabled");
    expect(locked("Finish round")).toBe("true");
    expect(locked("Skip turn")).toBe("true");
    act(() => void vi.advanceTimersByTime(450));
    expect(locked("Finish round")).toBeNull();
  });

  it("D-022: the sticky bars carry a top edge and the fields clear them", () => {
    renderApp(<StandupRoom env={envelope()} me={dana} />);
    expect(screen.getByTestId("facilitator-bar").className).toMatch(/border-t/);
    expect(screen.getByTestId("facilitator-bar").className).toMatch(/before:bg-linear/);
  });

  it("D-022: lays the gathering buttons in one row and scrolls fields clear of the bar", () => {
    renderApp(<StandupRoom env={gathering({ facilitatorId: "marcus" })} me={me} />);
    expect(screen.getByTestId("gathering-actions").className).toMatch(/flex-row/);
    expect(screen.getByTestId("gathering-actions").className).toMatch(/before:bg-linear/);
    // The page itself scrolls clear of the bar while it is shown, and not after.
    expect(document.documentElement.style.scrollPaddingBottom).toMatch(/8rem/);
  });

  it("D-041: I'm ready is the filled primary and Start waits for a ready signal", () => {
    renderApp(<StandupRoom env={gathering({ facilitatorId: "marcus" })} me={me} />);
    expect(screen.getByRole("button", { name: "I'm ready" }).className).toMatch(/bg-accent/);
    expect(startButton().className).not.toMatch(/bg-accent/);
  });

  it("D-041: Start fills once someone is ready", () => {
    renderApp(
      <StandupRoom env={gathering({ facilitatorId: "dana" }, [{ userId: "dana", position: 1, ready: true }, { userId: "marcus", position: 2 }])} me={dana} />,
    );
    expect(startButton().className).toMatch(/bg-accent/);
  });

  it("D-041: a ready person sees the state as a state and a quiet Undo", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={gathering({}, [{ userId: "marcus", position: 1, ready: true }])} me={me} />);
    expect(screen.getByTestId("ready-state").textContent).toMatch(/Ready/);
    expect(screen.queryByText(/Ready · mark not ready/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Mark not ready" }));
    expect(JSON.parse((roomCalls(f)[0] as [string, RequestInit])[1].body as string)).toEqual({ ready: false });
  });

  it("D-042: the done phase leads with End standup for the facilitator and quiets Copy", async () => {
    renderApp(<StandupRoom env={envelope({ phase: "done", state: filledState(null) })} me={dana} />);
    const end = screen.getByRole("button", { name: "End standup" });
    expect(end.className).toMatch(/bg-accent/);
    expect(screen.getByRole("button", { name: "Copy summary" }).className).not.toMatch(/bg-accent/);
    await userEvent.click(end);
    expect(await screen.findByText("End this standup?")).toBeTruthy();
  });

  it("D-042: a member's done phase keeps Copy summary as the lead", () => {
    renderApp(<StandupRoom env={envelope({ phase: "done", state: filledState(null) })} me={me} />);
    expect(screen.queryByRole("button", { name: "End standup" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy summary" }).className).toMatch(/bg-accent/);
  });

  it("D-044: blockers get a rule in the stop hue and an empty one is not shown", () => {
    renderApp(<StandupRoom env={envelope({ state: filledState("dana") })} me={me} />);
    const body = screen.getByTestId("entry-body");
    const blockers = within(body).getByText("dana blocked");
    expect(blockers.closest("div")!.className).toMatch(/border-stop/);
    act(() => seatButton("Marcus Okonjo").click());
    expect(within(screen.getByTestId("entry-body")).queryByText("blockers")).toBeNull();
    expect(screen.getByTestId("entry-body").querySelectorAll("dd").length).toBe(2);
  });

  it("D-045: your own turn reads as prose until you choose to edit", async () => {
    renderApp(<StandupRoom env={envelope({ state: filledState("marcus") })} me={me} />);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.getByText("my today")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Edit my update" }));
    expect(screen.getAllByRole("textbox")).toHaveLength(3);
    await userEvent.click(screen.getByRole("button", { name: "Done editing" }));
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  });

  it("D-055: gathering splits into a form and a who-is-ready roster at lg", () => {
    renderApp(
      <StandupRoom env={gathering({}, [{ userId: "dana", position: 1, ready: true }, { userId: "marcus", position: 2 }])} me={me} />,
    );
    const roster = screen.getByTestId("ready-aside");
    expect(roster.className).toMatch(/lg:/);
    expect(within(roster).getByText("Who is ready")).toBeTruthy();
    expect(within(screen.getByTestId("ready-list")).getByText("Dana Whitfield")).toBeTruthy();
    expect(screen.getByTestId("ready-list").textContent).not.toMatch(/Marcus/);
  });

  it("D-057: an async standup offers no Present link, and one answered panel", () => {
    const env = envelope({
      phase: "",
      facilitatorId: "marcus",
      state: {
        entries: [entry({ userId: "marcus", position: 1, today: "review" })],
        commitments: [], kudos: [], currentSpeakerId: null, speakerStartedAt: null,
        secondsPerPerson: 90, mode: "async", closesAt: null,
      } as unknown as Envelope["state"],
    });
    renderApp(<StandupRoom env={env} me={me} />);
    expect(screen.queryByRole("link", { name: "Present" })).toBeNull();
    // Hand off passes the chair (End session, Reopen), not a turn.
    openSessionActions();
    expect(screen.getByRole("button", { name: /hand off/i })).toBeTruthy();
    const panel = screen.getByRole("region", { name: "Who has answered" });
    expect(within(panel).getByRole("group", { name: "Answered" }).textContent).toContain("Marcus Okonjo");
    expect(within(panel).getByRole("group", { name: "Not yet" }).textContent).toContain("Dana Whitfield");
  });

  it("D-105: a skipped seat is struck by nothing, says skipped, and finished seats carry a tick", () => {
    renderApp(<StandupRoom env={envelope({ state: standupState("marcus") })} me={me} />);
    expect(seat("Priya Raman").querySelector(".line-through")).toBeNull();
    expect(seat("Priya Raman").textContent).toMatch(/skipped/i);
    expect(within(seat("Dana Whitfield")).getByTestId("seat-done")).toBeTruthy();
    expect(within(seat("Marcus Okonjo")).queryByTestId("seat-done")).toBeNull();
  });

  it("D-106: Saved is a visible check, and the still-writing block keeps its height", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<StandupRoom env={gathering()} me={me} />);
    expect(screen.getByTestId("ready-roster").className).toMatch(/min-h-/);
    fireEvent.change(screen.getAllByRole("textbox").find((b) => b.tagName === "TEXTAREA")!, { target: { value: "hi" } });
    const saved = screen.getByTestId("save-state");
    await waitFor(() => expect(saved.textContent).toMatch(/Saved/), { timeout: 3000 });
    expect(saved.parentElement!.className).not.toMatch(/text-xs/);
  });

  it("D-022: gives the page back its scroll padding when the bar goes", () => {
    const { unmount } = renderApp(<StandupRoom env={gathering()} me={me} />);
    expect(document.documentElement.style.scrollPaddingBottom).not.toBe("");
    unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe("");
  });

  it("D-041: keeps focus on the control that replaced I'm ready, and says so politely", async () => {
    const env = gathering({}, [{ userId: "marcus", position: 1 }]);
    const { rerender } = renderApp(<StandupRoom env={env} me={me} />);
    mockFetch();
    await userEvent.click(screen.getByRole("button", { name: "I'm ready" }));
    expect(announcer().textContent).toMatch(/you are ready/i);
    rerender(<StandupRoom env={gathering({ version: 2 }, [{ userId: "marcus", position: 1, ready: true }])} me={me} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mark not ready" }));
    await userEvent.click(screen.getByRole("button", { name: "Mark not ready" }));
    rerender(<StandupRoom env={gathering({ version: 3 }, [{ userId: "marcus", position: 1 }])} me={me} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "I'm ready" }));
  });

  it("D-023: two quick clicks on Skip send one request", async () => {
    const f = mockFetch();
    renderApp(<StandupRoom env={envelope()} me={dana} />);
    const skip = screen.getByRole("button", { name: "Skip turn" });
    await userEvent.click(skip);
    await userEvent.click(skip);
    expect(roomCalls(f).filter((c) => String(c[0]).endsWith("/actions/skip"))).toHaveLength(1);
  });

  it("moves focus to the new phase heading after Start the round and Finish round", async () => {
    mockFetch();
    const { rerender } = renderApp(<StandupRoom env={gathering({ facilitatorId: "marcus" })} me={me} />);
    await userEvent.click(startButton());
    rerender(<StandupRoom env={envelope({ facilitatorId: "marcus", version: 2 })} me={me} />);
    expect(document.activeElement?.hasAttribute("data-phase-heading")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Skip turn" }));
    rerender(<StandupRoom env={envelope({ phase: "done", facilitatorId: "marcus", state: filledState(null), version: 3 })} me={me} />);
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/Blockers roundup/));
  });

  it("marks the Edit toggle expanded and returns to prose when the seat changes", async () => {
    renderApp(<StandupRoom env={envelope({ state: filledState("marcus") })} me={me} />);
    const edit = screen.getByRole("button", { name: "Edit my update" });
    expect(edit.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(edit);
    expect(screen.getByRole("button", { name: "Done editing" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("says nothing cheerful about a round that ended early with no blockers", () => {
    renderApp(<StandupRoom env={envelope({ phase: "speaking", endedAt: "2026-08-18T10:05:00Z", state: standupState(null) })} me={me} />);
    expect(screen.getByText(/No blockers were heard/)).toBeTruthy();
    expect(screen.queryByText(/Good round/)).toBeNull();
  });

  it("reads your own seat from your draft once you have typed, not the stale frame", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answering(new Response(null, { status: 204 })));
    renderApp(<StandupRoom env={envelope({ state: filledState("marcus") })} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit my update" }));
    const ta = screen.getAllByRole("textbox")[0];
    fireEvent.change(ta, { target: { value: "typed just now" } });
    await userEvent.click(screen.getByRole("button", { name: "Done editing" }));
    expect(screen.getByText("typed just now")).toBeTruthy();
  });

  it("D-022: nudges the page by the measured overlap when a field is focused under the bar", async () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const top = this.hasAttribute("data-sticky-bar") ? 731 : 0;
      const bottom = this.tagName === "TEXTAREA" ? 756 : 0;
      return { top, bottom, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON() {} } as DOMRect;
    });
    const by = vi.fn();
    window.scrollBy = by as unknown as typeof window.scrollBy;
    renderApp(<StandupRoom env={gathering()} me={me} />);
    screen.getAllByRole("textbox").filter((b) => b.tagName === "TEXTAREA")[2].focus();
    await waitFor(() => expect(by).toHaveBeenCalledWith({ top: 756 + 16 - 731 }));
    rect.mockRestore();
  });

  it("clears the ready announcement when the phase moves on", async () => {
    mockFetch();
    const { rerender } = renderApp(<StandupRoom env={gathering({}, [{ userId: "marcus", position: 1 }])} me={me} />);
    await userEvent.click(screen.getByRole("button", { name: "I'm ready" }));
    await waitFor(() => expect(announcer().textContent).toMatch(/you are ready/i));
    rerender(<StandupRoom env={envelope({ version: 2 })} me={me} />);
    await waitFor(() => expect(announcer().textContent).not.toMatch(/you are ready/i));
  });
});
