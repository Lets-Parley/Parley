import { describe, expect, it } from "vitest";
import { dropBounce } from "./physics";
import { SNAPPY_FLINCH, SNAPPY_G_SCALE, SNAPPY_IMPACT_SQUASH, SNAPPY_STRETCH } from "./world";
import {
  leaveDelays,
  DROP_DISTANCE_PX,
  FLIP_MS,
  fadeInRamp,
  flipPlan,
  PILE_ON_EMOJI,
  IMPACT_GAP_MS,
  joinBeats,
  pileOnBeats,
  pileOnOutlier,
  planDropIn,
  planPileOn,
  revealSettledAt,
  resultStampsAt,
  flipEndsAt,
  flipStartsAt,
  hopStartsAt,
  cardFlipMs,
  CARD_FLIP_MS,
  CARD_HOP_MS,
  CARD_WOBBLE_MS,
  FLIP_STAGGER_MS,
  CARD_DEAL_MS,
  DEAL_STAGGER_MS,
  staggerFor,
  KICK_REFLOW_MS,
  planKick,
} from "./plan";

const ballots = (values: string[]) => values.map((value, i) => ({ userId: `u${i}`, value }));

describe("CARD_WOBBLE_MS", () => {
  it("keeps the cartoon settle quick and inside the hop's beat", () => {
    expect(CARD_WOBBLE_MS).toBe(340);
    expect(CARD_WOBBLE_MS).toBeLessThan(CARD_HOP_MS);
  });
});

describe("pileOnOutlier", () => {
  it("names the single dissenter", () => {
    expect(pileOnOutlier(ballots(["5", "5", "5", "8"]))).toBe("u3");
    expect(pileOnOutlier(ballots(["3", "5", "5", "5", "5"]))).toBe("u0");
  });

  it("is null at unanimity", () => {
    expect(pileOnOutlier(ballots(["5", "5", "5", "5"]))).toBeNull();
  });

  it("is null with two or more dissenters", () => {
    expect(pileOnOutlier(ballots(["5", "5", "8", "13"]))).toBeNull();
    expect(pileOnOutlier(ballots(["5", "5", "8", "8"]))).toBeNull();
  });

  it("is null when the majority value is a special card", () => {
    // Mirrors internal/poker/stats.go, which excludes ? and coffee from
    // consensus: a room that shrugged has not agreed on an estimate.
    expect(pileOnOutlier(ballots(["?", "?", "?", "5"]))).toBeNull();
    expect(pileOnOutlier(ballots(["coffee", "coffee", "coffee", "5"]))).toBeNull();
    // A special card as the *dissent* is still a dissent.
    expect(pileOnOutlier(ballots(["5", "5", "5", "?"]))).toBe("u3");
  });

  it("is null below four eligible voters", () => {
    expect(pileOnOutlier(ballots(["5", "5", "8"]))).toBeNull();
    expect(pileOnOutlier(ballots(["5", "8"]))).toBeNull();
    expect(pileOnOutlier([])).toBeNull();
  });
});

