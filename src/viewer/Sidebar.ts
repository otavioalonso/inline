// The sidebar, collapsed by default: the main paper's table of contents (its
// PDF outline), the history of papers opened, and sync between devices.
import { backend, type CitingPaper } from "../backend";
import { setTex } from "../listing/tex";
import type { DocumentView } from "./DocumentView";
import { div } from "./PageView";
import { clearReadingLog, onReadingLogChange, readingLog, type ReadEntry } from "./readingLog";
import * as sync from "../sync/sync";
import { notesFor, onNotesChange } from "../notes/notes";
import { renderSVG } from "uqr";
import { canScan, scanQr } from "../sync/scan";

type Tab = "contents" | "refs" | "citedby" | "history" | "sync";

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
      ["refs", "Refs"],
      ["citedby", "Cited by"],
      ["history", "History"],
      ["sync", "Sync"],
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
    onNotesChange((id) => this.tab === "contents" && this.isOpen && id === this.view?.paperId && this.render());
    let shown = sync.syncState().status;
    sync.onSyncState((st) => {
      this.tabs.get("sync")!.dataset.status = st.status;
      // A new state (signed in, out): show it. The same one: refresh, unless
      // the reader is typing in the tab.
      if (this.tab !== "sync" || !this.isOpen) return;
      if (st.status !== shown || !this.body.contains(document.activeElement)) this.render();
      shown = st.status;
    });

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
    const tabs: Tab[] = ["contents", "refs", "citedby", "history", "sync"];
    const tab: Tab = tabs.includes(saved as Tab) ? (saved as Tab) : "contents";
    this.setOpen(!narrow() && tabs.includes(saved as Tab), tab);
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
    this.citedByTarget = undefined;
    this.view?.el.removeEventListener("scroll", this.onScroll);
    this.view = view;
    view?.el.addEventListener("scroll", this.onScroll, { passive: true });
    if (this.isOpen && this.tab !== "history" && this.tab !== "sync") this.render();
  }

  /** Re-reads the contents once the document has loaded. */
  documentLoaded(view: DocumentView) {
    if (view === this.view && this.isOpen && this.tab !== "history" && this.tab !== "sync") this.render();
  }

  /** Opens the sidebar on a tab (say, Sync from the listing). */
  open(tab: Tab) {
    this.setOpen(true, tab);
  }

  private render() {
    this.marks = [];
    this.refsObserver?.disconnect();
    if (this.tab === "contents") void this.renderContents();
    else if (this.tab === "refs") void this.renderReferences();
    else if (this.tab === "citedby") void this.renderCitedBy();
    else if (this.tab === "history") this.renderHistory();
    else this.renderSync();
  }

  // --- References: the paper's bibliography --------------------------------------------

  private refsObserver?: IntersectionObserver;

  private async renderReferences() {
    const view = this.view;
    if (!view?.doc) return void this.body.replaceChildren(note(view ? "Loading…" : "Open a paper to see its references here."));
    this.body.replaceChildren(note("Reading the reference list…"));
    const refs = await view.references();
    if (view !== this.view || this.tab !== "refs") return;
    if (!refs.length) return void this.body.replaceChildren(note("No reference list found in this PDF."));
    const head = div("sidebar-subhead");
    const counts = { arxiv: 0, ads: 0, missing: 0 };
    const updateHead = () => {
      const done = counts.arxiv + counts.ads + counts.missing;
      head.textContent = `${refs.length} references${done ? ` · ${counts.arxiv} on arXiv${counts.ads ? ` · ${counts.ads} ADS only` : ""}${counts.missing ? ` · ${counts.missing} not found` : ""}` : ""}`;
    };
    updateHead();
    const ul = document.createElement("ul");
    ul.className = "refs-list";
    // Looked up as they scroll into view, one after another.
    let chain: Promise<unknown> = Promise.resolve();
    this.refsObserver = new IntersectionObserver(
      (seen) => {
        for (const e of seen) {
          if (!e.isIntersecting) continue;
          const li = e.target as HTMLElement & { resolve?: () => Promise<void> };
          this.refsObserver!.unobserve(li);
          chain = chain.then(() => li.resolve?.());
        }
      },
      { root: this.body, rootMargin: "200px" },
    );
    for (const { entry, dest } of refs) {
      const li = document.createElement("li") as HTMLLIElement & { resolve?: () => Promise<void> };
      const text = div("ref-text");
      text.textContent = entry.label ? `[${entry.label}] ${entry.text}` : entry.text;
      const status = div("ref-status");
      status.textContent = "…";
      li.append(text, status);
      li.resolve = async () => {
        const [res, cited] = await Promise.all([view.lookup(dest).catch(() => null), view.citedAt(dest)]);
        if (view !== this.view) return;
        const actions: HTMLElement[] = [];
        if (cited) {
          const show = button("Show ↓", "Go to where the paper cites it, and open it there", () => {
            void view.openCitation(dest);
            if (narrow()) this.setOpen(false, this.tab);
          });
          actions.push(show);
        }
        if (res?.status === "found") {
          counts.arxiv++;
          status.textContent = `arXiv:${res.arxivId}`;
          status.className = "ref-status found";
          actions.push(
            button("Open ↗", "Open it as the main paper", () => this.opts.onOpenArxiv(res.arxivId)),
            link("abs ↗", `https://arxiv.org/abs/${res.arxivId}`),
          );
        } else if (res?.bibcode) {
          counts.ads++;
          status.textContent = "Published, not on arXiv";
          status.className = "ref-status ads";
          actions.push(link("ADS ↗", `https://ui.adsabs.harvard.edu/abs/${encodeURIComponent(res.bibcode)}/abstract`));
        } else {
          counts.missing++;
          status.textContent = res?.status === "error" ? "Lookup failed" : "Not found";
          status.className = "ref-status missing";
        }
        updateHead();
        const row = div("ref-actions");
        row.append(...actions);
        status.append(row);
      };
      this.refsObserver.observe(li);
      ul.append(li);
    }
    this.body.replaceChildren(head, ul);
  }

  // --- Cited by ---------------------------------------------------------------------------

  /** A paper other than the main one (from a panel's "Cited by"), until the main one changes. */
  private citedByTarget?: { arxivId: string; title: string };

  /** Shows who cites a paper (a panel's): opens the sidebar on Cited by. */
  showCitedBy(arxivId: string, title: string) {
    this.citedByTarget = arxivId === this.view?.paperId ? undefined : { arxivId, title };
    this.setOpen(true, "citedby");
  }

  private async renderCitedBy() {
    const target = this.citedByTarget ?? (this.view?.paperId ? { arxivId: this.view.paperId, title: "" } : null);
    if (!target) return void this.body.replaceChildren(note("Open an arXiv paper to see who cites it."));
    const head = div("sidebar-subhead");
    head.textContent = "Looking up citations…";
    const parts: HTMLElement[] = [];
    if (this.citedByTarget) {
      const about = div("citedby-about");
      about.textContent = target.title || `arXiv:${target.arxivId}`;
      const back = button("← The main paper", "Who cites the paper you are reading", () => {
        this.citedByTarget = undefined;
        this.render();
      });
      back.classList.add("quiet");
      parts.push(about, back);
    }
    const ul = document.createElement("ul");
    ul.className = "citedby-list";
    const more = button("More", "The next 25", () => void load());
    more.hidden = true;
    let page = 0;
    const load = async () => {
      more.hidden = true;
      try {
        const r = await backend.citedBy(target.arxivId, page);
        page++;
        head.textContent = r.total !== null ? `Cited by ${r.total.toLocaleString("en")} (${r.source}), newest first` : `Citing papers (${r.source})`;
        for (const c of r.papers) ul.append(this.citingItem(c));
        if (!r.papers.length && page === 1) ul.append(note("No citations found yet."));
        more.hidden = r.papers.length < 25 || (r.total !== null && page * 25 >= r.total);
      } catch (err) {
        head.textContent = `Could not look up citations: ${err instanceof Error ? err.message : err}`;
      }
    };
    this.body.replaceChildren(...parts, head, ul, more);
    await load();
  }

  private citingItem(c: CitingPaper) {
    const li = document.createElement("li");
    const title = div("citedby-title");
    setTex(title, c.title || "(untitled)");
    const meta = div("history-meta");
    const m = /^([^,]+),\s*(.+)$/.exec(c.firstAuthor);
    const name = m ? `${m[2]} ${m[1]}` : c.firstAuthor;
    const others = c.authorCount > 1 && !/Collaboration$/.test(name) ? ` and ${c.authorCount - 1} other${c.authorCount > 2 ? "s" : ""}` : "";
    meta.textContent = [name + others, c.year, c.journal, c.citations !== null ? `${c.citations} citations` : ""].filter(Boolean).join(" · ");
    li.append(title, meta);
    if (c.arxivId) {
      const row = div("ref-actions");
      row.append(button("Open ↗", "Open it as the main paper", () => this.opts.onOpenArxiv(c.arxivId!)), link("abs ↗", `https://arxiv.org/abs/${c.arxivId}`));
      li.append(row);
    }
    return li;
  }

  /** Sync between devices: pairing by QR code or link, and its status. */
  private renderSync() {
    const st = sync.syncState();
    const box = div("sync");
    const p = (text: string, cls = "sidebar-note") => {
      const el = document.createElement("p");
      el.className = cls;
      el.textContent = text;
      return el;
    };
    const msg = p("", "sync-msg");
    /** "Scan QR code" with this device's camera (needed in an installed iPhone app). */
    const scanButton = () => {
      const b = button("Scan QR code", "Scan the pairing code shown on your other device", async () => {
        try {
          const text = await scanQr();
          if (text && !sync.pairFromLink(text)) msg.textContent = "That QR code is not an Inline sync code.";
        } catch (err) {
          msg.textContent = `No camera: ${err instanceof Error ? err.message : err}. Paste the link instead.`;
        }
      });
      b.classList.add("primary");
      return b;
    };
    /** "Paste a sync link" (computers cannot scan the QR code). */
    const joinForm = () => {
      const form = document.createElement("form");
      form.className = "sync-join";
      const input = document.createElement("input");
      input.placeholder = "Paste a sync link from your other device";
      input.autocomplete = "off";
      const go = document.createElement("button");
      go.type = "submit";
      go.textContent = "Join";
      form.append(input, go);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        if (!sync.pairFromLink(input.value)) msg.textContent = "That is not a sync link: copy it from the Sync tab of a device that syncs.";
      });
      return form;
    };
    if (st.status === "unconfigured") {
      box.append(
        p("Sync keeps your saved and dismissed papers, history and categories the same on all your devices, without accounts or passwords: scan a QR code to add a device."),
        p("Already syncing on another device? Scan its QR code, or paste its link:"),
        ...(canScan() ? [scanButton()] : []),
        joinForm(),
        msg,
        p("To start, Inline needs a Firebase project (free; see the README). Paste its web config:"),
      );
      const area = document.createElement("textarea");
      area.className = "sync-config";
      area.rows = 6;
      area.placeholder = '{ "apiKey": "…", "authDomain": "….firebaseapp.com", "projectId": "…", "appId": "…" }';
      const save = button("Use this project", "Store the config in this browser", () => {
        const config = sync.parseConfig(area.value);
        if (!config?.apiKey || !config.projectId) return void (msg.textContent = "That does not look like a Firebase web config.");
        sync.setFirebaseConfig(config);
      });
      box.append(area, save);
      return void this.body.replaceChildren(box);
    }
    if (st.status === "loading") return void this.body.replaceChildren(note("Connecting…"));
    if (st.status === "unpaired") {
      const start = button("Start syncing", "Make a sync key for your devices, starting with this one", () => void sync.startSyncing());
      start.classList.add("primary");
      box.append(
        p("No account needed: this device makes a sync key, and your other devices join by scanning its QR code."),
        start,
        p("Or join devices that already sync:"),
        ...(canScan() ? [scanButton()] : []),
        joinForm(),
        msg,
      );
      const other = button("Use another Firebase project", "Forget this project's config in this browser", () => {
        if (confirm("Forget this Firebase project in this browser?")) sync.setFirebaseConfig(null);
      });
      other.classList.add("quiet");
      box.append(other);
      return void this.body.replaceChildren(box);
    }
    const status = p(
      st.status === "error"
        ? `Sync problem: ${st.message}`
        : st.status === "syncing"
          ? "Syncing…"
          : `In sync${st.lastSync ? ` · ${new Date(st.lastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}`,
      `sync-status ${st.status}`,
    );
    box.append(status);
    if (st.status === "error") {
      // What is in use, to compare with the console, and a way to change it.
      const c = sync.firebaseConfig();
      if (c) {
        const key = c.apiKey.length > 12 ? `${c.apiKey.slice(0, 6)}…${c.apiKey.slice(-4)}` : c.apiKey;
        box.append(p(`Project ${c.projectId}, API key ${key}${sync.configPasted() ? "" : " (from the build)"}.`, "sidebar-note sync-detail"));
        if (sync.configPasted()) {
          box.append(
            button("Change Firebase config", "Paste the project's web config again", () => {
              sync.stopSyncing();
              sync.setFirebaseConfig(null);
            }),
          );
        }
      }
    }
    // No pairing to offer until sync has worked once.
    const link = st.status === "error" && !st.lastSync ? null : sync.pairingLink();
    if (link) {
      box.append(p("Add a device: scan this with its camera, or open the link on a computer (Join, in its Sync tab)."));
      const qr = div("sync-qr");
      // Made here from the link, not taken from anywhere: safe as markup.
      qr.innerHTML = renderSVG(link, { border: 2 });
      qr.title = "Pairing link as a QR code";
      box.append(qr);
      const row = div("sync-buttons");
      const copy = button("Copy link", "Copy the pairing link", async () => {
        try {
          await navigator.clipboard.writeText(link);
          copy.textContent = "Copied ✓";
        } catch {
          prompt("Copy this link:", link);
        }
        setTimeout(() => (copy.textContent = "Copy link"), 1800);
      });
      // Recovery: the link is the only key, so keep a copy somewhere safe.
      const mail = button("Email it to me", "Open your mail app with the link, to keep a copy", () => {
        const body = `Open this link on a device to sync your Inline papers with it:\n\n${link}\n\nKeep it private: it is the key to your synced papers.`;
        location.href = `mailto:?subject=${encodeURIComponent("Inline sync link")}&body=${encodeURIComponent(body)}`;
      });
      row.append(copy, mail, button("Sync now", "Upload and check for changes now", () => sync.syncNow()));
      box.append(row);
    }
    box.append(p("Anyone with this code or link can see and change your synced papers: share it only with your own devices. Keep a copy (email it to yourself, or a password manager): should you lose every device, it is how you get your papers back."));
    const stop = button("Stop syncing on this device", "Forget the sync key here; other devices keep syncing", () => {
      if (confirm("Stop syncing on this device? Your papers stay here, and on your other devices.")) sync.stopSyncing();
    });
    stop.classList.add("quiet");
    box.append(stop);
    this.body.replaceChildren(box);
  }

  private async renderContents() {
    const view = this.view;
    const outline = ((await view?.doc?.getOutline().catch(() => null)) ?? null) as OutlineItem[] | null;
    if (view !== this.view || this.tab !== "contents") return;
    if (!view) return void this.body.replaceChildren(note("Open a paper to see its contents here."));
    if (!view.doc) return void this.body.replaceChildren(note("Loading…"));
    if (!outline?.length) return void this.body.replaceChildren(...this.notesList(view), note("This PDF has no table of contents."));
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
    this.body.replaceChildren(...this.notesList(view), list(outline, 0));
    this.marks = marks;
    // Offsets arrive as destinations resolve; mark once they have.
    setTimeout(() => this.markCurrent(), 300);
  }

  /** The paper's highlights and notes, above its contents: each goes to its place. */
  private notesList(view: DocumentView): HTMLElement[] {
    const items = view.paperId ? notesFor(view.paperId) : [];
    if (!items.length) return [];
    const head = div("sidebar-subhead");
    head.textContent = `Your notes and highlights (${items.length})`;
    const ul = document.createElement("ul");
    ul.className = "notes-list";
    for (const a of items) {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.href = "#";
      const quote = document.createElement("span");
      quote.className = "notes-quote";
      quote.textContent = `“${a.text.length > 120 ? `${a.text.slice(0, 120)}…` : a.text}”`;
      link.append(quote);
      if (a.note?.trim()) {
        const n = document.createElement("span");
        n.className = "notes-note";
        n.textContent = a.note;
        link.append(n);
      }
      const page = document.createElement("span");
      page.className = "notes-page";
      page.textContent = `p. ${a.page + 1}`;
      link.append(page);
      link.addEventListener("click", (e) => {
        e.preventDefault();
        view.showAnnotation(a);
      });
      li.append(link);
      ul.append(li);
    }
    return [head, ul];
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

function link(text: string, href: string) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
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
