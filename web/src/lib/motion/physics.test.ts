import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DROP_RESTITUTION,
  GRAVITY,
  bounceOff,
  kickSpin,
  dropBounce,
  offScreenTest,
  projectileAt,
  simulateThrow,
  solveContact,
  solveThrow,
  BOOT_TIP_SPEED,
  simulateLaunch,
  swingBoot,
} from "./physics";

describe("projectileAt", () => {
  it("is the closed form, not an integrator", () => {
    const p = projectileAt({ x: 10, y: 100 }, { x: 50, y: -200 }, 0.5);
    expect(p.x).toBeCloseTo(35, 6);
    expect(p.y).toBeCloseTo(100 - 100 + 0.5 * GRAVITY * 0.25, 6);
  });
});

describe("solveThrow", () => {
  it("lands the projectile on the target at T", () => {
    const p0 = { x: 0, y: 300 };
    const p2 = { x: 260, y: 320 };
    const { vx, vy, T } = solveThrow(p0, p2, 90);
    const hit = projectileAt(p0, { x: vx, y: vy }, T);
    expect(Math.hypot(hit.x - p2.x, hit.y - p2.y)).toBeLessThan(1);
  });

  it("still clears a target sitting above the thrower", () => {
    const p0 = { x: 0, y: 300 };
    const p2 = { x: 200, y: 120 };
    const { vx, vy, T } = solveThrow(p0, p2, 10);
    // Upward launch in screen coordinates is negative vy, and the apex has to
    // be above the target rather than merely above the thrower.
    expect(vy).toBeLessThan(0);
    const apexY = p0.y - (vy * vy) / (2 * GRAVITY);
    expect(apexY).toBeLessThan(p2.y);
    const hit = projectileAt(p0, { x: vx, y: vy }, T);
    expect(Math.hypot(hit.x - p2.x, hit.y - p2.y)).toBeLessThan(1);
  });
});

describe("solveContact", () => {
  it("finds the first touch of the two circles, not the center crossing", () => {
    const p0 = { x: 0, y: 300 };
    const center = { x: 240, y: 300 };
    const radius = 40;
    const { vx, vy, T } = solveThrow(p0, center, 80);
    const t = solveContact(p0, { x: vx, y: vy }, center, radius, T);
    expect(t).toBeLessThan(T);
    const hit = projectileAt(p0, { x: vx, y: vy }, t);
    // On the circle to sub-pixel: the impact lands ON the avatar, not near it.
    expect(Math.abs(Math.hypot(hit.x - center.x, hit.y - center.y) - radius)).toBeLessThan(0.5);
  });

  it("falls back to tMax when the path never reaches the disc", () => {
    expect(solveContact({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 999, y: 0 }, 5, 0.4)).toBe(0.4);
  });
});

