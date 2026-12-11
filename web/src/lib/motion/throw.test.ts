import { describe, expect, it } from "vitest";
import { addDisc, columnOf, createWorld, stepWorld, type Disc, type Head, type World } from "./throw";

function mulberry(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Head radius 24: a disc's center rests 24 + 19 + 2 = 45px above the head's
// center, so slot 0 rests at y 155, slot 1 at 133, slot 2 at 111.
const meghan: Head = { cx: 300, cy: 200, r: 24, w: 800, fall: 330 };
const kyle: Head = { cx: 120, cy: 210, r: 24, w: 800, fall: 330 };
const ev = (id: string, from: string, to: string) => ({ id, from, to, emote: "heart" });

type Row = { f: number; id: string; x: number; y: number; ang: number; contact: boolean; op: number; mode: Disc["mode"] };

/** Steps the world, logging every disc each frame, plus the minimum center distance between landed discs on one head. */
function run(world: World, frames: number, at: Record<number, () => void> = {}) {
  const rows: Row[] = [];
  let minPair = Infinity;
  for (let f = 0; f < frames; f++) {
    at[f]?.();
    stepWorld(world);
    const landed = world.discs.filter((d) => d.landed && d.mode !== "free");
    for (let i = 0; i < landed.length; i++) for (let j = i + 1; j < landed.length; j++) {
      if (landed[i].to === landed[j].to) minPair = Math.min(minPair, Math.hypot(landed[i].x - landed[j].x, landed[i].y - landed[j].y));
    }
    for (const d of world.discs) rows.push({ f, id: d.id, x: d.x, y: d.y, ang: d.ang, contact: d.contact, op: d.op, mode: d.mode });
  }
  return { rows, minPair };
}

/**
 * The mock's jump detector: a position jump, or a velocity or rotation change
 * without a contact. A bounce is clamped to the floor on its contact frame and
 * rebounds on the next, so a rebound faster than that clamped step is not a
 * jump: the frame after a contact is exempt from the position check too.
 */
function flags(rows: Row[]) {
  const by: Record<string, Row[]> = {};
  for (const r of rows) (by[r.id] ??= []).push(r);
  const out: string[] = [];
  for (const id in by) {
    const a = by[id];
    for (let i = 3; i < a.length; i++) {
      if (a[i].mode === "still") continue;
      const vx0 = a[i - 1].x - a[i - 2].x, vy0 = a[i - 1].y - a[i - 2].y, vx1 = a[i].x - a[i - 1].x, vy1 = a[i].y - a[i - 1].y;
      const sp0 = Math.hypot(vx0, vy0), sp1 = Math.hypot(vx1, vy1), dv = Math.hypot(vx1 - vx0, vy1 - vy0);
      const bounce = a[i].contact || a[i - 1].contact;
      if (!a[i - 1].contact && sp1 > sp0 + 1) out.push(`${id}@${a[i].f} jump`);
      if (!bounce && dv > 1.5) out.push(`${id}@${a[i].f} velocity`);
      if (!bounce && Math.abs(a[i].ang - a[i - 1].ang - (a[i - 1].ang - a[i - 2].ang)) > 3) out.push(`${id}@${a[i].f} rotation`);
    }
  }
  return out;
}

describe("throw engine", () => {
  it("lands where it hits and rests centered on the head, without sliding off", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, false, mulberry(1142));
    const { rows } = run(world, 60);
    expect(d.landed).toBe(true);
    expect(d.asleep).toBe(true);
    expect(Math.abs(d.x - 300)).toBeLessThan(1.5);
    expect(d.y).toBeCloseTo(155, 1);
    expect(flags(rows)).toEqual([]);
  });

  it("stacks a column of three centered on the head", () => {
    const world = createWorld();
    const rnd = mulberry(7);
    const [a, b, c] = [0, 1, 2].map((i) => addDisc(world, ev(`s${i}`, "kyle", "meghan"), meghan, kyle, false, rnd));
    run(world, 55);
    expect(columnOf(world, "meghan").map((d) => d.id)).toEqual(["s0", "s1", "s2"]);
    for (const [d, y] of [[a, 155], [b, 133], [c, 111]] as const) {
      expect(Math.abs(d.x - 300)).toBeLessThan(3);
      expect(Math.abs(d.y - y)).toBeLessThan(0.1);
    }
  });

  it("a fourth arrival makes the oldest tip off; the others ride down and never overlap", () => {
    const world = createWorld();
    const rnd = mulberry(1142);
    const throwAt = (i: number) => () => { addDisc(world, ev(`d${i}`, i === 1 ? "meghan" : "kyle", "meghan"), meghan, i === 1 ? meghan : kyle, false, rnd); };
    // One every 500ms (30 frames), as the mock's "four reach Meghan".
    const { rows, minPair } = run(world, 420, { 0: throwAt(0), 30: throwAt(1), 60: throwAt(2), 90: throwAt(3) });
    // The designed spacing is 22px; the mock's verified trace measured 22.0.
    expect(minPair).toBeGreaterThanOrEqual(21);
    expect(flags(rows)).toEqual([]);
    // The oldest left by rolling and falling, never by fading.
    const d0 = rows.filter((r) => r.id === "d0");
    expect(d0.some((r) => r.mode === "roll")).toBe(true);
    expect(d0.every((r) => r.op === 1)).toBe(true);
    // At no frame do more than three rest on the head.
    const perFrame: Record<number, number> = {};
    for (const r of rows) if (r.mode === "air" && Math.abs(r.x - 300) < 3 && r.y <= 156) perFrame[r.f] = (perFrame[r.f] ?? 0) + 1;
    expect(Math.max(...Object.values(perFrame))).toBeLessThanOrEqual(3);
  });

  it("the tip nudge moves about 0.9px on its first roll frame", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, false, mulberry(3));
    for (let f = 0; f < 300 && d.mode !== "roll"; f++) stepWorld(world);
    expect(d.mode).toBe("roll");
    const before = { x: d.x, y: d.y };
    stepWorld(world);
    // th0 ~ 0 on a centered disc, w = 0.9 / 45 = 0.02 rad, so the first step is 45 * sin(0.02) ~ 0.9px.
    expect(Math.hypot(d.x - before.x, d.y - before.y)).toBeGreaterThan(0.85);
    expect(Math.hypot(d.x - before.x, d.y - before.y)).toBeLessThan(1.0);
  });

  it("falls behind the rail and is removed only once wholly past the clip", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, false, mulberry(5));
    let lastY = 0;
    for (let f = 0; f < 600 && !d.dead; f++) { lastY = d.y; stepWorld(world); }
    expect(d.dead).toBe(true);
    // fall 330 plus half a disc: 349. The last frame it was drawn it had not yet cleared it.
    expect(lastY).toBeLessThanOrEqual(349);
    expect(d.y).toBeGreaterThan(349);
    expect(world.discs).toHaveLength(0);
  });

  it("reduced motion: placed in its slot, no travel, fades in 140ms and out 90ms after 1.8s", () => {
    const world = createWorld();
    const d = addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, true, () => 0.5);
    expect(d.x).toBe(300);
    expect(d.y).toBe(155);
    expect(d.op).toBe(0);
    const { rows } = run(world, 120);
    expect(new Set(rows.map((r) => `${r.x},${r.y}`)).size).toBe(1);
    // 140ms is 8.4 frames: fully in at frame 9 (index 8).
    expect(rows[7].op).toBeLessThan(1);
    expect(rows[8].op).toBe(1);
    // Out starts at 1800ms (frame 108) and takes 90ms (5.4 frames).
    expect(rows[107].op).toBe(1);
    expect(rows.length).toBe(113);
    expect(d.dead).toBe(true);
  });

  it("reduced motion takes the slot above a resting disc", () => {
    const world = createWorld();
    addDisc(world, ev("a", "kyle", "meghan"), meghan, kyle, true, () => 0.5);
    const b = addDisc(world, ev("b", "kyle", "meghan"), meghan, kyle, true, () => 0.5);
    expect(b.y).toBe(133);
  });
});
