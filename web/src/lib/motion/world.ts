/**
 * One gravity for every motion world, each at its own scale. `G` is in m/s²
 * and a scale is the px one meter spans in that world, so a world's gravity
 * is `G * scale` px/s². G = 8 keeps every product exact in binary floating
 * point (the scales are multiples of 1/8), so nothing drifts from the
 * gravities these worlds shipped with.
 */
export const G = 8;

/** Closed-form arcs (physics.ts, the estimate drop): 2600 px/s². */
export const CLOSED_FORM_PX_PER_M = 325;
/** The Planck throw world: 1620 px/s², which is 0.45 px per frame squared at 60 Hz. */
export const THROWS_PX_PER_M = 202.5;
/** Vote bars falling into place: 4200 px/s². */
export const VOTE_BARS_PX_PER_M = 525;
/** The tumbleweed's px per m, per px of its radius: gravity is 33 r px/s². */
export const TUMBLEWEED_PX_PER_M_PER_R = 4.125;

/** The scale at which a card thrown `arcPx` above the chord in `ms` falls under G. */
export const cardThrowScale = (arcPx: number, ms: number) => (8 * arcPx * 1e6) / (ms * ms) / G;

export const GRAVITY = G * CLOSED_FORM_PX_PER_M;
export const VOTE_BARS_GRAVITY = G * VOTE_BARS_PX_PER_M;
