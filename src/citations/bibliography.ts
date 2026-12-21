// Finds the bibliography entry a citation points to.
//
// The reference list is parsed from the text layout (references.ts). LaTeX +
// hyperref turns \cite{key} into a link to the named destination "cite.key",
// placed a little above the entry's first line, so such a link maps to the
// parsed entry starting just below it. PDFs without these links (Word,
// converters, hyperref without links: about half of recent arXiv papers) get
// their citations found in the text instead, as destinations "text:<index>".
//
// When the list cannot be parsed, an entry is cut out around its anchor
// directly (extractNearAnchor).
import type { PDFDocumentProxy } from "pdfjs-dist";
import { layoutPage, type Line, type PageLayout } from "./layout";
import { CitationIndex, parseReferences, type ListStart, type RefEntry, type References } from "./references";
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

export interface TextCitation {
  rect: number[];
  dest: string;
}

interface Anchor {
  name: string;
  pageIndex: number;
  x: number;
  y: number;
}

const TEXT_DEST = "text:";

export function isCitationDest(dest: unknown): dest is string {
  return typeof dest === "string" && dest.startsWith("cite.");
}

export class Bibliography {
  private anchors?: Promise<Map<string, Anchor>>;
  private entries = new Map<string, Promise<BibEntry | null>>();
  private layouts = new Map<number, Promise<PageLayout>>();
  private refs?: Promise<References | null>;
  private index?: Promise<CitationIndex | null>;
  private raises = new Map<string, number>();
  private assignment?: Promise<Map<string, RefEntry>>;

  constructor(readonly doc: PDFDocumentProxy) {}

  entry(dest: string): Promise<BibEntry | null> {
    let entry = this.entries.get(dest);
    if (!entry) {
      entry = (dest.startsWith(TEXT_DEST) ? this.textEntry(dest) : this.linkedEntry(dest)).catch((err) => {
        console.warn(`bibliography entry ${dest}:`, err);
        return null;
      });
      this.entries.set(dest, entry);
    }
    return entry;
  }

  /**
   * Citations found in a page's text. Empty for PDFs whose citations are
   * links already, so the two never double up.
   */
  async textCitations(pageIndex: number): Promise<TextCitation[]> {
    if ((await this.loadAnchors()).size) return [];
    this.index ??= this.references().then((refs) => (refs ? new CitationIndex(refs) : null));
    const index = await this.index;
    if (!index) return [];
    return index.scan(await this.layout(pageIndex)).map((c) => ({ rect: c.rect, dest: `${TEXT_DEST}${c.entry.index}` }));
  }

  /**
   * Every entry of the reference list, in order, each with the destination
   * its citations use in the text (a hyperref anchor, or one found in the
   * text), for listing the bibliography and going to where an entry is cited.
   */
  async listEntries(): Promise<{ entry: BibEntry; dest: string; index: number }[]> {
    const refs = await this.references();
    if (!refs) return [];
    const anchored = new Map<number, string>();
    if ((await this.loadAnchors()).size) {
      for (const [name, entry] of await this.assignAnchors()) if (!anchored.has(entry.index)) anchored.set(entry.index, name);
    }
    return Promise.all(
      refs.entries.map(async (e) => {
        const dest = anchored.get(e.index) ?? `${TEXT_DEST}${e.index}`;
        return { entry: await this.toBibEntry(e, dest), dest, index: e.index };
      }),
    );
  }

  /** The parsed reference list, if one was found. */
  references() {
    this.refs ??= parseReferences(this.doc.numPages, (i) => this.layout(i), () => this.firstAnchoredLine()).catch((err) => {
      console.warn("reference list:", err);
      return null;
    });
    return this.refs;
  }

  /**
   * For lists without a heading: the first line, in reading order, sitting
   * just below a citation anchor on the first page that has any.
   */
  private async firstAnchoredLine(): Promise<ListStart | null> {
    const anchors = [...(await this.loadAnchors()).values()];
    if (!anchors.length) return null;
    const pageIndex = Math.min(...anchors.map((a) => a.pageIndex));
    const onPage = anchors.filter((a) => a.pageIndex === pageIndex);
    const layout = await this.layout(pageIndex);
    // Trust anchors' x only when they differ (some classes put all at one x).
    const trustX = new Set(onPage.map((a) => Math.round(a.x))).size > 1;
    const colOf = (x: number) => Math.max(0, layout.columns.findIndex(([a, b]) => x >= a - 2 && x < b));
    const below = (l: Line) =>
      onPage.some((a) => a.y - l.y >= -2 && a.y - l.y < 3.5 * l.size && (!trustX || colOf(a.x) === l.col));
    let index = layout.lines.findIndex((l) => below(l) && /^\s*\[\d+\]/.test(l.text));
    if (index < 0) index = layout.lines.findIndex(below);
    return index >= 0 ? { pageIndex, index } : null;
  }

  /** A page's text lines in reading order (cached). */
  layout(pageIndex: number) {
    let layout = this.layouts.get(pageIndex);
    if (!layout) {
      layout = (async () => {
        const page = await this.doc.getPage(pageIndex + 1);
        return layoutPage(pageIndex, page.view, textItems(await page.getTextContent()));
      })();
      this.layouts.set(pageIndex, layout);
    }
    return layout;
  }

  private async textEntry(dest: string): Promise<BibEntry | null> {
    const refs = await this.references();
    const entry = refs?.entries.find((e) => e.index === Number(dest.slice(TEXT_DEST.length)));
    return entry ? this.toBibEntry(entry, dest) : null;
  }

