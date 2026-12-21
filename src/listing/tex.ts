// Titles and abstracts from arXiv carry TeX between dollar signs: rendered
// with KaTeX, the rest kept as plain text (never parsed as HTML).
import katex from "katex";
import "katex/dist/katex.min.css";

/** Fills `el` with `text`, its $…$ parts typeset. */
export function setTex(el: HTMLElement, text: string) {
  const parts = text.split(/(?<!\\)\$/);
  // An odd number of dollars: not math after all.
  if (parts.length % 2 === 0) return void (el.textContent = text);
  el.replaceChildren();
  parts.forEach((part, i) => {
    if (i % 2 === 0) return void (part && el.append(part.replace(/\\\$/g, "$")));
    const span = document.createElement("span");
    try {
      katex.render(part, span, { throwOnError: false, strict: "ignore", output: "html" });
    } catch {
      span.textContent = `$${part}$`;
    }
    el.append(span);
  });
}
