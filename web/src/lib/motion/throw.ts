/**
 * Thrown and self emotes, simulated physics-first on Planck.js (a Box2D port). A disc is a
 * dynamic circle; a head is a static shallow cup on top of it; the felt's rails and ceiling are static edges.
 * After release nothing is scripted: no springs, no spin steering, no damping on flight, no position set.
 * What a disc does on landing (bounce, roll, stop, roll off, stack) is the contact solver's.
 *
 * A disc is weighted (#1505): its mass sits under its middle, so gravity rights it on the cup's flat floor.
 *
 * What is chosen, not solved: the launch (a closed-form parabola to the cup, with the back spin a thrower
 * would give it to check its roll), where a disc is released when another covers its spot, the cup's shape, the
 * materials, and the flick after the hold (harder on each retry, to a cap). What is not physical, and why: the cup
 * lets a disc up through it from below (the head is not solid); a full column, or a disc come to rest over the
 * felt's clip, is flicked off; and spin is damped while a disc touches something (`weight.damp`, a stand-in for
 * air and contact hysteresis the owner accepted in #1505). Discs bound for one head share its Planck world and
 * collide, in flight too; heads share nothing, so each target has its own. Units: the stage is px, Planck meters
 * at S px per meter, time in seconds at a fixed 60Hz step; the Disc fields stay px and px per frame.
 */
import { Chain, Circle, Edge, Settings, Vec2, World as PWorld, type Body, type Contact } from "planck";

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

export type World = { discs: Disc[]; seq: number };

/**
 * A disc pushed out of another moves at most 2px a solver pass, so an overlap opens over a few steps, not in one
 * jump. Box2D keeps this in one global; `stepWorld` sets it only around its own steps, so other Planck users keep theirs.
 */
const MAX_CORRECTION = 2 / 50;
/** Box2D wants bodies of 0.1 to 10 m: at 50px a meter a disc is 0.76 m. */
const S = 50, DT = 1 / 60, VI = 10, PI = 8, RAD = 180 / Math.PI;
/** Gravity, THROW_G px per frame squared, as m/s^2. */
const G = (THROW_G * 3600) / S;
/** px per frame, per m/s. */
const PXF = S / 60;
const R = DISC / 2;
/** Edge shapes carry a skin of Box2D's polygonRadius (0.01 m): a disc rests this far off them. */
const SK = 0.01 * S;
/** Disc and cup materials are `weight.mu` and `weight.e`. Box2D mixes friction as sqrt(mu1 mu2) and restitution as the larger. */
const DENSITY = 1;
/** Rails and the ceiling are felt and chrome: slick, and a little bouncier than the discs (restitution 0.25). */
const E = 0.25;
const MU_WALL = 0.3;
/** Segments of the cup's chain on each side of its middle. */
const CUP_SEG = 20;
const ABOVE = 2;
/** Speed, px per frame, the first flick gives a disc after its hold; each retry adds half as much again, up to three times as much. */
const NUDGE = 3;
/** The sideways speed, px per frame, a thrower's back spin aims to leave a landed disc rolling at; TAU is the extra frames of turning the landing adds before the disc grips. */
const KEEP = 0.4, TAU = 0.9;
const EXTENT = 4000;

type Kind = { k: "disc"; d: Disc } | { k: "cup" } | { k: "wall" };
type Rec = { body: Body; nudges: number };
type Sub = { pw: PWorld; statics: Body | null; shape: string; recs: Map<Disc, Rec>; head: Head; touched: Set<Disc>; normal: Map<Disc, number> };
const subsOf = new WeakMap<World, Map<string, Sub>>();

