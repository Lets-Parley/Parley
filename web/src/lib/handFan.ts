/**
 * The Tabletop hand's arc fan, after the prototype's `layoutFan`: cards spread
 * at up to 58px per card with a tilt and an arc. The fan is used only at its
 * full 58px spread, so every card shows at least 58px; a narrower container
 * gets the non-overlapping wrap instead (null).
 */
export type FanLayout = {
  cw: number;
  /** Bottom offset so the outer corners clear the dock edge. */
  fb: number;
  height: number;
  cards: { x: number; rot: number; dy: number }[];
};

export const FAN_CARD = 64;
export const FAN_SPREAD = 58;

export function fanLayout(width: number, n: number): FanLayout | null {
  if (n < 2) return null;
  const sp = Math.min(FAN_SPREAD, (width - FAN_CARD - 28) / (n - 1));
  if (sp < FAN_SPREAD) return null;
  const cw = FAN_CARD;
  const maxRot = Math.min(13, sp / 4.4);
  const arc = Math.min(20, sp / 2.9);
  const fb = arc + 10 + (cw / 2) * Math.sin((maxRot * Math.PI) / 180);
  const mid = (n - 1) / 2;
  return {
    cw,
    fb,
    height: Math.ceil((cw * 64) / 46 + fb + 24),
    cards: Array.from({ length: n }, (_, i) => {
      const t = (i - mid) / mid;
      return { x: (i - mid) * sp, rot: t * maxRot, dy: t * t * arc };
    }),
  };
}
