/**
 * Thrown and self emotes: one continuous simulation per disc, from release to
 * the end of its life. Every disc is a point with position, velocity, angle
 * and spin in stage space, advanced by one fixed 60Hz step. Flight, bounce,
 * rest, roll-off and the fall are the same state under different forces; no
 * phase re-seeds position, velocity or angle, so nothing jumps and nothing
 * fades mid-air. Units are px and px per 16.7ms frame.
 *
 * DOM-free: the stage measures heads and paints discs.
 */
export const THROW_DT = 1000 / 60;
export const THROW_G = 0.45;
export const DISC = 38;
/** Center spacing of a column of discs on one head. */
export const COLUMN_GAP = 22;
export const MAX_COLUMN = 3;
/** How long a disc rests on a head before it tips off, give or take 15% so a column never drains on a beat. */
export const THROW_HOLD_MS = 1100;
/** Reduced motion: shown whole in its slot, held, then gone. */
export const STILL_HOLD_MS = 1800;
const ABOVE = 2;
/** Seat dish radius, Coulomb friction, rolling resistance per frame. */
const RD = 60, MU = 0.9, RES = 0.9;
const E2 = 0.3, SLEEP_V = 1.2, TOP = 1.5;
/** How much of a rolling support's sideways velocity a disc on it picks up per frame. */
const CARRY = 0.08;
const RAD = 180 / Math.PI;

/**
 * A head in stage space: center, radius, `w` (twice the x of the table's
 * middle), the y the fall is clipped at, the y flight is clipped at, how many
 * discs its column holds, and the side clips a resting disc's center keeps inside.
 */
export type Head = { cx: number; cy: number; r: number; w: number; fall: number; top?: number; cap?: number; xmin?: number; xmax?: number };

export type ThrowEvent = { id: string; from: string; to: string; emote: string };

export type Disc = ThrowEvent & {
  seq: number;
  head: Head;
  /** "wait": queued behind a full column, not yet thrown or shown. */
  mode: "air" | "roll" | "free" | "still" | "wait";
  x: number; y: number; vx: number; vy: number; ang: number; va: number; sc: number;
  /** Opacity: 1 except on the reduced-motion path. */
  op: number;
  n: number;
  landed: boolean;
  asleep: boolean;
  slide: boolean;
  sleepN: number;
  wantLeave: boolean;
  contact: boolean;
  dead: boolean;
  /** First contact: speed and sideways velocity, for squash and the ring. */
  hit: { speed: number; vx: number } | null;
  th: number; w: number;
  stillAge: number;
  /** A queued disc's launch, run once its column has room. */
  launch: { from: Head; how: "fly" | "place"; rnd: () => number } | null;
  /** This disc's rest before it tips, in ms. */
  hold: number;
  /** Position and angle before the last step, to paint between steps. */
  px: number; py: number; pa: number;
};

export type World = { discs: Disc[]; seq: number };

export const createWorld = (): World => ({ discs: [], seq: 0 });

/** Radius of the circle a disc's center rolls on around a head. */
const rollR = (h: Head) => h.r + DISC / 2 + ABOVE;
const headTop = (h: Head) => h.cy - rollR(h);
/** A seat is a shallow dish: gravity along its slope pulls a disc to the middle. */
const dish = (sy: number, sx: number, x: number) => sy - Math.min(Math.abs(x - sx), DISC) ** 2 / (2 * RD);

/**
 * The disc under this one: on the column (landed or still in the air: a disc
 * hits the one below it even mid-flight), overlapping by geometry, and below
 * the disc's previous position.
 */
function belowOf(world: World, b: Disc, ref = b.y): Disc | null {
  let best: Disc | null = null;
  for (const o of world.discs) {
    if (o !== b && o.to === b.to && (o.mode === "air" || o.mode === "roll") && !o.dead && o.seq < b.seq
      && Math.abs(o.x - b.x) < DISC * 0.9 && o.y - COLUMN_GAP >= ref - 2 && (!best || o.seq > best.seq)) best = o;
  }
  return best;
}

/** What a disc sits on. A leaving disc is a flat seat that carries the ones above down its curve until they part. */
function support(world: World, b: Disc, ref?: number) {
  const u = belowOf(world, b, ref);
  return u ? { u, sy: u.y - COLUMN_GAP, sx: u.mode === "roll" ? b.x : u.x } : { u: null, sy: headTop(b.head), sx: b.head.cx };
}

/** Damped torque toward upright: no snap. */
function settle(b: Disc) {
  b.va += -0.012 * b.ang - 0.14 * b.va;
  b.ang += b.va;
  if (Math.abs(b.ang) < 0.04 && Math.abs(b.va) < 0.04) { b.ang = 0; b.va = 0; }
}

