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
/** How long a disc rests on a head before it tips off. */
export const THROW_HOLD_MS = 1100;
/** Reduced motion: placed in its slot, faded in, held, faded out. */
export const STILL_HOLD_MS = 1800;
export const STILL_IN_MS = 140;
export const STILL_OUT_MS = 90;
const ABOVE = 2;
/** Seat dish radius, Coulomb friction, rolling resistance per frame. */
const RD = 60, MU = 0.9, RES = 0.9;
const E2 = 0.3, SLEEP_V = 1.2, TOP = 1.5;
const RAD = 180 / Math.PI;

/** A head in stage space: center, radius, stage width, and the y the fall is clipped at. */
export type Head = { cx: number; cy: number; r: number; w: number; fall: number };

export type ThrowEvent = { id: string; from: string; to: string; emote: string };

export type Disc = ThrowEvent & {
  seq: number;
  head: Head;
  mode: "air" | "roll" | "free" | "still";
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
  stillOut: number;
};

export type World = { discs: Disc[]; seq: number };

export const createWorld = (): World => ({ discs: [], seq: 0 });

/** Radius of the circle a disc's center rolls on around a head. */
const rollR = (h: Head) => h.r + DISC / 2 + ABOVE;
const headTop = (h: Head) => h.cy - rollR(h);
/** A seat is a shallow dish: gravity along its slope pulls a disc to the middle. */
const dish = (sy: number, sx: number, x: number) => sy - Math.min(Math.abs(x - sx), DISC) ** 2 / (2 * RD);

/**
 * The disc under this one: landed, not leaving off the column, overlapping by
 * geometry, and below the disc's previous position.
 */
function belowOf(world: World, b: Disc, ref = b.y): Disc | null {
  let best: Disc | null = null;
  for (const o of world.discs) {
    if (o !== b && o.to === b.to && o.mode !== "still" && o.landed && o.mode !== "free" && !o.dead && o.seq < b.seq
      && Math.abs(o.x - b.x) < DISC * 0.9 && o.y - COLUMN_GAP >= ref - 2 && (!best || o.seq > best.seq)) best = o;
  }
  return best;
}

/** What a disc sits on. A leaving disc is a flat seat that carries the ones above down its curve until they part. */
function support(world: World, b: Disc, ref?: number) {
  const u = belowOf(world, b, ref);
  return u ? { u, sy: u.y - COLUMN_GAP, sx: u.mode === "roll" ? b.x : u.x } : { u: null, sy: headTop(b.head), sx: b.head.cx };
}

const floorOf = (world: World, b: Disc, ref?: number) => {
  const s = support(world, b, ref);
  return dish(s.sy, s.sx, b.x);
};

/** Damped torque toward upright: no snap. */
function settle(b: Disc) {
  b.va += -0.012 * b.ang - 0.14 * b.va;
  b.ang += b.va;
  if (Math.abs(b.ang) < 0.04 && Math.abs(b.va) < 0.04) { b.ang = 0; b.va = 0; }
}

function startRoll(b: Disc) {
  const h = b.head, R = rollR(h), dx = b.x - h.cx;
  // Tips toward the middle of the table, where there is room.
  const dir = Math.abs(dx) > 1 ? Math.sign(dx) : h.cx < h.w / 2 ? 1 : -1;
  b.th = Math.asin(Math.max(-0.98, Math.min(0.98, dx / R)));
  // A nudge of about 1px a frame: it moves at once, it is not thrown.
  b.w = (dir * 0.9) / R;
  b.mode = "roll"; b.slide = false; b.asleep = false;
}

