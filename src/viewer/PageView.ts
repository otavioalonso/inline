// One PDF page: canvas, text layer (for selection) and link layer.
//
// A page can be split at a y position to host an inline panel. The part
// above the cut and the part below are two clipped windows onto two copies
// of the page layers, with the panel in between:
//
//   .page
//     .slice.top     (height = cut)        -> layer 0
//     .inline-panel
//     .slice.bottom  (height = rest)       -> layer 1, shifted up by the cut
import { TextLayer, type PDFPageProxy, type PageViewport, type RenderTask } from "pdfjs-dist";
import type { TextContent } from "pdfjs-dist/types/src/display/api";
import { isCitationDest } from "../citations/bibliography";
import type { Annotation } from "../notes/notes";

/** The page a layer element belongs to, for turning a text selection into PDF coordinates. */
export const pageOfLayer = new WeakMap<HTMLElement, PageView>();

export type PdfLink = { rect: number[] } & (
  | { kind: "cite"; dest: string }
  | { kind: "internal"; dest: string | unknown[] }
  | { kind: "url"; url: string }
);

export interface PageHost {
  /** Citations found in the page's text, for PDFs without citation links. */
  textCitations(page: PageView): Promise<PdfLink[]>;
  onLinkClick(page: PageView, link: PdfLink, el: HTMLElement): void;
  onLinkHover(page: PageView, link: PdfLink, el: HTMLElement, entering: boolean): void;
}

interface Layer {
  el: HTMLDivElement;
  canvas: HTMLCanvasElement;
  text: HTMLDivElement;
  /** Search matches. */
  marks: HTMLDivElement;
  /** Highlights, under the text (selectable as ever); their note markers sit on top. */
  annots: HTMLDivElement;
  badges: HTMLDivElement;
  links: HTMLDivElement;
  textLayer?: TextLayer;
}

/** The highlight each drawn mark belongs to. */
const annotOfMark = new WeakMap<Element, Annotation>();

const MAX_CANVAS_PIXELS = 16_777_216;

export class PageView {
  readonly el = div("pdf-page");
  private top = div("slice slice-top");
  private bottom?: HTMLDivElement;
  private panel?: HTMLElement;
  private cutY?: number;
  private layers: Layer[] = [];
  viewport: PageViewport;
  visible = false;
  private renderedScale = 0;
  private renderTask?: RenderTask;
  private renderToken = 0;
  private textContent?: Promise<TextContent>;
  private activeLink?: PdfLink;
  private marks: number[][] = [];
  private activeMark = -1;
  private annotations: Annotation[] = [];
  private onAnnotationClick?: (a: Annotation, el: HTMLElement) => void;
  private links?: Promise<PdfLink[]>;

  constructor(
    readonly page: PDFPageProxy,
    readonly index: number,
    private host: PageHost,
    scale: number,
  ) {
    this.viewport = page.getViewport({ scale });
    this.el.dataset.page = String(index + 1);
    this.layers.push(this.makeLayer());
    this.top.append(this.layers[0].el);
    this.el.append(this.top);
    this.layout();
  }

  get scale() {
    return this.viewport.scale;
  }
  get width() {
    return this.viewport.width;
  }
  get height() {
    return this.viewport.height;
  }
  get isSplit() {
    return this.cutY !== undefined;
  }

  getTextContent() {
    return (this.textContent ??= this.page.getTextContent());
  }

  getLinks() {
    return (this.links ??= Promise.all([this.annotationLinks(), this.host.textCitations(this)]).then(([a, b]) => [...a, ...b]));
  }

  private annotationLinks() {
    return this.page.getAnnotations().then((annots) =>
      annots.flatMap((a): PdfLink[] => {
        if (a.subtype !== "Link") return [];
        const rect = a.rect as number[];
        const url: string | undefined = a.url ?? a.unsafeUrl;
        if (url) return [{ kind: "url", rect, url }];
        if (isCitationDest(a.dest)) return [{ kind: "cite", rect, dest: a.dest }];
        if (a.dest) return [{ kind: "internal", rect, dest: a.dest }];
        return [];
      }),
    );
  }

  setScale(scale: number) {
    if (scale === this.viewport.scale) return;
    this.viewport = this.page.getViewport({ scale });
    this.layout();
    void this.draw();
  }

  /** Renders the page if it is visible and not yet rendered at this scale. */
  async draw() {
    if (!this.visible || this.renderedScale === this.viewport.scale) return;
    const token = ++this.renderToken;
    const viewport = this.viewport;
    this.renderTask?.cancel();

    const ratio = window.devicePixelRatio || 1;
    const outScale = Math.min(ratio, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * outScale);
    canvas.height = Math.floor(viewport.height * outScale);
    const canvasContext = canvas.getContext("2d")!;
    this.renderTask = this.page.render({
      canvas,
      canvasContext,
      viewport,
      transform: outScale !== 1 ? [outScale, 0, 0, outScale, 0, 0] : undefined,
    });
    try {
      await this.renderTask.promise;
    } catch (err) {
      if ((err as Error)?.name !== "RenderingCancelledException") console.error(err);
      return;
    }
    if (token !== this.renderToken) return;
    this.renderedScale = viewport.scale;
    this.layers[0].canvas.replaceWith(canvas);
    this.layers[0].canvas = canvas;
    canvas.className = "page-canvas";
    for (const layer of this.layers.slice(1)) copyCanvas(canvas, layer);
    await Promise.all(this.layers.map((layer) => this.fillLayer(layer)));
  }

