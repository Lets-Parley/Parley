/**
 * Candidate A for #1502: throw.ts with sub-stepped integration and an iterated
 * contact solve in place of the MAX_PUSH shove. Same API and the same model
 * (dish, hold and tip-off, column caps, sky, roll-off, first-contact hit,
 * still, place, paintAt); what changes is how fast contacts are seen and parted.
 *
 * A 60Hz frame runs SUB fixed sub-steps. Velocities stay in px per 16.7ms
 * frame; each sub-step moves a disc by v/SUB, so a 33px/frame flight closes a
 * pair by ~8px a sub-step and meets it before it is deep. After every sub-step
 * ITER passes over the pairs that meet reverse their closing speed at E2
 * (sequential impulses) and part them by their overlap, split by inverse mass
 * (a resting disc, a rolling one and a clip hold their ground). Position
 * correction never feeds velocity, so it adds no energy. Fixed SUB and ITER,
 * no Math.random in the step path.
 */
import { COLUMN_GAP, DISC, MAX_COLUMN, STILL_HOLD_MS, THROW_DT, THROW_G, THROW_HOLD_MS } from "./throw";
import type { Bounce, Disc, Head, ThrowEvent, World } from "./throw";

export { COLUMN_GAP, DISC, MAX_COLUMN, STILL_HOLD_MS, THROW_DT, THROW_G, THROW_HOLD_MS };
export type { Bounce, Disc, Head, ThrowEvent, World };

/** Sub-steps a frame runs (240Hz), and solver passes after each. */
const SUB = 4, ITER = 4, H = 1 / SUB;
/** Closest two discs on one seat may center (COLUMN_GAP less 1px of slop). */
const MIN_PAIR = COLUMN_GAP - 1;
const ABOVE = 2;
/** Seat dish radius, Coulomb friction, rolling resistance per frame. */
const RD = 60, MU = 0.9, RES = 0.9;
const E2 = 0.3, SLEEP_V = 1.2, TOP = 1.5;
/** How much of a rolling support's sideways velocity a disc on it picks up per frame. */
const CARRY = 0.08;
const RAD = 180 / Math.PI;
/** Per-frame decay and pickup rates, as the sub-step takes them. */
const RES_H = RES ** H, CARRY_H = 1 - (1 - CARRY) ** H;

/** Where a disc stood before the sub-step: contacts are relative to the surface's own motion this sub-step, in px per frame. */
type Sub = Disc & { qx: number; qy: number };
const Q = (d: Disc) => d as Sub;
const sv = (d: Disc) => (d.y - Q(d).qy) / H;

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
  b.va += (-0.012 * b.ang - 0.14 * b.va) * H;
  b.ang += b.va * H;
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

