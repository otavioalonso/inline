// A single shared popover: a bibliography entry, or a snapshot of a figure
// or equation, previewed on hover.
let tip: HTMLDivElement | undefined;

function element() {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "cite-tooltip";
    document.body.append(tip);
  }
  tip.classList.remove("preview");
  return tip;
}

/** Shows `text`, and under it `detail` (the paper it resolves to) when given. */
export function showTooltip(anchor: HTMLElement, text: string, detail?: { text: string; kind: "ok" | "muted" }) {
  const tip = element();
  tip.textContent = text;
  if (detail) {
    const line = document.createElement("div");
    line.className = `cite-tooltip-detail ${detail.kind}`;
    line.textContent = detail.text;
    tip.append(line);
  }
  place(tip, anchor, 420);
}

/** Shows a snapshot (a figure, an equation) with a small label above it. */
export function showPreview(anchor: HTMLElement, label: string, image: HTMLElement) {
  const tip = element();
  tip.classList.add("preview");
  const head = document.createElement("div");
  head.className = "cite-tooltip-label";
  head.textContent = label;
  tip.replaceChildren(head, image);
  place(tip, anchor, 600);
}

function place(tip: HTMLDivElement, anchor: HTMLElement, width: number) {
  tip.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = Math.min(width, window.innerWidth - 16);
  tip.style.maxWidth = `${w}px`;
  const x = Math.max(8, Math.min(r.left, window.innerWidth - Math.min(w, tip.offsetWidth) - 8));
  const below = r.bottom + 8 + tip.offsetHeight < window.innerHeight;
  tip.style.left = `${x}px`;
  tip.style.top = `${below ? r.bottom + 6 : r.top - tip.offsetHeight - 6}px`;
}

export function hideTooltip() {
  if (tip) tip.hidden = true;
}