  /**
   * Frees the page's bitmaps (about 20 MB each at 2x density); it renders
   * again when it next comes into view.
   */
  release() {
    if (!this.renderedScale && !this.renderTask) return;
    this.renderToken++;
    this.renderTask?.cancel();
    this.renderTask = undefined;
    this.renderedScale = 0;
    for (const layer of this.layers) {
      layer.canvas.width = layer.canvas.height = 0;
    }
  }

  /** Splits the page at `cutY` (PDF user space) and puts `panel` in the gap. */
  split(cutY: number, panel: HTMLElement) {
    this.unsplit();
    this.cutY = cutY;
    this.panel = panel;
    const layer = this.makeLayer();
    this.layers.push(layer);
    this.bottom = div("slice slice-bottom");
    this.bottom.append(layer.el);
    this.el.classList.add("split");
    this.el.append(panel, this.bottom);
    if (this.renderedScale) {
      copyCanvas(this.layers[0].canvas, layer);
      void this.fillLayer(layer);
    }
    this.layout();
  }

  unsplit() {
    if (this.cutY === undefined) return;
    this.panel?.remove();
    this.bottom?.remove();
    this.layers[1]?.textLayer?.cancel();
    this.layers.length = 1;
    this.panel = this.bottom = this.cutY = undefined;
    this.el.classList.remove("split");
    this.layout();
  }

  /** Highlights search matches (PDF rects); `active` is the current one, or -1. */
  setMarks(rects: number[][], active = -1) {
    this.marks = rects;
    this.activeMark = active;
    for (const layer of this.layers) this.drawMarks(layer);
  }

  private drawMarks(layer: Layer) {
    const viewport = this.viewport;
    layer.marks.replaceChildren(
      ...this.marks.map((rect, i) => {
        const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
        const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
        const mark = div(i === this.activeMark ? "find-mark active" : "find-mark");
        Object.assign(mark.style, {
          left: `${Math.min(x1, x2)}px`,
          top: `${Math.min(y1, y2)}px`,
          width: `${Math.abs(x2 - x1)}px`,
          height: `${Math.abs(y2 - y1)}px`,
        });
        return mark;
      }),
    );
  }

  /** Draws the reader's highlights and notes; `onClick` opens a note's marker. */
  setAnnotations(annotations: Annotation[], onClick: (a: Annotation, el: HTMLElement) => void) {
    this.annotations = annotations;
    this.onAnnotationClick = onClick;
    for (const layer of this.layers) this.drawAnnotations(layer);
  }

