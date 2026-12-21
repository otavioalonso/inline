// The home view: new arXiv papers as cards, to triage the way swipe does
// it. Swipe (or drag) a card right to save it, left to dismiss it; on a
// keyboard, j/k to move, s/d to save/dismiss, o to open, u to undo. Opening
// a card reads the paper in the inline reader.
import { prefetchPdf } from "../viewer/pdfStore";
import { div } from "../viewer/PageView";
import { readingLog } from "../viewer/readingLog";
import { allTags, categories, counts, forYou, get, list, move, onLibraryChange, put, refresh, setCategories, setTags, type Entry, type Folder } from "./library";
import { backend } from "../backend";
import { setTex } from "./tex";
import { onSyncState, syncState, type SyncState } from "../sync/sync";
import { install, installOffer, onInstallOffer } from "../pwa";
import { noteCounts, notesFor } from "../notes/notes";

/**
 * What the listing shows: a folder, or "For you", the inbox ranked by what
 * the reader saved and read (a view of the inbox, not a folder: a paper
 * swiped there leaves both). Or "search": INSPIRE's papers for a query,
 * each saved or dismissed where it stands (the card stays, marked).
 */
export type View = Folder | "foryou" | "search";

export interface ListingOptions {
  /** Opens a paper in the reader. */
  onOpen(arxivId: string): void;
  /** Shows another box (the URL follows). */
  onFolder(view: View): void;
  /** Shows the search results for a query (the URL follows). */
  onSearch(query: string): void;
  /** The query, in the "search" view. */
  query?: string;
}

const PAGE = 25;
/** The boxes, left to right: dismissing is to the left, saving to the right. */
const VIEWS: { view: View; label: string; short: string; title: string }[] = [
  { view: "dismissed", label: "← Dismissed", short: "✕", title: "Papers swiped left" },
  { view: "inbox", label: "Inbox", short: "Inbox", title: "All new papers" },
  { view: "foryou", label: "For you", short: "For you", title: "New papers ranked by what you saved and read" },
  { view: "saved", label: "Saved →", short: "★", title: "Papers swiped right" },
];
/** Where swiping a card sends it, from each box: [left, right]. */
const TARGETS: Record<View, [Folder, Folder]> = {
  inbox: ["dismissed", "saved"],
  foryou: ["dismissed", "saved"],
  saved: ["dismissed", "inbox"],
  dismissed: ["inbox", "saved"],
  search: ["dismissed", "saved"],
};
/** Where a paper found by search already is, on its card. */
const IN: Record<Folder, string> = { saved: "★ Saved", dismissed: "✕ Dismissed", inbox: "In the inbox" };
const VERB: Record<Folder, string> = { saved: "Save", dismissed: "Dismiss", inbox: "To inbox" };
const DONE: Record<Folder, string> = { saved: "Saved", dismissed: "Dismissed", inbox: "Back in the inbox" };

/** Scroll positions per folder, kept while the page lives (Back from a paper). */
const scrollMemory = new Map<string, number>();

