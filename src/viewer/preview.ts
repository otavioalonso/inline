// Snapshots of a figure, table or equation, shown when hovering a link to
// it: the page region is worked out from the text around the destination
// (captions, body text), then rendered on its own small canvas.
import type { PDFPageProxy } from "pdfjs-dist";
import type { Line, PageLayout } from "../citations/layout";

export type PreviewKind = "figure" | "table" | "equation";

/** A page region, PDF user space (y up). */
export interface Region {
  x0: number;
  x1: number;
  top: number;
  bottom: number;
}

const CAPTION = /^\s*(fig(ure)?|table|tab)\.?\s*([A-Z]?\d+|[IVX]+)\b/i;

/**
 * The region showing what `y` (the destination's height on the page, or null
 * for its top) points at. `number` is the figure or equation number the link
 * shows, when known, to find its caption or "(n)".
 */
export function previewRegion(layout: PageLayout, y: number | null, kind: PreviewKind, number: string): Region {
  const lines = layout.lines;
  const [px0, py0, px1, py1] = layout.view;
  const text = {
    x0: Math.min(...lines.map((l) => l.x0), px1),
    x1: Math.max(...lines.map((l) => l.x1), px0),
  };
  const anchor = y ?? py1;
  const sizes = lines.map((l) => l.size).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] ?? 10;
  const clampRegion = (r: Region): Region => ({
    x0: Math.max(px0, r.x0),
    x1: Math.min(px1, r.x1),
    top: Math.min(py1, r.top),
    bottom: Math.max(py0, Math.min(r.bottom, r.top - 24)),
  });

  if (kind === "equation") {
    // The line ending in "(n)" near the anchor, grown through the display
    // lines around it (centred, unlike text, which starts at the margin).
    const tag = new RegExp(`\\(\\s*${escapeRe(number)}\\s*[a-z]?\\)\\s*$`);
    const near = lines.filter((l) => l.y < anchor + 40 && l.y > anchor - 200).sort((a, b) => b.y - a.y);
    const tagged = (number && near.find((l) => tag.test(l.text))) || near.find((l) => /\(\s*\d+[a-z]?\s*\)\s*$/.test(l.text));
    if (!tagged) {
      return clampRegion({ x0: text.x0 - 8, x1: text.x1 + 8, top: anchor + bodySize, bottom: anchor - bodySize * 5 });
    }
    const left = Math.min(...lines.filter((l) => l.col === tagged.col).map((l) => l.x0));
    const isText = (l: Line) => Math.abs(l.x0 - left) < l.size * 1.8;
    const column = lines.filter((l) => l.col === tagged.col).sort((a, b) => b.y - a.y);
    const at = column.indexOf(tagged);
    let first = at;
    let last = at;
    while (first > 0 && !isText(column[first - 1]) && column[first - 1].y - column[first].y < bodySize * 3) first--;
    while (last + 1 < column.length && !isText(column[last + 1]) && column[last].y - column[last + 1].y < bodySize * 3) last++;
    const shown = column.slice(first, last + 1);
    // Room for fractions and scripts, but not into the text around.
    const above = column.slice(0, first).reverse().find(isText);
    const below = column.slice(last + 1).find(isText);
    const top = Math.min(Math.max(...shown.map((l) => l.y + l.size * 1.5)), above ? above.y - above.size * 0.32 : Infinity);
    const bottom = Math.max(Math.min(...shown.map((l) => l.y - l.size * 0.9)), below ? below.y + below.size * 0.85 : -Infinity);
    const x1 = Math.max(...shown.map((l) => l.x1));
    return clampRegion({ x0: left - 8, x1: Math.max(x1, ...column.map((l) => l.x1)) + 8, top, bottom });
  }

  // Figures and tables: find the caption, then the body text bounding the float.
  const captions = lines.filter((l) => CAPTION.test(l.text));
  const wanted = number ? captions.filter((l) => CAPTION.exec(l.text)![3].toLowerCase() === number.toLowerCase()) : [];
  const pool = wanted.length ? wanted : captions;
  const caption = pool.sort((a, b) => Math.abs(a.y - anchor) - Math.abs(b.y - anchor))[0];
  if (!caption) {
    // No caption to go by: the half page below the anchor.
    return clampRegion({ x0: text.x0 - 8, x1: text.x1 + 8, top: anchor + 6, bottom: anchor - (py1 - py0) * 0.45 });
  }
  const block = captionBlock(lines, caption, bodySize);
  const wide = Math.max(...block.map((l) => l.x1)) - Math.min(...block.map((l) => l.x0));
  // A caption narrower than the text block: the float is one column wide.
  const narrow = wide < 0.6 * (text.x1 - text.x0);
  const x0 = narrow ? Math.min(...block.map((l) => l.x0)) - 10 : text.x0 - 8;
  const x1 = narrow ? Math.max(...block.map((l) => l.x1)) + 10 : text.x1 + 8;
  const inColumn = (l: Line) => l.x1 > x0 && l.x0 < x1;
  const capTop = caption.y + caption.size;
  const capBottom = block[block.length - 1].y - bodySize * 0.45;
  const maxHeight = (py1 - py0) * 0.62;

  // Tables are usually captioned above, figures below. Which side the float
  // is on: the side where the anchor is, else the usual one.
  const above = kind === "figure" ? !(y !== null && y < caption.y - 30) : y !== null && y > capTop + 30;
  if (above) {
    const edge = bodyEdge(lines.filter((l) => inColumn(l) && l.y > capTop + 2).sort((a, b) => a.y - b.y), bodySize, x1 - x0);
    const top = Math.min(edge !== null ? edge - bodySize * 0.4 : py1, capBottom + maxHeight, y !== null && y > capTop + 30 ? y + 6 : Infinity);
    return clampRegion({ x0, x1, top: Math.max(top, capTop + 40), bottom: capBottom });
  }
  const edge = bodyEdge(lines.filter((l) => inColumn(l) && l.y < capBottom - 2).sort((a, b) => b.y - a.y), bodySize, x1 - x0);
  const bottom = Math.max(edge !== null ? edge + bodySize * 1.2 : py0, capTop - maxHeight);
  return clampRegion({ x0, x1, top: capTop + 6, bottom: Math.min(bottom, capBottom - 40) });
}

