// A scrollable stack of pages. Clicking a citation splits its page below the
// citation's line and opens an InlinePanel there, which holds another
// DocumentView for the cited paper, so panels nest.
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Bibliography, type BibEntry } from "../citations/bibliography";
import { findArxivUrl, resolveEntry, type Resolution } from "../citations/resolve";
import { textItems } from "../citations/text";
import { arxivPdfUrl, openPdf, type PdfSource } from "../pdf";
import { computeCut } from "./cut";
import { InlinePanel } from "./InlinePanel";
import { div, PageView, type PageHost, type PdfLink } from "./PageView";
import { hideTooltip, showTooltip } from "./tooltip";

interface OpenPanel {
  page: PageView;
  link: PdfLink;
  panel: InlinePanel;
  child?: DocumentView;
}

export interface DocumentViewOptions {
  depth: number;
  /** Widest a page gets when fitting the view's width. */
  maxPageWidth?: number;
  onScaleChange?(scale: number): void;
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
    this.el.append(this.pagesEl);
  }

  async load(source: PdfSource) {
    const doc = await openPdf(source);
    if (this.destroyed) {
      void doc.loadingTask.destroy();
      return;
    }
    this.doc = doc;
    this.bib = new Bibliography(doc);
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
    this.io.disconnect();
    this.keep.disconnect();
    this.ro.disconnect();
    this.open?.child?.destroy();
    void this.doc?.loadingTask.destroy();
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
    if (link.kind === "internal") return void this.goTo(link.dest);
    if (link.kind === "url") {
      const arxivId = findArxivUrl([link.url]);
      if (arxivId) return void this.openInline(page, link, el, null, link.url);
      window.open(link.url, "_blank", "noopener");
      return;
    }
    void this.openInline(page, link, el, link.dest, null);
  }

  onLinkHover(_page: PageView, link: PdfLink, el: HTMLElement, entering: boolean) {
    clearTimeout(this.hoverTimer);
    // No preview for the citation whose panel is already open.
    if (!entering || link.kind !== "cite" || !this.bib || this.open?.link === link) return hideTooltip();
    const bib = this.bib;
    this.hoverTimer = window.setTimeout(async () => {
      const entry = await bib.entry(link.dest);
      if (!entry || !el.matches(":hover")) return;
      const text = entry.label ? `[${entry.label}] ${entry.text}` : entry.text;
      // Astronomy references seldom name the paper: look it up and show it.
      showTooltip(el, text, { text: "Looking up…", kind: "muted" });
      const res = await this.resolution(link.dest);
      if (!el.matches(":hover") || this.open?.link === link) return;
      showTooltip(el, text, describe(res));
      // An id in the reference gives no title; fetch it to name the paper.
      if (res?.status === "found" && !res.title) {
        const title = await arxivTitle(res.arxivId);
        if (title && el.matches(":hover") && this.open?.link !== link) {
          showTooltip(el, text, describe({ ...res, title }));
        }
      }
    }, 300);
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

  private async openInline(page: PageView, link: PdfLink, linkEl: HTMLElement, dest: string | null, url: string | null) {
    if (this.open?.link === link) return this.close(true);

    const cutY = computeCut(textItems(await page.getTextContent()), link.rect);
    const linkRect = linkEl.getBoundingClientRect();

    // Close the open panel first. Below the citation it does not move the
    // citation, so it goes at once. Above it, scrolling up by its height keeps
    // the citation in place; when there is not that much room above, the
    // close is animated so the citation slides up rather than jumps.
    if (this.open) {
      const old = this.open.panel.el.getBoundingClientRect();
      if (old.top >= linkRect.top) await this.close(false);
      else if (this.el.scrollTop >= old.height) {
        await this.close(false);
        this.el.scrollTop -= old.height;
      } else await this.close(true, true);
    }

    // When the lookup already finished without an arXiv paper (say, from a
    // hover preview), open small: the panel will hold a short message.
    const full = this.panelHeight ?? Math.round(Math.min(900, Math.max(240, this.el.clientHeight * 0.62)));
    const known = dest !== null && this.settled.has(dest) ? this.settled.get(dest) : undefined;
    const height = known === null || (known && known.status !== "found") ? Math.min(full, 160) : full;
    const panel = new InlinePanel({
      height: full,
      notchX: notchX(page, link),
      onClose: () => void this.close(true),
      onResize: (h) => (this.panelHeight = h),
    });
    const open: OpenPanel = { page, link, panel };
    this.open = open;
    page.setActiveLink(link);
    page.split(cutY, panel.el);

    // Grow the panel; scroll along so it ends up in view while the citation
    // line stays visible.
    const view = this.el.getBoundingClientRect();
    const panelTop = panel.el.getBoundingClientRect().top - view.top;
    const want = Math.max(0, Math.min(panelTop + height + 16 - this.el.clientHeight, panelTop - 72));
    const start = this.el.scrollTop;
    const opened = panel.animate(height, (p) => (this.el.scrollTop = start + want * p));

    void this.fill(open, dest, url);
    await opened;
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
    panel.setActions([
      { label: "abs ↗", href: `https://arxiv.org/abs/${arxivId}` },
      ...(bibcode ? [{ label: "ADS ↗", href: adsUrl(bibcode) }] : []),
    ]);
    const child = new DocumentView({ depth: this.opts.depth + 1 });
    open.child = child;
    // In the DOM before loading, so the first layout fits the panel's width.
    panel.body.replaceChildren(child.el);
    panel.setStatus(`Loading arXiv:${arxivId}…`, "busy");
    try {
      // Fetched here rather than by pdf.js so that server errors are readable
      // and progress can be shown.
      const data = await download(arxivPdfUrl(arxivId), (loaded, total) => {
        if (!alive()) return;
        panel.setProgress(total ? loaded / total : null);
        panel.setStatus(`Downloading ${formatBytes(loaded)}${total ? ` of ${formatBytes(total)}` : ""}…`, "busy");
      });
      if (!alive()) return;
      panel.setProgress(null);
      panel.setStatus(`Opening arXiv:${arxivId}…`, "busy");
      await child.load({ data });
      if (!alive()) return;
      panel.setStatus(`arXiv:${arxivId}`, "ok");
    } catch (err) {
      if (!alive()) return;
      panel.setProgress(null);
      panel.setStatus("Download failed", "warn");
      const why = err instanceof Error ? err.message : String(err);
      panel.showMessage(`<p>Could not load arXiv:${escape(arxivId)}.</p><p class="muted">${escape(why)}</p>`);
    }
  }

  /** `compensate` scrolls up as the panel shrinks, so content below it stays put. */
  private async close(animate: boolean, compensate = false) {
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

  private async goTo(dest: string | unknown[]) {
    if (!this.doc) return;
    const explicit = typeof dest === "string" ? await this.doc.getDestination(dest) : dest;
    if (!explicit) return;
    const [ref, kind, , y] = explicit as [unknown, { name: string }, number | null, number | null];
    const index = typeof ref === "number" ? ref : await this.doc.getPageIndex(ref as never);
    const page = this.pages[index];
    if (!page) return;
    const offset = kind?.name === "XYZ" && y != null ? page.offsetOf(y) : 0;
    this.el.scrollTo({ top: page.el.offsetTop + offset - 24, behavior: "smooth" });
  }
}

async function download(url: string, onProgress: (loaded: number, total: number) => void): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length")) || 0;
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  const data = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}