/** One sub-step of one disc. Frame bookkeeping (px, contact, n) is stepWorld's. */
function stepDisc(world: World, b: Disc, hits: Bounce[]) {
  if (b.dead) return;
  const q = Q(b), h = b.head, G = THROW_G * H;
  q.qx = b.x; q.qy = b.y;
  if (b.mode === "free") {
    b.vy += G; b.x += b.vx * H; b.y += b.vy * H; b.ang += b.va * H; rail(b, hits);
    // Gone only once its highest paint (py: paints run py to y) is wholly behind the rail.
    if (b.py > h.fall + DISC / 2) b.dead = true;
    return;
  }
  if (b.mode === "roll") {
    const R = rollR(h);
    if (THROW_G * Math.cos(b.th) <= R * b.w * b.w) {
      // The contact force reaches zero: it leaves along the tangent with the velocity it has.
      b.mode = "free"; b.vx = R * b.w * Math.cos(b.th); b.vy = R * b.w * Math.sin(b.th);
      b.vy += G; b.x += b.vx * H; b.y += b.vy * H; b.ang += b.va * H;
      return;
    }
    b.w += (THROW_G / R) * Math.sin(b.th) * H; b.th += b.w * H;
    // A seat whose top is over the rail's clip is rolled off from under the rail: the same curve, lowered to start where it rests.
    const nx = h.cx + R * Math.sin(b.th), ny = rollCy(h) - R * Math.cos(b.th);
    b.vx = (nx - b.x) / H; b.vy = (ny - b.y) / H; b.x = nx; b.y = ny;
    b.va = b.w * RAD * (1 + h.r / (DISC / 2)); // rolling without slipping
    b.ang += b.va * H;
    return;
  }
  if (b.asleep || b.slide) {
    const s = support(world, b);
    // Friction with a support rolling away carries this disc along with it;
    // off the middle the dish pulls it home; at rest it stays put.
    const carried = s.u?.mode === "roll";
    const vx = carried ? b.vx + ((s.u!.x - Q(s.u!).qx) / H - b.vx) * CARRY_H : b.slide ? (b.vx - (THROW_G / RD) * (b.x - s.sx) * H) * RES_H : 0;
    const fl = floorAt(s, h, b.x + vx * H);
    // In contact only while the floor is no lower than free fall would take
    // it: a floor dropping away faster lets go, and the disc falls from here.
    if (s.u && fl < room(h)) {
      // No room under the top rail on what it sits on: squeezed out, it falls away behind the seats.
      b.asleep = false; b.slide = false; b.mode = "free";
      b.vy += G; b.x += b.vx * H; b.y += b.vy * H; b.ang += b.va * H; rail(b, hits);
      return;
    }
    // A floor well above it is not under it: its support went away, and it falls.
    if (b.y + (b.vy + G) * H >= fl - 0.05 && fl >= b.y - 3) {
      b.vx = vx; b.x += vx * H;
      // Tracks the floor, but a jump up onto it (a support newly under it) corrects
      // position only: it never rises faster than the support itself does.
      const su = s.u ? sv(s.u) : 0;
      b.vy = Math.max((fl - b.y) / H, Math.min(0, su)); b.y = fl; b.contact = true; rail(b, hits); settle(b);
      const mid = Math.abs(b.x - s.sx) < TOP + 0.5;
      if (b.asleep) b.sleepN += H;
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
  b.vy += G; b.x += b.vx * H; b.y += b.vy * H; b.ang += b.va * H;
  const s = support(world, b, py), fl = floorAt(s, h, b.x);
  // Impacts are relative to the contact surface's own motion.
  // Only a support in sustained contact (resting, sliding, rolling) lends its motion.
  const fv = s.u?.landed && (s.u.asleep || s.u.slide || s.u.mode === "roll") ? sv(s.u) : 0;
  // Whether this disc came down onto the top of the one below (where it is now or sat last sub-step), not into its side.
  const u = s.u, rx = (x: number) => (u!.mode === "roll" ? q.qx : x);
  const over = !u || py <= dish(u.y - COLUMN_GAP, rx(u.x), q.qx) + 2 || py <= dish(Q(u).qy - COLUMN_GAP, rx(Q(u).qx), q.qx) + 2;
  const uvx = u ? (u.x - Q(u).qx) / H : 0;
  if (!over && b.y >= fl && b.vy > fv) {
    // It met a disc's side, well under its lip, not its top: moving into it, it glances off sideways, never lifted onto it.
    // In the pair's own frame: the closing speed reverses at E2 of itself, so they part, and it moves on at that speed from where it was.
    if ((b.x - u!.x) * (b.vx - uvx) < 0) { b.vx = uvx - (b.vx - uvx) * E2; b.x = q.qx + b.vx * H; b.contact = true; }
  } else if (b.y >= fl && b.vy > fv && u && fl < ceiling(h)) {
    // A flight over the rail meets a disc under it: it bounces off its top and never comes to rest over the rail.
    // Too slow to bounce (a sub-step sees a rest as G/SUB of closing speed): it cannot rest over the rail, so it falls away behind the seats, as a resting disc with no room does.
    const vn = b.vy - fv;
    b.y = fl; b.vy = fv - vn * E2; b.contact = true;
    if (vn * E2 < SLEEP_V) b.mode = "free";
  } else if (b.y >= fl && b.vy > fv && !u && py > floorAt(s, h, q.qx) + 3) {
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
/** The highest a disc may fly: a flight that rose over the rail keeps the stage's top until it is at rest, so its landing rebounds. */
const topOf = (b: Disc) => (b.sky !== undefined && !b.asleep && (b.mode === "air" || (b.mode === "free" && b.y < ceiling(b.head))) ? b.sky : ceiling(b.head));

/** The side rails and the top: met in flight or at rest, it stops at the rail and bounces back off it. */
function rail(b: Disc, hits: Bounce[]) {
  const lo = (b.head.xmin ?? -Infinity) + DISC / 2, hi = (b.head.xmax ?? Infinity) - DISC / 2, top = topOf(b);
  // It bounces within the sub-step: the overshoot past the rail comes back at E2, so it never stops on the line (nor, at any speed, past the other rail).
  if (b.x < lo || b.x > hi) { const r = b.x < lo ? lo : hi; b.vx = Math.sign(r - b.x) * Math.abs(b.vx) * E2; b.x = Math.max(lo, Math.min(hi, r + (r - b.x) * E2)); b.contact = true; hits.push([b, r]); }
  if (b.y < top) { b.vy = Math.abs(b.vy) * E2; b.y = top + (top - b.y) * E2; b.contact = true; }
}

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

/** One 60Hz step for every disc: SUB sub-steps, each followed by the contact solve. Returns the side-rail bounces, where each disc stood before the step (`from`) and after it (`at`), and the kinetic energy of the discs the solver moved, before and after. */
export function stepWorld(world: World) {
  const rails: Bounce[] = [], ke = { before: 0, after: 0 }, from = new Map(world.discs.map((d) => [d, { x: d.x, y: d.y }]));
  for (const b of world.discs) {
    if (b.dead) continue;
    b.px = b.x; b.py = b.y; b.pa = b.ang;
    if (b.mode === "still") {
      if (b.wantLeave || (b.stillAge += THROW_DT) >= STILL_HOLD_MS) b.dead = true;
      continue;
    }
    b.contact = false; b.n++; b.sc = Math.min(1, 0.5 + b.n / 7);
  }
  const touched = new Set<Disc>();
  for (let k = 0; k < SUB; k++) {
    for (const b of world.discs) if (b.mode !== "still") stepDisc(world, b, rails);
    solve(world, ke, touched);
  }
  for (const q of touched) ke.after += energy(q);
  world.discs = world.discs.filter((b) => !b.dead);
  return { rails, at: new Map(world.discs.map((d) => [d, { x: d.x, y: d.y }])), ke, from };
}

/** Kinetic energy as the next step integrates it: a rolling disc moves from its spin round the head, every other from its velocity. */
const energy = (d: Disc) => (d.mode === "roll" ? (rollR(d.head) * d.w) ** 2 : d.vx * d.vx + d.vy * d.vy) / 2;
/** The most a side-by-side disc is lifted onto the older one in a sub-step (8px a frame): a deep overlap opens over a few frames, never in one jump. */
const LIFT = 2;

/**
 * Two discs on one seat collide, as everywhere in the engine, when both are in the air or rolling
 * and either both have touched down or one sits under the other as belowOf has it. Each pass over
 * those pairs parts one under 21px along the line between centers by their overlap, split by
 * inverse mass, and reverses their closing speed at E2 (an impulse split the same way). A resting
 * disc, a rolling one (it keeps its curve and the other reflects off it, as off a wall) and a clip
 * (a rail, the top) do not give: what they refuse stays with the other disc, and what the other
 * cannot take stays overlapped for the next pass. Two landed discs side by side part the model's
 * way: the newer rides up onto the older, or lets go and falls away behind the seats when the
 * column is full or the top rail leaves no room.
 */
function solve(world: World, ke: { before: number; after: number }, touched: Set<Disc>) {
  const hit = (d: Disc) => !d.dead && (d.mode === "air" || d.mode === "roll");
  const under = (b: Disc, o: Disc) => o.seq < b.seq && Math.abs(o.x - b.x) < DISC * 0.9 && o.y - COLUMN_GAP >= Q(b).qy - 2;
  const pairs: [Disc, Disc][] = [];
  const ds = world.discs.filter(hit);
  for (let i = 0; i < ds.length; i++) for (let j = i + 1; j < ds.length; j++) {
    const [o, b] = ds[i].seq < ds[j].seq ? [ds[i], ds[j]] : [ds[j], ds[i]];
    if (o.to === b.to && ((b.landed && o.landed) || under(b, o) || under(o, b)) && Math.hypot(b.x - o.x, b.y - o.y) < MIN_PAIR) pairs.push([o, b]);
  }
  if (!pairs.length) return;
  // The model's column rule, once: a landed pair side by side with no room above lets the newer go.
  const side = (o: Disc, b: Disc) => b.landed && o.landed && b.mode === "air" && o.mode === "air" && b.y > o.y - COLUMN_GAP;
  for (const [o, b] of pairs) if (side(o, b) && (stacked(world, b) >= capOf(b.head) || b.y - LIFT < room(b.head))) b.mode = "free";
  // Inverse mass: a resting disc and a rolling one hold their ground; two resting, the newer gives; a rolling one keeps its curve, so the rest of the seat clears out of its way.
  const im = (d: Disc, other: Disc) => (d.mode === "roll" ? 0 : d.asleep && !d.slide && other.mode !== "roll" && !(other.asleep && !other.slide && d.seq > other.seq) ? 0 : 1);
  const move = (d: Disc, nx: number, ny: number, len: number) => {
    const h = d.head, lo = (h.xmin ?? -Infinity) + DISC / 2, hi = (h.xmax ?? Infinity) - DISC / 2, x = d.x, y = d.y;
    d.x = Math.max(lo, Math.min(hi, d.x + nx * len)); d.y = Math.max(topOf(d), d.y + ny * len);
    return (d.x - x) * nx + (d.y - y) * ny;
  };
  const lifted = new Map<Disc, number>();
  for (let it = 0; it < ITER; it++) for (const [o, b] of pairs) {
    if (o.dead || b.dead || !hit(o) || !hit(b)) continue;
    const dx = b.x - o.x, dy = b.y - o.y, d = Math.hypot(dx, dy);
    if (d >= MIN_PAIR - 1e-9) continue;
    for (const q of [o, b]) if (!touched.has(q)) { touched.add(q); ke.before += energy(q); }
    let nx = d > 1e-9 ? dx / d : 0, ny = d > 1e-9 ? dy / d : -1, pen = MIN_PAIR - d, ib = im(b, o), io = im(o, b);
    if (side(o, b)) {
      // Straight up, onto the older: it is the one that moves.
      const want = o.y - Math.sqrt(Math.max(0, MIN_PAIR * MIN_PAIR - dx * dx));
      nx = 0; ny = -1; pen = Math.min(LIFT - (lifted.get(b) ?? 0), b.y - want); ib = 1; io = 0;
      if (pen <= 0) continue;
      lifted.set(b, (lifted.get(b) ?? 0) + pen);
      b.vy = Math.min(b.vy, 0);
    }
    if (ib + io === 0) continue;
    // The side with more give moves first; what it cannot take is left to the other.
    const first = ib >= io ? b : o, sign = first === b ? 1 : -1, share = pen * (first === b ? ib : io) / (ib + io);
    const got = move(first, sign * nx, sign * ny, share);
    const other = first === b ? o : b, left = pen - got, ioth = first === b ? io : ib;
    if (ioth > 0) move(other, -sign * nx, -sign * ny, left);
    else if (got < share - 1e-9 && first === b) move(first, sign * nx, sign * ny, left - got);
    // Closing speed reverses at E2, split by inverse mass; a wall at rest takes none of it.
    // A rolling disc is a wall at rest for the speed it is hit at, as in the 60Hz engine: lending its own velocity would give the other energy.
    const vn = ((ib ? b.vx : 0) - (io ? o.vx : 0)) * nx + ((ib ? b.vy : 0) - (io ? o.vy : 0)) * ny;
    if (vn < 0) {
      // Against a rolling disc the closing speed is only stopped, not returned: a flight clipping a roller's shoulder slides on, it is not thrown up.
      const j = (-(1 + (o.mode === "roll" ? 0 : E2)) * vn) / (ib + io);
      if (ib) { b.vx += j * ib * nx; b.vy += j * ib * ny; }
      if (io) { o.vx -= j * io * nx; o.vy -= j * io * ny; }
    }
    b.contact = o.contact = true;
    for (const c of [b, o]) if (c.mode !== "roll" && (c === b ? ib : io)) { c.asleep = false; c.slide = false; }
  }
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
  Q(b).qx = b.x; Q(b).qy = b.y;
  world.discs.push(b);
  return b;
}

/** `phoneArc`: an upward throw to a head with no `sky` (under 760px) arcs as tall as the room under the felt's clip allows (#1409). */
export const tuning = { phoneArc: false };

/** How far a flight of `n` frames falls under gravity, as SUB sub-steps a frame integrate it (the 60Hz step's (n+1) is n + 1/SUB here). */
const fall = (n: number) => (THROW_G * n * (n + 1 / SUB)) / 2;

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
    vy0 = (dy - fall(N)) / N;
    if (y0 - (vy0 * vy0) / (2 * THROW_G) >= ceil) { ok = true; break; }
  }
  if (!ok) { N = 22; vy0 = (dy - fall(N)) / N; }
  const spin = { ang: (rnd() - 0.5) * 12, va: (dx < 0 ? -1 : 1) * (1 + rnd() * 1.6) };
  // Up to a seat above the thrower and near the top rail, that clip leaves the arc no fall onto the
  // seat: fewer frames is not a flatter arc for a steep throw. Solve for the
  // arc instead: the rise a level throw of this length has over its target
  // (g N^2 / 8), or all the room over the seat, then the frames it takes to
  // climb there and drop. With too little room under the felt's clip, the
  // flight rises over the rail into the stage above it.
  const hNat = (THROW_G * N0 * N0) / 8, above = ty - Math.max(ceil - 6, Math.min(y0, y0 - (vy0 * vy0) / (2 * THROW_G)));
  if (self || (hd.sky === undefined && !tuning.phoneArc) || hd.cy > a.cy - a.r || above >= hNat / 2) return { x: x0, y: y0, vx: dx / N, vy: vy0, ...spin };
  const ty1 = Math.max(ty, ceiling(hd));
  let h = Math.min(hNat, ty1 - ceil), over: number | undefined;
  // Over the rail it may rise to 2px under the chrome above the felt.
  if (h < hNat / 2 && hd.sky !== undefined) { h = Math.min(hNat, ty1 - hd.sky - DISC / 2 - 2); over = hd.sky + DISC / 2; }
  if (h <= above) return { x: x0, y: y0, vx: dx / N, vy: vy0, ...spin };
  const dy1 = ty1 - y0;
  N = Math.round(Math.sqrt((2 * (h - dy1)) / THROW_G) + Math.sqrt((2 * h) / THROW_G));
  return { x: x0, y: y0, vx: dx / N, vy: (dy1 - fall(N)) / N, ...spin, sky: over };
}

/** Squash on first contact: amount from the impact speed. */
export const squashFor = (speed: number) => Math.max(0.06, Math.min(0.17, speed * 0.012));
