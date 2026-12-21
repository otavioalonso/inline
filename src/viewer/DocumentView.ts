// A scrollable stack of pages. Clicking a citation splits its page below the
// citation's line and opens an InlinePanel there, which holds another
// DocumentView for the cited paper, so panels nest.
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Bibliography, type BibEntry } from "../citations/bibliography";
import { findArxivUrl, resolveEntry, type Resolution } from "../citations/resolve";
import { rectOf, setTextMeasure } from "../citations/layout";
import { textItems } from "../citations/text";
import { backend, type PaperInfo } from "../backend";
import { openPdf, type PdfSource } from "../pdf";
import { computeCut } from "./cut";
import { InlinePanel, type PanelAction } from "./InlinePanel";
import { notesFor, onNotesChange, type Annotation } from "../notes/notes";
import { editAnnotation } from "../notes/NoteUI";
import { citingContext, confident, contextTerms, passages, rank, terms, type Passage, type PassageMatch } from "../citations/passage";
import type { Line } from "../citations/layout";
import { div, PageView, type PageHost, type PdfLink } from "./PageView";
import { hideTooltip, showCard, showPreview } from "./tooltip";
import { citationCard, type CardPaper } from "./citationCard";
import { get as libraryGet } from "../listing/library";
import { readingLog } from "./readingLog";
import { fetchPdf, formatBytes, prefetchPdf } from "./pdfStore";
import { plausible, previewRegion, renderPage, renderRegion, type PreviewKind } from "./preview";

/**
 * Inks of open panels: one purple, from light (outermost) to dark
 * (innermost), so the panel being read is always the darkest. A single
 * panel is dark; with more, the shades spread evenly between the two.
 */
const INK_LIGHT = "#a49cd6";
const INK_DARK = "#4b3f9c";

/** Recolours the open panels after one opens or closes. */
function recolorPanels() {
  // The views holding open panels are those in the page, depth 0 upward.
  const views = [...document.querySelectorAll<HTMLElement>(".doc-scroll")].filter((v) =>
    v.querySelector(":scope > .doc-pages > .pdf-page > .inline-panel"),
  );
  const n = views.length;
  for (const v of views) {
    const d = Number(v.dataset.depth);
    const dark = n < 2 ? 100 : Math.round((d / (n - 1)) * 100);
    v.style.setProperty("--ink-open", `color-mix(in oklab, ${INK_DARK} ${dark}%, ${INK_LIGHT})`);
  }
}

// Character widths from a serif font: close to most papers' (Computer Modern,
// Times), and far closer than counting characters as equally wide.
{
  const ctx = document.createElement("canvas").getContext("2d");
  if (ctx) {
    ctx.font = "100px serif";
    const widths = new Map<string, number>();
    setTextMeasure((text) => {
      let w = widths.get(text);
      if (w === undefined) {
        w = ctx.measureText(text).width;
        if (widths.size > 20000) widths.clear();
        widths.set(text, w);
      }
      return w;
    });
  }
}

interface OpenPanel {
  page: PageView;
  link: PdfLink;
  panel: InlinePanel;
  child?: DocumentView;
  /** Resolves when the opening animation ends. */
  opened?: Promise<void>;
  /** How far opening scrolled the view to show the panel. */
  scrolledBy?: number;
  /**
   * Room made for panels inside this one, latest last: the height the panel
   * grew from, and whether the views around grew too.
   */
  grows: { from: number; hostGrew: boolean }[];
  /** How many of the host's grows this panel made, to give back when it closes. */
  roomTaken: number;
}

/** The view holding a nested view: the one whose panel it is in. */
export interface ViewHost {
  /**
   * Makes the nested view at least `height` px tall, if it can, by growing
   * the panel (and in turn the views around it). Resolves to the height the
   * nested view has then, and whether anything grew.
   */
  makeRoom(height: number): Promise<{ height: number; grew: boolean }>;
  /** Gives back the room of the latest makeRoom that grew something. */
  releaseRoom(): void;
}

/** What a panel shows: a cited paper, an arXiv link, or a place in this document. */
type Target = { kind: "cite"; dest: string } | { kind: "url"; url: string } | { kind: "internal"; dest: string | unknown[] };

export interface DocumentViewOptions {
  depth: number;
  /** Widest a page gets when fitting the view's width. */
  maxPageWidth?: number;
  onScaleChange?(scale: number): void;
  /** Opens an arXiv paper as the main document ("Open ↗" in panels). */
  onOpenArxiv?(arxivId: string): void;
  /** A paper was opened in a panel, at any depth (for the reading history). */
  onPaperOpened?(arxivId: string): void;
  /** Called before the view jumps elsewhere in itself, so the place can be kept in history. */
  onBeforeJump?(): void;
  /** For a nested view: the view whose panel holds it. */
  host?: ViewHost;
}

/** A place in a document that survives zoom: a page, and how far down it. */
export interface Position {
  page: number;
  within: number;
}

interface Match {
  pageIndex: number;
  rect: number[];
}

export class DocumentView implements PageHost {
  readonly el = div("doc-scroll");
  private pagesEl = div("doc-pages");
  pages: PageView[] = [];
  doc?: PDFDocumentProxy;
  private bib?: Bibliography;
  private scale = 1;
  private fitWidth = true;
  private open?: OpenPanel;
  private panelHeight?: number;
  private hoverTimer?: number;
  /** Lookups per citation destination, shared by hover previews and panels. */
  private resolutions = new Map<string, Promise<Resolution | null>>();
  /** The lookups that have finished, to open panels at the right size at once. */
  private settled = new Map<string, Resolution | null>();
  private destroyed = false;
  /** The arXiv paper shown, if it is one (see setPaper). */
  paperId?: string;
  private offNotes = onNotesChange((id) => id === this.paperId && this.applyNotes());
  private matches: Match[] = [];
  private activeMatch = -1;
  private findToken = 0;
  /** Showing a document another view owns (a panel onto the same paper). */
  private borrowed = false;
  private io = new IntersectionObserver((entries) => this.onIntersect(entries), {
    root: this.el,
    rootMargin: "50% 0px",
  });
  // Pages further than two screens away give their bitmaps back.
  private keep = new IntersectionObserver((entries) => this.onLeave(entries), {
    root: this.el,
    rootMargin: "200% 0px",
  });
  private ro = new ResizeObserver(() => this.fitWidth && this.applyScale(this.fitScale()));