export class ListingView {
  readonly el = div("listing");
  private head = div("listing-head");
  /** The bar that stays when scrolling: the sidebar button and the boxes. */
  private bar = div("listing-bar");
  private tabs = div("listing-folders");
  /** Why each paper is in "For you". */
  private reasons = new Map<string, string[]>();
  /** Saved: the tag shown (from the address, ?tag=…), or all. */
  private tagFilter: string | null = new URLSearchParams(location.search).get("tag");
  private tagBar = div("listing-tags");
  private toTop = document.createElement("button");
  private status = div("listing-status");
  private cards = div("listing-cards");
  private more = div("listing-more");
  private toast = div("listing-toast");
  private entries: Entry[] = [];
  private shown = 0;
  private focused = -1;
  private undo?: { arxivId: string; from: Folder };
  private toastTimer?: number;
  private io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && this.renderMore(), { rootMargin: "600px" });
  private offChange: () => void;
  private destroyed = false;
  private opened = new Set(readingLog().map((e) => e.arxivId));
  private reconcileTimer?: number;
  private offSync: () => void;
  private offInstall: () => void;
  private installChip = document.createElement("button");
  private syncChip = document.createElement("button");
  private searchForm = document.createElement("form");
  /** Search: the library's folder of each paper found (none if not in it). */
  private inLibrary = new Map<string, Folder>();
  private searchTotal = 0;
  private searchPages = 0;
  private searching?: Promise<void>;

  constructor(
    private folder: View,
    private opts: ListingOptions,
  ) {
    this.el.tabIndex = -1;
    const menu = document.createElement("button");
    menu.type = "button";
    menu.className = "sidebar-toggle bar-menu";
    menu.title = "Contents, history and sync";
    menu.textContent = "☰";
    this.bar.append(menu, this.tabs);
    this.head.append(this.searchBox(), this.status, this.tagBar);
    // Back to the top, once a screen or so down.
    this.toTop.type = "button";
    this.toTop.className = "to-top";
    this.toTop.textContent = "↑";
    this.toTop.title = "Back to the top";
    this.toTop.setAttribute("aria-label", "Back to the top");
    this.toTop.hidden = true;
    this.toTop.addEventListener("click", () => this.el.scrollTo({ top: 0, behavior: "smooth" }));
    this.el.append(this.bar, this.head, this.cards, this.more, this.toast, this.toTop);
    this.toast.hidden = true;
    this.io.observe(this.more);
    this.el.addEventListener(
      "scroll",
      () => {
        scrollMemory.set(this.memoryKey, this.el.scrollTop);
        this.toTop.hidden = this.el.scrollTop < this.el.clientHeight * 0.8;
        // The toolbar scrolls away; the bar of boxes stays.
        document.body.classList.toggle("toolbar-away", this.el.scrollTop > 60);
      },
      { passive: true },
    );
    this.offChange = onLibraryChange(() => {
      void this.renderTabs();
      if (this.folder === "search") return;
      if (this.folder === "saved") void this.renderTagBar();
      // Moves made elsewhere (another device, through sync): reconcile.
      clearTimeout(this.reconcileTimer);
      this.reconcileTimer = window.setTimeout(() => void this.reconcile(), 400);
    });
    this.offSync = onSyncState((st) => this.renderSyncChip(st));
    this.offInstall = onInstallOffer(() => this.renderInstallChip());
    document.addEventListener("keydown", this.onKey);
    void this.load();
  }

  destroy() {
    this.destroyed = true;
    document.body.classList.remove("toolbar-away");
    this.io.disconnect();
    this.offChange();
    this.offSync();
    this.offInstall();
    clearTimeout(this.reconcileTimer);
    document.removeEventListener("keydown", this.onKey);
    clearTimeout(this.toastTimer);
  }

  private get memoryKey() {
    return this.folder === "search" ? `search:${this.opts.query}` : this.folder;
  }

  /** "Search INSPIRE": by author, words or arXiv id; the results are cards like the boxes'. */
  private searchBox() {
    const f = this.searchForm;
    f.className = "listing-search";
    f.setAttribute("role", "search");
    const input = document.createElement("input");
    input.type = "search";
    input.name = "q";
    input.placeholder = "Search: author, words, arXiv id";
    input.title = "Searches INSPIRE: “a Riess”, “hubble tension cepheids”, “2112.04510”, or INSPIRE's own syntax (“t median statistics and a Ratra”)";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.value = this.folder === "search" ? (this.opts.query ?? "") : "";
    input.addEventListener("keydown", (k) => k.stopPropagation());
    const go = document.createElement("button");
    go.type = "submit";
    go.textContent = "Search";
    f.append(input, go);
    f.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const q = input.value.trim();
      if (q) this.opts.onSearch(q);
    });
    return f;
  }

  /** Search: the next page of results (25), marked with where each is in the library. */
  private searchMore(): Promise<void> {
    this.searching ??= (async () => {
      const q = this.opts.query ?? "";
      this.setStatus(this.searchPages ? "Loading more…" : `Searching INSPIRE for “${q}”…`);
      try {
        const { total, papers } = await backend.search(q, this.searchPages);
        if (this.destroyed) return;
        this.searchTotal = total;
        this.searchPages++;
        const known = await Promise.all(papers.map((p) => get(p.arxivId)));
        const seen = new Set(this.entries.map((e) => e.arxivId));
        papers.forEach((p, i) => {
          const entry = known[i];
          if (entry) this.inLibrary.set(p.arxivId, entry.folder);
          if (!seen.has(p.arxivId)) this.entries.push(entry ? { ...entry, ...p, tags: entry.tags } : { ...p, folder: "inbox", added: 0, changed: 0 });
        });
        this.setStatus(
          total ? `${total.toLocaleString()} result${total > 1 ? "s" : ""} for “${q}” · most relevant first · swipe right to save, left to dismiss` : `Nothing on INSPIRE for “${q}”.`,
        );
      } catch (err) {
        this.setStatus(`Could not search INSPIRE: ${err instanceof Error ? err.message : err}`);
        this.searchTotal = 0;
      }
    })().finally(() => {
      this.searching = undefined;
      if (!this.destroyed) this.renderMore();
    });
    return this.searching;
  }

  private async load() {
    await this.renderTabs();
    if (this.folder === "search") {
      this.cards.replaceChildren();
      this.shown = 0;
      await this.searchMore();
      if (!this.destroyed) this.el.scrollTop = scrollMemory.get(this.memoryKey) ?? 0;
      return;
    }
    this.entries = await this.entriesOf(this.folder);
    if (this.destroyed) return;
    // (For you's count, now with today's citations.)
    if (this.folder === "foryou") void this.renderTabs();
    this.cards.replaceChildren();
    this.shown = 0;
    this.renderMore();
    this.el.scrollTop = scrollMemory.get(this.memoryKey) ?? 0;
    if (this.folder === "inbox" || this.folder === "foryou") void this.checkArxiv(false);
    else this.setStatus(this.entries.length ? "" : this.folder === "saved" ? (this.tagFilter ? "No saved paper has this tag." : "Swipe a paper right to save it.") : "Nothing dismissed.");
    if (this.folder === "saved") void this.renderTagBar();
  }

  /** A box's papers, in order: "For you" ranked, keeping why; Saved by tag, if one is picked. */
  private async entriesOf(view: View): Promise<Entry[]> {
    if (view === "saved" && this.tagFilter) return (await list("saved")).filter((e) => e.tags?.includes(this.tagFilter!));
    if (view === "search") return this.entries;
    if (view !== "foryou") return list(view);
    const ranked = await forYou();
    this.reasons = new Map(ranked.map((r) => [r.entry.arxivId, r.reasons]));
    return ranked.map((r) => r.entry);
  }

  /** Fetches new papers; shows them at the top of the inbox. */
  private async checkArxiv(force: boolean) {
    this.setStatus(`Checking arXiv (${categories().join(", ")})…`);
    try {
      const added = await refresh(force);
      if (this.destroyed) return;
      if (added && this.folder === "foryou") {
        // New papers change the ranking: show it afresh.
        this.entries = await this.entriesOf("foryou");
        this.cards.replaceChildren();
        this.shown = 0;
        this.renderMore();
      } else if (added && !this.shown) {
        // Nothing shown yet: page through the new ones like any folder.
        this.entries = await list("inbox");
        this.renderMore();
      } else if (added) {
        // New papers go above what the reader is looking at.
        const known = new Set(this.entries.map((e) => e.arxivId));
        const fresh = (await list("inbox")).filter((e) => !known.has(e.arxivId));
        this.entries = [...fresh, ...this.entries];
        for (const e of fresh.reverse()) this.cards.prepend(this.card(e));
        this.shown += fresh.length;
      }
      const forYouEmpty = (await list("saved")).length || readingLog().length
        ? "Nothing new close to your papers today: the Inbox has everything."
        : "Save or read a few papers: For you then ranks new ones by what you like.";
      this.setStatus(
        this.entries.length
          ? `${added ? `${added} new · ` : ""}${this.folder === "foryou" ? "ranked by what you saved and read · " : ""}swipe right to save, left to dismiss`
          : this.folder === "foryou"
            ? forYouEmpty
            : "The inbox is empty: new papers appear here each day.",
      );
    } catch (err) {
      this.setStatus(`Could not reach arXiv: ${err instanceof Error ? err.message : err}`);
    }
  }

  // --- Tags (Saved) ---------------------------------------------------------------------

  /** Saved: a chip per tag to filter by, and the BibTeX of the papers shown. */
  private async renderTagBar() {
    const tags = await allTags();
    if (this.destroyed) return;
    if (!tags.length) return void this.tagBar.replaceChildren();
    const chip = (label: string, tag: string | null, count?: number) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `tag-filter${this.tagFilter === tag ? " active" : ""}`;
      b.textContent = count !== undefined ? `${label} ${count}` : label;
      b.addEventListener("click", () => void this.filterByTag(tag));
      return b;
    };
    const row = div("tag-row");
    row.append(chip("All", null), ...tags.map(({ tag, count }) => chip(tag, tag, count)));
    const exportRow = div("tag-export");
    const bib = document.createElement("button");
    bib.type = "button";
    bib.className = "tag-bibtex";
    bib.textContent = `BibTeX${this.tagFilter ? ` of “${this.tagFilter}”` : ""} (${this.entries.length})`;
    bib.title = "The BibTeX of the papers shown, to download or copy";
    bib.addEventListener("click", () => void this.exportBibtex(bib, exportRow));
    exportRow.append(bib);
    this.tagBar.replaceChildren(row, exportRow);
  }

  private async filterByTag(tag: string | null) {
    this.tagFilter = tag;
    const params = new URLSearchParams(location.search);
    if (tag) params.set("tag", tag);
    else params.delete("tag");
    history.replaceState(history.state, "", `?${params}`);
    this.entries = await this.entriesOf(this.folder);
    this.cards.replaceChildren();
    this.shown = 0;
    this.renderMore();
    void this.renderTagBar();
  }

  /** Fetches the shown papers' BibTeX (INSPIRE's, else built from arXiv), then offers it. */
  private async exportBibtex(button: HTMLButtonElement, row: HTMLElement) {
    const papers = [...this.entries];
    button.disabled = true;
    const parts: string[] = [];
    for (const [i, e] of papers.entries()) {
      button.textContent = `Fetching BibTeX ${i + 1} of ${papers.length}…`;
      parts.push(await backend.bibtex(e.arxivId).catch(() => `% arXiv:${e.arxivId}: no BibTeX found`));
      if (this.destroyed) return;
    }
    const text = `${parts.join("\n\n")}\n`;
    button.textContent = `BibTeX ready (${papers.length})`;
    const name = `${(this.tagFilter ?? "saved").replace(/[^\w-]+/g, "-").toLowerCase()}.bib`;
    const download = document.createElement("a");
    download.className = "tag-bibtex";
    download.textContent = `Download ${name}`;
    download.download = name;
    download.href = URL.createObjectURL(new Blob([text], { type: "application/x-bibtex" }));
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "tag-bibtex";
    copy.textContent = "Copy";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = "Copied ✓";
      } catch {
        copy.textContent = "Copy failed: use Download";
      }
    });
    row.replaceChildren(button, download, copy);
  }

  /** A card's tags: chips to remove (in Saved), and "+ tag" with the tags in use offered. */
  private tagsRow(e: Entry): HTMLElement | null {
    const editable = this.folder === "saved" || (this.folder === "search" && this.inLibrary.get(e.arxivId) === "saved");
    if (!editable && !e.tags?.length) return null;
    const row = div("card-tags");
    const render = (tags: string[]) => {
      row.replaceChildren(
        ...tags.map((t) => {
          const chip = document.createElement("span");
          chip.className = "card-tag";
          chip.textContent = t;
          if (editable) {
            const x = document.createElement("button");
            x.type = "button";
            x.textContent = "×";
            x.title = `Remove “${t}”`;
            x.addEventListener("click", (ev) => {
              ev.stopPropagation();
              e.tags = tags.filter((y) => y !== t);
              void setTags(e.arxivId, e.tags);
              render(e.tags);
            });
            chip.append(x);
          }
          return chip;
        }),
      );
      if (!editable) return;
      const add = document.createElement("button");
      add.type = "button";
      add.className = "card-tag-add";
      add.textContent = "+ tag";
      add.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const input = document.createElement("input");
        input.className = "card-tag-input";
        input.placeholder = "tag, Enter";
        const listId = `tags-${e.arxivId.replace(/\W/g, "")}`;
        input.setAttribute("list", listId);
        const options = document.createElement("datalist");
        options.id = listId;
        // The input comes at once (typing goes there, not to the shortcuts); suggestions after.
        void allTags().then((tags) => {
          for (const { tag } of tags) {
            const o = document.createElement("option");
            o.value = tag;
            options.append(o);
          }
        });
        input.addEventListener("keydown", (k) => {
          k.stopPropagation();
          if (k.key === "Enter" && input.value.trim()) {
            e.tags = [...(e.tags ?? []), input.value.trim()];
            void setTags(e.arxivId, e.tags);
            render(e.tags);
          } else if (k.key === "Escape") render(e.tags ?? []);
        });
        input.addEventListener("blur", () => setTimeout(() => input.isConnected && render(e.tags ?? []), 150));
        add.replaceWith(input, options);
        input.focus();
      });
      row.append(add);
    };
    render(e.tags ?? []);
    return row;
  }

  /** Drops cards of papers that left this folder (moved on another device). */
  private async reconcile() {
    if (this.folder === "search") return;
    // ("For you" is the inbox: papers that left the inbox leave it.)
    const here = new Set((await list(this.folder === "foryou" ? "inbox" : this.folder)).map((e) => e.arxivId));
    if (this.destroyed) return;
    for (const wrap of this.cardEls()) {
      if (!here.has(wrap.dataset.id!)) {
        wrap.remove();
        this.entries = this.entries.filter((e) => e.arxivId !== wrap.dataset.id);
        this.shown--;
      }
    }
  }

  /** "Install app" where the browser offers it, or how on an iPhone. */
  private renderInstallChip() {
    const c = this.installChip;
    const offer = installOffer();
    c.type = "button";
    c.className = "listing-install";
    c.hidden = offer === "none";
    c.textContent = offer === "ios" ? "⤓ Add to Home Screen" : "⤓ Install app";
    c.title = "Inline as an app: on your home screen, full screen, and offline for papers you opened or saved";
    c.onclick = () => void install();
  }

  private renderSyncChip(st: SyncState) {
    const c = this.syncChip;
    c.type = "button";
    c.className = `listing-sync ${st.status}`;
    c.textContent =
      st.status === "synced" || st.status === "syncing" ? "☁ In sync" : st.status === "error" ? "☁ Sync problem" : st.status === "loading" ? "☁ …" : "☁ Sync devices";
    c.title = st.status === "error" ? (st.message ?? "") : "Keep papers in step across your devices";
    c.onclick = () => window.dispatchEvent(new CustomEvent("inline:open-sync"));
  }

  private setStatus(text: string) {
    const cats = document.createElement("button");
    cats.type = "button";
    cats.className = "listing-cats";
    cats.textContent = categories().join(" · ");
    cats.title = "arXiv categories to follow";
    cats.addEventListener("click", () => {
      const answer = prompt("arXiv categories to follow, separated by spaces:", categories().join(" "));
      if (answer === null) return;
      const list = answer.split(/[\s,]+/).filter((c) => /^[a-z-]+(\.[A-Za-z-]+)?$/.test(c));
      if (list.length) {
        setCategories(list);
        void this.checkArxiv(true);
      }
    });
    const reload = document.createElement("button");
    reload.type = "button";
    reload.className = "listing-refresh";
    reload.textContent = "↻";
    reload.title = "Check arXiv now (r)";
    reload.addEventListener("click", () => void this.checkArxiv(true));
    const msg = document.createElement("span");
    msg.textContent = text;
    this.renderSyncChip(syncState());
    this.renderInstallChip();
    const fresh = this.folder === "inbox" || this.folder === "foryou";
    this.status.replaceChildren(...(fresh ? [cats, reload] : []), msg, this.syncChip, this.installChip);
  }

  private async renderTabs() {
    // "For you" counts from what is known here (no network on each move).
    const [n, ranked] = await Promise.all([counts(), forYou(false)]);
    if (this.destroyed) return;
    const count: Record<string, number> = { ...n, foryou: ranked.length };
    this.tabs.replaceChildren(
      ...VIEWS.map(({ view, label, short, title }) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `listing-folder${view === this.folder ? " active" : ""}`;
        b.title = title;
        b.dataset.folder = view;
        // Long labels, with the swipe direction; on phones, short ones (CSS picks).
        b.innerHTML = `<span class="label long"></span><span class="label short"></span> <span class="count"></span>`;
        b.querySelector(".long")!.textContent = label;
        b.querySelector(".short")!.textContent = short;
        b.querySelector(".count")!.textContent = String(count[view]);
        b.addEventListener("click", () => view !== this.folder && this.opts.onFolder(view));
        return b;
      }),
    );
  }

  private renderMore() {
    if (this.shown >= this.entries.length) {
      // Search: INSPIRE has more pages.
      if (this.folder === "search" && this.searchPages * PAGE < this.searchTotal) return void this.searchMore();
      return void (this.more.hidden = true);
    }
    this.more.hidden = false;
    const next = this.entries.slice(this.shown, this.shown + PAGE);
    this.cards.append(...next.map((e) => this.card(e)));
    this.shown += next.length;
  }

  // --- Cards ----------------------------------------------------------------------

  private card(e: Entry): HTMLElement {
    const wrap = div("card-wrap");
    wrap.dataset.id = e.arxivId;
    const [left, right] = TARGETS[this.folder];
    const hintLeft = div(`card-hint left to-${left}`);
    hintLeft.textContent = VERB[left];
    const hintRight = div(`card-hint right to-${right}`);
    hintRight.textContent = VERB[right];
    const card = document.createElement("article");
    card.className = "card";
    card.tabIndex = 0;

    const meta = div("card-meta");
    const date = new Date(e.published);
    const cross = e.categories.filter((c) => c !== e.primary && /^[a-z-]+(\.[A-Za-z-]+)?$/.test(c));
    meta.textContent = [
      `arXiv:${e.arxivId}`,
      e.primary + (cross.length ? ` +${cross.length}` : ""),
      isNaN(+date) ? "" : date.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
    ]
      .filter(Boolean)
      .join(" · ");
    const where = this.folder === "search" ? this.inLibrary.get(e.arxivId) : undefined;
    if (where) {
      const badge = document.createElement("span");
      badge.className = `card-in in-${where}`;
      badge.textContent = IN[where];
      meta.append(badge);
    }
    if (this.opened.has(e.arxivId)) {
      const seen = document.createElement("span");
      seen.className = "card-seen";
      seen.textContent = "opened";
      meta.append(seen);
    }
    const title = document.createElement("h2");
    title.className = "card-title";
    setTex(title, e.title);
    const why = this.folder === "foryou" ? (this.reasons.get(e.arxivId) ?? []) : [];
    const authors = div("card-authors");
    const shownAuthors = e.authors.slice(0, 8).join(", ");
    authors.textContent = e.authors.length > 8 ? `${shownAuthors} + ${e.authors.length - 8} more` : shownAuthors;
    const abstract = div("card-abstract");
    setTex(abstract, e.abstract);
    abstract.addEventListener("click", () => {
      card.classList.toggle("expanded");
      prefetchPdf(e.arxivId);
    });
    const parts: HTMLElement[] = [meta, title, authors, abstract];
    if (why.length) {
      const line = div("card-why");
      for (const reason of why) {
        const chip = document.createElement("span");
        chip.textContent = reason.replace(/\$/g, "");
        chip.title = reason.replace(/\$/g, "");
        line.append(chip);
      }
      parts.splice(1, 0, line);
    }
    if (e.comment || e.journal) {
      const note = div("card-note");
      note.textContent = [e.journal, e.comment].filter(Boolean).join(" · ");
      parts.push(note);
    }

    const tagsRow = this.tagsRow(e);
    if (tagsRow) parts.push(tagsRow);
    // The reader's notes and highlights on this paper.
    const marked = notesFor(e.arxivId);
    if (marked.length) {
      const box = div("card-notes");
      const { notes, highlights } = noteCounts(e.arxivId);
      const head = div("card-notes-head");
      head.textContent = [notes ? `✎ ${notes} note${notes > 1 ? "s" : ""}` : "", highlights ? `${highlights} highlight${highlights > 1 ? "s" : ""}` : ""].filter(Boolean).join(" · ");
      box.append(head);
      for (const a of [...marked.filter((x) => x.note?.trim()), ...marked.filter((x) => !x.note?.trim())].slice(0, 3)) {
        const item = div("card-note-item");
        const quote = document.createElement("span");
        quote.className = "notes-quote";
        quote.textContent = `“${a.text.length > 140 ? `${a.text.slice(0, 140)}…` : a.text}”`;
        item.append(quote);
        if (a.note?.trim()) {
          const n = document.createElement("span");
          n.className = "notes-note";
          n.textContent = a.note;
          item.append(n);
        }
        box.append(item);
      }
      if (marked.length > 3) {
        const more = div("card-note-more");
        more.textContent = `+ ${marked.length - 3} more in the paper`;
        box.append(more);
      }
      parts.push(box);
    }

    const actions = div("card-actions");
    const btn = (label: string, cls: string, title: string, fn: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.textContent = label;
      b.title = title;
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        fn();
      });
      return b;
    };
    const abs = document.createElement("a");
    abs.href = `https://arxiv.org/abs/${e.arxivId}`;
    abs.target = "_blank";
    abs.rel = "noopener";
    abs.textContent = "abs ↗";
    const moveLeft = btn(`← ${VERB[left]}`, `card-move to-${left}`, `${VERB[left]} (d or ←)`, () => void this.send(wrap, e, left, -1));
    const moveRight = btn(`${VERB[right]} →`, `card-move to-${right}`, `${VERB[right]} (s or →)`, () => void this.send(wrap, e, right, 1));
    // Search: the folder the paper is in already, marked (not offered).
    for (const [b, to] of [[moveLeft, left], [moveRight, right]] as const) {
      if (where !== to) continue;
      b.disabled = true;
      b.classList.add("here");
      b.textContent = IN[to];
    }
    actions.append(btn("Read", "card-read", "Read it here, citations inline (o)", () => this.opts.onOpen(e.arxivId)), moveLeft, moveRight, abs);
    parts.push(actions);
    card.append(...parts);
    card.addEventListener("focus", () => (this.focused = this.indexOf(wrap)));
    card.addEventListener("dblclick", () => this.opts.onOpen(e.arxivId));
    this.swipeable(wrap, card, e, left, right);
    wrap.append(hintLeft, hintRight, card);
    return wrap;
  }

  /** Dragging a card sideways (finger or mouse): past a third of its width, it goes. */
  private swipeable(wrap: HTMLElement, card: HTMLElement, e: Entry, left: Folder, right: Folder) {
    let start: { x: number; y: number; id: number } | null = null;
    let dragging = false;
    let dx = 0;
    card.addEventListener("pointerdown", (ev) => {
      if ((ev.target as HTMLElement).closest("button, a, input") || ev.button !== 0) return;
      start = { x: ev.clientX, y: ev.clientY, id: ev.pointerId };
      dragging = false;
      dx = 0;
    });
    card.addEventListener("pointermove", (ev) => {
      if (!start || ev.pointerId !== start.id) return;
      const mx = ev.clientX - start.x;
      const my = ev.clientY - start.y;
      if (!dragging) {
        // Mostly sideways: a swipe; mostly up or down: the page scrolls.
        if (Math.abs(mx) < 10 || Math.abs(mx) < Math.abs(my) * 1.4) {
          if (Math.abs(my) > 12) start = null;
          return;
        }
        dragging = true;
        card.setPointerCapture(ev.pointerId);
        wrap.classList.add("dragging");
      }
      dx = mx;
      card.style.transform = `translateX(${dx}px) rotate(${dx / 60}deg)`;
      wrap.dataset.side = dx < 0 ? "left" : "right";
      wrap.classList.toggle("armed", Math.abs(dx) > card.offsetWidth * 0.3);
    });
    const end = () => {
      if (!start) return;
      start = null;
      if (!dragging) return;
      wrap.classList.remove("dragging", "armed");
      if (Math.abs(dx) > card.offsetWidth * 0.3) void this.send(wrap, e, dx < 0 ? left : right, dx < 0 ? -1 : 1);
      else card.style.transform = "";
      // A drag is not a click on what is under the pointer.
      card.addEventListener("click", (c) => c.stopPropagation(), { capture: true, once: true });
    };
    card.addEventListener("pointerup", end);
    card.addEventListener("pointercancel", () => {
      start = null;
      wrap.classList.remove("dragging", "armed");
      card.style.transform = "";
    });
  }

  /** Flies a card out to one side, moves its paper, and closes the gap. */
  private async send(wrap: HTMLElement, e: Entry, to: Folder, side: -1 | 1) {
    if (this.folder === "search") return this.mark(wrap, e, to, side);
    const card = wrap.querySelector<HTMLElement>(".card")!;
    const focusNext = wrap.contains(document.activeElement);
    const index = this.indexOf(wrap);
    wrap.classList.add("leaving");
    card.style.transform = `translateX(${side * (card.offsetWidth + 80)}px) rotate(${side * 8}deg)`;
    wrap.style.height = `${wrap.offsetHeight}px`;
    await new Promise((r) => setTimeout(r, 180));
    wrap.style.height = "0px";
    const from = await move(e.arxivId, to);
    this.entries = this.entries.filter((x) => x.arxivId !== e.arxivId);
    this.shown--;
    setTimeout(() => {
      wrap.remove();
      if (focusNext) this.focus(Math.min(index, this.cardEls().length - 1));
      if (this.shown < PAGE) this.renderMore();
    }, 200);
    if (from) this.showToast(`${DONE[to]}: ${e.title.replace(/\$/g, "")}`, { arxivId: e.arxivId, from });
  }

  /** Search: puts the paper in a folder; its card stays, marked, and springs back. */
  private async mark(wrap: HTMLElement, e: Entry, to: Folder, side: -1 | 1) {
    const from = this.inLibrary.get(e.arxivId);
    const card = wrap.querySelector<HTMLElement>(".card")!;
    if (from === to) return void (card.style.transform = "");
    const focus = wrap.contains(document.activeElement);
    card.style.transform = `translateX(${side * 40}px)`;
    if (from) await move(e.arxivId, to);
    else await put(e, to);
    this.inLibrary.set(e.arxivId, to);
    e.folder = to;
    if (this.destroyed) return;
    const fresh = this.card(e);
    wrap.replaceWith(fresh);
    if (focus) fresh.querySelector<HTMLElement>(".card")!.focus({ preventScroll: true });
    // Undo: back where it was; a paper new to the library has no "before", so out of the way.
    this.showToast(`${DONE[to]}: ${e.title.replace(/\$/g, "")}`, { arxivId: e.arxivId, from: from ?? (to === "dismissed" ? "inbox" : "dismissed") });
  }

  private showToast(text: string, undo: { arxivId: string; from: Folder }) {
    this.undo = undo;
    const msg = document.createElement("span");
    msg.textContent = text;
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "Undo";
    b.addEventListener("click", () => void this.undoLast());
    this.toast.replaceChildren(msg, b);
    this.toast.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toast.hidden = true), 6000);
  }

  private async undoLast() {
    const u = this.undo;
    if (!u) return;
    this.undo = undefined;
    this.toast.hidden = true;
    await move(u.arxivId, u.from);
    if (this.folder === "search") {
      this.inLibrary.set(u.arxivId, u.from);
      const wrap = this.cardEls().find((w) => w.dataset.id === u.arxivId);
      const e = this.entries.find((x) => x.arxivId === u.arxivId);
      if (wrap && e) wrap.replaceWith(this.card({ ...e, folder: u.from }));
    } else if (u.from === this.folder) {
      this.entries = await list(this.folder);
      this.cards.replaceChildren();
      this.shown = 0;
      this.renderMore();
      const i = this.entries.findIndex((x) => x.arxivId === u.arxivId);
      if (i >= 0) this.focus(i);
    }
  }

  // --- Keyboard -------------------------------------------------------------------------

  private cardEls() {
    return [...this.cards.querySelectorAll<HTMLElement>(".card-wrap:not(.leaving)")];
  }

  private indexOf(wrap: HTMLElement) {
    return this.cardEls().indexOf(wrap);
  }

  private focus(i: number) {
    const els = this.cardEls();
    if (!els.length) return;
    this.focused = Math.max(0, Math.min(i, els.length - 1));
    const card = els[this.focused].querySelector<HTMLElement>(".card")!;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    // Likely next: fetch it, so Read opens at once.
    const id = els[this.focused].dataset.id!;
    setTimeout(() => document.activeElement === card && prefetchPdf(id), 800);
  }

  private onKey = (ev: KeyboardEvent) => {
    const t = ev.target as HTMLElement;
    if (ev.ctrlKey || ev.metaKey || ev.altKey || t.closest("input, textarea, [contenteditable]")) return;
    const els = this.cardEls();
    const current = els[this.focused];
    const entry = current && this.entries.find((x) => x.arxivId === current.dataset.id);
    const [left, right] = TARGETS[this.folder];
    const key = ev.key;
    if (key === "j" || (key === "ArrowDown" && t.closest(".card"))) this.focus(this.focused + 1);
    else if (key === "k" || (key === "ArrowUp" && t.closest(".card"))) this.focus(this.focused - 1);
    else if ((key === "s" || (key === "ArrowRight" && t.closest(".card"))) && entry) void this.send(current, entry, right, 1);
    else if ((key === "d" || (key === "ArrowLeft" && t.closest(".card"))) && entry) void this.send(current, entry, left, -1);
    else if ((key === "o" || (key === "Enter" && t.closest(".card"))) && entry) this.opts.onOpen(entry.arxivId);
    else if (key === " " && t.closest(".card") && current) current.querySelector(".card")!.classList.toggle("expanded");
    else if (key === "u") void this.undoLast();
    else if (key === "r" && this.folder === "inbox") void this.checkArxiv(true);
    else return;
    ev.preventDefault();
  };
}