  private async linkedEntry(dest: string): Promise<BibEntry | null> {
    const anchors = await this.loadAnchors();
    const anchor = anchors.get(dest) ?? (await this.toAnchor(dest, await this.doc.getDestination(dest)));
    if (!anchor) return null;
    const entry = (await this.assignAnchors()).get(dest);
    return entry ? this.toBibEntry(entry, dest) : this.extractNearAnchor(dest, anchor, anchors);
  }

  /**
   * Matches every anchor to the parsed entry starting a little below it.
   * The distance from anchor to entry is the same throughout a document, so
   * it is taken as the most common distance among all candidate pairs, and
   * each anchor gets the candidate closest to it. An anchor's x is only a
   * tie-breaker: some classes put every anchor at the same x, whatever the
   * column of its entry.
   */
  private assignAnchors() {
    this.assignment ??= (async () => {
      const result = new Map<string, RefEntry>();
      const refs = await this.references();
      if (!refs) return result;

      type Option = { entry: RefEntry; distance: number; sameColumn: boolean };
      const options = new Map<string, Option[]>();
      const histogram = new Map<number, number>();
      for (const anchor of (await this.loadAnchors()).values()) {
        const layout = await this.layout(anchor.pageIndex);
        const col = Math.max(0, layout.columns.findIndex(([a, b]) => anchor.x >= a - 2 && anchor.x < b));
        const list: Option[] = [];
        for (const entry of refs.entries) {
          const first = entry.lines[0];
          const distance = anchor.y - first.y;
          // Anchors sit at most a few lines above their entry's first line.
          if (first.pageIndex !== anchor.pageIndex || distance < -2 || distance > 3.5 * first.size) continue;
          list.push({ entry, distance, sameColumn: first.col === col });
          const bucket = Math.round(distance);
          histogram.set(bucket, (histogram.get(bucket) ?? 0) + 1);
        }
        options.set(anchor.name, list);
      }

      let typical = 0;
      let votes = 0;
      for (const [bucket] of histogram) {
        // Neighbouring buckets vote too: distances vary by a fraction of a point.
        const v = (histogram.get(bucket - 1) ?? 0) + histogram.get(bucket)! + (histogram.get(bucket + 1) ?? 0);
        if (v > votes) [typical, votes] = [bucket, v];
      }
      for (const [name, list] of options) {
        const score = (o: Option) => Math.abs(o.distance - typical) - (o.sameColumn ? 1 : 0);
        const best = list.sort((a, b) => score(a) - score(b))[0];
        if (best && Math.abs(best.distance - typical) < 4) result.set(name, best.entry);
      }
      return result;
    })();
    return this.assignment;
  }

  private async toBibEntry(entry: RefEntry, dest: string): Promise<BibEntry> {
    const urls: string[] = [];
    const pages = [...new Set(entry.lines.map((l) => l.pageIndex))];
    for (const pageIndex of pages) {
      const annotations = await (await this.doc.getPage(pageIndex + 1)).getAnnotations();
      for (const a of annotations) {
        const url: string | undefined = a.url ?? a.unsafeUrl;
        if (a.subtype !== "Link" || !url || urls.includes(url)) continue;
        const [ax0, ay0, ax1, ay1] = a.rect as number[];
        const [cx, cy] = [(ax0 + ax1) / 2, (ay0 + ay1) / 2];
        const inside = entry.lines.some(
          (l) => l.pageIndex === pageIndex && cx >= l.x0 - 2 && cx <= l.x1 + 2 && Math.abs(cy - (l.y + 0.3 * l.size)) < l.size,
        );
        if (inside) urls.push(url);
      }
    }
    return {
      key: dest.startsWith(TEXT_DEST) ? entry.label ?? String(entry.index + 1) : dest.slice("cite.".length),
      label: entry.label,
      text: entry.text,
      urls,
      pageIndex: entry.lines[0].pageIndex,
    };
  }

  // --- Named destinations -----------------------------------------------------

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

  // --- Fallback: cut the entry out around its anchor ---------------------------

  private async extractNearAnchor(dest: string, anchor: Anchor, anchors: Map<string, Anchor>): Promise<BibEntry | null> {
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
      key: dest.slice("cite.".length),
      label: label?.[1],
      text: label ? text.slice(label[0].length) : text,
      urls,
      pageIndex: anchor.pageIndex,
    };
  }
}

interface AnchorLine {
  y: number;
  x: number;
  text: string;
}

function toLines(items: ReturnType<typeof textItems>): AnchorLine[] {
  const lines = new Map<number, AnchorLine>();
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
function estimateRaise(anchors: Anchor[], lines: AnchorLine[]): number {
  const window = (a: Anchor) => lines.filter((l) => l.y <= a.y + 1 && l.y >= a.y - 40);
  const near = anchors.flatMap(window);
  if (!near.length) return 0;
  const minX = Math.min(...near.map((l) => l.x));
  const starts = (l: AnchorLine) => /^\s*\[[^\]]{1,12}\]/.test(l.text) || l.x <= minX + 1.5;
  const offsets = anchors
    .map((a) => window(a).filter(starts).sort((p, q) => q.y - p.y)[0])
    .map((first, i) => (first ? anchors[i].y - first.y : null))
    .filter((d): d is number => d !== null)
    .sort((a, b) => a - b);
  return offsets.length ? offsets[Math.floor(offsets.length / 2)] : 0;
}
