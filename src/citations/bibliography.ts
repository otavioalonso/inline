// Finds the bibliography entry a citation link points to.
//
// LaTeX + hyperref (and so almost every arXiv PDF) turns \cite{key} into a
// link to the named destination "cite.key", which sits some way above the
// entry's first line. How far depends on the class and font size, so it is
// measured per page column (see estimateRaise). An entry is then the lines
// from its own first line down to the next entry's first line.
import type { PDFDocumentProxy } from "pdfjs-dist";
import { baseline, fontSize, joinLines, left, textItems } from "./text";

export interface BibEntry {
  key: string;
  /** "[12]" style label, when the entry starts with one. */
  label?: string;
  text: string;
  /** URLs of links inside the entry (arXiv, DOI, publisher, ...). */
  urls: string[];
  pageIndex: number;
}

interface Anchor {
  name: string;
  pageIndex: number;
  x: number;
  y: number;
}

interface Line {
  y: number;
  x: number;
  text: string;
}

function toLines(items: ReturnType<typeof textItems>): Line[] {
  const lines = new Map<number, Line>();
  for (const it of items) {
    const y = Math.round(baseline(it));
    const line = lines.get(y);
    if (!line) lines.set(y, { y: baseline(it), x: left(it), text: it.str });
    else if (left(it) < line.x) Object.assign(line, { x: left(it), text: it.str + line.text });
    else line.text += it.str;
  }
  return [...lines.values()];
}

/**
 * How far above an entry's first baseline its anchor sits, as the median
 * over a column's anchors. An entry's first line is the closest one under the
 * anchor that starts with a "[n]" label or is not indented (bibliographies
 * indent continuation lines).
 */
function estimateRaise(anchors: Anchor[], lines: Line[]): number {
  const window = (a: Anchor) => lines.filter((l) => l.y <= a.y + 1 && l.y >= a.y - 40);
  const near = anchors.flatMap(window);
  if (!near.length) return 0;
  const minX = Math.min(...near.map((l) => l.x));
  const starts = (l: Line) => /^\s*\[[^\]]{1,12}\]/.test(l.text) || l.x <= minX + 1.5;
  const offsets = anchors
    .map((a) => window(a).filter(starts).sort((p, q) => q.y - p.y)[0])
    .map((first, i) => (first ? anchors[i].y - first.y : null))
    .filter((d): d is number => d !== null)
    .sort((a, b) => a - b);
  return offsets.length ? offsets[Math.floor(offsets.length / 2)] : 0;
}

export function isCitationDest(dest: unknown): dest is string {
  return typeof dest === "string" && dest.startsWith("cite.");
}

export class Bibliography {
  private anchors?: Promise<Map<string, Anchor>>;
  private entries = new Map<string, Promise<BibEntry | null>>();
  private raises = new Map<string, number>();

  constructor(private doc: PDFDocumentProxy) {}

  entry(destName: string): Promise<BibEntry | null> {
    let entry = this.entries.get(destName);
    if (!entry) {
      entry = this.extract(destName).catch((err) => {
        console.warn(`bibliography entry ${destName}:`, err);
        return null;
      });
      this.entries.set(destName, entry);
    }
    return entry;
  }

  private loadAnchors() {
    this.anchors ??= (async () => {
      const all = (await this.doc.getDestinations()) as Map<string, unknown[]> | Record<string, unknown[]>;
      const pairs = all instanceof Map ? [...all] : Object.entries(all);
      const anchors = new Map<string, Anchor>();
      await Promise.all(
        pairs
          .filter(([name]) => isCitationDest(name))
          .map(async ([name, dest]) => {
            const anchor = await this.toAnchor(name, dest);
            if (anchor) anchors.set(name, anchor);
          }),
      );
      return anchors;
    })();
    return this.anchors;
  }

  private async toAnchor(name: string, dest: unknown[] | null): Promise<Anchor | null> {
    if (!dest) return null;
    const [ref, kind, x, y] = dest as [unknown, { name: string }, number | null, number | null];
    const pageIndex = typeof ref === "number" ? ref : await this.doc.getPageIndex(ref as never);
    if (kind?.name !== "XYZ" || y == null) return null;
    return { name, pageIndex, x: x ?? 0, y };
  }

  private async extract(destName: string): Promise<BibEntry | null> {
    const anchors = await this.loadAnchors();
    const anchor = anchors.get(destName) ?? (await this.toAnchor(destName, await this.doc.getDestination(destName)));
    if (!anchor) return null;

    const page = await this.doc.getPage(anchor.pageIndex + 1);
    const [x0, , x1] = page.view;
    const items = textItems(await page.getTextContent()).filter((it) => it.str.length > 0);

    // Two columns unless several text runs straddle the page's middle.
    const mid = (x0 + x1) / 2;
    const straddling = items.filter((it) => left(it) < mid - 10 && left(it) + it.width > mid + 10).length;
    const [colStart, colEnd] = straddling >= 3 ? [x0, x1] : anchor.x < mid ? [x0, mid] : [mid, x1];
    const inColumn = (x: number) => x >= colStart - 2 && x < colEnd;

    const columnAnchors = [...anchors.values()].filter((a) => a.pageIndex === anchor.pageIndex && inColumn(a.x));
    const raiseKey = `${anchor.pageIndex}:${colStart}`;
    let raise = this.raises.get(raiseKey);
    if (raise === undefined) {
      raise = estimateRaise(columnAnchors, toLines(items.filter((it) => inColumn(left(it)))));
      this.raises.set(raiseKey, raise);
    }
    const top = anchor.y - raise;
    let bottom = -Infinity;
    for (const other of columnAnchors) if (other.y < anchor.y - 1) bottom = Math.max(bottom, other.y - raise);
    const inEntry = (x: number, y: number) => inColumn(x) && y <= top + 2 && y > bottom + 2;

    // Stop at the first gap much taller than a line: below it are page
    // numbers, footers or the next column's material, not this entry.
    const entryItems = items.filter((it) => inEntry(left(it), baseline(it)));
    const baselines = [...new Set(entryItems.map((it) => Math.round(baseline(it))))].sort((a, b) => b - a);
    const lineHeight = Math.max(...entryItems.map(fontSize), 1) * 1.25;
    let floor = bottom;
    for (let i = 1; i < baselines.length; i++) {
      if (baselines[i - 1] - baselines[i] > 2.5 * lineHeight) {
        floor = baselines[i] + 0.5;
        break;
      }
    }
    const text = joinLines(entryItems.filter((it) => baseline(it) > floor));
    if (!text) return null;

    const urls: string[] = [];
    for (const a of await page.getAnnotations()) {
      const url: string | undefined = a.url ?? a.unsafeUrl;
      if (a.subtype !== "Link" || !url) continue;
      const [ax0, ay0, , ay1] = a.rect as number[];
      if (inEntry(ax0, (ay0 + ay1) / 2) && !urls.includes(url)) urls.push(url);
    }

    const label = /^\[([^\]]{1,12})\]\s*/.exec(text);
    return {
      key: destName.slice("cite.".length),
      label: label?.[1],
      text: label ? text.slice(label[0].length) : text,
      urls,
      pageIndex: anchor.pageIndex,
    };
  }
}
