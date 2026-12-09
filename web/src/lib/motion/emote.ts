/**
 * The seat emote's arrival (prototype `emoteFrom`): it pops off the avatar at
 * 0.4 scale, flies a ballistic arc, and bounces on the head until the bounce
 * is too small to see. Simulated to rest in 16.7ms frames, in px relative to
 * where it started; the caller plays the frames linearly.
 */
export const EMOTE_GRAVITY = 0.45; // px per frame²
export const EMOTE_RESTITUTION = 0.42;
export const EMOTE_REST_VY = 1.3;
export const EMOTE_HOLD_MS = 1100;
export const EMOTE_SINK_MS = 220;
export const EMOTE_REDUCED_MS = 1800;

export type EmoteFrame = { x: number; y: number; ang: number; sc: number };

/** `floor` is the resting y (negative: above the start). Capped so a bad input cannot spin forever. */
export function simulateEmote({ vx, vy, va, floor }: { vx: number; vy: number; va: number; floor: number }): EmoteFrame[] {
  let x = 0, y = 0, ang = 0, sc = 0.4;
  const frames: EmoteFrame[] = [{ x, y, ang, sc }];
  for (let t = 1; t <= 600; t++) {
    vy += EMOTE_GRAVITY;
    x += vx;
    y += vy;
    ang += va;
    sc = Math.min(1, 0.4 + t / 9);
    if (y >= floor && vy > 0) {
      y = floor;
      vy = -vy * EMOTE_RESTITUTION;
      vx *= 0.5;
      va = -va * 0.4;
      ang *= 0.5;
      if (Math.abs(vy) < EMOTE_REST_VY) {
        frames.push({ x, y, ang: 0, sc: 1 });
        return frames;
      }
    }
    frames.push({ x, y, ang, sc });
  }
  frames.push({ x, y: floor, ang: 0, sc: 1 });
  return frames;
}
