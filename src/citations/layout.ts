// Reading-order text lines of a page, with enough bookkeeping to map a
// character range of a line back to a rectangle on the page.
import { baseline, fontSize, left, type TextItem } from "./text";

export interface LinePart {
  item: TextItem;
  /** Offset of the item's text within the line's text. */
  start: number;
}

export interface Line {
  pageIndex: number;
  /** Column index, left to right (0 for full-width lines). */
  col: number;
  /** Horizontal band of the page, top to bottom (see layoutPage). */
  band: number;
  /** Position in the page's reading order. */
  order: number;
  /** Baseline, PDF user space (y up). */
  y: number;
  x0: number;
  x1: number;
  size: number;
  text: string;
  parts: LinePart[];
}

export interface PageLayout {
  pageIndex: number;
  /** [x0, y0, x1, y1] of the page. */
  view: number[];
  columns: [number, number][];
  /** All lines in reading order. */
  lines: Line[];
}

export function layoutPage(pageIndex: number, view: number[], allItems: TextItem[]): PageLayout {
  const items = allItems.filter((it) => it.str.length > 0 && it.transform[0] !== 0);
  const [x0, , x1] = view;
  const mid = (x0 + x1) / 2;
  const right = (it: TextItem) => left(it) + it.width;
  const wide = (it: TextItem) => left(it) < mid - 10 && right(it) > mid + 10;
  const chars = (list: TextItem[]) => list.reduce((n, it) => n + it.str.trim().length, 0);

  // Two columns when both halves carry a real share of the text, counted in
  // characters so that a figure's many tiny labels do not decide it.
  const total = chars(items) || 1;
  const leftChars = chars(items.filter((it) => !wide(it) && right(it) <= mid + 10));
  const rightChars = chars(items.filter((it) => !wide(it) && left(it) >= mid - 10));
  // ...and the middle is an empty gutter on most rows. A single-column line
  // can be split into runs that each stay on one side of the middle.
  const rows = new Map<number, boolean>();
  for (const it of items) {
    if (!it.str.trim()) continue;
    const row = Math.round(baseline(it) / 2);
    // Trailing spaces make justified left-column runs reach the middle.
    const inked = (it.width * it.str.trimEnd().length) / it.str.length;
    const crosses = left(it) < mid - 1 && left(it) + inked > mid + 1;
    rows.set(row, (rows.get(row) ?? false) || crosses);
  }
  // Rows crossing the middle are either few, or come in a block or two (a
  // wide figure, table or abstract). On a single-column page they come and
  // go from row to row, wherever runs happen to break.
  const flags = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, crosses]) => crosses);
  const crossing = flags.filter(Boolean).length;
  const switches = flags.filter((f, i) => i > 0 && f !== flags[i - 1]).length;
  // Or: many rows' right-hand text starts at one x, the right column's margin
  // (pages mixing a big table with two columns of text).
  const firstRight = new Map<number, number>();
  for (const it of items) {
    if (!it.str.trim() || left(it) < mid - 1 || left(it) > mid + 60) continue;
    const row = Math.round(baseline(it) / 2);
    firstRight.set(row, Math.min(firstRight.get(row) ?? Infinity, Math.round(left(it))));
  }
  // Rows starting at the most common x, give or take 1.5 points.
  const starts = [...firstRight.values()];
  const aligned = Math.max(0, ...starts.map((x) => starts.filter((y) => Math.abs(y - x) <= 1.5).length));
  // A real right column starts most of its rows at its margin; runs that
  // merely begin right of the middle (a bold year, a centred equation) do not.
  const marginShare = firstRight.size ? aligned / firstRight.size : 0;
  // A short right column (the end of a paper) still counts.
  const twoColumns =
    leftChars > 0.15 * total &&
    rightChars > 0.05 * total &&
    aligned >= 4 &&
    marginShare >= 0.3 &&
    (crossing < 0.25 * rows.size || switches <= 6 || aligned >= Math.max(6, 0.15 * rows.size));
  const columns: [number, number][] = twoColumns ? [[x0, mid], [mid, x1]] : [[x0, x1]];

  // Lines: runs grouped by baseline, per column; full-width runs ("wide":
  // titles, abstracts, wide captions) form their own lines.
  type Key = "wide" | 0 | 1;
  const keyOf = (it: TextItem): Key => (!twoColumns ? 0 : wide(it) ? "wide" : left(it) >= mid - 2 ? 1 : 0);
  const raw: { key: Key; line: Line }[] = [];
  for (const key of ["wide", 0, 1] as Key[]) {
    const sorted = items.filter((it) => keyOf(it) === key).sort((a, b) => baseline(b) - baseline(a) || left(a) - left(b));
    let group: TextItem[] = [];
    const flush = () => {
      if (group.length) raw.push({ key, line: makeLine(pageIndex, key === 1 ? 1 : 0, group) });
      group = [];
    };
    for (const it of sorted) {
      const size = fontSize(it) || 10;
      // Same line when baselines are close; superscripts sit a little higher.
      if (group.length && Math.abs(baseline(group[0]) - baseline(it)) > Math.min(3, size * 0.3)) flush();
      group.push(it);
    }
    flush();
  }

  // Bands, top to bottom: a run of wide lines, or a two-column stretch. A
  // vertical gap empty in both columns also starts a band (revtex sets the
  // reference list below the balanced end of the text). Reading order is
  // band by band, and in a two-column band left column then right.
  raw.sort((a, b) => b.line.y - a.line.y);
  const bands: (typeof raw)[] = [];
  raw.forEach((r, i) => {
    const prev = raw[i - 1];
    const gap = prev ? prev.line.y - r.line.y : 0;
    const newBand =
      !prev || (r.key === "wide") !== (prev.key === "wide") || gap > 4 * Math.max(r.line.size, prev.line.size);
    if (newBand) bands.push([]);
    bands[bands.length - 1].push(r);
  });
  const lines: Line[] = [];
  bands.forEach((band, b) => {
    const ordered = [...band.filter((r) => r.key !== 1), ...band.filter((r) => r.key === 1)];
    for (const { line } of ordered) {
      line.band = b;
      line.order = lines.length;
      lines.push(line);
    }
  });
  return { pageIndex, view, columns, lines };
}