function formatBytes(n: number) {
  return n < 1e6 ? `${Math.round(n / 1e3)} kB` : `${(n / 1e6).toFixed(1)} MB`;
}

const titles = new Map<string, Promise<string | null>>();

/** A paper's title by arXiv id, cached. */
function arxivTitle(id: string): Promise<string | null> {
  let title = titles.get(id);
  if (!title) {
    title = fetch(`${import.meta.env.BASE_URL}api/title?arxiv=${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : { title: null }))
      .then((b: { title?: string | null }) => b.title ?? null)
      .catch(() => null);
    titles.set(id, title);
  }
  return title;
}

function adsUrl(bibcode: string) {
  return `https://ui.adsabs.harvard.edu/abs/${encodeURIComponent(bibcode)}/abstract`;
}

/** The hover preview's second line: what the citation resolves to. */
function describe(res: Resolution | null): { text: string; kind: "ok" | "muted" } {
  if (res?.status === "found") return { text: `→ ${res.title ? `${res.title} · ` : ""}arXiv:${res.arxivId}`, kind: "ok" };
  if (res?.bibcode) return { text: `Not on arXiv (${res.bibcode} on ADS)`, kind: "muted" };
  return { text: res?.status === "error" ? "Lookup failed" : "Not on arXiv", kind: "muted" };
}

/** x of the citation's centre, which the panel's notch points at. */
function notchX(page: PageView, link: PdfLink) {
  return page.xOf((link.rect[0] + link.rect[2]) / 2, link.rect[1]);
}

function escape(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