// Geometry of a seat.
const rollR = (h: Head) => h.r + R + ABOVE;
const headTop = (h: Head) => h.cy - rollR(h);
const ceiling = (h: Head) => (h.top ?? -Infinity) + R;
/** The y of a disc's center resting at the middle of the cup: on the head, or under the felt's clip where the head is over it. */
const seatY = (h: Head) => Math.max(headTop(h), ceiling(h) + 3);
/** Kept (#1507): a cup needs the room under the felt's clip to rise; where the head is over it, the seat is a flat shelf and a disc rolls off sideways. */
const cupped = (h: Head) => headTop(h) >= ceiling(h) + 3 + sag(weight.cupW);
const capOf = (h: Head) => Math.min(h.cap ?? MAX_COLUMN, 1 + Math.max(0, Math.floor((headTop(h) - ceiling(h)) / COLUMN_GAP)));
/** Height of the cup's surface above its lowest point, `dx` from the middle. */
const sag = (dx: number, h?: Head) => {
  if (h && !cupped(h)) return 0;
  // A flat floor of half width `weight.flat`, then the rim, a circle of radius `weight.cupR`.
  const x = Math.min(Math.abs(dx), weight.cupW) - weight.flat;
  return x <= 0 ? 0 : weight.cupR - Math.sqrt(weight.cupR ** 2 - x * x);
};
/** The cup's surface line at `x`: its lowest point is a disc's radius under where its center rests. */
const surface = (h: Head, x: number) => seatY(h) + R + SK / 2 - sag(x - h.cx, h);
/**
 * A seat's shape relative to its head's center: what the statics are built from. Scroll and relayout move the head
 * and its clips together, which moves the statics (`seat`) without rebuilding them.
 */
const shapeOf = (h: Head) => `${h.r},${h.top! - h.cy},${h.xmin! - h.cx},${h.xmax! - h.cx},${h.sky! - h.cy},${h.fall - h.cy}`;

export const createWorld = (): World => ({ discs: [], seq: 0 });

/** The rest y of slot `n` (0 is on the head) for a disc at `x`; only the still path stacks by slot. */
export const restY = (head: Head, n: number, x = head.cx) => seatY(head) - sag(x - head.cx, head) - COLUMN_GAP * n;

/** The statics of a seat (cup, rails, ceiling), in a body at the head's center, so a moved head moves them. */
function build(sub: Sub, h: Head) {
  if (sub.statics) sub.pw.destroyBody(sub.statics);
  const b = sub.pw.createBody({ type: "static", position: new Vec2(h.cx / S, h.cy / S) });
  const at = (x: number, y: number) => new Vec2((x - h.cx) / S, (y - h.cy) / S);
  const wall = { friction: MU_WALL, restitution: E, userData: { k: "wall" } satisfies Kind };
  const verts: Vec2[] = [], low = seatY(h) + R + SK / 2;
  for (let i = -CUP_SEG; i <= CUP_SEG; i++) { const dx = (i / CUP_SEG) * weight.cupW; verts.push(at(h.cx + dx, low - sag(dx, h))); }
  b.createFixture(new Chain(verts, false), { friction: weight.mu, restitution: weight.e, userData: { k: "cup" } satisfies Kind });
  // The walls sit a skin inside the clip: Box2D parks a disc up to 0.75 of a skin short of its total radius.
  const lo = (h.xmin ?? h.cx - EXTENT) + SK, hi = (h.xmax ?? h.cx + EXTENT) - SK;
  const top = (h.sky ?? h.top ?? -Infinity) + SK, bottom = h.fall + DISC * 2, up = Number.isFinite(top) ? top : h.cy - EXTENT;
  if (h.xmin !== undefined) b.createFixture(new Edge(at(lo, up), at(lo, bottom)), wall);
  if (h.xmax !== undefined) b.createFixture(new Edge(at(hi, up), at(hi, bottom)), wall);
  if (Number.isFinite(top)) b.createFixture(new Edge(at(lo, top), at(hi, top)), wall);
  sub.statics = b;
  sub.shape = shapeOf(h);
  for (const { body } of sub.recs.values()) body.setAwake(true);
}

/** Brings a seat's statics to its head: rebuilt when its shape changed, moved when only the head did. */
function seat(sub: Sub, h: Head) {
  sub.head = h;
  if (shapeOf(h) !== sub.shape) return build(sub, h);
  const p = sub.statics!.getPosition();
  if (p.x * S !== h.cx || p.y * S !== h.cy) sub.statics!.setPosition(new Vec2(h.cx / S, h.cy / S));
}