function stepDisc(world: World, b: Disc) {
  if (b.dead) return;
  if (b.mode === "still") {
    const age = (b.stillAge += THROW_DT);
    if (!b.stillOut) {
      b.op = Math.min(1, age / STILL_IN_MS);
      if (b.wantLeave || age >= STILL_HOLD_MS) b.stillOut = age;
    } else {
      b.op = Math.max(0, 1 - (age - b.stillOut) / STILL_OUT_MS);
      if (b.op <= 0) b.dead = true;
    }
    return;
  }
  b.contact = false;
  b.n++;
  b.sc = Math.min(1, 0.5 + b.n / 7);
  const h = b.head;
  if (b.mode === "free") {
    b.vy += THROW_G; b.x += b.vx; b.y += b.vy; b.ang += b.va;
    if (b.y > h.fall + DISC / 2) b.dead = true; // wholly behind the rail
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
  if (b.asleep) {
    const fl = floorOf(world, b);
    if (fl - b.y <= 1.5) {
      b.vy = fl - b.y; b.y = fl; b.vx = 0; settle(b); b.sleepN++;
      const s = support(world, b);
      if (!s.u && (b.wantLeave || b.sleepN * THROW_DT >= THROW_HOLD_MS)) startRoll(b);
      else if (Math.abs(b.x - s.sx) >= TOP + 0.5) { b.asleep = false; b.slide = true; }
      return;
    }
    b.asleep = false; b.slide = false; // the floor went away: fall from exactly here
  }
  const py = b.y;
  if (b.slide) {
    const s = support(world, b, py);
    if (dish(s.sy, s.sx, b.x) - b.y > 1.5) b.slide = false;
    else {
      b.vx = (b.vx - (THROW_G / RD) * (b.x - s.sx)) * RES; b.x += b.vx;
      const fl = dish(s.sy, s.sx, b.x), prevY = b.y;
      b.y = fl; b.vy = fl - prevY; b.contact = true; settle(b);
      if (Math.abs(b.x - s.sx) < TOP && Math.abs(b.vx) < 0.12) { b.slide = false; b.asleep = true; b.vx = 0; b.vy = 0; }
      return;
    }
  }
  b.vy += THROW_G; b.x += b.vx; b.y += b.vy; b.ang += b.va;
  const fl = floorOf(world, b, py);
  if (b.y >= fl && b.vy > 0) {
    const vn = b.vy;
    b.y = fl; b.contact = true;
    if (!b.landed) { b.landed = true; b.hit = { speed: vn, vx: b.vx }; }
    b.vy = -vn * E2;
    const fr = MU * (1 + E2) * vn; // Coulomb: at most mu times the normal impulse
    b.vx = Math.sign(b.vx) * Math.max(0, Math.abs(b.vx) - fr); b.va *= 0.8;
    if (Math.abs(b.vy) < SLEEP_V) { b.vy = 0; b.slide = true; }
  }
  if (b.contact) settle(b);
}

/** One 60Hz frame for every disc; the dead are dropped. */
export function stepWorld(world: World) {
  for (const b of world.discs) stepDisc(world, b);
  world.discs = world.discs.filter((b) => !b.dead);
}

const inColumn = (b: Disc) => !b.dead && b.mode !== "free" && !b.wantLeave && !b.stillOut;
export const columnOf = (world: World, to: string) => world.discs.filter((b) => b.to === to && inColumn(b)).sort((a, b) => a.seq - b.seq);

/** The rest y of slot `n` (0 is on the head) for a disc at `x`. */
export const restY = (head: Head, n: number, x = head.cx) => dish(headTop(head), head.cx, x) - COLUMN_GAP * n;

/**
 * Starts a disc's life. `from` is the thrower's head (the target's for a self
 * emote); `still` places it at rest in its slot with no flight (reduced
 * motion, or Calm for a throw not involving you). A full column makes its
 * oldest disc let go.
 */
export function addDisc(world: World, ev: ThrowEvent, head: Head, from: Head, still: boolean, rnd: () => number = Math.random): Disc {
  const col = columnOf(world, ev.to);
  if (col.length >= MAX_COLUMN) col[0].wantLeave = true;
  const n = columnOf(world, ev.to).length, jx = (rnd() - 0.5) * 3;
  const b: Disc = {
    ...ev, seq: ++world.seq, head, mode: "air", x: 0, y: 0, vx: 0, vy: 0, ang: 0, va: 0, sc: 0.5, op: 1, n: 0,
    landed: false, asleep: false, slide: false, sleepN: 0, wantLeave: false, contact: false, dead: false, hit: null,
    th: 0, w: 0, stillAge: 0, stillOut: 0,
  };
  if (still) {
    Object.assign(b, { mode: "still", x: head.cx + jx, y: restY(head, n, head.cx + jx), sc: 1, op: 0 });
  } else {
    Object.assign(b, flightFor(from, head, ev.from === ev.to, n, jx, rnd));
  }
  world.discs.push(b);
  return b;
}

/** Launch velocity solved so the arc reaches the top of the target's column. */
function flightFor(a: Head, hd: Head, self: boolean, n: number, jx: number, rnd: () => number) {
  const tx = (self ? a.cx + (rnd() - 0.5) * 20 : hd.cx) + jx, ty = dish(headTop(hd), hd.cx, tx) - COLUMN_GAP * n;
  const x0 = a.cx, y0 = self ? a.cy - a.r * 0.2 : a.cy - a.r * 0.55;
  const dx = tx - x0, dy = ty - y0, dist = Math.hypot(dx, dy);
  let N = Math.round(Math.max(34, Math.min(54, 28 + dist * 0.055)) * (0.92 + rnd() * 0.16)), vy0 = 0, ok = false;
  // Keep the apex inside the stage: fewer frames means a flatter arc.
  for (; N >= 22; N--) {
    vy0 = (dy - (THROW_G * N * (N + 1)) / 2) / N;
    if (y0 - (vy0 * vy0) / (2 * THROW_G) >= DISC / 2 + 6) { ok = true; break; }
  }
  if (!ok) { N = 22; vy0 = (dy - (THROW_G * N * (N + 1)) / 2) / N; }
  return { x: x0, y: y0, vx: dx / N, vy: vy0, ang: (rnd() - 0.5) * 12, va: (dx < 0 ? -1 : 1) * (1 + rnd() * 1.6) };
}

/** Squash on first contact: amount from the impact speed. */
export const squashFor = (speed: number) => Math.max(0.06, Math.min(0.17, speed * 0.012));