function makeLine(pageIndex: number, col: number, items: TextItem[]): Line {
  items.sort((a, b) => left(a) - left(b));
  const parts: LinePart[] = [];
  let text = "";
  let prev: TextItem | undefined;
  for (const it of items) {
    if (prev) {
      const gap = left(it) - (left(prev) + prev.width);
      const size = fontSize(it) || 10;
      if (gap > 0.15 * size && !/\s$/.test(text) && !/^\s/.test(it.str)) text += " ";
    }
    parts.push({ item: it, start: text.length });
    text += it.str;
    prev = it;
  }
  // The longest run sets the line's size: one large glyph should not make a
  // reference look like a heading.
  const main = items.reduce((a, b) => (b.str.trim().length > a.str.trim().length ? b : a));
  return {
    pageIndex,
    col,
    band: 0,
    order: 0,
    y: baseline(main),
    x0: left(items[0]),
    x1: Math.max(...items.map((it) => left(it) + it.width)),
    size: fontSize(main) || 10,
    text,
    parts,
  };
}

let measure: ((text: string) => number) | null = null;

/**
 * Lets positions inside a text run follow real character widths (a browser
 * measures them with a canvas); without it, characters count as equally wide.
 */
export function setTextMeasure(fn: (text: string) => number) {
  measure = fn;
}

/** How far into `str` its first `n` characters reach, as a fraction of its width. */
function reach(str: string, n: number) {
  if (measure) {
    const total = measure(str);
    if (total > 0) return measure(str.slice(0, n)) / total;
  }
  return n / (str.length || 1);
}

/** x of a character offset within a line, interpolating inside its item. */
function xAt(line: Line, offset: number) {
  let part = line.parts[0];
  for (const p of line.parts) if (p.start <= offset) part = p;
  const len = part.item.str.length;
  const within = Math.min(Math.max(offset - part.start, 0), len);
  return left(part.item) + part.item.width * reach(part.item.str, within);
}

/** PDF rect [x1, y1, x2, y2] covering characters [start, end) of a line. */
export function rectOf(line: Line, start: number, end: number): number[] {
  return [xAt(line, start), line.y - 0.25 * line.size, xAt(line, end), line.y + 0.8 * line.size];
}

/** Within 8% of the page's top or bottom edge. */
export function inMarginBand(layout: PageLayout, line: Line) {
  const [, y0, , y1] = layout.view;
  const band = (y1 - y0) * 0.08;
  return line.y > y1 - band || line.y < y0 + band;
}

/**
 * True for running heads and page numbers: short lines near the top or bottom
 * edge, set apart from the body by more than a line's spacing.
 */
export function isMarginLine(layout: PageLayout, line: Line) {
  if (!inMarginBand(layout, line) || line.text.trim().length >= 80) return false;
  const top = line.y > (layout.view[1] + layout.view[3]) / 2;
  let gap = Infinity;
  for (const other of layout.lines) {
    if (other !== line && (top ? other.y < line.y : other.y > line.y)) gap = Math.min(gap, Math.abs(other.y - line.y));
  }
  return gap > 1.8 * line.size;
}