  constructor(private opts: DocumentViewOptions) {
    this.el.dataset.depth = String(opts.depth);
    if (opts.depth === 0) this.pinchZoom();
    this.el.style.setProperty("--ink-open", INK_DARK);
    this.el.append(this.pagesEl);
  }

  async load(source: PdfSource) {
    const doc = await openPdf(source);
    if (this.destroyed) {
      void doc.loadingTask.destroy();
      return;
    }
    await this.showDocument(doc, new Bibliography(doc));
  }

  /** Shows a document already loaded by another view, without taking it over. */
  async adopt(doc: PDFDocumentProxy, bib: Bibliography) {
    this.borrowed = true;
    await this.showDocument(doc, bib);
  }

  /** The page at the top of the view, and how far down it the view starts. */
  position(): Position {
    const page = this.pages.find((p) => p.el.offsetTop + p.el.offsetHeight > this.el.scrollTop);
    if (!page) return { page: 0, within: 0 };
    return { page: page.index, within: (this.el.scrollTop - page.el.offsetTop) / page.el.offsetHeight };
  }

  restore({ page, within }: Position) {
    const p = this.pages[page];
    if (p) this.el.scrollTop = p.el.offsetTop + within * p.el.offsetHeight;
  }

  /**
   * Finds `query` (case-insensitive, within lines) on every page, highlights
   * the matches and shows the first after the current position. Calls
   * `onProgress` as pages are searched; resolves to the number of matches.
   */
  async find(query: string, onProgress?: (count: number) => void): Promise<number> {
    const token = ++this.findToken;
    for (const p of this.pages) p.setMarks([]);
    this.matches = [];
    this.activeMatch = -1;
    const needle = query.trim().toLowerCase();
    if (!needle || !this.bib) return 0;
    const start = this.position().page;
    for (const page of this.pages) {
      const layout = await this.bib.layout(page.index);
      if (token !== this.findToken) return this.matches.length;
      const rects: number[][] = [];
      for (const line of layout.lines) {
        const text = line.text.toLowerCase();
        for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) {
          rects.push(rectOf(line, i, i + needle.length));
        }
      }
      for (const rect of rects) this.matches.push({ pageIndex: page.index, rect });
      page.setMarks(rects);
      onProgress?.(this.matches.length);
      // Show the first match at or after where the reader is, once found.
      if (this.activeMatch < 0 && rects.length && page.index >= start) {
        this.showMatch(this.matches.length - rects.length);
      }
    }
    if (this.activeMatch < 0 && this.matches.length) this.showMatch(0);
    return this.matches.length;
  }

  /** Moves to the next (+1) or previous (-1) match; returns its 1-based number. */
  findNext(step: 1 | -1): number {
    if (!this.matches.length) return 0;
    this.showMatch((this.activeMatch + step + this.matches.length) % this.matches.length);
    return this.activeMatch + 1;
  }

  get matchCount() {
    return this.matches.length;
  }

  get currentMatch() {
    return this.activeMatch + 1;
  }

  private showMatch(index: number) {
    const previous = this.matches[this.activeMatch];
    this.activeMatch = index;
    const match = this.matches[index];
    const marksOn = (pageIndex: number) => this.matches.filter((m) => m.pageIndex === pageIndex);
    if (previous && previous.pageIndex !== match.pageIndex) {
      this.pages[previous.pageIndex].setMarks(marksOn(previous.pageIndex).map((m) => m.rect));
    }
    const onPage = marksOn(match.pageIndex);
    const page = this.pages[match.pageIndex];
    page.setMarks(onPage.map((m) => m.rect), onPage.indexOf(match));
    const y = page.el.offsetTop + page.offsetOf(Math.max(match.rect[1], match.rect[3]));
    this.el.scrollTo({ top: y - this.el.clientHeight / 3, behavior: "smooth" });
  }

  private async showDocument(doc: PDFDocumentProxy, bib: Bibliography) {
    this.doc = doc;
    this.bib = bib;
    const pages = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)));
    this.scale = this.fitScaleFor(pages[0].getViewport({ scale: 1 }).width);
    this.pages = pages.map((page, i) => new PageView(page, i, this, this.scale));
    this.pagesEl.replaceChildren(...this.pages.map((p) => p.el));
    for (const p of this.pages) {
      this.io.observe(p.el);
      this.keep.observe(p.el);
    }
    this.ro.observe(this.el);
    this.opts.onScaleChange?.(this.scale);
    this.applyNotes();
  }

  /** The arXiv paper shown here: its highlights and notes are drawn, and new ones kept for it. */
  setPaper(arxivId: string) {
    this.paperId = arxivId;
    this.el.dataset.paper = arxivId;
    this.applyNotes();
  }

  private applyNotes() {
    if (!this.paperId) return;
    const id = this.paperId;
    const all = notesFor(id);
    for (const page of this.pages) {
      page.setAnnotations(
        all.filter((a) => a.page === page.index),
        (a, el) => editAnnotation(id, a, el),
      );
    }
  }

  /** Scrolls to a highlight (from the notes list). */
  showAnnotation(a: Annotation) {
    const page = this.pages[a.page];
    if (!page) return;
    const top = Math.max(...a.rects.map((r) => r[3]));
    this.el.scrollTo({ top: page.el.offsetTop + page.offsetOf(top) - this.el.clientHeight * 0.3, behavior: "smooth" });
  }

  /**
   * Two-finger zoom on touch screens: the pages scale under the fingers as
   * they move (a CSS transform, cheap), then render at the new scale with
   * the point between the fingers kept in place.
   */
  private pinchZoom() {
    let pinch: { d0: number; scale0: number; cx: number; cy: number; ratio: number } | undefined;
    const spread = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    this.el.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 2) return;
        const r = this.el.getBoundingClientRect();
        const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left;
        const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
        pinch = { d0: spread(e.touches), scale0: this.scale, cx, cy, ratio: 1 };
        this.pagesEl.style.transformOrigin = `${cx + this.el.scrollLeft}px ${cy + this.el.scrollTop}px`;
      },
      { passive: true },
    );
    this.el.addEventListener(
      "touchmove",
      (e) => {
        if (!pinch || e.touches.length !== 2) return;
        e.preventDefault();
        const scale = Math.min(5, Math.max(0.25, (pinch.scale0 * spread(e.touches)) / pinch.d0));
        pinch.ratio = scale / pinch.scale0;
        this.pagesEl.style.transform = `scale(${pinch.ratio})`;
      },
      { passive: false },
    );
    const end = () => {
      if (!pinch) return;
      const { scale0, ratio, cx, cy } = pinch;
      pinch = undefined;
      // The content point under the fingers, to keep there.
      const px = this.el.scrollLeft + cx;
      const py = this.el.scrollTop + cy;
      this.pagesEl.style.transform = "";
      if (Math.abs(ratio - 1) < 0.02) return;
      this.setScale(scale0 * ratio);
      const k = this.scale / scale0;
      this.el.scrollLeft = px * k - cx;
      this.el.scrollTop = py * k - cy;
    };
    this.el.addEventListener("touchend", (e) => e.touches.length < 2 && end());
    this.el.addEventListener("touchcancel", end);
  }

  get currentScale() {
    return this.scale;
  }

  setScale(scale: number) {
    this.fitWidth = false;
    this.applyScale(Math.min(5, Math.max(0.25, scale)));
  }

  fit() {
    this.fitWidth = true;
    this.applyScale(this.fitScale());
  }

  /** The innermost view with an open panel, for Esc. */
  deepestOpen(): DocumentView | undefined {
    return this.open?.child?.deepestOpen() ?? (this.open ? this : undefined);
  }

  closePanel() {
    return this.close(true);
  }

  destroy() {
    this.destroyed = true;
    this.offNotes();
    this.io.disconnect();
    this.keep.disconnect();
    this.ro.disconnect();
    this.open?.child?.destroy();
    if (!this.borrowed) void this.doc?.loadingTask.destroy();
  }

  // --- PageHost ---------------------------------------------------------------

  async textCitations(page: PageView): Promise<PdfLink[]> {
    if (!this.bib) return [];
    const found = await this.bib.textCitations(page.index).catch((err) => {
      console.warn(`citations on page ${page.index + 1}:`, err);
      return [];
    });
    return found.map(({ rect, dest }) => ({ kind: "cite", rect, dest }));
  }

  onLinkClick(page: PageView, link: PdfLink, el: HTMLElement) {
    clearTimeout(this.hoverTimer);
    hideTooltip();
    if (link.kind === "internal") {
      // Title pages and tables of contents link to pages: just go there.
      if (typeof link.dest === "string" && /^(page\.|Doc-Start)/.test(link.dest)) return void this.goTo(link.dest);
      return void this.openInline(page, link, el, { kind: "internal", dest: link.dest });
    }
    if (link.kind === "url") {
      const arxivId = findArxivUrl([link.url]);
      if (arxivId) return void this.openInline(page, link, el, { kind: "url", url: link.url });
      window.open(link.url, "_blank", "noopener");
      return;
    }
    void this.openInline(page, link, el, { kind: "cite", dest: link.dest });
  }

  onLinkHover(page: PageView, link: PdfLink, el: HTMLElement, entering: boolean) {
    clearTimeout(this.hoverTimer);
    if (entering && link.kind === "internal" && this.open?.link !== link) return this.hoverInternal(page, link, el);
    // No preview for the citation whose panel is already open.
    if (!entering || link.kind !== "cite" || !this.bib || this.open?.link === link) return hideTooltip();
    const bib = this.bib;
    this.hoverTimer = window.setTimeout(async () => {
      const entry = await bib.entry(link.dest);
      if (!entry || !el.matches(":hover")) return;
      const text = entry.label ? `[${entry.label}] ${entry.text}` : entry.text;
      // Astronomy references seldom name the paper: look it up and show it.
      const show = (paper: CardPaper) => {
        if (el.matches(":hover") && this.open?.link !== link) showCard(el, citationCard(text, paper));
      };
      show({ status: "looking" });
      const res = await this.resolution(link.dest);
      if (res?.status !== "found") {
        show({ status: res?.status === "error" ? "error" : "absent", bibcode: res?.bibcode ?? undefined });
        return;
      }
      // Likely to be opened next: fetch it now, so the panel opens at once.
      prefetchPdf(res.arxivId);
      const known = { status: "found" as const, arxivId: res.arxivId, title: res.title ?? undefined };
      const [saved, opened] = [libraryGet(res.arxivId).then((e) => e?.folder === "saved").catch(() => false), lastOpened(res.arxivId)];
      show({ ...known, saved: await saved, opened });
      // Then title, authors, year, citations and abstract.
      const info = await paperInfo(res.arxivId);
      show({ ...known, info, saved: await saved, opened });
    }, 300);
  }

  /** Snapshots of figures, tables and equations, by destination. */
  private previews = new Map<string, Promise<HTMLCanvasElement | null>>();

  /** Hovering "Fig. 3" or "Eq. (2)": a snapshot of it, after a short pause. */
  private hoverInternal(page: PageView, link: PdfLink & { kind: "internal" }, el: HTMLElement) {
    const kind = destKind(link.dest);
    if (kind !== "figure" && kind !== "table" && kind !== "equation") return hideTooltip();
    const key = typeof link.dest === "string" ? link.dest : JSON.stringify(link.dest);
    this.hoverTimer = window.setTimeout(async () => {
      let snap = this.previews.get(key);
      if (!snap) {
        snap = this.snapshot(page, link, kind).catch((err) => {
          console.warn("preview:", err);
          return null;
        });
        this.previews.set(key, snap);
      }
      const canvas = await snap;
      if (!canvas || !el.matches(":hover") || this.open?.link === link) return;
      const where = await this.locate(link.dest);
      showPreview(el, `${TAGS[kind]}${where ? ` · p. ${where.pageIndex + 1}` : ""} · click to open inline`, canvas);
    }, 250);
  }

  private async snapshot(page: PageView, link: PdfLink & { kind: "internal" }, kind: PreviewKind): Promise<HTMLCanvasElement | null> {
    const where = await this.locate(link.dest);
    if (!where || !this.bib) return null;
    const target = this.pages[where.pageIndex];
    if (!target) return null;
    const number = (await textUnder(page, link.rect)).trim();
    const layout = await this.bib.layout(where.pageIndex);
    const region = previewRegion(layout, where.y, kind, number);
    // A rotated page, or a region that came out odd: the whole page instead.
    if (target.page.rotate % 180 !== 0 || !plausible(region, layout.view)) return renderPage(target.page);
    // Equations are wide and short: let them reach about the page's own size.
    return renderRegion(target.page, region, kind === "equation" ? Math.min(760, window.innerWidth - 40) : 560);
  }

  // --- The bibliography, for the sidebar's References tab -------------------------------

  /** Every reference, in order, with the destination its citations use. */
  async references() {
    return this.bib ? this.bib.listEntries() : [];
  }

  /** What a reference resolves to (shared with hover previews and panels). */
  lookup(dest: string) {
    return this.resolution(dest);
  }

  /** Whether the text cites this destination anywhere (so "Show" can go there). */
  async citedAt(dest: string): Promise<{ page: PageView; link: PdfLink } | null> {
    for (const page of this.pages) {
      const link = (await page.getLinks()).find((l) => l.kind === "cite" && l.dest === dest);
      if (link) return { page, link };
    }
    return null;
  }

  /** Scrolls to the first place citing `dest` and opens its panel there. */
  async openCitation(dest: string): Promise<boolean> {
    const at = await this.citedAt(dest);
    if (!at) return false;
    const { page, link } = at;
    const y = page.el.offsetTop + page.offsetOf(Math.max(link.rect[1], link.rect[3]));
    this.el.scrollTop = y - this.el.clientHeight * 0.3;
    // Once the page has drawn its links: open as a click would.
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const el = [...page.el.querySelectorAll<HTMLElement>(".pdf-link")].find((a) => (a as HTMLElement & { link?: PdfLink }).link === link);
      if (el) {
        this.onLinkClick(page, link, el);
        return true;
      }
    }
    return false;
  }

  /** The (cached) lookup of the paper a citation destination refers to. */
  private resolution(dest: string): Promise<Resolution | null> {
    let res = this.resolutions.get(dest);
    if (!res) {
      res = this.bib!.entry(dest).then((entry) => (entry ? resolveEntry(entry) : null));
      res.then((r) => this.settled.set(dest, r), () => this.resolutions.delete(dest));
      this.resolutions.set(dest, res);
    }
    return res;
  }

  // --- Inline panels ------------------------------------------------------------

  private async openInline(page: PageView, link: PdfLink, linkEl: HTMLElement, target: Target) {
    const dest = target.kind === "cite" ? target.dest : null;
    if (this.open?.link === link) return this.close(true);

    const cutY = computeCut(textItems(await page.getTextContent()), link.rect);
    const linkRect = linkEl.getBoundingClientRect();

    // Close the open panel first. Below the citation it does not move the
    // citation, so it goes at once. Above it, scrolling up by its height keeps
    // the citation in place; when there is not that much room above, the
    // close is animated so the citation slides up rather than jumps.
    // A panel replacing another keeps the room the old one took from the
    // views around, to give back when it closes in turn.
    const replaced = this.open?.roomTaken ?? 0;
    if (this.open) {
      const old = this.open.panel.el.getBoundingClientRect();
      if (old.top >= linkRect.top) await this.close(false, false, false);
      else if (this.el.scrollTop >= old.height) {
        await this.close(false, false, false);
        this.el.scrollTop -= old.height;
      } else await this.close(true, true, false);
    }

    // When the lookup already finished without an arXiv paper (say, from a
    // hover preview), open small: the panel will hold a short message.
    // From the window, not this view: a nested view is smaller, and panels
    // sized from it would shrink at every level.
    let full = this.panelHeight ?? Math.round(Math.min(900, Math.max(240, window.innerHeight * 0.62)));
    const known = dest !== null && this.settled.has(dest) ? this.settled.get(dest) : undefined;
    const compact = known === null || (known && known.status !== "found");
    // An equation needs a few lines, not a page.
    const kind = target.kind === "internal" ? destKind(target.dest) : null;
    // Figures get more room: they are often taller than a default panel.
    const tall = Math.round(Math.max(full, window.innerHeight * 0.8));
    let height = compact ? Math.min(full, 160) : kind === "equation" ? Math.min(full, 220) : kind === "figure" || kind === "table" ? tall : full;
    // A nested view asks the panel holding it to grow, for room to show this
    // panel and the citation's line above it. What it cannot get, it does
    // without: the panel opens smaller rather than not at all.
    let roomTaken = replaced;
    if (this.opts.host) {
      const room = await this.opts.host.makeRoom(height + this.topClearance() + 8);
      if (this.destroyed) return;
      if (room.grew) roomTaken++;
      const fits = Math.max(160, room.height - this.topClearance() - 8);
      height = Math.min(height, fits);
      full = Math.min(full, Math.max(fits, 160));
    }
    const panel = new InlinePanel({
      height: full,
      notchX: notchX(page, link),
      tag: target.kind === "cite" ? "Cited" : target.kind === "url" ? "Linked" : TAGS[kind!],
      onClose: () => void this.close(true),
      onResize: (h) => {
        this.panelHeight = h;
        // Sized by hand: no longer to be shrunk back when a nested panel closes.
        for (const g of open.grows) g.from = h;
      },
    });
    const open: OpenPanel = { page, link, panel, grows: [], roomTaken };
    this.open = open;
    page.setActiveLink(link);
    page.split(cutY, panel.el);
    recolorPanels();

    // Grow the panel; scroll along so it ends up in view while the citation
    // line stays visible.
    const { done: opened, scrolledBy } = this.resizePanel(open, height);
    open.opened = opened;
    open.scrolledBy = scrolledBy;

    if (target.kind === "internal") void this.fillInternal(open, target.dest, await textUnder(page, link.rect));
    else void this.fill(open, dest, target.kind === "url" ? target.url : null);
    await opened;
  }

  /**
   * "‹ 2 of 5 ›" in a citation's panel: the places in this document citing
   * the same reference, in reading order. Stepping scrolls there and flashes it.
   */
  private async showOccurrences(open: OpenPanel, dest: string) {
    const found = await Promise.all(
      this.pages.map(async (page) => (await page.getLinks()).filter((l) => l.kind === "cite" && l.dest === dest).map((link) => ({ page, link }))),
    );
    // Reading order: page, then column, then top to bottom.
    const column = (o: { page: PageView; link: PdfLink }) => (o.link.rect[0] < (o.page.page.view[0] + o.page.page.view[2]) / 2 ? 0 : 1);
    const top = (o: { link: PdfLink }) => Math.max(o.link.rect[1], o.link.rect[3]);
    const places = found.flat().sort((a, b) => a.page.index - b.page.index || column(a) - column(b) || top(b) - top(a));
    let index = Math.max(0, places.findIndex((o) => o.link === open.link));
    const update = () =>
      open.panel.setStepper(index, places.length, (by) => {
        index = (index + by + places.length) % places.length;
        const { page, link } = places[index];
        const y = page.el.offsetTop + page.offsetOf(top({ link }));
        this.el.scrollTo({ top: y - this.el.clientHeight / 3, behavior: "smooth" });
        // After the scroll, once the page is drawn there.
        setTimeout(() => page.flashLink(link), 450);
        update();
      });
    if (this.open === open) update();
  }

  /**
   * Finds the passage of the cited paper the citation is about, when one
   * matches the citing sentence clearly enough, and offers it: "Match ↓"
   * goes there (and on to the runners-up), "Top ↑" back to the start. The
   * paper itself opens at its start.
   */
  private async offerPassage(open: OpenPanel, child: DocumentView, entry: BibEntry | null, actions: PanelAction[]) {
    if (!this.bib) return;
    const context = citingContext(await this.bib.layout(open.page.index), open.link.rect);
    // Citations "e.g." or in a group are to the work as a whole.
    if (context.general) return;
    // The reference's own words (authors, journal) say nothing of the passage.
    const exclude = new Set(terms(entry?.text ?? "").keys());
    const query = contextTerms(context, exclude);
    if (query.size < 2) return;
    const matches = await child.findPassages(query);
    if (localStorage.getItem("inline:debug")) console.debug("passage", JSON.stringify({ context, query: [...query].slice(0, 25), matches: matches.map((m) => [m.passage.pageIndex + 1, m.score.toFixed(1), m.terms.slice(0, 6)]) }));
    if (this.open !== open || !matches.length) return;
    // Offered, not taken: the paper stays where the reader is until "Match".
    let index = -1;
    const render = () => {
      const shown = index >= 0;
      const many = matches.length > 1;
      open.panel.setActions([
        {
          label: !shown ? `Match ↓${many ? ` (${matches.length})` : ""}` : many ? `Match ${index + 1}/${matches.length} ›` : "Match",
          title: `Show the passage the citation seems to refer to (shared: ${matches[Math.max(0, index)].terms.slice(0, 6).join(", ")})`,
          onClick: () => {
            index = (index + 1) % matches.length;
            child.showPassage(matches[index].passage);
            render();
          },
        },
        ...(shown
          ? [
              {
                label: "Top ↑",
                title: "The start of the paper",
                onClick: () => {
                  child.showPassage(null);
                  child.el.scrollTo({ top: 0, behavior: "smooth" });
                  index = -1;
                  render();
                },
              },
            ]
          : []),
        ...actions,
      ]);
    };
    render();
  }

  /** Passages of this document matching `query`, best first; empty when none stands out. */
  async findPassages(query: Map<string, number>): Promise<PassageMatch[]> {
    if (!this.bib || !this.doc) return [];
    const bib = this.bib;
    const refs = await bib.references();
    const layouts = await Promise.all(this.pages.map((p) => bib.layout(p.index)));
    // The reference list repeats titles and authors: leave it out.
    const inRefs = (l: Line) => {
      if (!refs) return false;
      const s = refs.start;
      const e = refs.end?.line;
      const after = l.pageIndex > s.pageIndex || (l.pageIndex === s.pageIndex && l.order >= s.order);
      const before = !e || l.pageIndex < e.pageIndex || (l.pageIndex === e.pageIndex && l.order < e.order);
      return after && before;
    };
    return confident(rank(passages(layouts, inRefs), query));
  }

  /** Highlights a passage's lines and scrolls to it; null clears. */
  showPassage(passage: Passage | null) {
    for (const p of this.pages) if (p.index !== passage?.pageIndex) p.setMarks([]);
    if (!passage) return;
    const page = this.pages[passage.pageIndex];
    if (!page) return;
    page.setMarks(passage.lines.map((l) => [l.x0 - 2, l.y - l.size * 0.3, l.x1 + 2, l.y + l.size * 0.9]));
    const top = page.el.offsetTop + page.offsetOf(passage.lines[0].y + passage.lines[0].size);
    this.el.scrollTo({ top: top - this.el.clientHeight * 0.3, behavior: "smooth" });
  }

  /** A panel onto this same document, at a figure, equation or section. */
  private async fillInternal(open: OpenPanel, dest: string | unknown[], linkText: string) {
    const { panel } = open;
    const where = await this.locate(dest);
    if (this.open !== open) return;
    panel.setEntry(null, describeDest(dest, where?.pageIndex, linkText));
    if (!where || !this.doc || !this.bib) {
      panel.setStatus("Target not found", "warn");
      panel.showMessage("<p>This link points to a place the PDF does not define.</p>");
      return;
    }
    panel.setStatus(`p. ${where.pageIndex + 1}`, "ok");
    panel.setActions([
      {
        label: "Go to ↓",
        title: "Close this and scroll the document there",
        onClick: () => {
          // The place is kept once the panel is gone, as the page then measures.
          void this.close(false).then(() => {
            // Back should return to where the reader was, before the panel scrolled.
            this.el.scrollTop -= open.scrolledBy ?? 0;
            this.opts.onBeforeJump?.();
            return this.goTo(dest);
          });
        },
      },
    ]);
    const child = this.childView(open);
    open.child = child;
    panel.body.replaceChildren(child.el);
    if (this.paperId) child.setPaper(this.paperId);
    await child.adopt(this.doc, this.bib);
    // Placed once the panel has its full height.
    await open.opened;
    if (this.open === open) await child.reveal(dest);
  }

  /** Page and height (PDF y, when given) a destination points to. */
  private async locate(dest: string | unknown[]): Promise<{ pageIndex: number; y: number | null } | null> {
    if (!this.doc) return null;
    const explicit = typeof dest === "string" ? await this.doc.getDestination(dest) : dest;
    if (!explicit) return null;
    const [ref, kind, , y] = explicit as [unknown, { name: string }, number | null, number | null];
    const pageIndex = typeof ref === "number" ? ref : await this.doc.getPageIndex(ref as never).catch(() => -1);
    if (pageIndex < 0 || pageIndex >= this.doc.numPages) return null;
    return { pageIndex, y: kind?.name === "XYZ" ? y : null };
  }

  /**
   * Scrolls to a destination, placed by what it is: an equation in the
   * middle; a figure or table above its caption when the target sits at the
   * caption (LaTeX without hypcap), else at the top; anything else at the top.
   */
  async reveal(dest: string | unknown[]) {
    const where = await this.locate(dest);
    if (!where) return;
    const page = this.pages[where.pageIndex];
    const view = this.el.clientHeight;
    let at = 0.04; // fraction of the view above the target
    if (where.y !== null) {
      const kind = destKind(dest);
      if (kind === "equation") at = 0.45;
      else if (kind === "figure" || kind === "table" || kind === "other") {
        const lines = (await this.bib!.layout(where.pageIndex)).lines;
        const below = lines.filter((l) => l.y <= where.y! + 2).sort((a, b) => b.y - a.y)[0];
        // Caption near the bottom, leaving the view to the figure above it.
        if (below && /^\s*(fig(ure)?|table)\.?\s*[\dIVX]/i.test(below.text)) at = 0.88;
      }
    }
    const offset = where.y !== null ? page.offsetOf(where.y) : 0;
    this.el.scrollTop = page.el.offsetTop + offset - view * at;
  }

  private async fill(open: OpenPanel, dest: string | null, url: string | null) {
    const { panel } = open;
    const alive = () => this.open === open;
    let entry: BibEntry | null = null;
    if (dest) {
      panel.setEntry(null, dest.slice("cite.".length));
      panel.setStatus("Finding reference…", "busy");
      entry = (await this.bib!.entry(dest)) ?? null;
      if (!alive()) return;
      panel.setEntry(entry, dest.slice("cite.".length));
      void this.showOccurrences(open, dest);
      if (!entry) {
        panel.setStatus("Entry not found", "warn");
        panel.showMessage("<p>This citation points to a destination the bibliography reader could not make sense of.</p>");
        return;
      }
    } else {
      panel.setEntry(null, url!);
    }

    let arxivId: string;
    let bibcode: string | undefined;
    if (entry) {
      panel.setStatus("Looking up arXiv…", "busy");
      const res = (await this.resolution(dest!)) ?? { status: "not-found" as const, tried: [] };
      if (!alive()) return;
      if (res.status !== "found") {
        panel.setStatus(res.status === "error" ? "Lookup failed" : "Not on arXiv", "warn");
        const q = encodeURIComponent(entry.text.slice(0, 300));
        panel.setActions([
          ...(res.bibcode ? [{ label: "ADS ↗", href: adsUrl(res.bibcode) }] : []),
          { label: "Scholar ↗", href: `https://scholar.google.com/scholar?q=${q}` },
          { label: "arXiv search ↗", href: `https://arxiv.org/search/?searchtype=all&query=${q}` },
        ]);
        const tried = res.tried.length ? `<p class="muted">Tried ${escape(res.tried.join(", "))}.</p>` : "";
        const why = res.status === "error" ? `<p class="muted">${escape(res.message)}</p>` : "";
        const headline = res.bibcode
          ? `<p>Published (<a href="${adsUrl(res.bibcode)}" target="_blank" rel="noopener">${escape(res.bibcode)}</a> on ADS), but not on arXiv.</p>`
          : "<p>No arXiv version found for this reference.</p>";
        panel.showMessage(`${headline}${tried}${why}`);
        return;
      }
      arxivId = res.arxivId;
      bibcode = res.bibcode;
    } else {
      arxivId = findArxivUrl([url!])!;
    }

    panel.setStatus(`arXiv:${arxivId}`, "ok");
    const openMain = this.opts.onOpenArxiv;
    const actions: PanelAction[] = [
      ...(openMain ? [{ label: "Open ↗", title: "Open as the main document (Back returns here)", onClick: () => openMain(arxivId) }] : []),
      {
        label: "BibTeX",
        title: "Copy this paper's BibTeX",
        onClick: (el: HTMLElement) => {
          el.textContent = "Copying…";
          backend
            .bibtex(arxivId)
            .then(copyText)
            .then(
              () => (el.textContent = "Copied ✓"),
              () => (el.textContent = "BibTeX failed"),
            )
            .finally(() => setTimeout(() => (el.textContent = "BibTeX"), 1800));
        },
      },
      {
        label: "Cited by",
        title: "Who cites this paper (in the sidebar)",
        onClick: () => window.dispatchEvent(new CustomEvent("inline:cited-by", { detail: { arxivId, title: entry?.text ?? `arXiv:${arxivId}` } })),
      },
      { label: "abs ↗", href: `https://arxiv.org/abs/${arxivId}` },
      ...(bibcode ? [{ label: "ADS ↗", href: adsUrl(bibcode) }] : []),
    ];
    panel.setActions(actions);
    const child = this.childView(open);
    open.child = child;
    // In the DOM before loading, so the first layout fits the panel's width.
    panel.body.replaceChildren(child.el);
    panel.setStatus(`Loading arXiv:${arxivId}…`, "busy");
    try {
      // Fetched here rather than by pdf.js so that server errors are readable
      // and progress can be shown.
      const data = await fetchPdf(arxivId, (loaded, total) => {
        if (!alive()) return;
        panel.setProgress(total ? loaded / total : null);
        panel.setStatus(`Downloading ${formatBytes(loaded)}${total ? ` of ${formatBytes(total)}` : ""}…`, "busy");
      });
      if (!alive()) return;
      panel.setProgress(null);
      panel.setStatus(`Opening arXiv:${arxivId}…`, "busy");
      child.setPaper(arxivId);
      await child.load({ data });
      if (!alive()) return;
      panel.setStatus(`arXiv:${arxivId}`, "ok");
      this.opts.onPaperOpened?.(arxivId);
      void this.offerPassage(open, child, entry, actions);
    } catch (err) {
      if (!alive()) return;
      panel.setProgress(null);
      panel.setStatus("Download failed", "warn");
      const why = err instanceof Error ? err.message : String(err);
      panel.showMessage(`<p>Could not load arXiv:${escape(arxivId)}.</p><p class="muted">${escape(why)}</p>`);
    }
  }

  /** A view for the paper shown in `open`'s panel. */
  private childView(open: OpenPanel) {
    return new DocumentView({
      depth: this.opts.depth + 1,
      onOpenArxiv: this.opts.onOpenArxiv,
      onPaperOpened: this.opts.onPaperOpened,
      host: { makeRoom: (h) => this.makeRoom(open, h), releaseRoom: () => void this.releaseRoom(open) },
    });
  }

  /**
   * Space kept above a panel when scrolling to show it, for the citation's
   * line: below the floating toolbar in the main view, a line in nested ones.
   */
  private topClearance() {
    return this.opts.depth === 0 ? 100 : 36;
  }

  /**
   * Animates `open`'s panel to `height`, scrolling along so the panel ends up
   * in view while the line above it stays visible.
   */
  private resizePanel(open: OpenPanel, height: number) {
    const view = this.el.getBoundingClientRect();
    const panelTop = open.panel.el.getBoundingClientRect().top - view.top;
    const want = Math.max(0, Math.min(panelTop + height + 16 - this.el.clientHeight, panelTop - this.topClearance()));
    const start = this.el.scrollTop;
    return { done: open.panel.animate(height, (p) => (this.el.scrollTop = start + want * p)), scrolledBy: want };
  }

  /** See ViewHost.makeRoom: grows `open`'s panel so its view is `viewHeight` tall, as far as it can. */
  private async makeRoom(open: OpenPanel, viewHeight: number): Promise<{ height: number; grew: boolean }> {
    await open.opened;
    const child = open.child;
    if (this.open !== open || !child) return { height: 0, grew: false };
    const current = open.panel.el.offsetHeight;
    const chrome = current - child.el.clientHeight; // header, progress bar, grip
    let target = viewHeight + chrome;
    if (target <= current) return { height: child.el.clientHeight, grew: false };
    // The room this view itself has: the window's at the top (less the
    // toolbar, through topClearance); otherwise what its own host can make.
    let own = this.el.clientHeight;
    let hostGrew = false;
    if (this.opts.host) {
      const room = await this.opts.host.makeRoom(target + this.topClearance() + 8);
      own = room.height;
      hostGrew = room.grew;
    }
    if (this.open !== open) return { height: 0, grew: false };
    target = Math.min(target, own - this.topClearance() - 8);
    const grows = target > open.panel.el.offsetHeight;
    if (grows || hostGrew) open.grows.push({ from: current, hostGrew });
    if (grows) await this.resizePanel(open, target).done;
    return { height: child.el.clientHeight, grew: grows || hostGrew };
  }

  /**
   * See ViewHost.releaseRoom: shrinks `open`'s panel back to before it grew,
   * and lets the views around do the same where they grew for it.
   */
  private async releaseRoom(open: OpenPanel) {
    if (this.open !== open) return;
    const grow = open.grows.pop();
    if (!grow) return;
    if (grow.from < open.panel.el.offsetHeight) await open.panel.animate(grow.from, undefined, 180);
    if (grow.hostGrew) this.opts.host?.releaseRoom();
  }

  /**
   * `compensate` scrolls up as the panel shrinks, so content below it stays
   * put. `release` gives back room the views around grew to make for it;
   * not when another panel replaces it at once.
   */
  private async close(animate: boolean, compensate = false, release = true) {
    const open = this.open;
    if (!open) return;
    this.open = undefined;
    open.page.setActiveLink(undefined);
    if (animate) {
      const start = this.el.scrollTop;
      const height = open.panel.el.offsetHeight;
      await open.panel.animate(0, compensate ? (p) => (this.el.scrollTop = start - height * p) : undefined, 180);
    }
    open.child?.destroy();
    open.page.unsplit();
    recolorPanels();
    if (release) for (let i = 0; i < open.roomTaken; i++) this.opts.host?.releaseRoom();
  }

  // --- Layout -------------------------------------------------------------------

  private fitScale() {
    return this.pages.length ? this.fitScaleFor(this.pages[0].width / this.pages[0].scale) : this.scale;
  }

  private fitScaleFor(pageWidth: number) {
    const style = getComputedStyle(this.pagesEl);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const available = Math.max(200, this.el.clientWidth - padding);
    return Math.min(available, this.opts.maxPageWidth ?? Infinity) / pageWidth;
  }

  private applyScale(scale: number) {
    if (Math.abs(scale - this.scale) < 1e-3) return;
    // Keep the page at the top of the view, and the position within it.
    const anchor = this.pages.find((p) => p.el.offsetTop + p.el.offsetHeight > this.el.scrollTop);
    const within = anchor ? (this.el.scrollTop - anchor.el.offsetTop) / anchor.el.offsetHeight : 0;
    this.scale = scale;
    for (const p of this.pages) p.setScale(scale);
    if (this.open) this.open.panel.setNotch(notchX(this.open.page, this.open.link));
    if (anchor) this.el.scrollTop = anchor.el.offsetTop + within * anchor.el.offsetHeight;
    this.opts.onScaleChange?.(scale);
  }

  private onIntersect(entries: IntersectionObserverEntry[]) {
    for (const entry of entries) {
      const page = this.pages[Number((entry.target as HTMLElement).dataset.page) - 1];
      if (!page) continue;
      page.visible = entry.isIntersecting;
      if (page.visible) void page.draw();
    }
  }

  private onLeave(entries: IntersectionObserverEntry[]) {
    for (const entry of entries) {
      if (entry.isIntersecting) continue;
      this.pages[Number((entry.target as HTMLElement).dataset.page) - 1]?.release();
    }
  }

  /** Scrolls to a destination (a name or an explicit one, as outlines give). */
  async goTo(dest: string | unknown[]) {
    const top = await this.destOffset(dest);
    // Clear of the floating toolbar in the main view.
    if (top !== null) this.el.scrollTo({ top: top - (this.opts.depth === 0 ? 96 : 24), behavior: "smooth" });
  }

  /** Where a destination is, in the view's scroll coordinates; null if nowhere. */
  async destOffset(dest: string | unknown[]): Promise<number | null> {
    if (!this.doc) return null;
    const explicit = typeof dest === "string" ? await this.doc.getDestination(dest) : dest;
    if (!explicit) return null;
    const [ref, kind, , y] = explicit as [unknown, { name: string }, number | null, number | null];
    const index = typeof ref === "number" ? ref : await this.doc.getPageIndex(ref as never).catch(() => -1);
    const page = this.pages[index];
    if (!page) return null;
    const offset = kind?.name === "XYZ" && y != null ? page.offsetOf(y) : 0;
    return page.el.offsetTop + offset;
  }
}