/** The caption's lines: from `caption` down while lines follow at text spacing. */
function captionBlock(lines: Line[], caption: Line, bodySize: number): Line[] {
  const block = [caption];
  const rest = lines.filter((l) => l.y < caption.y && l.x1 > caption.x0 - 20 && l.x0 < caption.x1 + 200).sort((a, b) => b.y - a.y);
  for (const l of rest) {
    const prev = block[block.length - 1];
    if (prev.y - l.y > bodySize * 1.9 || block.length >= 8) break;
    block.push(l);
  }
  return block;
}

/**
 * Walking away from the caption through `lines` (nearest first): the
 * baseline of the first line of body text, recognised as two neighbouring
 * long lines at body size; null when there is none.
 */
function bodyEdge(lines: Line[], bodySize: number, width: number): number | null {
  const isBody = (l: Line) => l.x1 - l.x0 > width * 0.7 && Math.abs(l.size - bodySize) < bodySize * 0.2;
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i];
    const b = lines[i + 1];
    if (isBody(a) && isBody(b) && Math.abs(a.y - b.y) < bodySize * 1.8) return a.y;
  }
  return null;
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether a region is believable: rotated pages (landscape tables) and odd
 * layouts give slivers, better shown as the whole page.
 */
export function plausible(region: Region, view: number[]): boolean {
  const w = region.x1 - region.x0;
  const h = region.top - region.bottom;
  return w > (view[2] - view[0]) * 0.3 && h > 20 && h < w * 2.2;
}

/** Renders `region` of `page` at most `maxWidth` × `maxHeight` CSS px. */
export async function renderRegion(page: PDFPageProxy, region: Region, maxWidth = 560, maxHeight = 400): Promise<HTMLCanvasElement> {
  const w = region.x1 - region.x0;
  const h = region.top - region.bottom;
  const scale = Math.min(maxWidth / w, maxHeight / h, 2.2);
  const ratio = window.devicePixelRatio || 1;
  const viewport = page.getViewport({ scale: scale * ratio });
  const [vx, vy] = viewport.convertToViewportPoint(region.x0, region.top);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(w * scale * ratio);
  canvas.height = Math.ceil(h * scale * ratio);
  canvas.style.width = `${Math.round(w * scale)}px`;
  canvas.style.height = `${Math.round(h * scale)}px`;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport, transform: [1, 0, 0, 1, -vx, -vy], background: "#fff" }).promise;
  return canvas;
}

/** The whole page, as a thumbnail at most `maxHeight` CSS px tall. */
export async function renderPage(page: PDFPageProxy, maxWidth = 560, maxHeight = 460): Promise<HTMLCanvasElement> {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(maxWidth / base.width, maxHeight / base.height);
  const ratio = window.devicePixelRatio || 1;
  const viewport = page.getViewport({ scale: scale * ratio });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  canvas.style.width = `${Math.round(viewport.width / ratio)}px`;
  canvas.style.height = `${Math.round(viewport.height / ratio)}px`;
  await page.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport, background: "#fff" }).promise;
  return canvas;
}
