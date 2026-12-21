// Highlighting and noting in the reader: select text on a page (of the
// main paper or of one in a panel) and a small menu offers Highlight and
// Note; a highlight's marker opens its note to edit or remove.
import { pageOfLayer, type PageView } from "../viewer/PageView";
import { addAnnotation, deleteAnnotation, updateAnnotation, type Annotation } from "./notes";

let pop: HTMLDivElement | undefined;
let timer: number | undefined;

/** Starts watching selections in the reader. */
export function initNoteUI() {
  const later = () => {
    clearTimeout(timer);
    timer = window.setTimeout(offer, 350);
  };
  document.addEventListener("selectionchange", later);
  document.addEventListener("pointerup", later);
  document.addEventListener("keydown", (e) => e.key === "Escape" && hide());
  document.addEventListener("pointerdown", (e) => pop && !pop.contains(e.target as Node) && !(e.target as HTMLElement).closest(".annot-badge") && hide(), true);
  document.addEventListener("scroll", () => pop?.dataset.kind === "offer" && hide(), true);
}

function hide() {
  pop?.remove();
  pop = undefined;
}

interface Selected {
  paperId: string;
  page: PageView;
  rects: number[][];
  text: string;
  /** Where to show the menu: under the selection's last line. */
  at: DOMRect;
}

/** The selection, if it lies on a page of an arXiv paper, in that page's PDF coordinates. */
function selected(): Selected | null {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const layerEl = start?.closest<HTMLElement>(".page-layer");
  const doc = start?.closest<HTMLElement>(".doc-scroll[data-paper]");
  const page = layerEl && pageOfLayer.get(layerEl);
  if (!layerEl || !doc || !page) return null;
  const text = sel.toString().replace(/\s+/g, " ").trim();
  if (text.length < 2) return null;
  // Line boxes on this page's layer, in PDF space, fragments of a line merged.
  const L = layerEl.getBoundingClientRect();
  const lines: number[][] = [];
  for (const r of range.getClientRects()) {
    if (r.width < 1 || r.height < 1) continue;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (cx < L.left || cx > L.right || cy < L.top || cy > L.bottom) continue;
    const [x1, y1] = page.viewport.convertToPdfPoint(r.left - L.left, r.bottom - L.top);
    const [x2, y2] = page.viewport.convertToPdfPoint(r.right - L.left, r.top - L.top);
    const box = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
    const same = lines.find((l) => Math.min(l[3], box[3]) - Math.max(l[1], box[1]) > 0.5 * Math.min(l[3] - l[1], box[3] - box[1]));
    if (same) {
      same[0] = Math.min(same[0], box[0]);
      same[2] = Math.max(same[2], box[2]);
      same[1] = Math.min(same[1], box[1]);
      same[3] = Math.max(same[3], box[3]);
    } else lines.push(box);
  }
  if (!lines.length) return null;
  const rects = [...range.getClientRects()].filter((r) => r.width > 1);
  return { paperId: doc.dataset.paper!, page, rects: lines, text, at: rects[rects.length - 1] ?? range.getBoundingClientRect() };
}

function offer() {
  if (pop?.dataset.kind === "edit") return;
  const s = selected();
  if (!s) {
    if (pop?.dataset.kind === "offer") hide();
    return;
  }
  const box = popover("offer", s.at);
  const highlight = button("Highlight", () => {
    addAnnotation(s.paperId, { page: s.page.index, rects: s.rects, text: s.text });
    getSelection()?.removeAllRanges();
    hide();
  });
  const note = button("Note…", () => {
    // The selection goes when the text box takes focus: keep what it was.
    noteEditor(box, "", (text) => addAnnotation(s.paperId, { page: s.page.index, rects: s.rects, text: s.text, note: text }));
  });
  box.append(highlight, note);
}

/** A highlight (or its marker) clicked: its note, to write, change, or remove the highlight. */
export function editAnnotation(paperId: string, a: Annotation, anchor: HTMLElement) {
  const box = popover("edit", anchor.getBoundingClientRect());
  const quote = document.createElement("blockquote");
  quote.textContent = a.text.length > 220 ? `${a.text.slice(0, 220)}…` : a.text;
  box.append(quote);
  noteEditor(box, a.note ?? "", (text) => updateAnnotation(paperId, a.id, { note: text }), () => deleteAnnotation(paperId, a.id));
}

function noteEditor(box: HTMLDivElement, value: string, onSave: (text: string) => void, onDelete?: () => void) {
  box.dataset.kind = "edit";
  for (const b of [...box.querySelectorAll("button")]) b.remove();
  const area = document.createElement("textarea");
  area.rows = 3;
  area.placeholder = "Your note";
  area.value = value;
  const row = document.createElement("div");
  row.className = "note-buttons";
  const save = button("Save", () => {
    onSave(area.value.trim());
    getSelection()?.removeAllRanges();
    hide();
  });
  save.classList.add("primary");
  row.append(save);
  if (onDelete) {
    row.append(
      button("Remove highlight", () => {
        onDelete();
        hide();
      }),
    );
  }
  row.append(button("Cancel", hide));
  area.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save.click();
  });
  box.append(area, row);
  place();
  area.focus();
}

function popover(kind: "offer" | "edit", at: DOMRect) {
  hide();
  pop = document.createElement("div");
  pop.className = `note-pop ${kind}`;
  pop.dataset.kind = kind;
  pop.dataset.at = JSON.stringify([at.left, at.top, at.width, at.height]);
  if (kind === "edit") pop.style.width = `${Math.min(340, innerWidth - 16)}px`;
  document.body.append(pop);
  // Placed once filled (its size known); again as it grows.
  queueMicrotask(place);
  return pop;
}

/** Under the selection (phones show their own menu above it), else above; on screen. */
function place() {
  if (!pop) return;
  const [left, top, width, height] = JSON.parse(pop.dataset.at!) as number[];
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  pop.style.left = `${Math.max(8, Math.min(left + width / 2 - w / 2, innerWidth - w - 8))}px`;
  const below = top + height + 10;
  const above = top - h - 10;
  pop.style.top = `${below + h <= innerHeight - 8 ? below : above >= 8 ? above : Math.max(8, innerHeight - h - 8)}px`;
}

function button(text: string, onClick: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  // Keep the selection: a mousedown on a button would clear it.
  b.addEventListener("pointerdown", (e) => e.preventDefault());
  b.addEventListener("click", onClick);
  return b;
}
