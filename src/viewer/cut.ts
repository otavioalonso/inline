// Where to split a page below a citation: in the gap between the citation's
// line and the next line of the same column, in PDF user space (y up).
import { baseline, fontSize, left, type TextItem } from "../citations/text";

export function computeCut(items: TextItem[], rect: number[]): number {
  const [x1, x2] = [Math.min(rect[0], rect[2]), Math.max(rect[0], rect[2])];
  const [y1, y2] = [Math.min(rect[1], rect[3]), Math.max(rect[1], rect[3])];
  const runs = items.filter((it) => it.str.trim() && it.width > 0);
  const right = (it: TextItem) => left(it) + it.width;

  const hit = runs
    .filter((it) => baseline(it) >= y1 - 1 && baseline(it) <= y2 + 1 && left(it) < x2 && right(it) > x1)
    .sort((a, b) => baseline(a) - baseline(b))[0];
  if (!hit) return y1 - 2;
  const base = baseline(hit);
  const size = fontSize(hit) || y2 - y1;

  // Extent of the citation's line: neighbouring runs on the same baseline,
  // stopping at a gap wide enough to be a column gutter.
  const line = runs.filter((it) => Math.abs(baseline(it) - base) < 1).sort((a, b) => left(a) - left(b));
  let [lx1, lx2] = [left(hit), right(hit)];
  for (const it of line) if (left(it) >= lx2 - 1 && left(it) - lx2 < 2 * size) lx2 = Math.max(lx2, right(it));
  for (const it of [...line].reverse()) if (right(it) <= lx1 + 1 && lx1 - right(it) < 2 * size) lx1 = Math.min(lx1, left(it));

  const next = runs
    .filter((it) => baseline(it) < base - size * 0.5 && left(it) < lx2 && right(it) > lx1)
    .sort((a, b) => baseline(b) - baseline(a))[0];
  if (!next) return base - size * 0.3 - 3;
  // Midway between this line's descenders and the next line's ascenders.
  return (base - 0.25 * size + baseline(next) + 0.75 * fontSize(next)) / 2;
}
