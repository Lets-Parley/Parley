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
 * discs its column holds, the side clips a resting disc's center keeps inside,
 * and `sky`, the lowest room chrome above the felt, which a flight may rise to
 * when the felt leaves too little room over the seat for an arc.
 */
export type Head = { cx: number; cy: number; r: number; w: number; fall: number; top?: number; cap?: number; xmin?: number; xmax?: number; sky?: number };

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
  /** This disc's rest before it tips, in ms. */
  hold: number;
  /** Position and angle before the last step, to paint between steps. */
  px: number; py: number; pa: number;
  /** The highest this disc's center may fly before it lands, when its arc rises over the felt's top rail. */
  sky?: number;
};

/** `held`: pairs a rail bounce's contacts pushed apart, by pair, with the separation each may not close below and how many steps it has been 21px apart. */
export type World = { discs: Disc[]; seq: number; held?: Map<string, [Disc, Disc, number, number?]> };

export const createWorld = (): World => ({ discs: [], seq: 0 });

/** Radius of the circle a disc's center rolls on around a head. */
const rollR = (h: Head) => h.r + DISC / 2 + ABOVE;
const headTop = (h: Head) => h.cy - rollR(h);
/** The center of the curve a disc rolls off on: the head's, or lower, so it starts under the top rail's clip. */
const rollCy = (h: Head) => Math.max(h.cy, ceiling(h) + rollR(h));
/** Discs a column holds: the felt's cap, and no more than fit under the top rail's clip. */
const capOf = (h: Head) => Math.min(h.cap ?? MAX_COLUMN, 1 + Math.max(0, Math.floor((headTop(h) - ceiling(h)) / COLUMN_GAP)));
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