describe("bounceOff", () => {
  const center = { x: 0, y: 0 };

  it("reflects a head-on hit straight back out along the normal", () => {
    // Struck dead center from the left: the normal is -x, and nothing is
    // tangential, so the recoil is pure normal and reversed.
    const { velocity } = bounceOff({
      hit: { x: -10, y: 0 },
      v: { x: 400, y: 0 },
      center,
      spin: 0,
      radius: 10,
    });
    expect(velocity.x).toBeCloseTo(-400 * 0.45, 6);
    expect(velocity.y).toBeCloseTo(0, 6);
  });

  it("grips a glancing blow with friction and rolls the emoji off it", () => {
    // Top of the disc: n = (0, -1), t = (1, 0). v = (300, 400) at 500 px/s: vn = -400, slip 300.
    // Rolling would need jt = -100; Coulomb allows 0.2 * 1.45 * 400 = 116, so -100 it is.
    // Normal: 400 - 400 * 1.45 = -180. Tangential: 300 - 100 = 200. Spin: 2 * 100 / 10 rad/s.
    const g = bounceOff({ hit: { x: 0, y: -10 }, v: { x: 300, y: 400 }, center, spin: 0, radius: 10 });
    expect(g.velocity.x).toBeCloseTo(200, 6);
    expect(g.velocity.y).toBeCloseTo(-180, 6);
    expect(g.spin).toBeCloseTo((20 * 180) / Math.PI, 6);
  });

  it("changes spin less head-on than glancing at the same speed", () => {
    // Both at 500 px/s. Head-on: no slip, so no friction impulse and the spin is untouched.
    const headOn = bounceOff({ hit: { x: 0, y: -10 }, v: { x: 0, y: 500 }, center, spin: 100, radius: 10 });
    const glancing = bounceOff({ hit: { x: 0, y: -10 }, v: { x: 300, y: 400 }, center, spin: 100, radius: 10 });
    // Head-on: the only slip is the spin's own rim speed, 1.74533 * 10 = 17.4533 px/s; jt = 5.8178,
    // so w = 1.74533 - 2 * 5.8178 / 10 = 0.58178 rad/s = 33.333 deg/s.
    expect(headOn.spin).toBeCloseTo(100 / 3, 3);
    // Glancing: slip 300 - 17.4533 = 282.547; jt = -94.182 (under the 116 cap); w = 1.74533 + 18.8365 = 20.5818 rad/s.
    expect(glancing.spin).toBeCloseTo(1179.25, 1);
    expect(Math.abs(headOn.spin - 100)).toBeLessThan(Math.abs(glancing.spin - 100));
  });

  it("only touches spin through contact: a frictionless graze keeps it", () => {
    // vn = 0: no normal impulse, so no friction either.
    const graze = bounceOff({ hit: { x: 0, y: -10 }, v: { x: 400, y: 0 }, center, spin: 100, radius: 10 });
    expect(graze.spin).toBeCloseTo(100, 6);
    expect(graze.velocity.x).toBeCloseTo(400, 6);
  });
});

const bounds = {
  box: { width: 24, height: 24 },
  viewport: { width: 800, height: 600 },
  offset: { x: 0, y: 0 },
};

/** The translate() of a frame, back as a point in the layer's coordinates. */
const at = (f: { transform: string }, p0: { x: number; y: number }) => {
  const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(f.transform);
  if (!m) throw new Error(`no translate in ${f.transform}`);
  return { x: p0.x + Number(m[1]), y: p0.y + Number(m[2]) };
};

describe("simulateThrow", () => {
  const p0 = { x: 0, y: 320 };
  const center = { x: 220, y: 300 };
  const throwIt = (spin = 200) =>
    simulateThrow({ p0, center, hitRadius: 37, radius: 12, rise: 84, spin, bounds });

  it("keeps a monotonic, complete keyframe list", () => {
    const { frames, durationMs, impactMs } = throwIt();
    expect(impactMs).toBeGreaterThan(0);
    expect(durationMs).toBeGreaterThan(impactMs);
    expect(frames[0].offset).toBe(0);
    expect(frames[frames.length - 1].offset).toBe(1);
    expect(frames[frames.length - 1].opacity).toBe(0);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i].offset).toBeGreaterThanOrEqual(frames[i - 1].offset);
    }
  });

  it("never holds the emoji still — it bounces off and keeps moving", () => {
    const { frames, durationMs, impactMs } = throwIt();
    // The last frame is the cut at the off-screen sample (same place, opacity 0), not a move.
    const after = frames.slice(0, -1).filter((f) => f.offset > impactMs / durationMs);
    expect(after.length).toBeGreaterThan(4);
    // Every post-contact frame is somewhere new: nothing is parked on the disc.
    const points = after.map((f) => at(f, p0));
    for (let i = 1; i < points.length; i++) {
      expect(Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)).toBeGreaterThan(0);
    }
    expect(new Set(after.map((f) => f.transform)).size).toBe(after.length);
  });

  it("reverses direction at contact", () => {
    const { frames, durationMs, impactMs } = throwIt();
    const hitAt = impactMs / durationMs;
    const before = frames.filter((f) => f.offset <= hitAt).map((f) => at(f, p0));
    const post = frames.filter((f) => f.offset > hitAt).map((f) => at(f, p0));
    const inX = before[before.length - 1].x - before[before.length - 2].x;
    const outX = post[0].x - before[before.length - 1].x;
    expect(inX).toBeGreaterThan(0);
    expect(outX).toBeLessThan(0);
  });

  it("stays opaque in view and is gone only once wholly off screen", () => {
    const { frames, impactSpeed } = throwIt();
    const gone = offScreenTest(bounds);
    const last = at(frames[frames.length - 1], p0);
    expect(gone({ x: last.x - 12, y: last.y - 12 })).toBe(true);
    // Every frame but the last (already off screen) is fully opaque: no dissolve in view.
    expect(frames.slice(0, -1).every((f) => f.opacity === 1)).toBe(true);
    expect(frames.slice(0, -2).some((f) => { const p = at(f, p0); return gone({ x: p.x - 12, y: p.y - 12 }); })).toBe(false);
    expect(impactSpeed).toBeGreaterThan(0);
    // The cut: the last two frames share one offset, opaque then gone, so nothing fades between samples.
    const [a, b] = frames.slice(-2);
    expect(a.offset).toBe(b.offset);
    expect([a.opacity, b.opacity]).toEqual([1, 0]);
  });
});

