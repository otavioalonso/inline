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
  const entry: ReadEntry = { ...old, arxivId, from: from ?? old?.from, at: Date.now(), count: (old?.count ?? 0) + 1 };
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
}
