import "pdfjs-dist/web/pdf_viewer.css";
import "./styles.css";
import { findArxivId } from "./citations/resolve";
import { backend } from "./backend";
import type { PdfSource } from "./pdf";
import { DocumentView } from "./viewer/DocumentView";

const viewer = document.querySelector<HTMLElement>(".viewer")!;
const form = document.querySelector<HTMLFormElement>(".open-form")!;
const fileInput = form.querySelector<HTMLInputElement>("input[type=file]")!;
const docName = document.querySelector<HTMLElement>(".doc-name")!;
const zoomLevel = document.querySelector<HTMLElement>(".zoom-level")!;

let view: DocumentView | undefined;

async function show(source: PdfSource, name: string, arxivId?: string) {
  view?.destroy();
  view = new DocumentView({
    depth: 0,
    maxPageWidth: 1000,
    onScaleChange: (s) => (zoomLevel.textContent = `${Math.round(s * 100)}%`),
  });
  viewer.replaceChildren(view.el);
  docName.replaceChildren(name);
  if (arxivId) {
    // The original pages; "?inline=0" keeps the extension from redirecting.
    docName.append(" ", link("abs ↗", `https://arxiv.org/abs/${arxivId}`), " ", link("PDF ↗", `https://arxiv.org/pdf/${arxivId}?inline=0`));
  }
  document.title = `${name} · inline`;
  try {
    await view.load(source);
  } catch (err) {
    viewer.innerHTML = `<p class="load-error"></p>`;
    viewer.firstElementChild!.textContent = `Could not open ${name}: ${err}`;
  }
}

/** Opens an arXiv id, an arXiv URL or any PDF URL typed by the user. */
function openInput(value: string, push = true) {
  value = value.trim();
  if (!value) return;
  const id = findArxivId(value) ?? (/^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})(v\d+)?$/.test(value) ? value : null);
  const params = new URLSearchParams(id ? { arxiv: id } : { url: value });
  if (push) history.pushState(null, "", `?${params}`);
  void (id ? show({ url: backend.pdfUrl(id) }, `arXiv:${id}`, id) : show({ url: value }, value.split("/").pop() || value));
}

function link(text: string, href: string) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

function openFromLocation() {
  const params = new URLSearchParams(location.search);
  const arxiv = params.get("arxiv");
  const url = params.get("url");
  if (arxiv) openInput(arxiv, false);
  else if (url) openInput(url, false);
  else void show({ url: `${import.meta.env.BASE_URL}samples/demo.pdf` }, "demo.pdf");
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
window.addEventListener("popstate", openFromLocation);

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
  if ((e.target as HTMLElement).closest("input, textarea")) return;
  if (e.key === "Escape") void view?.deepestOpen()?.closePanel();
  else if (e.key === "+" || e.key === "=") zoom("in");
  else if (e.key === "-") zoom("out");
  else if (e.key === "0") zoom("fit");
});

openFromLocation();