describe("simulateThrow cartoon", () => {
  it("stretches along the velocity in flight and flattens on the normal at impact", () => {
    const p0 = { x: 0, y: 320 }, center = { x: 220, y: 300 };
    const plain = simulateThrow({ p0, center, hitRadius: 37, radius: 12, rise: 84, spin: 0, bounds: { box: { width: 24, height: 24 }, viewport: { width: 800, height: 600 }, offset: { x: 0, y: 0 } } });
    const toon = simulateThrow({ p0, center, hitRadius: 37, radius: 12, rise: 84, spin: 0, bounds: { box: { width: 24, height: 24 }, viewport: { width: 800, height: 600 }, offset: { x: 0, y: 0 } }, stretch: { perPxS: 0.00025, max: 0.3 }, impactSquash: 0.4 });
    // Release: vy = -sqrt(2 * 2600 * 84) = -660.91; dy = -20, so T = (660.91 + sqrt(660.91² - 2 * 2600 * 20)) / 2600
    // = (660.91 + 576.89) / 2600 = 0.47608 s and vx = 220 / T = 462.11. Speed 806.4 px/s: stretch 1 + 0.2016 = 1.202
    // (under the 1.3 cap), volume kept, along atan2(-660.91, 462.11) = -55.04 deg.
    const m = /rotate\((-?[\d.]+)deg\) scale\(([\d.]+), ([\d.]+)\) rotate\((-?[\d.]+)deg\)/.exec(toon.frames[0].transform)!;
    const [axis, k0, k1, back] = m.slice(1).map(Number);
    expect(axis).toBeCloseTo(-55.0, 0);
    expect(back).toBeCloseTo(55.0, 0);
    const k = [k0, k1];
    expect(k[0]).toBeCloseTo(1.202, 2);
    expect(k[0] * k[1]).toBeCloseTo(1, 2);
    expect(plain.frames[0].transform).not.toMatch(/scale\([\d.]+, /);
    // A zero stretch leaves the transform exactly as the plain throw's.
    const flat = simulateThrow({ p0, center, hitRadius: 37, radius: 12, rise: 84, spin: 0, bounds: { box: { width: 24, height: 24 }, viewport: { width: 800, height: 600 }, offset: { x: 0, y: 0 } }, stretch: { perPxS: 0, max: 0.3 } });
    expect(flat.frames.map((f) => f.transform)).toEqual(plain.frames.map((f) => f.transform));
    // The impact frame flattens to 0.6 along the normal, 1/0.6 = 1.667 across.
    const hit = toon.frames.find((f) => /scale\(0\.600, 1\.667\)/.test(f.transform));
    expect(hit).toBeDefined();
  });
});

describe("kickSpin", () => {
  it("gives no spin to a hit on the line through the middle", () => {
    expect(kickSpin({ x: 20, y: 0 }, { x: 0, y: 0 }, { x: -300, y: 0 }, 20)).toBeCloseTo(0, 9);
  });
  it("spins a hit on the top of the disc from the friction impulse only", () => {
    // r = (0, -20), n = (0, 1), v = (-300, 400): vn = 400, slip 300; jt = min(100, 0.2 * 400 = 80) = 80.
    // r x (-80, 0) = -1600; over R²/2 = 200, -8 rad/s.
    expect(kickSpin({ x: 0, y: -20 }, { x: 0, y: 0 }, { x: -300, y: 400 }, 20)).toBeCloseTo((-8 * 180) / Math.PI, 6);
  });
  it("gives no spin to a pure graze with no normal push", () => {
    expect(kickSpin({ x: 0, y: -20 }, { x: 0, y: 0 }, { x: -300, y: 0 }, 20)).toBeCloseTo(0, 9);
  });
});

describe("offScreenTest", () => {
  it("reports not gone while the sweep circle still overlaps the viewport", () => {
    const gone = offScreenTest({
      box: { width: 40, height: 40 },
      viewport: { width: 100, height: 100 },
      offset: { x: 0, y: 0 },
    });
    // The box's own rect (-45..-5) has left the viewport entirely, but a
    // tumbling box sweeps its circumscribing circle, which has not.
    expect(gone({ x: -45, y: 0 })).toBe(false);
    expect(gone({ x: -80, y: 0 })).toBe(true);
  });

  it("tests every edge", () => {
    const gone = offScreenTest({
      box: { width: 10, height: 10 },
      viewport: { width: 100, height: 100 },
      offset: { x: 0, y: 0 },
    });
    expect(gone({ x: 50, y: 50 })).toBe(false);
    expect(gone({ x: 200, y: 50 })).toBe(true);
    expect(gone({ x: 50, y: 200 })).toBe(true);
    expect(gone({ x: 50, y: -50 })).toBe(true);
  });
});

describe("dropBounce", () => {
  it("keeps the same fall-to-total ratio at any distance", () => {
    const near = dropBounce(40);
    const far = dropBounce(400);
    expect(near.fallMs / near.durationMs).toBeCloseTo(far.fallMs / far.durationMs, 12);
    // 1 / (1 + 2r) is what @keyframes seat-drop hard-codes as its contact stop.
    expect(near.fallMs / near.durationMs).toBeCloseTo(1 / (1 + 2 * DROP_RESTITUTION), 12);
  });

  it("grows the run as the square root of the distance", () => {
    expect(dropBounce(400).durationMs / dropBounce(100).durationMs).toBeCloseTo(2, 10);
    expect(dropBounce(40).fallMs).toBeCloseTo(Math.sqrt((2 * 40) / GRAVITY) * 1000, 10);
  });

  it("bounces to a fixed fraction of the fall", () => {
    expect(dropBounce(200).apex).toBeCloseTo(DROP_RESTITUTION ** 2 * 200, 10);
  });

  it("is inert for a seat that has nowhere to fall", () => {
    expect(dropBounce(0)).toEqual({ fallMs: 0, bounceMs: 0, durationMs: 0, apex: 0 });
    expect(dropBounce(-10).durationMs).toBe(0);
  });

  /*
   * The keyframe is static because the curve is scale-invariant, so the CSS
   * and the restitution constant are a pair. Retune one without the other and
   * the seat lands early or late at every size — this is the only thing that
   * notices.
   */
  it("agrees with the contact stop written into @keyframes seat-drop", () => {
    const css = readFileSync(resolve(process.cwd(), "src/tokens.css"), "utf8");
    const at = css.indexOf("@keyframes seat-drop");
    expect(at).toBeGreaterThan(-1);
    const body = css.slice(at, css.indexOf("\n}", at));
    // The first stop back at translateY(0) is the contact frame.
    const contact = body.match(/([\d.]+)%\s*\{\s*transform:\s*translateY\(0\)/);
    expect(contact).not.toBeNull();
    const d = dropBounce(96);
    expect(Number(contact![1]) / 100).toBeCloseTo(d.fallMs / d.durationMs, 3);
    // Everything after contact is the hop, and its highest stop is r² of the
    // fall — the other half of what pairs this keyframe to the restitution.
    const hop = body.slice(body.indexOf(contact![0]) + contact![0].length);
    const stops = [...hop.matchAll(/\* (-?[\d.]+)\)/g)].map((m) => Number(m[1]));
    expect(Math.min(...stops)).toBeCloseTo(-(DROP_RESTITUTION ** 2), 6);
  });
});

describe("swingBoot", () => {
  // The geometry the kick's call site solves: the boot waits to the right of
  // the avatar and swings in on a circle whose pivot is above the chord.
  const avatar = { x: 400, y: 300 };
  const geometry = (target = avatar, avatarR = 24, bootR = 26) => {
    const hitRadius = avatarR + bootR * 0.72;
    const contactCx = target.x + hitRadius;
    const startCx = contactCx + Math.max(150, avatarR * 6);
    const halfChord = (startCx - contactCx) / 2;
    const lift = Math.max(70, halfChord * 1.6);
    return {
      pivot: { x: (startCx + contactCx) / 2, y: target.y - lift },
      radius: Math.hypot(halfChord, lift),
      startAngle: Math.atan2(halfChord, lift),
      target,
      hitRadius,
    };
  };

  it("reaches the avatar, dipping first and rising into the contact", () => {
    const g = geometry();
    const swing = swingBoot({ ...g, angularSpeed: BOOT_TIP_SPEED / g.radius });
    expect(swing).not.toBeNull();
    const m = swing!.metrics;
    expect(m.closest).toBeLessThanOrEqual(m.hitRadius);
    expect(m.dip).toBeGreaterThan(0);
    expect(m.riseAfterDip).toBeGreaterThan(0);
    expect(m.startOffsetX).toBeGreaterThanOrEqual(150);
  });

  it("hands the seat a velocity that is up and to the left", () => {
    const g = geometry();
    const swing = swingBoot({ ...g, angularSpeed: BOOT_TIP_SPEED / g.radius })!;
    expect(swing.velocity.x).toBeLessThan(0);
    expect(swing.velocity.y).toBeLessThan(0);
  });

  it("returns null for geometry it cannot reach", () => {
    const g = geometry();
    // A target the arc never passes through: the disc is far below the circle.
    expect(swingBoot({ ...g, target: { x: g.target.x, y: g.target.y + 4000 } })).toBeNull();
    // And a boot with no push at all never gets there inside the window.
    expect(swingBoot({ ...g, angularSpeed: 0, startAngle: 0.0001 })).toBeNull();
  });

  it("keeps swinging past the contact rather than stopping on it", () => {
    const g = geometry();
    const swing = swingBoot({ ...g, angularSpeed: BOOT_TIP_SPEED / g.radius })!;
    expect(swing.durationMs).toBeGreaterThan(swing.impactMs);
    expect(swing.frames[swing.frames.length - 1].offset).toBeCloseTo(1, 6);
    // The wind-up is a hold in place, not a jump: the first two frames are
    // the same pose.
    expect(swing.frames[0].transform).toBe(swing.frames[1].transform);
  });
});

describe("simulateLaunch", () => {
  const bounds = {
    box: { width: 74, height: 150 },
    viewport: { width: 1280, height: 800 },
    offset: { x: 0, y: 0 },
  };

  it("never fades a seat that leaves the screen", () => {
    const launch = simulateLaunch({
      p0: { x: 400, y: 300 },
      v: { x: -1200, y: -900 },
      bounds,
      spin: 200,
    });
    expect(launch.exitMs).toBeLessThan(launch.durationMs + 1);
    expect(launch.frames.every((f) => f.opacity === 1)).toBe(true);
  });

  it("always fades one that does not", () => {
    // Nowhere to go: a viewport far larger than gravity can clear in the cap.
    const launch = simulateLaunch({
      p0: { x: 400, y: 300 },
      v: { x: 0, y: 0 },
      bounds: { ...bounds, viewport: { width: 100000, height: 100000 } },
      spin: 0,
    });
    expect(launch.frames[launch.frames.length - 1].opacity).toBe(0);
  });

  it("is the shared gravity, not a scripted slide", () => {
    const v = { x: -900, y: -700 };
    const p0 = { x: 400, y: 300 };
    const launch = simulateLaunch({ p0, v, bounds, spin: 0 });
    const half = launch.frames[Math.floor(launch.frames.length / 2)];
    const t = (half.offset * launch.durationMs) / 1000;
    const want = projectileAt(p0, v, t);
    expect(half.transform).toContain(`translate(${(want.x - p0.x).toFixed(2)}px`);
  });
});
