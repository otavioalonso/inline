import "pdfjs-dist/web/pdf_viewer.css";
import "./styles.css";
import { findArxivId } from "./citations/resolve";
import { backend, isExtension } from "./backend";
import type { PdfSource } from "./pdf";
import { DocumentView, type Position } from "./viewer/DocumentView";
import { topoBackground } from "./viewer/topo";
import { fetchPdf, formatBytes } from "./viewer/pdfStore";
import { logPaper } from "./viewer/readingLog";
import { Sidebar } from "./viewer/Sidebar";

const viewer = document.querySelector<HTMLElement>(".viewer")!;
const form = document.querySelector<HTMLFormElement>(".open-form")!;
const fileInput = form.querySelector<HTMLInputElement>("input[type=file]")!;
const docName = document.querySelector<HTMLElement>(".doc-name")!;
const zoomLevel = document.querySelector<HTMLElement>(".zoom-level")!;
const findForm = document.querySelector<HTMLFormElement>(".find-form")!;
const findInput = findForm.querySelector<HTMLInputElement>("input")!;
const findCount = findForm.querySelector<HTMLElement>(".find-count")!;

let view: DocumentView | undefined;
/** The location (search part) the shown document was opened from. */
let shownKey: string | null = null;

// --- History ----------------------------------------------------------------
// Each entry keeps its reading position (history.state.position), updated
// while scrolling, so Back returns to the very place: after opening another
// paper ("Open ↗" in a panel) or after "Go to ↓".

function savePosition() {
  if (view) history.replaceState({ ...history.state, position: view.position() }, "");
}

/** Records the current place as its own history entry before a jump within the document. */
function beforeJump() {
  savePosition();
  history.pushState({ position: view?.position() }, "", location.href);
}

let scrollTimer: number | undefined;
function onViewScroll() {
  clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(savePosition, 250);
}

async function show(source: PdfSource, name: string, arxivId?: string, position?: Position) {
  view?.destroy();
  clearFind();
  shownKey = location.search;
  const label = arxivId ? `arXiv:${arxivId}` : name;
  view = new DocumentView({
    depth: 0,
    maxPageWidth: 1000,
    onScaleChange: (s) => (zoomLevel.textContent = `${Math.round(s * 100)}%`),
    onOpenArxiv: (id) => openInput(id),
    onBeforeJump: beforeJump,
    onPaperOpened: (id) => logPaper(id, label),
  });
  view.el.addEventListener("scroll", onViewScroll, { passive: true });
  viewer.replaceChildren(view.el);
  sidebar.setView(view);
  docName.replaceChildren(name);
  if (arxivId) {
    // The original pages; "?inline=0" keeps the extension from redirecting.
    docName.append(" ", link("abs ↗", `https://arxiv.org/abs/${arxivId}`), " ", link("PDF ↗", `https://arxiv.org/pdf/${arxivId}?inline=0`));
  }
  document.title = `${name} · inline`;
  try {
    const shown = view;
    if (arxivId) {
      // Through the store: instant when it was opened (or hovered) before.
      const status = document.createElement("p");
      status.className = "load-status";
      status.textContent = `Opening ${label}…`;
      viewer.append(status);
      try {
        source = {
          data: await fetchPdf(arxivId, (loaded, total) => {
            status.textContent = `Downloading ${label}: ${formatBytes(loaded)}${total ? ` of ${formatBytes(total)}` : ""}…`;
          }),
        };
      } finally {
        status.remove();
      }
      if (view !== shown) return;
      logPaper(arxivId);
    }
    await view.load(source);
    sidebar.documentLoaded(shown);
    if (position && view === shown) view.restore(position);
    // The paper's own contour map behind the pages, drawn once the first pages are up.
    setTimeout(() => void drawBackdrop(arxivId ?? name, shown), 300);
  } catch (err) {
    viewer.innerHTML = `<p class="load-error"></p>`;
    viewer.firstElementChild!.textContent = `Could not open ${name}: ${err}`;
  }
}

/** Opens an arXiv id, an arXiv URL or any PDF URL typed by the user. */
async function drawBackdrop(seed: string, shown: DocumentView) {
  const url = await topoBackground(seed);
  if (view === shown) document.body.style.setProperty("--topo", `url(${url})`);
}

function openInput(value: string, push = true, position?: Position) {
  value = value.trim();
  if (!value) return;
  const id = findArxivId(value) ?? (/^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})(v\d+)?$/.test(value) ? value : null);
  const params = new URLSearchParams(id ? { arxiv: id } : { url: value });
  if (push) {
    savePosition();
    history.pushState(null, "", `?${params}`);
  }
  void (id ? show({ url: backend.pdfUrl(id) }, `arXiv:${id}`, id, position) : show({ url: value }, value.split("/").pop() || value, undefined, position));
}

function link(text: string, href: string) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

function openFromLocation(position?: Position) {
  const params = new URLSearchParams(location.search);
  const arxiv = params.get("arxiv");
  const url = params.get("url");
  if (arxiv) openInput(arxiv, false, position);
  else if (url) openInput(url, false, position);
  else void show({ url: `${import.meta.env.BASE_URL}samples/demo.pdf` }, "demo.pdf", undefined, position);
}

