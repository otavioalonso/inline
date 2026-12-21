// Titles and abstracts from arXiv carry TeX between dollar signs: rendered
// with KaTeX, the rest kept as plain text (never parsed as HTML).
import katex from "katex";
import "katex/dist/katex.min.css";

/** Fills `el` with `text`, its $…$ parts typeset. */
export function setTex(el: HTMLElement, text: string) {
  const parts = text.split(/(?<!\\)\$/);
  // An odd number of dollars: not math after all.
  if (parts.length % 2 === 0) return void (el.textContent = unescapeTex(text));
  el.replaceChildren();
  parts.forEach((part, i) => {
    // Text: TeX escapes and ties outside math read as what they stand for.
    if (i % 2 === 0) return void (part && el.append(unescapeTex(part)));
    const span = document.createElement("span");
    try {
      katex.render(part, span, { throwOnError: false, strict: "ignore", output: "html" });
    } catch {
      span.textContent = `$${part}$`;
    }
    el.append(span);
  });
}

/** TeX escapes and ties in text ("1.1\\% error", "Fig.~3") as what they stand for. */
export function unescapeTex(text: string): string {
  return text.replace(/\\([$%&#_{}])/g, "$1").replace(/~/g, "\u00a0");
}