/** The floor under a disc at `x`: a seat's dish, but never above the top rail's clip, where a disc on that head rests. */
function floorAt(s: ReturnType<typeof support>, h: Head, x: number) {
  const fl = dish(s.sy, s.sx, x);
  return s.u ? fl : Math.max(fl, ceiling(h));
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

function stepDisc(world: World, b: Disc, hits: Bounce[]) {
  if (b.dead) return;
  b.px = b.x; b.py = b.y; b.pa = b.ang;
  if (b.mode === "still") {
    if (b.wantLeave || (b.stillAge += THROW_DT) >= STILL_HOLD_MS) b.dead = true;
    return;
  }
  b.contact = false;
  b.n++;
  b.sc = Math.min(1, 0.5 + b.n / 7);
  const h = b.head;
  if (b.mode === "free") {
    b.vy += THROW_G; b.x += b.vx; b.y += b.vy; b.ang += b.va; rail(b, hits);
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
    // A seat whose top is over the rail's clip is rolled off from under the rail: the same curve, lowered to start where it rests.
    const nx = h.cx + R * Math.sin(b.th), ny = rollCy(h) - R * Math.cos(b.th);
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
    const fl = floorAt(s, h, b.x + vx);
    // In contact only while the floor is no lower than free fall would take
    // it: a floor dropping away faster lets go, and the disc falls from here.
    if (s.u && fl < room(h)) {
      // No room under the top rail on what it sits on: squeezed out, it falls away behind the seats.
      b.asleep = false; b.slide = false; b.mode = "free";
      b.vy += THROW_G; b.x += b.vx; b.y += b.vy; b.ang += b.va; rail(b, hits);
      return;
    }
    // A floor well above it is not under it: its support went away, and it falls.
    if (b.y + b.vy + THROW_G >= fl - 0.05 && fl >= b.y - 3) {
      b.vx = vx; b.x += vx;
      // Tracks the floor, but a jump up onto it (a support newly under it) corrects
      // position only: it never rises faster than the support itself does.
      const sv = s.u ? s.u.y - s.u.py : 0;
      b.vy = Math.max(fl - b.y, Math.min(0, sv)); b.y = fl; b.contact = true; rail(b, hits); settle(b);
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
  const s = support(world, b, py), fl = floorAt(s, h, b.x);
  // Impacts are relative to the contact surface's own motion.
  // Only a support in sustained contact (resting, sliding, rolling) lends its motion.
  const fv = s.u?.landed && (s.u.asleep || s.u.slide || s.u.mode === "roll") ? s.u.y - s.u.py : 0;
  // Whether this disc came down onto the top of the one below (where it is now or sat last tick), not into its side.
  const u = s.u, rx = (x: number) => (u!.mode === "roll" ? b.px : x);
  const over = !u || py <= dish(u.y - COLUMN_GAP, rx(u.x), b.px) + 2 || py <= dish(u.py - COLUMN_GAP, rx(u.px), b.px) + 2;
  const uvx = u ? u.x - u.px : 0;
  if (!over && b.y >= fl && b.vy > fv) {
    // It met a disc's side, well under its lip, not its top: moving into it, it glances off sideways, never lifted onto it.
    // In the pair's own frame: the closing speed reverses at E2 of itself, so they part, and it moves on at that speed from where it was.
    if ((b.x - u!.x) * (b.vx - uvx) < 0) { b.vx = uvx - (b.vx - uvx) * E2; b.x = b.px + b.vx; b.contact = true; }
  } else if (b.y >= fl && b.vy > fv && u && fl < ceiling(h)) {
    // A flight over the rail meets a disc under it: it bounces off its top and never comes to rest over the rail.
    b.y = fl; b.vy = fv - (b.vy - fv) * E2; b.contact = true;
  } else if (b.y >= fl && b.vy > fv && !u && py > floorAt(s, h, b.px) + 3) {
    // Under the seat's floor (it came down past it, beside the head): never lifted onto it; it falls away behind the seats.
    b.mode = "free";
  } else if (b.y >= fl && b.vy > fv && u && stacked(world, b) >= capOf(b.head)) {
    // The column is full: it glances off the top disc along the contact normal and falls away behind the seats.
    const vn = b.vy - fv, nx = Math.max(-1, Math.min(1, (b.x - u.x) / (DISC / 2))) || (b.head.cx < b.head.w / 2 ? 0.3 : -0.3);
    b.y = fl; b.vy = fv - vn * E2; b.vx += (1 + E2) * vn * nx * 0.5; b.mode = "free"; b.contact = true;
  } else if (b.y >= fl && b.vy > fv) {
    const vn = b.vy - fv;
    b.y = fl; b.contact = true;
    if (!b.landed) { b.landed = true; b.hit = { speed: vn, vx: b.vx }; }
    b.vy = fv - vn * E2;
    const fr = MU * (1 + E2) * vn; // Coulomb: at most mu times the normal impulse
    b.vx = Math.sign(b.vx) * Math.max(0, Math.abs(b.vx) - fr); b.va *= 0.8;
    if (vn * E2 < SLEEP_V) { b.vy = fv; b.slide = true; }
  }
  // The rails stop a flight as they stop a rest, after every contact: it bounces off, never passes them.
  rail(b, hits);
  if (b.contact) settle(b);
}

/** The highest a disc's center goes: its radius under the top clip. */
const ceiling = (h: Head) => (h.top ?? -Infinity) + DISC / 2;
/** A disc held less than 1px under the ceiling has no room to bounce: it is squeezed out, not pinned there. */
const room = (h: Head) => ceiling(h) + 1;

/** A disc that bounced off a side rail in a step, and the rail line it met. */
export type Bounce = [Disc, number];

/** The side rails and the top: met in flight or at rest, it stops at the rail and bounces back off it. */
function rail(b: Disc, hits: Bounce[]) {
  const lo = (b.head.xmin ?? -Infinity) + DISC / 2, hi = (b.head.xmax ?? Infinity) - DISC / 2;
  // A flight that rose over the rail keeps the stage's top until it is at rest, so its landing rebounds.
  const top = b.sky !== undefined && !b.asleep && b.mode === "air" ? b.sky : ceiling(b.head);
  // It bounces within the step: the overshoot past the rail comes back at E2, so it never stops on the line (nor, at any speed, past the other rail).
  if (b.x < lo || b.x > hi) { const r = b.x < lo ? lo : hi; b.vx = Math.sign(r - b.x) * Math.abs(b.vx) * E2; b.x = Math.max(lo, Math.min(hi, r + (r - b.x) * E2)); b.contact = true; hits.push([b, r]); }
  if (b.y < top) { b.vy = Math.abs(b.vy) * E2; b.y = top + (top - b.y) * E2; b.contact = true; }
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

/** One 60Hz step for every disc. Returns the side-rail bounces it made, where each disc stood before their contacts were re-resolved and (`from`) before the side-by-side push, and the kinetic energy of the discs those contacts moved, before and after. */
export function stepWorld(world: World) {
  const rails: Bounce[] = [];
  for (const b of world.discs) stepDisc(world, b, rails);
  const pre = new Map(world.discs.map((d) => [d, { x: d.x, y: d.y }]));
  // Two that came down side by side on one seat: the newer is pushed up, a
  // little a frame, until it rides the older; never more than 2px a frame.
  for (const b of world.discs) {
    if (!b.landed || b.mode !== "air") continue;
    for (const o of world.discs) {
      if (o === b || o.to !== b.to || o.seq > b.seq || !o.landed || o.mode !== "air") continue;
      const gap = COLUMN_GAP - 1 - Math.hypot(o.x - b.x, o.y - b.y);
      if (gap <= 0 || b.y <= o.y - COLUMN_GAP) continue;
      const push = Math.min(2, gap + 0.5);
      if (stacked(world, b) >= capOf(b.head) || b.y - push < room(b.head)) {
        // No room above (the column is full, or the top rail is in the way): it lets go and falls away behind the seats with the speed it has.
        b.mode = "free"; break;
      }
      // Position only: an inelastic contact stops it moving into the older one and adds no lift.
      b.y -= push; b.vy = Math.min(b.vy, 0); b.contact = true; b.asleep = false; b.slide = false;
    }
  }
  const ke = { before: 0, after: 0 }, at = rails.length || world.held?.size ? resolve(world, rails, ke, pre) : new Map<Disc, { x: number; y: number }>();
  world.discs = world.discs.filter((b) => !b.dead);
  return { rails, at, ke, from: pre };
}

/** Kinetic energy as the next step integrates it: a rolling disc moves from its spin round the head, every other from its velocity. */
const energy = (d: Disc) => (d.mode === "roll" ? (rollR(d.head) * d.w) ** 2 : d.vx * d.vx + d.vy * d.vy) / 2;
/** The most a disc's contacts move it in one step, the side-by-side push included, about half a flight's speed: a deep overlap opens over a few steps, never in one jump. At 2px a pair re-pushed every step can hold a flight's painted x. */
export const MAX_PUSH = 4;

/**
 * Moves `d` up to `len` along (nx, ny), within what is left of its step's budget, and returns
 * how far it went along the push. An axis that would take it onto or past a side clip, or up
 * onto the top one, stays put; it stops short of bringing any of `near` closer than it was
 * (or under 21px, where it was clear), so a push never makes a new overlap; and short of taking
 * it more than MAX_PUSH from `from`, where its own step left it.
 */
function shove(d: Disc, nx: number, ny: number, len: number, budget: Map<Disc, number>, near: Disc[], from = { x: d.x, y: d.y }) {
  const go = Math.max(0, Math.min(len, budget.get(d) ?? MAX_PUSH)), h = d.head;
  const x = d.x + nx * go, y = d.y + ny * go;
  const dx = x > (h.xmin ?? -Infinity) + DISC / 2 && x < (h.xmax ?? Infinity) - DISC / 2 ? nx * go : 0, dy = y > room(h) ? ny * go : 0;
  // Nor, with the side-by-side push before it, more than MAX_PUSH from where its own step left it.
  // and never lifted more than 5px over the whole step (a 2px push plus a bounce): no lift from nowhere.
  const ok = (t: number) => Math.hypot(d.x + dx * t - from.x, d.y + dy * t - from.y) <= Math.max(MAX_PUSH, Math.hypot(d.x - from.x, d.y - from.y)) + 1e-9
    && d.py - (d.y + dy * t) <= Math.max(5, d.py - d.y) + 1e-9 && near.every((c) => Math.hypot(d.x + dx * t - c.x, d.y + dy * t - c.y) >= Math.min(COLUMN_GAP - 1, Math.hypot(d.x - c.x, d.y - c.y)) - 1e-9);
  let t = 1;
  if (!ok(1)) { let lo = 0, hi = 1; for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; } t = lo; }
  d.x += dx * t; d.y += dy * t;
  // The budget pays for the move; the return is how far it went along the push.
  budget.set(d, (budget.get(d) ?? MAX_PUSH) - Math.hypot(dx, dy) * t);
  return (dx * nx + dy * ny) * t;
}

/**
 * A rail bounce re-resolves the contacts of the disc it turned, in the same step. Two discs on
 * one seat collide, as everywhere in the engine, when both are in the air or rolling and either
 * both have touched down or one sits under the other as belowOf has it (from where the upper
 * one stood before its step). A pair touching the bouncer under 21px is pushed apart to 21px
 * along the line between their centers
 * (the newer straight up, for one sat exactly on the other), each disc its share and the other whatever
 * a clip or the per-step budget stops, and their closing speed along it reverses at E2 between
 * equal masses, so no energy is added. A disc rolling round its head keeps to its curve: it is
 * not pushed and its spin is untouched, and the other reflects off it as off a wall, at E2. A
 * pushed disc's other contacts may not close below where they stood before the step.
 *
 * Follow-through: every pair this has pushed is held, by pair, until it has been 21px apart
 * for 3 steps, or no longer touches; each step it may not close below the farthest it has been since, up to 21px.
 */
function resolve(world: World, rails: Bounce[], ke: { before: number; after: number }, pre: Map<Disc, { x: number; y: number }>) {
  const hit = (d: Disc) => !d.dead && (d.mode === "air" || d.mode === "roll");
  const under = (b: Disc, o: Disc) => o.seq < b.seq && Math.abs(o.x - b.x) < DISC * 0.9 && o.y - COLUMN_GAP >= b.py - 2;
  const meet = (b: Disc, o: Disc) => b !== o && b.to === o.to && hit(b) && hit(o) && ((b.landed && o.landed) || under(b, o) || under(o, b));
  const key = (b: Disc, o: Disc) => (b.seq < o.seq ? `${b.id} ${o.id}` : `${o.id} ${b.id}`);
  const at = new Map(world.discs.map((d) => [d, { x: d.x, y: d.y }]));
  const gap = (b: Disc, o: Disc) => Math.hypot(at.get(b)!.x - at.get(o)!.x, at.get(b)!.y - at.get(o)!.y);
  const held = (world.held ??= new Map());
  // Every pair in play this step, by pair: held ones, the bouncer's (to 21px: the bounce is a contact, and a contact parts the pair), and each pushed disc's others.
  const pairs = new Map<string, [Disc, Disc, number]>();
  for (const [k, p] of held) if (meet(p[0], p[1])) pairs.set(k, p);
  for (const [b] of rails) for (const o of world.discs) if (meet(b, o)) pairs.set(key(b, o), [b, o, COLUMN_GAP - 1]);
  const touched = new Set<Disc>(), budget = new Map<Disc, number>();
  // Each pass re-checks every pair in play, so one a later push closed again is pushed back apart; at most 4 passes.
  for (let it = 0, pushed = true; it < 4 && pushed; it++) {
    pushed = false;
    for (const [k, [b, o, ref]] of [...pairs]) {
      const dx = b.x - o.x, dy = b.y - o.y, d = Math.hypot(dx, dy), want = Math.min(COLUMN_GAP - 1, ref);
      if (d >= want - 1e-9) continue;
      pushed = true;
      held.set(k, [b, o, Math.max(want, held.get(k)?.[2] ?? 0)]);
      for (const q of [b, o]) if (!touched.has(q)) { touched.add(q); ke.before += energy(q); }
      const nx = d > 1e-9 ? dx / d : 0, ny = d > 1e-9 ? dy / d : b.seq > o.seq ? -1 : 1, pen = want - d;
      const rb = b.mode === "roll", ro = o.mode === "roll";
      const near = (q: Disc) => world.discs.filter((c) => c !== b && c !== o && meet(q, c));
      let mb = rb ? 0 : shove(b, nx, ny, ro ? pen : pen / 2, budget, near(b), pre.get(b));
      const mo = ro ? 0 : shove(o, -nx, -ny, pen - mb, budget, near(o), pre.get(o));
      if (!rb) mb += shove(b, nx, ny, pen - mb - mo, budget, near(b), pre.get(b));
      const vn = (b.vx - o.vx) * nx + (b.vy - o.vy) * ny, bn = b.vx * nx + b.vy * ny, on = o.vx * nx + o.vy * ny;
      if (!rb && !ro && vn < 0) { const j = (-(1 + E2) * vn) / 2; b.vx += j * nx; b.vy += j * ny; o.vx -= j * nx; o.vy -= j * ny; }
      else if (ro && !rb && bn < 0) { b.vx -= (1 + E2) * bn * nx; b.vy -= (1 + E2) * bn * ny; }
      else if (rb && !ro && on > 0) { o.vx -= (1 + E2) * on * nx; o.vy -= (1 + E2) * on * ny; }
      b.contact = o.contact = true;
      for (const q of [b, o]) if (q.mode !== "roll") { q.asleep = false; q.slide = false; }
      for (const q of [b, o]) for (const c of world.discs) if (c !== b && c !== o && meet(q, c) && !pairs.has(key(q, c))) pairs.set(key(q, c), [q, c, gap(q, c)]);
    }
  }
  for (const [k, [b, o, want, calm = 0]] of held) {
    const d = Math.hypot(b.x - o.x, b.y - o.y), apart = d >= COLUMN_GAP - 1 - 1e-9;
    // Let go only after 3 steps apart: a pair that just reached 21px can still be closing.
    if (!meet(b, o) || (apart && calm >= 2)) held.delete(k);
    else held.set(k, [b, o, Math.max(want, Math.min(COLUMN_GAP - 1, d)), apart ? calm + 1 : 0]);
  }
  for (const q of touched) ke.after += energy(q);
  return at;
}

const inColumn = (b: Disc) => !b.dead && b.mode !== "free" && !b.wantLeave;
/** Discs resting in the column on `to`'s head, a leaver that has not tipped yet included. */
const stacked = (world: World, b: Disc) => world.discs.filter((d) => d !== b && d.to === b.to && !d.dead && d.mode === "air" && d.landed).length;
export const columnOf = (world: World, to: string) => world.discs.filter((b) => b.to === to && inColumn(b)).sort((a, b) => a.seq - b.seq);

/** The rest y of slot `n` (0 is on the head) for a disc at `x`. */
export const restY = (head: Head, n: number, x = head.cx) => dish(headTop(head), head.cx, x) - COLUMN_GAP * n;

/**
 * Starts a disc's life. `from` is the thrower's head (the target's for a self
 * emote). `how`: "fly" arcs from the thrower; "place" sets it landed and
 * asleep in its slot, to hold and roll off like any other (Calm for a throw
 * not involving you, or past the flight cap); "still" is reduced motion,
 * shown whole in its slot and then gone. A full column makes its oldest
 * disc let go; one that arrives before it has gone glances off the top.
 */
export function addDisc(world: World, ev: ThrowEvent, head: Head, from: Head, how: "fly" | "place" | "still", rnd: () => number = Math.random): Disc {
  const col = columnOf(world, ev.to);
  if (col.length >= capOf(head)) col[0].wantLeave = true;
  const now = columnOf(world, ev.to), air = now.filter((d) => !d.landed);
  // A placed disc settles under any still in the air, so they land on it, not through it.
  const under = how === "place" && air.length > 0;
  const n = now.length, jx = (rnd() - 0.5) * 3;
  // Placed on whatever has landed, at its real height, not at a slot index.
  const top = Math.min(...now.filter((d) => d.landed).map((d) => d.y - COLUMN_GAP));
  const b: Disc = {
    ...ev, seq: under ? air[0].seq - 1 + ++world.seq / 1e9 : ++world.seq, head, mode: "air", x: 0, y: 0, vx: 0, vy: 0, ang: 0, va: 0, sc: 0.5, op: 1, n: 0,
    landed: false, asleep: false, slide: false, sleepN: 0, wantLeave: false, contact: false, dead: false, hit: null,
    th: 0, w: 0, stillAge: 0, hold: THROW_HOLD_MS, px: 0, py: 0, pa: 0,
  };
  if (how === "fly") Object.assign(b, flightFor(from, head, ev.from === ev.to, n, jx, rnd));
  // Never received outside the clip: on a column still holding its leaver it starts under the top rail, on the top disc, and is squeezed off.
  else Object.assign(b, { x: head.cx + jx, y: Math.max(ceiling(head), how === "place" && top < Infinity ? top : restY(head, n, head.cx + jx)), sc: 1 }, how === "still" ? { mode: "still" } : { landed: true, asleep: true });
  b.hold = THROW_HOLD_MS * (0.85 + rnd() * 0.3);
  b.px = b.x; b.py = b.y; b.pa = b.ang;
  world.discs.push(b);
  return b;
}

/** Launch velocity solved so the arc reaches the top of the target's column. */
function flightFor(a: Head, hd: Head, self: boolean, n: number, jx: number, rnd: () => number) {
  const tx = (self ? a.cx + (rnd() - 0.5) * 20 : hd.cx) + jx, ty = dish(headTop(hd), hd.cx, tx) - COLUMN_GAP * n;
  const x0 = a.cx, y0 = self ? a.cy - a.r * 0.2 : a.cy - a.r * 0.55;
  const dx = tx - x0, dy = ty - y0, dist = Math.hypot(dx, dy);
  const N0 = Math.round(Math.max(34, Math.min(54, 28 + dist * 0.055)) * (0.92 + rnd() * 0.16));
  let N = N0, vy0 = 0, ok = false;
  // Keep the apex under the clip (the felt's top): fewer frames means a flatter arc.
  const ceil = Math.max(a.top ?? 0, hd.top ?? 0) + DISC / 2 + 6;
  for (; N >= 22; N--) {
    vy0 = (dy - (THROW_G * N * (N + 1)) / 2) / N;
    if (y0 - (vy0 * vy0) / (2 * THROW_G) >= ceil) { ok = true; break; }
  }
  if (!ok) { N = 22; vy0 = (dy - (THROW_G * N * (N + 1)) / 2) / N; }
  const spin = { ang: (rnd() - 0.5) * 12, va: (dx < 0 ? -1 : 1) * (1 + rnd() * 1.6) };
  // Up to a seat above the thrower and near the top rail, that clip leaves the arc no fall onto the
  // seat: fewer frames is not a flatter arc for a steep throw. Solve for the
  // arc instead: the rise a level throw of this length has over its target
  // (g N^2 / 8), or all the room over the seat, then the frames it takes to
  // climb there and drop. With too little room under the felt's clip, the
  // flight rises over the rail into the stage above it.
  const hNat = (THROW_G * N0 * N0) / 8, above = ty - Math.max(ceil - 6, Math.min(y0, y0 - (vy0 * vy0) / (2 * THROW_G)));
  if (self || hd.sky === undefined || hd.cy > a.cy - a.r || above >= hNat / 2) return { x: x0, y: y0, vx: dx / N, vy: vy0, ...spin };
  const ty1 = Math.max(ty, ceiling(hd));
  let h = Math.min(hNat, ty1 - ceil), over: number | undefined;
  // Over the rail it may rise to 2px under the chrome above the felt.
  if (h < hNat / 2) { h = Math.min(hNat, ty1 - hd.sky - DISC / 2 - 2); over = hd.sky + DISC / 2; }
  if (h <= above) return { x: x0, y: y0, vx: dx / N, vy: vy0, ...spin };
  const dy1 = ty1 - y0;
  N = Math.round(Math.sqrt((2 * (h - dy1)) / THROW_G) + Math.sqrt((2 * h) / THROW_G));
  return { x: x0, y: y0, vx: dx / N, vy: (dy1 - (THROW_G * N * (N + 1)) / 2) / N, ...spin, sky: over };
}

/** Squash on first contact: amount from the impact speed. */
export const squashFor = (speed: number) => Math.max(0.06, Math.min(0.17, speed * 0.012));