  private drawAnnotations(layer: Layer) {
    const viewport = this.viewport;
    const box = (rect: number[]) => {
      const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
      const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
      return { left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
    };
    const marks: HTMLElement[] = [];
    const badges: HTMLElement[] = [];
    for (const a of this.annotations) {
      for (const rect of a.rects) {
        const b = box(rect);
        const mark = div(a.note?.trim() ? "annot-mark noted" : "annot-mark");
        annotOfMark.set(mark, a);
        Object.assign(mark.style, { left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px` });
        marks.push(mark);
      }
      // A marker at the end of the last line: the note, or a way to remove the highlight.
      const last = box(a.rects[a.rects.length - 1]);
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = a.note?.trim() ? "annot-badge noted" : "annot-badge";
      badge.textContent = a.note?.trim() ? "✎" : "•";
      badge.title = a.note?.trim() ? a.note : "Highlight: click it to add a note or remove it";
      Object.assign(badge.style, { left: `${last.left + last.width + 2}px`, top: `${last.top + last.height / 2}px` });
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        this.onAnnotationClick?.(a, badge);
      });
      badges.push(badge);
    }
    layer.annots.replaceChildren(...marks);
    layer.badges.replaceChildren(...badges);
  }

  /** Briefly flashes a link's box, to show where it is. */
  flashLink(link: PdfLink) {
    for (const layer of this.layers) {
      for (const a of layer.links.children) {
        if ((a as LinkElement).link !== link) continue;
        a.classList.remove("flash");
        void (a as HTMLElement).offsetWidth; // restart the animation
        a.classList.add("flash");
      }
    }
  }

  /** Highlights the link whose panel is open; survives re-renders. */
  setActiveLink(link: PdfLink | undefined) {
    this.activeLink = link;
    for (const layer of this.layers) {
      for (const a of layer.links.children) a.classList.toggle("active", (a as LinkElement).link === link);
    }
  }

  /** Converts a PDF y coordinate into a CSS-pixel offset within the page element. */
  offsetOf(pdfY: number) {
    const y = this.viewport.convertToViewportPoint(0, pdfY)[1];
    if (this.cutY === undefined || y <= this.cutPx()) return y;
    return y + (this.panel?.offsetHeight ?? 0);
  }

  /** x of a PDF point in CSS pixels from the page's left edge. */
  xOf(pdfX: number, pdfY: number) {
    return this.viewport.convertToViewportPoint(pdfX, pdfY)[0];
  }

  private cutPx() {
    return Math.round(this.viewport.convertToViewportPoint(0, this.cutY!)[1]);
  }

  private layout() {
    const { width, height } = this.viewport;
    this.el.style.width = `${width}px`;
    this.el.style.setProperty("--total-scale-factor", String(this.viewport.scale));
    for (const layer of this.layers) {
      layer.el.style.width = `${width}px`;
      layer.el.style.height = `${height}px`;
    }
    if (this.cutY === undefined) {
      this.top.style.height = `${height}px`;
    } else {
      const cut = this.cutPx();
      this.top.style.height = `${cut}px`;
      this.bottom!.style.height = `${height - cut}px`;
      this.layers[1].el.style.top = `${-cut}px`;
    }
    for (const layer of this.layers) {
      this.drawMarks(layer);
      this.drawAnnotations(layer);
    }
    if (this.renderedScale !== this.viewport.scale) {
      // Keep the stale bitmap, stretched, until the new one is ready.
      for (const layer of this.layers) {
        layer.links.replaceChildren();
      }
    }
  }

  private makeLayer(): Layer {
    const el = div("page-layer");
    const canvas = document.createElement("canvas");
    canvas.className = "page-canvas";
    const text = div("textLayer");
    const marks = div("find-layer");
    const annots = div("annot-layer");
    const links = div("link-layer");
    const badges = div("annot-badges");
    el.append(canvas, annots, text, marks, links, badges);
    const layer = { el, canvas, text, marks, annots, badges, links };
    // A highlight is clickable all over (it lies under the text, so it is
    // found by position): a click, not a selection, opens its note.
    const markAt = (ev: MouseEvent) => {
      if (!annots.childElementCount || (ev.target as HTMLElement).closest("a, button")) return undefined;
      return [...annots.children].find((m) => {
        const r = m.getBoundingClientRect();
        return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      }) as HTMLElement | undefined;
    };
    el.addEventListener("click", (ev) => {
      if (getSelection()?.isCollapsed === false) return;
      const mark = markAt(ev);
      const a = mark && annotOfMark.get(mark);
      if (!mark || !a) return;
      ev.stopPropagation();
      this.onAnnotationClick?.(a, mark);
    });
    el.addEventListener("mousemove", (ev) => el.classList.toggle("over-annot", !!markAt(ev)), { passive: true });
    pageOfLayer.set(el, this);
    this.drawMarks(layer);
    this.drawAnnotations(layer);
    return layer;
  }

  private async fillLayer(layer: Layer) {
    const viewport = this.viewport;
    const [content, links] = await Promise.all([this.getTextContent(), this.getLinks()]);
    if (viewport !== this.viewport) return;

    layer.links.replaceChildren(
      ...links.map((link) => {
        const [x1, y1] = viewport.convertToViewportPoint(link.rect[0], link.rect[1]);
        const [x2, y2] = viewport.convertToViewportPoint(link.rect[2], link.rect[3]);
        const a = document.createElement("a") as LinkElement;
        a.link = link;
        a.className = `pdf-link pdf-link-${link.kind}`;
        a.classList.toggle("active", link === this.activeLink);
        Object.assign(a.style, {
          left: `${Math.min(x1, x2)}px`,
          top: `${Math.min(y1, y2)}px`,
          width: `${Math.abs(x2 - x1)}px`,
          height: `${Math.abs(y2 - y1)}px`,
        });
        if (link.kind === "url") {
          a.href = link.url;
          a.title = link.url;
        }
        a.addEventListener("click", (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return; // let the browser open URLs in a tab
          e.preventDefault();
          e.stopPropagation();
          this.host.onLinkClick(this, link, a);
        });
        a.addEventListener("mouseenter", () => this.host.onLinkHover(this, link, a, true));
        a.addEventListener("mouseleave", () => this.host.onLinkHover(this, link, a, false));
        return a;
      }),
    );

    // Links first: they must not wait on the text layer.
    layer.textLayer?.cancel();
    layer.text.replaceChildren();
    layer.textLayer = new TextLayer({ textContentSource: content, container: layer.text, viewport });
    await layer.textLayer.render().catch(() => undefined);
  }

}

type LinkElement = HTMLAnchorElement & { link: PdfLink };

function copyCanvas(source: HTMLCanvasElement, layer: Layer) {
  const canvas = document.createElement("canvas");
  canvas.className = "page-canvas";
  canvas.width = source.width;
  canvas.height = source.height;
  canvas.getContext("2d")!.drawImage(source, 0, 0);
  layer.canvas.replaceWith(canvas);
  layer.canvas = canvas;
}

export function div(className: string) {
  const el = document.createElement("div");
  el.className = className;
  return el;
}