function subFor(world: World, h: Head, to: string): Sub {
  const all = subsOf.get(world) ?? subsOf.set(world, new Map()).get(world)!;
  let sub = all.get(to);
  if (sub) return sub;
  const pw = new PWorld({ gravity: new Vec2(0, G), allowSleep: true });
  sub = { pw, statics: null, shape: "", recs: new Map(), head: h, touched: new Set(), normal: new Map() };
  const s = sub;
  const kind = (c: Contact) => [c.getFixtureA().getUserData() as Kind, c.getFixtureB().getUserData() as Kind] as const;
  pw.on("pre-solve", (c: Contact) => {
    const [ka, kb] = kind(c);
    // Kept (#1507): the cup is open on top, so a disc under its surface (launched from inside the head) passes up through it.
    if (ka.k === "cup" || kb.k === "cup") {
      const d = ka.k === "disc" ? ka.d : kb.k === "disc" ? kb.d : null, p = d && s.recs.get(d)?.body.getPosition();
      if (p && p.y * S > surface(s.head, p.x * S) - R * 0.9) c.setEnabled(false);
    }
    // The accepted stand-in (#1505): spin is damped only in a step the disc touches something; flight keeps its spin.
    // Pre-solve runs before Box2D integrates this step's velocities, so the damping takes in the same step; it is a
    // field, not a change to the world.
    if (c.isEnabled() && c.isTouching()) for (const k of [ka, kb]) if (k.k === "disc") { s.touched.add(k.d); s.recs.get(k.d)?.body.setAngularDamping(weight.damp); }
    // The first contact with the cup or a landed disc is the landing, at the speed the pair closes at (velocities are pre-impact here).
    const wm = c.isEnabled() && c.getWorldManifold(null);
    if (!wm) return;
    const va = c.getFixtureA().getBody().getLinearVelocity(), vb = c.getFixtureB().getBody().getLinearVelocity();
    const closing = ((va.x - vb.x) * wm.normal.x + (va.y - vb.y) * wm.normal.y) * PXF;
    for (const [me, other, v] of [[ka, kb, va], [kb, ka, vb]] as const) {
      if (me.k !== "disc" || other.k === "wall" || (other.k === "disc" && !other.d.landed) || me.d.landed || closing <= 0.3) continue;
      me.d.landed = true;
      me.d.hit = { speed: Math.abs(closing), vx: v.x * PXF };
    }
  });
  // A disc any solved contact touched this step is in contact, whether or not it is still touching at the end of it.
  pw.on("post-solve", (c: Contact, imp: { normalImpulses: number[] }) => {
    const ks = kind(c);
    for (const k of ks) if (k.k === "disc") s.touched.add(k.d);
    // The cup's normal impulse this step, per disc: what Coulomb rolling resistance scales with (read here, applied after the step).
    const d = ks[0].k === "disc" ? ks[0].d : ks[1].k === "disc" ? ks[1].d : null;
    if (d && (ks[0].k === "cup" || ks[1].k === "cup")) s.normal.set(d, (s.normal.get(d) ?? 0) + imp.normalImpulses.reduce((a, b) => a + b, 0));
  });
  all.set(to, sub);
  return sub;
}

function addBody(sub: Sub, d: Disc, wRad: number, fly: boolean) {
  // The disc's mass, not its middle, follows the launch parabola: start the mass where the arc starts and give it the arc's velocity.
  if (fly) {
    const c = centerOf({ ...d, x: 0, y: 0 });
    d.x -= c.x; d.y -= c.y; d.px = d.x; d.py = d.y;
  }
  // A flight is a bullet: at up to ~54px a step it would pass through a 38px disc between steps without continuous collision.
  const body = sub.pw.createBody({ type: "dynamic", bullet: fly, position: new Vec2(d.x / S, d.y / S), angle: d.ang / RAD, linearVelocity: new Vec2(d.vx / PXF, d.vy / PXF), angularVelocity: wRad });
  body.createFixture(new Circle(R / S), { density: DENSITY, friction: weight.mu, restitution: weight.e, userData: { k: "disc", d } satisfies Kind });
  // The center of mass sits below the disc's middle, so gravity rights it. Set before any step; the origin's velocity is kept.
  const m = body.getMass(), r = R / S;
  body.setMassData({ mass: m, center: new Vec2(0, (weight.d * R) / S), I: weight.iGeo * m * r * r });
  if (fly) body.setLinearVelocity(new Vec2(d.vx / PXF, d.vy / PXF));
  sub.recs.set(d, { body, nudges: 0 });
}