describe("beats", () => {
  /* These expectations are LITERALS on purpose, worked out by hand from the
     beat sheet's documented constants (stagger 70, flip 300, hop 420, result
     beat 90, settle beat 60) and the per-seat spreads
     (gaps x[1, .85, .9, 1.15, 1.2, .8, 1.05], turns x[1, 1.15, .85, 1.1, .88, 1.2, .92]):

       gap before seat k  = round(70 * gapSpread[k % 7])  -> 60, 63, 81, 84, 56, 74, 70
       flipStartsAt(i)    -> 0, 60, 123, 204, 288, 344, 418, 488
       cardFlipMs(i)      -> 300, 345, 255, 330, 264, 360, 276, 300
       hopStartsAt(i)     = start + turn -> 300, 405, 378, 534, 552, 704, 694, 788
       flipEndsAt(n)      = the latest hop among the first n seats
       resultStampsAt(n)  = flipEndsAt(n) + 90
       revealSettledAt(n) = flipEndsAt(n) + 480

     Deriving them from the same symbols the implementation uses would make
     every assertion here a tautology that passes for any value. If you change
     a constant in plan.ts, these numbers are supposed to fail; recompute them
     deliberately. */
  it("gives each seat its own gap and its own turn, never one beat", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(flipStartsAt)).toEqual([0, 60, 123, 204, 288, 344, 418, 488]);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(cardFlipMs)).toEqual([300, 345, 255, 330, 264, 360, 276, 300]);
  });

  it("lets the gaps rise and fall in runs, not alternate short/long", () => {
    const starts = [0, 1, 2, 3, 4, 5, 6].map(flipStartsAt);
    const gaps = starts.slice(1).map((t, i) => t - starts[i]);
    expect(gaps).toEqual([60, 63, 81, 84, 56, 74]);
    // Signs of each change: + + + - +. A strict alternation would flip every time.
    const rising = gaps.slice(1).map((g, i) => g > gaps[i]);
    expect(rising).toEqual([true, true, true, false, true]);
  });

  it("hops each card exactly as it lands, never on a separate clock", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(hopStartsAt)).toEqual([300, 405, 378, 534, 552, 704, 694, 788]);
  });

  it("ends the turn on the last card to land, not the last to start", () => {
    // Seat 2 starts after seat 1 but lands first (378 < 405).
    expect(flipEndsAt(3)).toBe(405);
    expect(flipEndsAt(7)).toBe(704);
  });

  it("shares one reveal-clearing expression with the high-five", () => {
    expect(revealSettledAt(1)).toBe(780);
    expect(revealSettledAt(6)).toBe(1184);
    expect(revealSettledAt(0)).toBe(revealSettledAt(1));
  });

  it("lands every card face-up before the result stamps in", () => {
    expect(flipEndsAt(6)).toBe(704);
    expect(resultStampsAt(6)).toBe(794);
    expect(resultStampsAt(1)).toBe(390);
    for (const n of [1, 2, 6, 15]) {
      expect(resultStampsAt(n)).toBeGreaterThan(flipEndsAt(n));
      expect(resultStampsAt(n)).toBeLessThan(revealSettledAt(n));
    }
  });

  it("pins the deal timing the landing hero runs on", () => {
    // These two are unique to the deal phase and are consumed only by the
    // hero, so nothing else in the suite would notice them drifting to a
    // two-and-a-half-second-per-card deal.
    expect(CARD_DEAL_MS).toBe(260);
    expect(DEAL_STAGGER_MS).toBe(90);
  });

  it("keeps the hop long enough to still be running when the result lands", () => {
    // A literal guard on CARD_HOP_MS itself: without one, every relative
    // assertion above survives a nonsense value.
    expect(CARD_HOP_MS).toBe(420);
    expect(CARD_FLIP_MS).toBe(300);
    expect(FLIP_STAGGER_MS).toBe(70);
  });

  it("spends one budgeted stagger, however many throwers", () => {
    expect(staggerFor(1)).toBe(0);
    expect(staggerFor(5)).toBe(105);
    expect(staggerFor(13)).toBe(35);
    expect(pileOnBeats(6, 5)).toEqual({ start: revealSettledAt(6), stagger: 105 });
  });
});

const geom = (throwerCount: number) => ({
  seatCount: throwerCount + 1,
  target: { center: { x: 400, y: 200 }, radius: 23 },
  emojiRadius: 12,
  bounds: {
    box: { width: 24, height: 24 },
    viewport: { width: 900, height: 500 },
    offset: { x: 0, y: 0 },
  },
  throwers: Array.from({ length: throwerCount }, (_, i) => ({
    center: { x: 40 + i * 86, y: 200 },
    radius: 23,
  })),
});

