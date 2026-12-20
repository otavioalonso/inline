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
  /** Column index, left to right. */
  col: number;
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
  /** All lines, columns left to right, each top to bottom. */
  lines: Line[];
}

export function layoutPage(pageIndex: number, view: number[], allItems: TextItem[]): PageLayout {
  const items = allItems.filter((it) => it.str.length > 0 && it.transform[0] !== 0);
  const [x0, , x1] = view;
  const mid = (x0 + x1) / 2;
  const right = (it: TextItem) => left(it) + it.width;

  // Two columns when text sits on both halves and hardly any run straddles
  // the middle (titles and wide figures may).
  const runs = items.filter((it) => it.str.trim());
  const straddling = runs.filter((it) => left(it) < mid - 10 && right(it) > mid + 10).length;
  const leftSide = runs.filter((it) => right(it) <= mid + 10).length;
  const rightSide = runs.filter((it) => left(it) >= mid - 10).length;
  const twoColumns = runs.length > 0 && straddling < 0.1 * runs.length && leftSide > 5 && rightSide > 5;
  const columns: [number, number][] = twoColumns ? [[x0, mid], [mid, x1]] : [[x0, x1]];
  const colOf = (it: TextItem) => (twoColumns && left(it) >= mid - 2 ? 1 : 0);

  const lines: Line[] = [];
  for (let col = 0; col < columns.length; col++) {
    const colItems = items.filter((it) => colOf(it) === col).sort((a, b) => baseline(b) - baseline(a) || left(a) - left(b));
    let group: TextItem[] = [];
    const flush = () => {
      if (group.length) lines.push(makeLine(pageIndex, col, group));
      group = [];
    };
    for (const it of colItems) {
      const size = fontSize(it) || 10;
      // Same line when baselines are close; superscripts sit a little higher.
      if (group.length && Math.abs(baseline(group[0]) - baseline(it)) > Math.min(3, size * 0.3)) flush();
      group.push(it);
    }
    flush();
  }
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
    y: baseline(main),
    x0: left(items[0]),
    x1: Math.max(...items.map((it) => left(it) + it.width)),
    size: fontSize(main) || 10,
    text,
    parts,
  };
}

/** x of a character offset within a line, interpolating inside its item. */
function xAt(line: Line, offset: number) {
  let part = line.parts[0];
  for (const p of line.parts) if (p.start <= offset) part = p;
  const len = part.item.str.length || 1;
  const within = Math.min(Math.max(offset - part.start, 0), len);
  return left(part.item) + (part.item.width * within) / len;
}

/** PDF rect [x1, y1, x2, y2] covering characters [start, end) of a line. */
export function rectOf(line: Line, start: number, end: number): number[] {
  return [xAt(line, start), line.y - 0.25 * line.size, xAt(line, end), line.y + 0.8 * line.size];
}

/**
 * True for running heads and page numbers: short lines near the top or bottom
 * edge, set apart from the body by more than a line's spacing.
 */
export function isMarginLine(layout: PageLayout, line: Line) {
  const [, y0, , y1] = layout.view;
  const band = (y1 - y0) * 0.08;
  const top = line.y > y1 - band;
  if ((!top && line.y >= y0 + band) || line.text.trim().length >= 80) return false;
  let gap = Infinity;
  for (const other of layout.lines) {
    if (other !== line && (top ? other.y < line.y : other.y > line.y)) gap = Math.min(gap, Math.abs(other.y - line.y));
  }
  return gap > 1.8 * line.size;
}