function startRoll(b: Disc) {
  const h = b.head, R = rollR(h), dx = b.x - h.cx;
  // Tips toward the middle of the table, where there is room: never out past the side rail.
  const dir = h.cx < h.w / 2 ? 1 : -1;
  b.th = Math.asin(Math.max(-0.98, Math.min(0.98, dx / R)));
  // A nudge of about 1px a frame, or the speed it already has that way: it moves at once, it is not thrown.
  b.w = (dir * Math.max(0.9, dir * b.vx)) / R;
  b.mode = "roll"; b.slide = false; b.asleep = false;
}

function stepDisc(world: World, b: Disc) {
  if (b.dead) return;
  b.px = b.x; b.py = b.y; b.pa = b.ang;
  if (b.mode === "wait") return;
  if (b.mode === "still") {
    if (b.wantLeave || (b.stillAge += THROW_DT) >= STILL_HOLD_MS) b.dead = true;
    return;
  }
  b.contact = false;
  b.n++;
  b.sc = Math.min(1, 0.5 + b.n / 7);
  const h = b.head;
  if (b.mode === "free") {
    b.vy += THROW_G; b.x += b.vx; b.y += b.vy; b.ang += b.va;
    // Gone only once its highest paint (py: paints run py to y) is wholly behind the rail.
    if (b.py > h.fall + DISC / 2) b.dead = true;
    return;
  }
  if (b.mode === "roll") {
    const R = rollR(h);
    if (THROW_G * Math.cos(b.th) <= R * b.w * b.w) {
      // The contact force reaches zero: it leaves along the tangent with the velocity it has.
      b.mode = "free"; b.vx = R * b.w * Math.cos(b.th); b.vy = R * b.w * Math.sin(b.th);
      b.vy += THROW_G; b.x += b.vx; b.y += b.vy; b.ang += b.va;
      return;
    }
    b.w += (THROW_G / R) * Math.sin(b.th); b.th += b.w;
    const nx = h.cx + R * Math.sin(b.th), ny = h.cy - R * Math.cos(b.th);
    b.vx = nx - b.x; b.vy = ny - b.y; b.x = nx; b.y = ny;
    b.va = b.w * RAD * (1 + h.r / (DISC / 2)); // rolling without slipping
    b.ang += b.va;
    return;
  }
  if (b.asleep || b.slide) {
    const s = support(world, b);
    // Friction with a support rolling away carries this disc along with it;
    // off the middle the dish pulls it home; at rest it stays put.
    const carried = s.u?.mode === "roll";
    const vx = carried ? b.vx + (s.u!.x - s.u!.px - b.vx) * CARRY : b.slide ? (b.vx - (THROW_G / RD) * (b.x - s.sx)) * RES : 0;
    const fl = dish(s.sy, s.sx, b.x + vx);
    // In contact only while the floor is no lower than free fall would take
    // it: a floor dropping away faster lets go, and the disc falls from here.
    if (b.y + b.vy + THROW_G >= fl - 0.05) {
      b.vx = vx; b.x += vx; rail(b);
      b.vy = fl - b.y; b.y = fl; b.contact = true; settle(b);
      const mid = Math.abs(b.x - s.sx) < TOP + 0.5;
      if (b.asleep) b.sleepN++;
      if (carried) return;
      if (!mid) { b.asleep = false; b.slide = true; return; }
      if (b.slide && Math.abs(b.vx) < 0.12) { b.slide = false; b.asleep = true; b.vx = 0; }
      if (b.asleep) b.vx = 0;
      // On the head itself, in the middle: told to leave, or held long enough, it tips.
      if (!s.u && (b.wantLeave || (b.asleep && b.sleepN * THROW_DT >= b.hold))) startRoll(b);
      return;
    }
    b.asleep = false; b.slide = false;
  }
  const py = b.y;
  b.vy += THROW_G; b.x += b.vx; b.y += b.vy; b.ang += b.va;
  const s = support(world, b, py), fl = dish(s.sy, s.sx, b.x);
  // Impacts are relative to the contact surface's own motion.
  const fv = s.u?.landed ? s.u.y - s.u.py : 0;
  // Whether this disc came down onto the top of the one below (where it is now or sat last tick), not into its side.
  const u = s.u, rx = (x: number) => (u!.mode === "roll" ? b.px : x);
  const over = !u || py <= dish(u.y - COLUMN_GAP, rx(u.x), b.px) + 2 || py <= dish(u.py - COLUMN_GAP, rx(u.px), b.px) + 2;
  if (!over && b.y >= fl && b.vy > fv) {
    // It met a disc's side, well under its lip, not its top: it glances off sideways, never lifted onto it.
    b.x -= b.vx; b.vx *= -E2; b.contact = true;
  } else if (b.y >= fl && b.vy > fv) {
    const vn = b.vy - fv;
    b.y = fl; b.contact = true;
    if (!b.landed) { b.landed = true; b.hit = { speed: vn, vx: b.vx }; }
    b.vy = fv - vn * E2;
    const fr = MU * (1 + E2) * vn; // Coulomb: at most mu times the normal impulse
    b.vx = Math.sign(b.vx) * Math.max(0, Math.abs(b.vx) - fr); b.va *= 0.8;
    if (vn * E2 < SLEEP_V) { b.vy = fv; b.slide = true; }
  }
  if (b.contact) settle(b);
  if (b.landed) rail(b);
}

