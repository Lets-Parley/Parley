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
 * Gravity cards, per px of felt width: 1.576 px/s² per px, 1355 px/s² at an
 * 860 px felt. Picked so the top card's weight sits on the felt at exactly its
 * shipped depth (the felt carries none of it); lighter cards get support.
 */
export const SINK_PX_PER_M_PER_FELT_PX = 0.197;

/**
 * How much of its speed anything falling onto the table keeps when it lands:
 * seats dropping in (`DROP_RESTITUTION`, the `seat-drop` keyframe stops),
 * `fallFrames` and the vote-bar discs.
 */
export const TABLE_RESTITUTION = 0.35;

/** The scale at which a card thrown `arcPx` above the chord in `ms` falls under WORLD_G. */
export const cardThrowScale = (arcPx: number, ms: number) => (8 * arcPx * 1e6) / (ms * ms) / WORLD_G;

export const GRAVITY = WORLD_G * CLOSED_FORM_PX_PER_M;
export const VOTE_BARS_GRAVITY = WORLD_G * VOTE_BARS_PX_PER_M;
