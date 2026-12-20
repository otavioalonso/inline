// A single shared popover that previews a bibliography entry on hover.
let tip: HTMLDivElement | undefined;

/** Shows `text`, and under it `detail` (the paper it resolves to) when given. */
export function showTooltip(anchor: HTMLElement, text: string, detail?: { text: string; kind: "ok" | "muted" }) {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "cite-tooltip";
    document.body.append(tip);
  }
  tip.textContent = text;
  if (detail) {
    const line = document.createElement("div");
    line.className = `cite-tooltip-detail ${detail.kind}`;
    line.textContent = detail.text;
    tip.append(line);
  }
  tip.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = Math.min(420, window.innerWidth - 16);
  tip.style.maxWidth = `${w}px`;
  const x = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
  const below = r.bottom + 8 + tip.offsetHeight < window.innerHeight;
  tip.style.left = `${x}px`;
  tip.style.top = `${below ? r.bottom + 6 : r.top - tip.offsetHeight - 6}px`;
}

export function hideTooltip() {
  if (tip) tip.hidden = true;
}