/** Resting on the table, the side rail stops it: it never slides out of sight. */
function rail(b: Disc) {
  const lo = (b.head.xmin ?? -Infinity) + DISC / 2, hi = (b.head.xmax ?? Infinity) - DISC / 2;
  if (b.x < lo || b.x > hi) { b.x = Math.max(lo, Math.min(hi, b.x)); b.vx = 0; }
}

/** One 60Hz frame for every disc; the dead are dropped. */
/**
 * Runs the fixed 60Hz steps a frame owes (a stalled tab catches up at most 3)
 * and returns how far the clock sits into the next step, 0 to 1: paint at
 * that point between the last two steps, so a display rate that is not 60Hz
 * never shows a frame with no movement.
 */
export function advance(world: World, clock: { last: number; acc: number }, now: number) {
  clock.acc = Math.min(clock.acc + (clock.last ? now - clock.last : THROW_DT), THROW_DT * 3);
  clock.last = now;
  for (; clock.acc >= THROW_DT; clock.acc -= THROW_DT) stepWorld(world);
  return clock.acc / THROW_DT;
}

/** Where to paint a disc `a` of the way from its last step to the next. */
export const paintAt = (d: Disc, a: number) => ({ x: d.px + (d.x - d.px) * a, y: d.py + (d.y - d.py) * a, ang: d.pa + (d.ang - d.pa) * a });

export function stepWorld(world: World) {
  // A queued disc is thrown once its column, counting a leaver still on the head, has room.
  for (const b of world.discs) if (b.mode === "wait" && onHead(world, b.to) < (b.head.cap ?? MAX_COLUMN)) launch(world, b);
  for (const b of world.discs) stepDisc(world, b);
  // Two that came down side by side on one seat: the newer is pushed up, a
  // little a frame, until it rides the older; never more than 2px a frame.
  for (const b of world.discs) {
    if (!b.landed || b.mode !== "air") continue;
    for (const o of world.discs) {
      if (o === b || o.to !== b.to || o.seq > b.seq || !o.landed || o.mode !== "air") continue;
      const gap = COLUMN_GAP - 1 - Math.hypot(o.x - b.x, o.y - b.y);
      // It keeps the velocity it is pushed at, so it carries on from there when released.
      if (gap > 0 && b.y > o.y - COLUMN_GAP) { const up = Math.min(2, gap + 0.5); b.y -= up; b.vy = -up; b.asleep = false; b.slide = false; }
    }
  }
  world.discs = world.discs.filter((b) => !b.dead);
}

const inColumn = (b: Disc) => !b.dead && b.mode !== "free" && !b.wantLeave;
/** Discs thrown at `to` that are on or over its head: flying, resting or rolling off. */
const onHead = (world: World, to: string) => world.discs.filter((d) => d.to === to && !d.dead && (d.mode === "air" || d.mode === "roll")).length;
export const columnOf = (world: World, to: string) => world.discs.filter((b) => b.to === to && inColumn(b)).sort((a, b) => a.seq - b.seq);

/** The rest y of slot `n` (0 is on the head) for a disc at `x`. */
export const restY = (head: Head, n: number, x = head.cx) => dish(headTop(head), head.cx, x) - COLUMN_GAP * n;

/**
 * Starts a disc's life. `from` is the thrower's head (the target's for a self
 * emote). `how`: "fly" arcs from the thrower; "place" sets it landed and
 * asleep in its slot, to hold and roll off like any other (Calm for a throw
 * not involving you, or past the flight cap); "still" is reduced motion,
 * shown whole in its slot and then gone. A full column makes its oldest
 * disc let go, and a disc that would overfill it waits until it has gone.
 */