/** When the reader last opened a paper, from the reading log. */
function lastOpened(arxivId: string): number | undefined {
  return readingLog().find((e) => e.arxivId === arxivId)?.at;
}

const infos = new Map<string, Promise<PaperInfo | null>>();

/** What is known about an arXiv paper, cached; null when the lookup fails. */
function paperInfo(id: string): Promise<PaperInfo | null> {
  let info = infos.get(id);
  if (!info) {
    info = backend.paperInfo(id).catch(() => null);
    infos.set(id, info);
  }
  return info;
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older browsers, or no clipboard permission: the legacy way.
    const area = document.createElement("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

type DestKind = "figure" | "table" | "equation" | "section" | "other";

const TAGS: Record<DestKind, string> = { figure: "Figure", table: "Table", equation: "Equation", section: "Section", other: "Link" };

function destKind(dest: string | unknown[]): DestKind {
  if (typeof dest !== "string") return "other";
  if (/^(figure|subfigure)\./.test(dest)) return "figure";
  if (/^table\./.test(dest)) return "table";
  if (/^(equation|AMS)\./.test(dest)) return "equation";
  if (/^(chapter|section|subsection|subsubsection|paragraph|appendix)\*?\./.test(dest)) return "section";
  return "other";
}

/**
 * The number a link shows, e.g. "1" in "Equation (1)": of the numbers in the
 * text runs under the link, the one nearest its centre. Character positions
 * are estimated within each run, off by a character or two, which picking a
 * whole number absorbs.
 */
async function textUnder(page: PageView, rect: number[]): Promise<string> {
  const [x1, y1, x2, y2] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
  const centre = (x1 + x2) / 2;
  let best: { text: string; distance: number } | null = null;
  for (const it of textItems(await page.getTextContent())) {
    const [x, y] = [it.transform[4], it.transform[5]];
    if (y < y1 - 2 || y > y2 + 2 || x > x2 || x + it.width < x1 || !it.str) continue;
    const per = it.width / it.str.length;
    for (const m of it.str.matchAll(/[A-Z]?\d+(?:\.\d+)*[a-z]?/g)) {
      const distance = Math.abs(x + per * (m.index! + m[0].length / 2) - centre);
      if (distance < (x2 - x1) / 2 + 3 * per && (!best || distance < best.distance)) best = { text: m[0], distance };
    }
  }
  return best?.text ?? "";
}

/**
 * "figure.3" → "Figure 3", "equation.2.12" → "Equation (2.12)". The number the
 * link shows wins over the destination's: hyperref's equation counter
 * ("equation.2.1") is not always the printed number ("(1)").
 */
function describeDest(dest: string | unknown[], pageIndex?: number, linkText = ""): string {
  const shown = /^\(?([\dA-Z][\w.]*?)\)?$/.exec(linkText.replace(/^(fig(ure)?|table|eq(uation)?|sec(tion)?|§)\.?\s*/i, ""))?.[1];
  const page = pageIndex !== undefined ? `page ${pageIndex + 1}` : "this paper";
  if (typeof dest !== "string") return `Linked place, ${page}`;
  const m = /^([A-Za-z]+)\*?\.(.+)$/.exec(dest);
  if (!m) return `Linked place, ${page}`;
  const [, type, number] = m;
  const names: Record<string, string> = {
    figure: "Figure", subfigure: "Figure", table: "Table", equation: "Equation", AMS: "Equation",
    chapter: "Chapter", section: "Section", subsection: "Section", subsubsection: "Section", paragraph: "Paragraph",
    appendix: "Appendix", Hfootnote: "Footnote", footnote: "Footnote", Item: "Item",
  };
  const name = names[type] ?? type.charAt(0).toUpperCase() + type.slice(1);
  // Sections keep their own number: links to them are often page numbers in
  // a table of contents.
  if (shown && name !== "Section") return name === "Equation" ? `Equation (${shown})` : `${name} ${shown}`;
  // Numbers hyperref makes up for unnumbered things are not worth showing.
  if (/^\d+$/.test(number) && /^(section|subsection|subsubsection)$/.test(type) && dest.includes("*")) return `${name}, ${page}`;
  return name === "Equation" ? `Equation (${number})` : `${name} ${number}`;
}

function adsUrl(bibcode: string) {
  return `https://ui.adsabs.harvard.edu/abs/${encodeURIComponent(bibcode)}/abstract`;
}

/** The hover preview's second line: what the citation resolves to. */
/** x of the citation's centre, which the panel's notch points at. */
function notchX(page: PageView, link: PdfLink) {
  return page.xOf((link.rect[0] + link.rect[2]) / 2, link.rect[1]);
}

function escape(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
