// Highlights and notes on arXiv papers, kept per paper in localStorage and
// synced like the library: each paper's highlights upload when they change,
// and merge highlight by highlight (the latest change wins; deletions are
// kept as tombstones so they travel too).

export interface Annotation {
  id: string;
  /** Page index, from 0. */
  page: number;
  /** Highlighted line boxes, PDF user space [x1, y1, x2, y2]. */
  rects: number[][];
  /** The highlighted text. */
  text: string;
  note?: string;
  created: number;
  changed: number;
  deleted?: boolean;
}

interface PaperNotes {
  items: Annotation[];
  /** Changed here and not uploaded yet. */
  dirty?: boolean;
}

const KEY = "inline:notes";
const listeners = new Set<(arxivId: string) => void>();

function load(): Record<string, PaperNotes> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, PaperNotes>;
  } catch {
    return {};
  }
}

function save(all: Record<string, PaperNotes>, changedIds: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full: the change stays in memory until the page closes.
  }
  for (const id of changedIds) for (const fn of listeners) fn(id);
}

/** Calls `fn` with the paper's id whenever its notes change. */
export function onNotesChange(fn: (arxivId: string) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** A paper's highlights and notes, in reading order (deleted ones left out). */
export function notesFor(arxivId: string): Annotation[] {
  return (load()[arxivId]?.items ?? [])
    .filter((a) => !a.deleted)
    .sort((a, b) => a.page - b.page || Math.max(...b.rects.map((r) => r[3])) - Math.max(...a.rects.map((r) => r[3])));
}

/** How many notes and highlights each paper has (for cards). */
export function noteCounts(arxivId: string): { notes: number; highlights: number } {
  const items = notesFor(arxivId);
  const notes = items.filter((a) => a.note?.trim()).length;
  return { notes, highlights: items.length - notes };
}

export function addAnnotation(arxivId: string, a: Omit<Annotation, "id" | "created" | "changed">): Annotation {
  const all = load();
  const now = Date.now();
  const full: Annotation = { ...a, id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`, created: now, changed: now };
  const paper = (all[arxivId] ??= { items: [] });
  paper.items.push(full);
  paper.dirty = true;
  save(all, [arxivId]);
  return full;
}

export function updateAnnotation(arxivId: string, id: string, patch: Partial<Pick<Annotation, "note" | "deleted">>) {
  const all = load();
  const paper = all[arxivId];
  const a = paper?.items.find((x) => x.id === id);
  if (!paper || !a) return;
  Object.assign(a, patch, { changed: Date.now() });
  paper.dirty = true;
  save(all, [arxivId]);
}

export function deleteAnnotation(arxivId: string, id: string) {
  updateAnnotation(arxivId, id, { deleted: true, note: undefined });
}

// --- Sync hooks ------------------------------------------------------------------

/** Papers whose notes changed here and are not uploaded: id and all items (tombstones too). */
export function pendingNotes(): { arxivId: string; items: Annotation[] }[] {
  return Object.entries(load())
    .filter(([, p]) => p.dirty)
    .map(([arxivId, p]) => ({ arxivId, items: p.items }));
}

/** Marks papers uploaded, unless they changed again meanwhile. */
export function notesUploaded(done: { arxivId: string; items: Annotation[] }[]) {
  const all = load();
  for (const d of done) {
    const p = all[d.arxivId];
    const latest = (items: Annotation[]) => Math.max(0, ...items.map((a) => a.changed));
    if (p && latest(p.items) === latest(d.items)) p.dirty = false;
  }
  save(all, []);
}

/** Takes a paper's notes from another device, highlight by highlight; returns how many changed here. */
export function mergeNotes(arxivId: string, remote: Annotation[]): number {
  const all = load();
  const paper = (all[arxivId] ??= { items: [] });
  let n = 0;
  for (const r of remote) {
    const i = paper.items.findIndex((x) => x.id === r.id);
    if (i < 0) {
      paper.items.push(r);
      n++;
    } else if (r.changed > paper.items[i].changed) {
      paper.items[i] = r;
      n++;
    }
  }
  if (n) save(all, [arxivId]);
  return n;
}
