export const MK_GAP = 8;
/** Closest a Median tick and a distinct Mean diamond sit on one row, px; nearer, the labels stack. */
export const MARK_MIN = 24;
/**
 * Median and Mean on one row under the axis, each label beside its mark on
 * the side away from the other, flipped inward at a strip end: which side
 * each label takes (true = left), or undefined when, at the labels' measured
 * widths, one would leave the strip or meet the other label or mark. Then
 * the two stack, as they do when two distinct marks sit under MARK_MIN apart.
 */
export function marksRow(medianStep: number, meanStep: number, n: number, width: number, [wMed, wMean]: number[]) {
  if (!width || !wMed || !wMean) return undefined;
  const xm = ((medianStep + 0.5) / n) * width;
  const xe = ((meanStep + 0.5) / n) * width;
  if (xm !== xe && Math.abs(xm - xe) < MARK_MIN) return undefined;
  const span = (x: number, w: number, left: boolean) => (left ? [x - MK_GAP - w, x - MK_GAP] : [x + MK_GAP, x + MK_GAP + w]);
  const inside = ([a, b]: number[]) => a >= 0 && b <= width;
  const side = (x: number, w: number, left: boolean) => (inside(span(x, w, left)) ? left : !left);
  const med = side(xm, wMed, xm <= xe);
  const mean = side(xe, wMean, xe < xm);
  const a = span(xm, wMed, med);
  const b = span(xe, wMean, mean);
  const clear = (s: number[], x: number) => x < s[0] - 2 || x > s[1] + 2;
  const apart = a[1] + MK_GAP <= b[0] || b[1] + MK_GAP <= a[0];
  return inside(a) && inside(b) && apart && clear(a, xe) && clear(b, xm) ? { med, mean } : undefined;
}