describe("planPileOn", () => {
  it("throws exactly one emoji per other seat", () => {
    const plan = planPileOn(geom(7));
    expect(plan.throws).toHaveLength(7);
    for (const t of plan.throws) expect(PILE_ON_EMOJI).toContain(t.emoji);
  });

  // Food is the part with a sound of its own. The pick used to be keyed on the
  // thrower index alone, so every room below eleven throwers got no food at all.
  it("throws food in every small room, and varies the volley between targets", () => {
    const food = new Set(PILE_ON_EMOJI.slice(-6));
    for (let seed = 0; seed < 64; seed++) {
      const thrown = planPileOn(geom(3), seed).throws.map((t) => t.emoji);
      expect(thrown.some((e) => food.has(e))).toBe(true);
    }
    const volley = (seed: number) => planPileOn(geom(5), seed).throws.map((t) => t.emoji);
    expect(volley(1)).not.toEqual(volley(2));
    expect(volley(1)).toEqual(volley(1));
  });

  // Each impact has a sound, and two inside one gap blur into a single hit.
  it("lands no two impacts closer than IMPACT_GAP_MS apart", () => {
    for (const n of [3, 7, 12]) {
      const at = planPileOn(geom(n)).throws.map((t) => t.delayMs + t.impactMs).sort((x, y) => x - y);
      for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(IMPACT_GAP_MS - 1e-6);
    }
  });

  it("fires as one burst: no impact more than 400ms after the one before, five or twelve throwers", () => {
    for (const n of [2, 5, 12]) {
      const at = planPileOn(geom(n)).throws.map((t) => t.delayMs + t.impactMs).sort((x, y) => x - y);
      for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeLessThan(400);
    }
  });

  it("pins the snappy-cartoon amplitudes", () => {
    expect([SNAPPY_G_SCALE, SNAPPY_STRETCH, SNAPPY_IMPACT_SQUASH, SNAPPY_FLINCH]).toEqual([2.25, { perPxS: 0.00025, max: 0.3 }, 0.4, 2]);
  });

  it("is deterministic, so a websocket repaint cannot restart a throw", () => {
    expect(planPileOn(geom(7))).toEqual(planPileOn(geom(7)));
  });

  it("staggers unevenly, so no two impacts land on the same beat", () => {
    const plan = planPileOn(geom(5));
    const delays = plan.throws.map((t) => t.delayMs);
    const gaps = delays.slice(1).map((d, i) => d - delays[i]);
    expect(new Set(gaps.map((g) => g.toFixed(3))).size).toBe(gaps.length);
    // Impacts, not just releases: what the eye reads is when they land.
    const impacts = plan.throws.map((t) => t.delayMs + t.impactMs).sort((a, b) => a - b);
    const between = impacts.slice(1).map((d, i) => d - impacts[i]);
    expect(new Set(between.map((g) => g.toFixed(3))).size).toBe(between.length);
  });

  // The budget is a floor now: the impact gap may hold a release back, never
  // bring one forward.
  it("spends at least the budgeted stagger and reports the caller's beats", () => {
    const plan = planPileOn(geom(5));
    const { start, stagger } = pileOnBeats(6, 5);
    const delays = plan.throws.map((t) => t.delayMs);
    expect(Math.min(...delays)).toBe(start);
    expect(delays[delays.length - 1]).toBeGreaterThanOrEqual(start + stagger * 4 - 1e-6);
    expect(plan.impactMs).toBe(Math.min(...plan.throws.map((t) => t.delayMs + t.impactMs)));
    expect(plan.endMs).toBe(Math.max(...plan.throws.map((t) => t.delayMs + t.durationMs)));
  });

  it("releases from the thrower's edge, aimed at the target", () => {
    const plan = planPileOn(geom(1));
    // The one thrower sits 360px to the left at the same height, so the
    // release point is exactly its own radius along that line.
    expect(plan.throws[0].originX).toBeCloseTo(40 + 23, 6);
    expect(plan.throws[0].originY).toBeCloseTo(200, 6);
  });

  it("plans nothing when nobody is left to throw", () => {
    const plan = planPileOn(geom(0));
    expect(plan.throws).toHaveLength(0);
    expect(plan.endMs).toBe(0);
  });
});

describe("pile-on reactions", () => {
  it("gives the avatar one reaction per impact, at that impact, with its closing speed", () => {
    const plan = planPileOn(geom(5));
    expect(plan.reactions).toHaveLength(5);
    plan.throws.forEach((t, i) => {
      expect(plan.reactions[i].atMs).toBe(t.delayMs + t.impactMs);
      expect(plan.reactions[i].speed).toBe(t.impactSpeed);
      expect(t.impactSpeed).toBeGreaterThan(0);
    });
  });
});

describe("joinBeats", () => {
  it("leads with the FLIP so the row is open before the fall starts", () => {
    expect(joinBeats(5, 1, false).start).toBe(FLIP_MS);
  });

  it("waits out a reveal rather than dropping under turning cards", () => {
    expect(joinBeats(5, 1, true).start).toBe(revealSettledAt(5) + FLIP_MS);
  });

  it("spends the same stagger budget as every other group animation", () => {
    expect(joinBeats(5, 12, false).stagger).toBe(staggerFor(12));
  });
});

