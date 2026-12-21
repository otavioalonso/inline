// "Copy \cite": the LaTeX citation of a paper, with INSPIRE's key (the key
// of the BibTeX Inline exports, so the two match).
import { backend } from "../backend";

const keys = new Map<string, Promise<string>>();

/** The BibTeX key of a paper ("Riess:2021jrx"); INSPIRE's when it has the paper. */
export function citeKey(arxivId: string): Promise<string> {
  let key = keys.get(arxivId);
  if (!key) {
    key = backend.bibtex(arxivId).then((bib) => /@\w+\s*\{\s*([^,\s]+)\s*,/.exec(bib)?.[1] ?? `arXiv:${arxivId}`);
    key.catch(() => keys.delete(arxivId));
    keys.set(arxivId, key);
  }
  return key;
}

/** A small button that copies `\cite{key}`, and says so. */
export function citeButton(arxivId: string, className = "cite-copy") {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = "\\cite";
  b.title = "Copy \\cite{key} for LaTeX (INSPIRE's key, as in the exported BibTeX)";
  b.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    b.textContent = "…";
    try {
      const text = `\\cite{${await citeKey(arxivId)}}`;
      await navigator.clipboard.writeText(text);
      // (On a card, short: the row stays one line. The tooltip has the key.)
      b.textContent = className === "card-cite" ? "copied ✓" : `Copied ${text}`;
      b.title = `Copied ${text}`;
    } catch {
      b.textContent = "Copy failed";
    }
    setTimeout(() => (b.textContent = "\\cite"), 2500);
  });
  return b;
}