/** One 60Hz step for every disc. */
export function stepWorld(world: World) {
  const subs = subsOf.get(world);
  for (const b of world.discs) {
    if (b.mode !== "still" || b.dead) continue;
    b.px = b.x; b.py = b.y; b.pa = b.ang;
    if (b.wantLeave || (b.stillAge += THROW_DT) >= STILL_HOLD_MS) b.dead = true;
  }
  for (const [to, sub] of subs ?? []) {
    const live = [...sub.recs.entries()].filter(([d]) => !d.dead);
    if (live.length) seat(sub, live[live.length - 1][0].head);
    sub.touched.clear();
    sub.normal.clear();
    for (const [d, rec] of live) {
      const body = rec.body;
      d.px = d.x; d.py = d.y; d.pa = d.ang;
      // The stage moves a disc with its head (layout, scroll): follow it, as it follows the cup.
      const p = body.getPosition();
      if (Math.abs(p.x * S - d.x) > 1e-6 || Math.abs(p.y * S - d.y) > 1e-6) { body.setPosition(new Vec2(d.x / S, d.y / S)); body.setAwake(true); }
      // After its hold (or when a newer arrival wants the place) a disc is nudged toward the middle of the table, and again after a while if it is still there.
      if (d.landed && d.mode !== "free") {
        d.sleepN++;
        // Like a full column, a disc come to rest over the felt's clip (on another, where the seat has room for one) has no place: it is flicked off.
        if (d.y < ceiling(d.head) && Math.hypot(d.vx, d.vy) < 0.5) d.wantLeave = true;
        if (d.wantLeave || d.sleepN * THROW_DT >= d.hold) {
          const dir = d.head.cx < d.head.w / 2 ? 1 : -1, c = body.getPosition();
          // A flick on the top of the disc, harder each time it fails to go: the speed it is to leave at, whatever it was doing.
          const dv = (dir * NUDGE * Math.min(3, 1 + 0.5 * rec.nudges++) - d.vx) / PXF;
          body.applyLinearImpulse(new Vec2(dv * body.getMass(), 0), new Vec2(c.x, c.y - R / S), true);
          d.wantLeave = false;
          sub.touched.add(d);
          d.hold = d.sleepN * THROW_DT + THROW_HOLD_MS * 0.6;
        }
      }
      body.setAngularDamping(0);
    }
    const kept = Settings.maxLinearCorrection;
    Settings.maxLinearCorrection = MAX_CORRECTION;
    try { sub.pw.step(DT, VI, PI); } finally { Settings.maxLinearCorrection = kept; }
    // Coulomb rolling resistance: a torque impulse c r N against the spin, never more than stops it. N is last step's
    // (post-solve), so it lags a step: Planck forbids changing a body inside a callback.
    for (const [d, { body }] of live) {
      const n = sub.normal.get(d), w = body.getAngularVelocity();
      if (!n || !d.landed || w === 0) continue;
      const j = Math.min(weight.roll * (R / S) * n, Math.abs(w) * (body.getInertia() - body.getMass() * ((weight.d * R) / S) ** 2));
      body.applyAngularImpulse(-Math.sign(w) * j, false);
    }
    for (const [d, { body }] of live) {
      const p = body.getPosition(), v = body.getLinearVelocity(), h = d.head;
      d.x = p.x * S; d.y = p.y * S; d.vx = v.x * PXF; d.vy = v.y * PXF;
      d.ang = body.getAngle() * RAD; d.va = (body.getAngularVelocity() * RAD) / 60;
      d.n++;
      d.sc = Math.min(1, 0.5 + d.n / 7);
      d.asleep = !body.isAwake();
      d.contact = sub.touched.has(d);
      // Continuous collision is for flight: a landed disc moves slowly, and a bullet's TOI sub-step pops an overlap out whole.
      if (d.landed && body.isBullet()) body.setBullet(false);
      for (let e = body.getContactList(); e; e = e.next) if (e.contact.isTouching() && e.contact.isEnabled()) d.contact = true;
      // Below its seat and falling, having been over it: off the head, it falls behind the seats.
      if (d.mode === "air" && d.y > seatY(h) + 6 && d.vy > 0) d.mode = "free";
      if (d.mode === "free" && d.py > h.fall + R) d.dead = true;
      if (d.dead) { sub.pw.destroyBody(body); sub.recs.delete(d); }
    }
    if (!sub.recs.size) { sub.pw.destroyBody(sub.statics!); subs!.delete(to); }
  }
  world.discs = world.discs.filter((b) => !b.dead);
}

