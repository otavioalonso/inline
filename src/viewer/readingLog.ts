// The papers the reader opened, as the main paper or inline, most recent
// first, kept in localStorage. Titles are filled in once looked up.
import { backend } from "../backend";
import { authorLine, cleanTex } from "./paperCard";

export interface ReadEntry {
  arxivId: string;
  title?: string;
  /** "Riess et al." */
  authors?: string;
  year?: number;
  /** The main paper it was opened from (inline), if any. */
  from?: string;
  /** Last opened, ms since the epoch. */
  at: number;
  /** Times opened. */
  count: number;
  /** Changed here and not yet uploaded by sync. */
  dirty?: boolean;
}

const KEY = "inline:reading-log";
const LIMIT = 300;
const listeners = new Set<() => void>();

export function readingLog(): ReadEntry[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as ReadEntry[];
  } catch {
    return [];
  }
}

function save(entries: ReadEntry[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries.slice(0, LIMIT)));
  } catch {
    // Storage full or unavailable: the log is a convenience.
  }
  for (const fn of listeners) fn();
}

/** Records that `arxivId` was opened, inline from `from` or as the main paper. */
export function logPaper(arxivId: string, from?: string) {
  const entries = readingLog();
  const old = entries.find((e) => e.arxivId === arxivId);
  const entry: ReadEntry = { ...old, arxivId, from: from ?? old?.from, at: Date.now(), count: (old?.count ?? 0) + 1, dirty: true };
  save([entry, ...entries.filter((e) => e !== old)]);
  if (!entry.title) {
    void backend
      .paperInfo(arxivId)
      .then((info) => {
        const now = readingLog();
        const e = now.find((x) => x.arxivId === arxivId);
        if (!e || !info) return;
        e.title = info.title ? cleanTex(info.title) : undefined;
        e.authors = authorLine(info) || undefined;
        e.year = info.year ?? undefined;
        e.dirty = true;
        save(now);
      })
      .catch(() => {});
  }
}

export function clearReadingLog() {
  save([]);
}

/** Calls `fn` whenever the log changes. */
export function onReadingLogChange(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// --- Sync hooks (see listing/library.ts for the scheme) --------------------------------

export function pendingReads(): ReadEntry[] {
  return readingLog().filter((e) => e.dirty);
}

export function readsUploaded(done: { arxivId: string; at: number }[]) {
  const entries = readingLog();
  for (const d of done) {
    const e = entries.find((x) => x.arxivId === d.arxivId);
    if (e && e.at === d.at) e.dirty = false;
  }
  save(entries);
}

/** Takes another device's entries: the later opening wins, counts add up to the larger. */
export function mergeReads(remote: ReadEntry[]): number {
  const entries = readingLog();
  let n = 0;
  for (const r of remote) {
    const local = entries.find((x) => x.arxivId === r.arxivId);
    if (!local) {
      entries.push({ ...r, dirty: false });
      n++;
    } else if (r.at > local.at) {
      Object.assign(local, { ...r, count: Math.max(r.count, local.count), dirty: false });
      n++;
    }
  }
  if (n) save(entries.sort((a, b) => b.at - a.at));
  return n;
}