describe("planDropIn", () => {
  const twelve = Array.from({ length: 12 }, (_, i) => `u${i}`);

  it("resolves a dozen joiners inside 420ms plus one drop", () => {
    const plan = planDropIn({ joined: twelve, seatCount: 12, revealed: false });
    expect(plan).toHaveLength(12);
    const first = plan[0].delayMs;
    const longest = Math.max(...plan.map((d) => d.durationMs));
    // A bounded spread, not a fixed per-seat gap: a 110ms stagger would put
    // the twelfth of them on a queue more than a second long.
    expect(Math.max(...plan.map((d) => d.delayMs)) - first).toBeLessThanOrEqual(420);
    expect(Math.max(...plan.map((d) => d.delayMs + d.durationMs)) - first).toBeLessThanOrEqual(
      420 + longest + 0.001,
    );
  });

  it("lands nobody on the same beat, or from the same height", () => {
    const plan = planDropIn({ joined: twelve, seatCount: 12, revealed: false });
    const gaps = plan.slice(1).map((d, i) => d.delayMs - plan[i].delayMs);
    // A fixed gap between every pair reads as a mechanism firing, not as
    // people arriving.
    expect(new Set(gaps.map((g) => g.toFixed(3))).size).toBeGreaterThan(gaps.length - 2);
    expect(new Set(plan.map((d) => d.distancePx.toFixed(3))).size).toBe(plan.length);
    // Deterministic, so the same envelope replans identically.
    expect(planDropIn({ joined: twelve, seatCount: 12, revealed: false })).toEqual(plan);
  });

  it("gives a lone joiner no stagger at all", () => {
    const [only] = planDropIn({ joined: ["dana"], seatCount: 3, revealed: false });
    expect(only).toMatchObject({ userId: "dana", delayMs: FLIP_MS });
    expect(only.durationMs).toBeCloseTo(dropBounce(only.distancePx).durationMs, 10);
    expect(only.distancePx).toBeGreaterThan(DROP_DISTANCE_PX * 0.8);
    expect(only.distancePx).toBeLessThan(DROP_DISTANCE_PX * 1.2);
  });

  it("plans nothing for nobody", () => {
    expect(planDropIn({ joined: [], seatCount: 3, revealed: false })).toEqual([]);
  });
});

describe("planKick", () => {
  const geometry = () => ({
    avatar: { center: { x: 400, y: 120 }, radius: 24 },
    seat: { x: 363, y: 96, width: 74, height: 150 },
    bootRadius: 26,
    bounds: {
      box: { width: 74, height: 150 },
      viewport: { width: 1280, height: 800 },
      offset: { x: 100, y: 200 },
    },
  });

  it("swings in from beside the seat and is rising when it lands", () => {
    const plan = planKick(geometry())!;
    expect(plan).not.toBeNull();
    const m = plan.boot.metrics;
    expect(m.closest).toBeLessThanOrEqual(m.hitRadius);
    expect(m.dip).toBeGreaterThan(0);
    expect(m.riseAfterDip).toBeGreaterThan(0);
    expect(m.startOffsetX).toBeGreaterThanOrEqual(150);
    expect(plan.boot.velocity.x).toBeLessThan(0);
    expect(plan.boot.velocity.y).toBeLessThan(0);
  });

  it("snappy: the seat flinches flat along the kick at contact, unspun, then stretches along its flight", () => {
    const plan = planKick(geometry())!;
    // The boot tip lands at about 1600 * 1.5 px/s and the seat takes 0.95 of it, past the 1200 px/s where
    // squashFor caps at 0.17: flinched twice that, 1 - 0.34 = 0.660 along the kick and 1/0.66 = 1.515 across.
    const [first, second] = plan.launch.frames;
    expect(first.transform).toMatch(/\) rotate\(-?[\d.]+deg\) scale\(0\.660, 1\.515\) rotate\(-?[\d.]+deg\) rotate\(0\.0deg\)$/);
    // In flight still past 1200 px/s, so at the 0.3 cap: 1.300 along and 1/1.3 = 0.769 across.
    expect(second.transform).toContain("scale(1.300, 0.769)");
  });

  it("snappy: the boot swings in 1/1.5 the time, the same arc under 2.25 g", () => {
    // At one g this geometry swings 96.7ms after the 200ms wind-up and sends the seat off at 1540.8 px/s.
    // Scaled, the wind-up is 200 / 1.5 = 133.3ms and the arc 96.7 / 1.5 = 64.5ms (to within the 16ms Euler
    // step), so contact is at about 197.8ms, and the seat leaves 1.5x faster.
    const plan = planKick(geometry())!;
    expect(plan.boot.frames[1].offset * plan.boot.durationMs).toBeCloseTo(133.33, 1);
    expect(Math.abs(plan.impactMs - 197.8)).toBeLessThan(2);
    expect(Math.hypot(plan.velocity.x, plan.velocity.y) / (1540.8 * 1.5)).toBeCloseTo(1, 1);
  });

  it("sends the seat up and to the left, and off the screen", () => {
    const plan = planKick(geometry())!;
    expect(plan.velocity.x).toBeLessThan(0);
    expect(plan.velocity.y).toBeLessThan(0);
    expect(plan.exitMs).toBeGreaterThan(plan.impactMs);
    // It really leaves rather than running out the cap and dissolving.
    expect(plan.launch.frames.every((f) => f.opacity === 1)).toBe(true);
  });

  it("closes the row only once the seat is gone, and tears down after that", () => {
    const plan = planKick(geometry())!;
    expect(plan.exitMs).toBeGreaterThan(plan.impactMs);
    expect(plan.endMs).toBeGreaterThanOrEqual(plan.exitMs + KICK_REFLOW_MS);
  });

  // Observed in a browser: the boot's own animation ended, and because the
  // overlay was not emptied until the SEAT had cleared the viewport the glyph
  // held its last frame, still visible, for the best part of a second.
  it("takes the boot away under its own motion, on its own schedule", () => {
    const plan = planKick(geometry())!;
    // Its lifetime is its own: it is gone long before the seat has left, and
    // is never stretched to the seat's exit.
    expect(plan.bootEndMs).toBeLessThan(plan.exitMs);
    expect(plan.bootEndMs).toBeGreaterThanOrEqual(plan.boot.durationMs);

    // And what it does last is travel. Every one of the closing frames moves
    // the glyph a real distance, so nothing is ever held still and dissolved.
    const at = (f: { transform: string }) => {
      const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(f.transform)!;
      return { x: Number(m[1]), y: Number(m[2]) };
    };
    const tail = plan.boot.frames.slice(-6);
    for (let i = 1; i < tail.length; i++) {
      const a = at(tail[i - 1]);
      const b = at(tail[i]);
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeGreaterThan(6);
    }
    // The fade rides on that travel and finishes with it.
    expect(plan.boot.frames[plan.boot.frames.length - 1].opacity).toBe(0);
  });

  // The other null: every rect is measurable, so the guards above pass, but
  // the arc the geometry implies never reaches the disc inside the swing's
  // window. A caller that cannot swing must draw nothing.
  it("is null for a valid seat the swing cannot reach", () => {
    const g = geometry();
    // A huge avatar puts the boot's rest spot proportionally further out, and
    // the pendulum it hangs off is too long to cross in time.
    const plan = planKick({ ...g, avatar: { center: { x: 400, y: 120 }, radius: 400 } });
    expect(plan).toBeNull();
  });

  it("is null for geometry there is nothing to swing at", () => {
    // What an unmeasurable seat actually looks like: every rect zero, which is
    // also every rect a test environment with no layout returns.
    const g = geometry();
    expect(planKick({ ...g, avatar: { ...g.avatar, radius: 0 } })).toBeNull();
    expect(planKick({ ...g, bootRadius: 0 })).toBeNull();
    expect(planKick({ ...g, seat: { ...g.seat, width: 0, height: 0 } })).toBeNull();
  });
});