export function addDisc(world: World, ev: ThrowEvent, head: Head, from: Head, how: "fly" | "place" | "still", rnd: () => number = Math.random): Disc {
  const col = columnOf(world, ev.to);
  if (col.length >= (head.cap ?? MAX_COLUMN)) col[0].wantLeave = true;
  const b: Disc = {
    ...ev, seq: ++world.seq, head, mode: "air", x: from.cx, y: from.cy, vx: 0, vy: 0, ang: 0, va: 0, sc: 0.5, op: 1, n: 0,
    landed: false, asleep: false, slide: false, sleepN: 0, wantLeave: false, contact: false, dead: false, hit: null,
    th: 0, w: 0, stillAge: 0, launch: null, hold: THROW_HOLD_MS, px: 0, py: 0, pa: 0,
  };
  if (how === "still") {
    const jx = (rnd() - 0.5) * 3, n = columnOf(world, ev.to).length;
    Object.assign(b, { mode: "still", x: head.cx + jx, y: restY(head, n, head.cx + jx), sc: 1 });
    b.hold = THROW_HOLD_MS * (0.85 + rnd() * 0.3);
  } else {
    b.launch = { from, how, rnd };
    // Never more on a head than its column holds: the rest wait their turn, unseen.
    if (onHead(world, ev.to) >= (head.cap ?? MAX_COLUMN)) Object.assign(b, { mode: "wait", op: 0 });
    else launch(world, b);
  }
  b.px = b.x; b.py = b.y; b.pa = b.ang;
  world.discs.push(b);
  return b;
}

/** Throws or places a disc on the column as it stands now. */
function launch(world: World, b: Disc) {
  const { from, how, rnd } = b.launch!, head = b.head;
  const now = columnOf(world, b.to).filter((d) => d !== b && d.mode !== "wait"), air = now.filter((d) => !d.landed);
  // A placed disc settles under any still in the air, so they land on it, not through it.
  if (how === "place" && air.length > 0) b.seq = air[0].seq - 1 + b.seq / 1e9;
  // Aimed over every disc still on the head, a leaver that has not gone included.
  const there = world.discs.filter((d) => d !== b && d.to === b.to && !d.dead && (d.mode === "air" || d.mode === "roll"));
  const n = there.length, jx = (rnd() - 0.5) * 3;
  // Placed on whatever has landed, at its real height, not at a slot index.
  const top = Math.min(...there.filter((d) => d.landed).map((d) => d.y - COLUMN_GAP));
  b.mode = "air"; b.op = 1;
  if (how === "fly") Object.assign(b, flightFor(from, head, b.from === b.to, n, jx, rnd));
  else Object.assign(b, { x: head.cx + jx, y: top < Infinity ? top : restY(head, n, head.cx + jx), sc: 1, landed: true, asleep: true });
  b.hold = THROW_HOLD_MS * (0.85 + rnd() * 0.3);
  b.px = b.x; b.py = b.y; b.pa = b.ang;
}

/** Launch velocity solved so the arc reaches the top of the target's column. */
function flightFor(a: Head, hd: Head, self: boolean, n: number, jx: number, rnd: () => number) {
  const tx = (self ? a.cx + (rnd() - 0.5) * 20 : hd.cx) + jx, ty = dish(headTop(hd), hd.cx, tx) - COLUMN_GAP * n;
  const x0 = a.cx, y0 = self ? a.cy - a.r * 0.2 : a.cy - a.r * 0.55;
  const dx = tx - x0, dy = ty - y0, dist = Math.hypot(dx, dy);
  let N = Math.round(Math.max(34, Math.min(54, 28 + dist * 0.055)) * (0.92 + rnd() * 0.16)), vy0 = 0, ok = false;
  // Keep the apex under the clip (the felt's top): fewer frames means a flatter arc.
  const ceil = Math.max(a.top ?? 0, hd.top ?? 0) + DISC / 2 + 6;
  for (; N >= 22; N--) {
    vy0 = (dy - (THROW_G * N * (N + 1)) / 2) / N;
    if (y0 - (vy0 * vy0) / (2 * THROW_G) >= ceil) { ok = true; break; }
  }
  if (!ok) { N = 22; vy0 = (dy - (THROW_G * N * (N + 1)) / 2) / N; }
  return { x: x0, y: y0, vx: dx / N, vy: vy0, ang: (rnd() - 0.5) * 12, va: (dx < 0 ? -1 : 1) * (1 + rnd() * 1.6) };
}

/** Squash on first contact: amount from the impact speed. */
export const squashFor = (speed: number) => Math.max(0.06, Math.min(0.17, speed * 0.012));
