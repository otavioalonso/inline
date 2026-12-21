// The hover card of a citation: the reference as the paper prints it, then
// the paper it resolves to (title, authors, year, journal, citations,
// abstract) and what the reader has done with it (saved, opened).
import type { PaperInfo } from "../backend";
import { setTex } from "../listing/tex";
import { div } from "./PageView";

export interface CardPaper {
  /** Where the lookup is. */
  status: "looking" | "found" | "absent" | "error";
  arxivId?: string;
  /** The title the lookup found, until the full record arrives. */
  title?: string;
  info?: PaperInfo | null;
  /** ADS bibcode of a paper published but not on arXiv. */
  bibcode?: string;
  saved?: boolean;
  /** When the reader last opened it (ms since the epoch). */
  opened?: number;
}

export function citationCard(reference: string, paper: CardPaper): HTMLElement[] {
  const ref = div("cc-ref");
  ref.textContent = reference;
  if (paper.status !== "found") {
    const status = div("cc-status");
    status.textContent =
      paper.status === "looking"
        ? "Looking up the paper…"
        : paper.status === "error"
          ? "Lookup failed"
          : paper.bibcode
            ? `Published (${paper.bibcode} on ADS), but not on arXiv`
            : "Not found on arXiv";
    return [ref, status];
  }
  const info = paper.info ?? undefined;
  const body = div("cc-paper");
  const title = div("cc-title");
  setTex(title, info?.title ?? paper.title ?? `arXiv:${paper.arxivId}`);
  body.append(title);
  if (info?.authors.length) {
    const authors = div("cc-authors");
    authors.textContent = authorsText(info);
    body.append(authors);
  }
  const meta = div("cc-meta");
  const bits = [
    info?.year ? String(info.year) : "",
    info?.journal ?? "",
    info?.citations != null ? `${info.citations.toLocaleString("en")} citation${info.citations === 1 ? "" : "s"}` : "",
    `arXiv:${paper.arxivId}`,
  ].filter(Boolean);
  meta.textContent = bits.join(" · ");
  body.append(meta);
  if (info?.abstract) {
    const abstract = div("cc-abstract");
    setTex(abstract, info.abstract);
    body.append(abstract);
  } else if (paper.info === undefined) {
    const more = div("cc-status");
    more.textContent = "Fetching the abstract…";
    body.append(more);
  }
  const badges: string[] = [];
  if (paper.saved) badges.push("★ In your saved papers");
  if (paper.opened) badges.push(`Opened ${ago(paper.opened)}`);
  if (badges.length) {
    const row = div("cc-badges");
    for (const b of badges) {
      const span = document.createElement("span");
      span.textContent = b;
      row.append(span);
    }
    body.append(row);
  }
  const hint = div("cc-hint");
  hint.textContent = "Click to open it here";
  body.append(hint);
  return [ref, body];
}

/** "Adam G. Riess and 17 others", "Gang Chen and Bharat Ratra"-like, or a collaboration. */
export function authorsText(info: PaperInfo): string {
  const first = info.authors[0] ?? "";
  const m = /^([^,]+),\s*(.+)$/.exec(first);
  const name = m ? `${m[2]} ${m[1]}` : first;
  if (/Collaboration$/i.test(name) || info.authorCount <= 1) return name;
  const others = info.authorCount - 1;
  return `${name} and ${others} other${others === 1 ? "" : "s"}`;
}

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 3600) return "just now";
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)} d ago`;
  return `on ${new Date(t).toLocaleDateString()}`;
}