describe("flipPlan", () => {
  // Five seats, facilitator in seat 1: nearest first (2, then 0, then 3, then 4),
  // ties broken clockwise. Starts are the stagger 70 * [_, .85, .9, 1.15, 1.2]
  // summed (60, 63, 81, 84); paces are 300 * [1, 1.15, .85, 1.1, .88].
  it("turns out from the facilitator, nearest first, ties clockwise", () => {
    expect(flipPlan(5, 1)).toEqual({ start: [123, 0, 60, 204, 288], ms: [255, 300, 345, 330, 264] });
  });
});

describe("fadeInRamp", () => {
  it("is fully opaque by the last frame of a short drop", () => {
    // Seven frames ramp over six: (i/6)^2.
    expect(fadeInRamp(7).map((x) => +x.toFixed(4))).toEqual([0, 0.0278, 0.1111, 0.25, 0.4444, 0.6944, 1]);
  });

  it("eases open over ten frames on a long drop, then holds", () => {
    const f = fadeInRamp(14);
    expect(f.slice(0, 3).map((x) => +x.toFixed(2))).toEqual([0, 0.01, 0.04]);
    expect(f[9]).toBeCloseTo(0.81);
    expect(f.slice(10)).toEqual([1, 1, 1, 1]);
  });
});

describe("leaveDelays", () => {
  it("jitters each piece inside its 50ms slot and keeps the last on its beat", () => {
    const d = leaveDelays(7, 50);
    expect(d[6]).toBe(300);
    d.slice(0, 6).forEach((ms, i) => {
      expect(ms).toBeGreaterThanOrEqual(i * 50);
      expect(ms).toBeLessThanOrEqual(i * 50 + 42.5);
    });
    // Not a metronome: some piece is off the 50ms grid.
    expect(d.some((ms) => ms % 50 !== 0)).toBe(true);
  });

  it("starts a lone piece at once", () => {
    expect(leaveDelays(1, 50)).toEqual([0]);
  });
});
