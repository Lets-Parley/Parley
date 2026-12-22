/**
 * One gravity for every motion world, each at its own scale. `WORLD_G` is in m/s²
 * and a scale is the px one meter spans in that world, so a world's gravity
 * is `WORLD_G * scale` px/s². WORLD_G = 8 keeps every product exact in binary floating
 * point (the scales are multiples of 1/8), so nothing drifts from the
 * gravities these worlds shipped with. It is not Earth's 9.8: only the
 * products `WORLD_G * scale` mean anything on screen.
 */
export const WORLD_G = 8;

/** Closed-form arcs (physics.ts, the estimate drop): 2600 px/s². */
export const CLOSED_FORM_PX_PER_M = 325;
/** The Planck throw world: 1620 px/s², which is 0.45 px per frame squared at 60 Hz. */
export const THROWS_PX_PER_M = 202.5;
/** Vote bars falling into place: 4200 px/s². */
export const VOTE_BARS_PX_PER_M = 525;
/** The tumbleweed's px per m, per px of its radius: gravity is 33 r px/s². */
export const TUMBLEWEED_PX_PER_M_PER_R = 4.125;

/**
 * How much of its speed anything falling onto the table keeps when it lands:
 * seats dropping in (`DROP_RESTITUTION`, the `seat-drop` keyframe stops),
 * `fallFrames` and the vote-bar discs.
 */
export const TABLE_RESTITUTION = 0.35;

/** The scale at which a card thrown `arcPx` above the chord in `ms` falls under WORLD_G. */
export const cardThrowScale = (arcPx: number, ms: number) => (8 * arcPx * 1e6) / (ms * ms) / WORLD_G;

/** High-five confetti thrown from the burst: 850 px/s². */
export const CONFETTI_PX_PER_M = 106.25;
/**
 * Snappy cartoon (#1534, owner): reaction motion (pile-on, kick, card throw, baton, estimate stamp) runs at
 * its world's gravity times this, so the same arcs fly in 1/1.5 the time (T goes as 1/sqrt(g)).
 */
export const SNAPPY_G_SCALE = 2.25;
/** In flight a thrown thing stretches along its velocity, 1 + 0.00025 per px/s, at most 1.3, volume kept. */
export const SNAPPY_STRETCH = { perPxS: 0.00025, max: 0.3 };
/** On impact it flattens to 0.6 of its size along the contact normal for that one frame. */
export const SNAPPY_IMPACT_SQUASH = 0.4;
/** Whatever is struck flinches twice the emote throws' squash (`squashFor`) for the same closing speed. */
export const SNAPPY_FLINCH = 2;

/** The kudos desk's friction on a note slid across it, px/s². */
export const KUDOS_FRICTION = 2400;

export const GRAVITY = WORLD_G * CLOSED_FORM_PX_PER_M;
export const VOTE_BARS_GRAVITY = WORLD_G * VOTE_BARS_PX_PER_M;
export const CONFETTI_GRAVITY = WORLD_G * CONFETTI_PX_PER_M;