/**
 * Runs the fixed 60Hz steps a frame owes (a stalled tab catches up at most 3) and returns how far the clock
 * sits into the next step, 0 to 1: paint at that point between the last two steps.
 */
export function advance(world: World, clock: { last: number; acc: number }, now: number) {
  clock.acc = Math.min(clock.acc + (clock.last ? now - clock.last : THROW_DT), THROW_DT * 3);
  clock.last = now;
  for (; clock.acc >= THROW_DT; clock.acc -= THROW_DT) stepWorld(world);
  return clock.acc / THROW_DT;
}

/** Where to paint a disc `a` of the way from its last step to the next. */
export const paintAt = (d: Disc, a: number) => ({ x: d.px + (d.x - d.px) * a, y: d.py + (d.y - d.py) * a, ang: d.pa + (d.ang - d.pa) * a });

const inColumn = (b: Disc) => !b.dead && b.mode !== "free" && !b.wantLeave;
export const columnOf = (world: World, to: string) => world.discs.filter((b) => b.to === to && inColumn(b)).sort((a, b) => a.seq - b.seq);

/**
 * Starts a disc's life. `from` is the thrower's head (the target's for a self emote). `how`: "fly" arcs
 * from the thrower and is the engine's from there; "place" puts it, landed, on the top of the column
 * (Calm for a throw not involving you, or past the flight cap); "still" is reduced motion, shown whole in its
 * slot and then gone. A full column nudges its oldest disc off.
 */
export function addDisc(world: World, ev: ThrowEvent, head: Head, from: Head, how: "fly" | "place" | "still", rnd: () => number = Math.random): Disc {
  const col = columnOf(world, ev.to);
  // Kept (#1507): a full column flicks its oldest off, so a seat never stacks past the room under the clip.
  if (col.length >= capOf(head)) col[0].wantLeave = true;
  const jx = (rnd() - 0.5) * 3;
  const b: Disc = {
    ...ev, seq: ++world.seq, head, mode: "air", x: 0, y: 0, vx: 0, vy: 0, ang: 0, va: 0, sc: 0.5, op: 1, n: 0,
    landed: false, asleep: false, slide: false, sleepN: 0, wantLeave: false, contact: false, dead: false, hit: null,
    th: 0, w: 0, stillAge: 0, hold: THROW_HOLD_MS, px: 0, py: 0, pa: 0,
  };
  const sub = how === "still" ? null : subFor(world, head, ev.to);
  if (sub) seat(sub, head);
  // The top of what already sits there, for a self emote's start and a placed disc.
  const top = Math.min(seatY(head), ...[...(sub?.recs.keys() ?? [])].filter((d) => d.mode !== "free").map((d) => d.y - DISC));
  let w = 0;
  // Spawn policy: a point a disc of this seat still covers (two throws from one seat a tick apart, a full seat) is taken.
  const others = [...(sub?.recs.keys() ?? [])].filter((d) => !d.dead);
  const taken = (x: number, y: number) => others.some((d) => Math.hypot(d.x - x, d.y - y) < DISC + weight.d * R);
  if (how === "fly") {
    const f = flightFor(from, head, ev.from === ev.to, top, jx, rnd, taken);
    Object.assign(b, f.state);
    w = (f.state.va / RAD) * 60;
  } else if (how === "place") {
    // On top of what is there, or beside it (outer side first) where the felt's clip leaves no room above, inside the rails.
    const room = top >= ceiling(head) + 1, side = head.cx < head.w / 2 ? -1 : 1;
    const lo = (head.xmin ?? -Infinity) + R + 1, hi = (head.xmax ?? Infinity) - R - 1;
    const spots = [...(room ? [[head.cx + jx, top]] : []), ...[side, -side].map((k) => head.cx + k * DISC).map((x) => [x, restY(head, 0, x)])];
    // No free spot: the one farthest from the others, which the solver then opens at 2px a pass.
    const clear = (x: number, y: number) => Math.min(Infinity, ...others.map((d) => Math.hypot(d.x - x, d.y - y)));
    const [x, y] = spots.find(([sx, sy]) => sx >= lo && sx <= hi && !taken(sx, sy))
      ?? spots.map(([sx, sy]) => [Math.min(hi, Math.max(lo, sx)), sy]).sort((p, q) => clear(q[0], q[1]) - clear(p[0], p[1]))[0];
    Object.assign(b, { x, y, sc: 1, landed: true });
  }
  else Object.assign(b, { x: head.cx + jx, y: Math.max(ceiling(head), restY(head, col.length, head.cx + jx)), sc: 1, mode: "still" });
  b.hold = THROW_HOLD_MS * (0.85 + rnd() * 0.3);
  b.px = b.x; b.py = b.y; b.pa = b.ang;
  world.discs.push(b);
  if (sub) addBody(sub, b, w, how === "fly");
  return b;
}

