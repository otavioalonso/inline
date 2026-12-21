// The sidebar, collapsed by default: the main paper's table of contents (its
// PDF outline), and the history of papers opened.
import { backend } from "../backend";
import type { DocumentView } from "./DocumentView";
import { div } from "./PageView";
import { clearReadingLog, onReadingLogChange, readingLog, type ReadEntry } from "./readingLog";

type Tab = "contents" | "history";

interface OutlineItem {
  title: string;
  dest: string | unknown[] | null;
  items: OutlineItem[];
}

export interface SidebarOptions {
  /** Opens an arXiv paper as the main document. */
  onOpenArxiv(arxivId: string): void;
  /** Called before jumping within the document, to keep the place in history. */
  onBeforeJump(): void;
}

const STATE_KEY = "inline:sidebar";

export class Sidebar {
  readonly el = document.createElement("aside");
  private body = div("sidebar-body");
  private tabs = new Map<Tab, HTMLButtonElement>();
  private tab: Tab = "contents";
  private view?: DocumentView;
  /** Contents entries with their offsets in the view, to mark the current one. */
  private marks: { el: HTMLElement; top: number }[] = [];
  private frame = 0;
  private onScroll = () => {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.markCurrent());
  };

  constructor(private opts: SidebarOptions) {
    this.el.className = "sidebar";
    const head = div("sidebar-tabs");
    for (const [tab, label] of [
      ["contents", "Contents"],
      ["history", "History"],
    ] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.addEventListener("click", () => this.show(tab));
      this.tabs.set(tab, b);
      head.append(b);
    }
    this.el.append(head, this.body);
    onReadingLogChange(() => this.tab === "history" && this.isOpen && this.render());

    // On narrow screens the sidebar is a drawer over the page: a tap
    // outside it, or on one of its entries, closes it.
    document.addEventListener("pointerdown", (e) => {
      const t = e.target as HTMLElement;
      if (this.isOpen && narrow() && !this.el.contains(t) && !t.closest(".sidebar-toggle")) this.setOpen(false, this.tab);
    });
    this.body.addEventListener("click", (e) => {
      if (narrow() && (e.target as HTMLElement).closest("a")) setTimeout(() => this.setOpen(false, this.tab), 150);
    });

    const saved = localStorage.getItem(STATE_KEY);
    // Open again as left, except on a phone, where it would cover the page.
    this.setOpen(!narrow() && (saved === "contents" || saved === "history"), saved === "history" ? "history" : "contents");
  }

  get isOpen() {
    return !this.el.hidden;
  }

  toggle() {
    this.setOpen(!this.isOpen, this.tab);
  }

  private setOpen(open: boolean, tab: Tab) {
    this.el.hidden = !open;
    document.body.classList.toggle("sidebar-open", open);
    if (open) this.show(tab);
    else localStorage.setItem(STATE_KEY, "");
  }

  private show(tab: Tab) {
    this.tab = tab;
    for (const [t, b] of this.tabs) b.classList.toggle("active", t === tab);
    localStorage.setItem(STATE_KEY, tab);
    this.render();
  }

  /** The main document changed: its contents replace the old ones. */
  setView(view: DocumentView | undefined) {
    this.view?.el.removeEventListener("scroll", this.onScroll);
    this.view = view;
    view?.el.addEventListener("scroll", this.onScroll, { passive: true });
    if (this.isOpen && this.tab === "contents") this.render();
  }

  /** Re-reads the contents once the document has loaded. */
  documentLoaded(view: DocumentView) {
    if (view === this.view && this.isOpen && this.tab === "contents") this.render();
  }

  private render() {
    this.marks = [];
    if (this.tab === "contents") void this.renderContents();
    else this.renderHistory();
  }

  private async renderContents() {
    const view = this.view;
    const outline = ((await view?.doc?.getOutline().catch(() => null)) ?? null) as OutlineItem[] | null;
    if (view !== this.view || this.tab !== "contents") return;
    if (!view) return void this.body.replaceChildren(note("Open a paper to see its contents here."));
    if (!view.doc) return void this.body.replaceChildren(note("Loading…"));
    if (!outline?.length) return void this.body.replaceChildren(note("This PDF has no table of contents."));
    const marks: { el: HTMLElement; top: number }[] = [];
    const list = (items: OutlineItem[], depth: number): HTMLElement => {
      const ol = document.createElement("ol");
      ol.className = `toc depth-${Math.min(depth, 3)}`;
      for (const item of items) {
        const li = document.createElement("li");
        const a = document.createElement("a");
        a.href = "#";
        a.textContent = item.title;
        a.title = item.title;
        a.addEventListener("click", (e) => {
          e.preventDefault();
          if (!item.dest) return;
          this.opts.onBeforeJump();
          void view.goTo(item.dest);
        });
        li.append(a);
        if (item.dest) void view.destOffset(item.dest).then((top) => top !== null && marks.push({ el: a, top }));
        if (item.items.length && depth < 4) li.append(list(item.items, depth + 1));
        ol.append(li);
      }
      return ol;
    };
    this.body.replaceChildren(list(outline, 0));
    this.marks = marks;
    // Offsets arrive as destinations resolve; mark once they have.
    setTimeout(() => this.markCurrent(), 300);
  }

  /** Marks the last contents entry at or above the top of the view. */
  private markCurrent() {
    if (!this.view || !this.marks.length) return;
    const top = this.view.el.scrollTop + 120;
    let current: HTMLElement | undefined;
    let best = -Infinity;
    for (const m of this.marks) {
      if (m.top <= top && m.top > best) {
        best = m.top;
        current = m.el;
      }
    }
    for (const m of this.marks) m.el.classList.toggle("current", m.el === current);
  }

  private renderHistory() {
    const entries = readingLog();
    if (!entries.length) {
      return void this.body.replaceChildren(note("Papers you open, as the main paper or inline, are listed here."));
    }
    const tools = div("sidebar-tools");
    const copy = button(`Copy BibTeX (${Math.min(entries.length, 50)})`, "BibTeX of the 50 most recent papers", async () => {
      copy.textContent = "Fetching BibTeX…";
      try {
        const ids = entries.slice(0, 50).map((e) => e.arxivId);
        const bibs: string[] = [];
        for (const id of ids) bibs.push(await backend.bibtex(id).catch(() => `% arXiv:${id}: BibTeX not found`));
        await navigator.clipboard.writeText(bibs.join("\n\n"));
        copy.textContent = "Copied ✓";
      } catch {
        copy.textContent = "Copy failed";
      }
      setTimeout(() => (copy.textContent = `Copy BibTeX (${Math.min(entries.length, 50)})`), 2000);
    });
    const clear = button("Clear", "Forget the history", () => {
      if (confirm("Clear the history of opened papers?")) clearReadingLog();
    });
    tools.append(copy, clear);
    const ul = document.createElement("ul");
    ul.className = "history";
    for (const e of entries) ul.append(this.historyItem(e));
    this.body.replaceChildren(tools, ul);
  }

  private historyItem(e: ReadEntry) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = "#";
    a.className = "history-title";
    a.textContent = e.title ?? `arXiv:${e.arxivId}`;
    a.title = "Open as the main paper";
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      this.opts.onOpenArxiv(e.arxivId);
    });
    const meta = div("history-meta");
    const bits = [e.authors, e.year, `arXiv:${e.arxivId}`].filter(Boolean).join(" · ");
    meta.textContent = `${bits}${e.from ? ` · via ${e.from}` : ""} · ${ago(e.at)}`;
    li.append(a, meta);
    return li;
  }
}

const narrow = () => matchMedia("(max-width: 720px)").matches;

function note(text: string) {
  const p = document.createElement("p");
  p.className = "sidebar-note";
  p.textContent = text;
  return p;
}

function button(text: string, title: string, onClick: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  b.title = title;
  b.addEventListener("click", onClick);
  return b;
}

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}