async function openFile(file: File) {
  history.pushState(null, "", location.pathname);
  await show({ data: new Uint8Array(await file.arrayBuffer()) }, file.name);
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  openInput(new FormData(form).get("source") as string);
});
fileInput.addEventListener("change", () => fileInput.files?.[0] && void openFile(fileInput.files[0]));
window.addEventListener("popstate", (e) => {
  const position = (e.state as { position?: Position } | null)?.position;
  // Same document: only the place changes (Back after "Go to ↓").
  if (view && location.search === shownKey) view.restore(position ?? { page: 0, within: 0 });
  else openFromLocation(position);
});
document.querySelector(".nav")!.addEventListener("click", (e) => {
  const nav = (e.target as HTMLElement).closest<HTMLElement>("[data-nav]")?.dataset.nav;
  if (nav === "back") history.back();
  else if (nav === "forward") history.forward();
});

// --- Sidebar: contents and history ------------------------------------------------

const sidebar = new Sidebar({ onOpenArxiv: (id) => openInput(id), onBeforeJump: beforeJump });
document.body.append(sidebar.el);
document.querySelector(".sidebar-toggle")!.addEventListener("click", () => sidebar.toggle());

// --- Extension access -----------------------------------------------------------
// Firefox may leave an extension's site access to the user. Without it the
// viewer cannot fetch papers, and arxiv.org links are not redirected, so ask.

interface ExtensionApi {
  runtime: { getManifest(): { host_permissions?: string[] } };
  permissions: {
    contains(p: { origins: string[] }): Promise<boolean>;
    request(p: { origins: string[] }): Promise<boolean>;
  };
}

async function checkAccess() {
  const api = globalThis as unknown as { browser?: ExtensionApi; chrome?: ExtensionApi };
  const ext = api.browser ?? api.chrome;
  const origins = ext?.runtime.getManifest().host_permissions ?? [];
  if (!ext || !origins.length || (await ext.permissions.contains({ origins }))) return;
  const banner = document.querySelector<HTMLElement>(".access-banner")!;
  banner.hidden = false;
  banner.querySelector("button")!.addEventListener("click", async () => {
    // Must run straight from the click: browsers only ask in response to one.
    if (await ext.permissions.request({ origins })) {
      banner.hidden = true;
      openFromLocation((history.state as { position?: Position } | null)?.position);
    }
  });
}

if (isExtension) void checkAccess();

// --- Find ---------------------------------------------------------------------

let findTimer: number | undefined;
let lastQuery = "";

function clearFind() {
  findInput.value = "";
  lastQuery = "";
  findCount.textContent = "";
}

async function runFind() {
  const query = findInput.value;
  if (!view || query === lastQuery) return;
  lastQuery = query;
  if (!query.trim()) {
    findCount.textContent = "";
    await view.find("");
    return;
  }
  findCount.textContent = "…";
  const shown = view;
  const count = await view.find(query, (n) => {
    if (findInput.value === query) findCount.textContent = `${n}…`;
  });
  if (view === shown && findInput.value === query) findCount.textContent = count ? `${view.currentMatch}/${count}` : "none";
}

function stepFind(step: 1 | -1) {
  if (!view) return;
  if (findInput.value !== lastQuery) return void runFind();
  const n = view.findNext(step);
  if (n) findCount.textContent = `${n}/${view.matchCount}`;
}

findInput.addEventListener("input", () => {
  clearTimeout(findTimer);
  findTimer = window.setTimeout(runFind, 250);
});
findForm.addEventListener("submit", (e) => e.preventDefault());
findInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    stepFind(e.shiftKey ? -1 : 1);
  } else if (e.key === "Escape") {
    clearFind();
    void view?.find("");
    findInput.blur();
  }
});
findForm.addEventListener("click", (e) => {
  const step = (e.target as HTMLElement).closest<HTMLElement>("[data-find]")?.dataset.find;
  if (step) stepFind(Number(step) as 1 | -1);
});

viewer.addEventListener("dragover", (e) => e.preventDefault());
viewer.addEventListener("drop", (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (file?.type === "application/pdf") void openFile(file);
});

function zoom(action: string) {
  if (!view) return;
  if (action === "fit") view.fit();
  else view.setScale(view.currentScale * (action === "in" ? 1.2 : 1 / 1.2));
}
document.querySelector(".zoom")!.addEventListener("click", (e) => {
  const action = (e.target as HTMLElement).closest<HTMLElement>("[data-zoom]")?.dataset.zoom;
  if (action) zoom(action);
});

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
    e.preventDefault();
    findInput.focus();
    findInput.select();
    return;
  }
  if ((e.target as HTMLElement).closest("input, textarea")) return;
  if (e.key === "Escape") void view?.deepestOpen()?.closePanel();
  else if (e.key === "+" || e.key === "=") zoom("in");
  else if (e.key === "-") zoom("out");
  else if (e.key === "0") zoom("fit");
});

openFromLocation((history.state as { position?: Position } | null)?.position);