/** `phoneArc`: an upward throw to a head with no `sky` (under 760px) arcs as tall as the room under the felt's clip allows (#1409). */
export const tuning = { phoneArc: true };

/**
 * The weighted disc (#1505): `d` is how far under its middle the center of mass sits, in radii; `iGeo` its inertia
 * about the middle, in m r^2 (a uniform disc is 0.5); `mu` the disc-cup friction; `roll` the Coulomb rolling-resistance
 * coefficient (a torque c r N against the spin; c r / d is under sin 5 degrees, so it cannot hold a disc tilted past 5);
 * `damp` the viscous spin damping applied while in contact (the accepted stand-in); `e` the disc and cup restitution
 * (a drop from 100px rebounds 1px); `maxSpin` the launch back spin's cap, deg per frame (it binds only for flights
 * landing over ~9px a frame sideways; 15 or 25 leaves too many lone landings rolling to right themselves in time). The cup has a flat floor of half width `flat`, then a rim of radius `cupR`, to a half width `cupW`:
 * a weighted disc rolling without slipping on a slope rests tilted by asin(sin(slope) R / d), so it is upright only on a flat floor.
 */
export const weight = { e: 0.1, d: 0.5, iGeo: 0.5, mu: 1.5, roll: 0.03, damp: 8, maxSpin: 50, cupR: 79, cupW: 55, flat: 30 };

/** Launch velocity for a flight of `n` frames that lands `dx`, `dy` away, as the solver integrates pure gravity (v += g, then x += v): exact. */
const shoot = (dx: number, dy: number, n: number) => ({ vx: dx / n, vy: (dy - (THROW_G * n * (n + 1)) / 2) / n });
/** The highest y a flight of `n` frames reaches from `y0` at `vy`. */
function apexOf(y0: number, vy: number, n: number) {
  let top = y0;
  for (let i = 1; i <= n; i++) top = Math.min(top, y0 + i * vy + (THROW_G * i * (i + 1)) / 2);
  return top;
}

/** The launch for a throw at `head`'s cup: the arc, and the backspin that leaves it a speed the cup can hold. */
function flightFor(a: Head, hd: Head, self: boolean, top: number, jx: number, rnd: () => number, taken: (x: number, y: number) => boolean) {
  const tx = (self ? a.cx + (rnd() - 0.5) * 20 : hd.cx) + jx, ty = seatY(hd);
  // A self emote leaves from above the head, not from inside it: the cup is open on top, but the stack is not.
  // The release point is the mass's: the middle may sit up to `wob` over it, so that much more room is kept under the clip.
  const wob = weight.d * R;
  let x0 = a.cx, y0 = self ? Math.max(ceiling(hd) + 1 + wob, top - DISC * 0.6) : a.cy - a.r * 0.55;
  // A taken release point moves a disc's width toward the target, else away, else up, inside the rails and under the clip.
  const lo = (hd.xmin ?? -Infinity) + R + 1, hi = (hd.xmax ?? Infinity) - R - 1, up = (hd.sky ?? hd.top ?? -Infinity) + R + 1 + wob;
  const gap = DISC + weight.d * R, toward = tx >= x0 ? gap : -gap;
  const spot = [[0, 0], [toward, 0], [-toward, 0], [0, -gap]].map(([ox, oy]) => [x0 + ox, y0 + oy]).find(([x, y]) => x >= lo && x <= hi && y >= up && !taken(x, y));
  if (spot) [x0, y0] = spot;
  const dx = tx - x0, dy = ty - y0, dist = Math.hypot(dx, dy);
  const N0 = Math.round(Math.max(34, Math.min(54, 28 + dist * 0.055)) * (0.92 + rnd() * 0.16));
  let N = N0, v = shoot(dx, dy, N), ok = false;
  // Keep the apex under the clip (the felt's top): fewer frames means a flatter arc.
  // A disc's middle wobbles about its mass's arc by its offset, so the arc keeps that much more room.
  const ceil = Math.max(a.top ?? 0, hd.top ?? 0) + R + 6 + wob;
  for (; N >= 22; N--) {
    v = shoot(dx, dy, N);
    if (apexOf(y0, v.vy, N) >= ceil) { ok = true; break; }
  }
  if (!ok) { N = 22; v = shoot(dx, dy, N); }
  const tilt = (rnd() - 0.5) * 12, jitter = 0.85 + rnd() * 0.3;
  const spin = (n: number, vx: number) => {
    // Angular momentum about the contact point is kept through a gripping landing. With the mass d under the middle
    // (inertia K about it, Q from the contact to it), back spin w = ((R-d) vt - (K+Q) keep / R) / K leaves the disc
    // rolling at `keep`, or a third of vt for a short throw; a capped spin leaves it rolling faster.
    const vt = Math.abs(vx), keep = Math.min(KEEP * jitter, vt / 3);
    const K = (weight.iGeo - weight.d ** 2) * R * R, Q = ((1 - weight.d) * R) ** 2;
    const w = Math.max(0, Math.min(weight.maxSpin, (((1 - weight.d) * R * vt - ((K + Q) * keep) / R) / K) * RAD));
    const va = -Math.sign(dx || 1) * w;
    // It is released at the angle that has it turn a whole number of times by touchdown, so it arrives upright, give or take the toss.
    return { ang: (((tilt - va * (n + TAU)) % 360) + 540) % 360 - 180, va };
  };
  const hNat = y0 - apexOf(y0, shoot(dx, 0, N0).vy, N0), above = ty - Math.max(ceil - 6, apexOf(y0, v.vy, N));
  const plain = () => ({ state: { x: x0, y: y0, ...v, ...spin(N, v.vx) } });
  if (self || (hd.sky === undefined && !tuning.phoneArc) || hd.cy > a.cy - a.r || above >= hNat / 2) return plain();
  const ty1 = Math.max(ty, ceiling(hd));
  let h = Math.min(hNat, ty1 - ceil), over: number | undefined, floor = ceil;
  // Over the rail it may rise to 2px under the chrome above the felt.
  if (h < hNat / 2 && hd.sky !== undefined) { h = Math.min(hNat, ty1 - hd.sky - R - 2 - wob); over = hd.sky + R; floor = hd.sky + R + 2 + wob; }
  if (h <= above) return plain();
  // The frame count whose arc peaks nearest `h` over the target without rising past the room there is.
  let best: { n: number; err: number } | null = null;
  for (let k = 22; k <= 140; k++) {
    const t = apexOf(y0, shoot(dx, ty1 - y0, k).vy, k);
    if (t < floor - 1e-9) break;
    const err = Math.abs(t - (ty1 - h));
    if (!best || err < best.err) best = { n: k, err };
  }
  if (!best) return plain();
  N = best.n;
  const s = shoot(dx, ty1 - y0, N);
  return { state: { x: x0, y: y0, ...s, ...spin(N, s.vx), sky: over } };
}

/** Where a disc's mass is centered, px, below its middle. A free disc's mass follows the parabola; its painted middle wobbles about it while it spins. */
export const centerOf = (d: Disc) => {
  const a = d.ang / RAD, o = weight.d * R;
  return { x: d.x - Math.sin(a) * o, y: d.y + Math.cos(a) * o };
};

/** Squash on first contact: amount from the impact speed. */
export const squashFor = (speed: number) => Math.max(0.06, Math.min(0.17, speed * 0.012));
