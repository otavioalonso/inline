// The reader's papers from arXiv listings, sorted into folders the way
// swipe does it: new ones land in the inbox; swiping right saves, left
// dismisses. Kept in IndexedDB, local first. Every move is timestamped, so
// a sync backend can later merge two devices' libraries entry by entry,
// the latest move winning (see `changes` and `merge`).
import { backend, type ListedPaper } from "../backend";

export type Folder = "inbox" | "saved" | "dismissed";

export interface Entry extends ListedPaper {
  folder: Folder;
  /** When the paper was added, and last moved (ms since the epoch). */
  added: number;
  changed: number;
}

/** What syncing needs of an entry: which folder, as of when. */
export interface FolderState {
  arxivId: string;
  folder: Folder;
  changed: number;
}

const CATEGORIES_KEY = "inline:categories";
const LAST_FETCH_KEY = "inline:listing-fetched";
/** Dismissed papers are forgotten after this long. */
const DISMISSED_TTL = 60 * 24 * 3600e3;

const listeners = new Set<() => void>();
export function onLibraryChange(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => fn());

// --- Settings ------------------------------------------------------------------

export function categories(): string[] {
  const saved = localStorage.getItem(CATEGORIES_KEY);
  return saved ? saved.split(/[\s,]+/).filter(Boolean) : ["astro-ph.CO"];
}

export function setCategories(list: string[]) {
  localStorage.setItem(CATEGORIES_KEY, list.join(" "));
  localStorage.removeItem(LAST_FETCH_KEY);
}

// --- Reading and moving ----------------------------------------------------------

/** A folder's papers: the inbox newest first, others by when they were moved. */
export async function list(folder: Folder): Promise<Entry[]> {
  const all = (await request<Entry[]>((await store()).index("folder").getAll(folder))) ?? [];
  return folder === "inbox"
    ? all.sort((a, b) => b.published.localeCompare(a.published) || b.arxivId.localeCompare(a.arxivId))
    : all.sort((a, b) => b.changed - a.changed);
}

export async function counts(): Promise<Record<Folder, number>> {
  const s = await store();
  const count = (f: Folder) => request<number>(s.index("folder").count(f));
  const [inbox, saved, dismissed] = await Promise.all([count("inbox"), count("saved"), count("dismissed")]);
  return { inbox, saved, dismissed };
}

export async function get(arxivId: string): Promise<Entry | undefined> {
  return request<Entry | undefined>((await store()).get(arxivId));
}

/** Moves a paper to `folder`; returns the folder it was in, for undo. */
export async function move(arxivId: string, folder: Folder): Promise<Folder | null> {
  const s = await store("readwrite");
  const entry = await request<Entry | undefined>(s.get(arxivId));
  if (!entry) return null;
  const from = entry.folder;
  await request(s.put({ ...entry, folder, changed: Date.now() }));
  changed();
  return from;
}

/** Adds a paper (say, from the reader: "Save") to `folder`, or moves it there. */
export async function put(paper: ListedPaper, folder: Folder) {
  const s = await store("readwrite");
  const old = await request<Entry | undefined>(s.get(paper.arxivId));
  const now = Date.now();
  await request(s.put({ ...paper, folder, added: old?.added ?? now, changed: now }));
  changed();
}

// --- Fetching new papers ------------------------------------------------------------

/**
 * Asks arXiv for the newest papers in the reader's categories and puts the
 * ones not seen before in the inbox. Returns how many were new. At most
 * once every `minGap` ms unless forced.
 */
export async function refresh(force = false, minGap = 30 * 60e3): Promise<number> {
  const last = Number(localStorage.getItem(LAST_FETCH_KEY)) || 0;
  if (!force && Date.now() - last < minGap) return 0;
  const papers = new Map<string, ListedPaper>();
  for (const cat of categories()) {
    for (const p of await backend.listing(cat, 0, 120)) if (!papers.has(p.arxivId)) papers.set(p.arxivId, p);
  }
  const s = await store("readwrite");
  const now = Date.now();
  let added = 0;
  for (const p of papers.values()) {
    const old = await request<Entry | undefined>(s.get(p.arxivId));
    if (old) {
      // Newer metadata (a new version, a journal reference), same folder.
      if (old.updated !== p.updated) s.put({ ...old, ...p });
      continue;
    }
    s.put({ ...p, folder: "inbox", added: now, changed: now } satisfies Entry);
    added++;
  }
  // Forget long-dismissed papers.
  for (const e of await request<Entry[]>(s.index("folder").getAll("dismissed"))) {
    if (now - e.changed > DISMISSED_TTL) s.delete(e.arxivId);
  }
  localStorage.setItem(LAST_FETCH_KEY, String(now));
  changed();
  return added;
}

// --- Sync hooks ----------------------------------------------------------------------

/** Every paper's folder and when it got there: what a device would upload. */
export async function changes(since = 0): Promise<FolderState[]> {
  const all = await request<Entry[]>((await store()).getAll());
  return all.filter((e) => e.changed > since).map(({ arxivId, folder, changed }) => ({ arxivId, folder, changed }));
}

/**
 * Takes another device's folder states: each paper ends up where its latest
 * move put it. Papers unknown here are fetched from arXiv by the caller
 * (their ids are returned) and then added with `put`.
 */
export async function merge(remote: FolderState[]): Promise<string[]> {
  const s = await store("readwrite");
  const unknown: string[] = [];
  for (const r of remote) {
    const local = await request<Entry | undefined>(s.get(r.arxivId));
    if (!local) unknown.push(r.arxivId);
    else if (r.changed > local.changed) s.put({ ...local, folder: r.folder, changed: r.changed });
  }
  changed();
  return unknown;
}

// --- IndexedDB ---------------------------------------------------------------------------

let dbPromise: Promise<IDBDatabase> | undefined;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("inline-library", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("entries", { keyPath: "arxivId" }).createIndex("folder", "folder");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function store(mode: IDBTransactionMode = "readonly") {
  return (await db()).transaction("entries", mode).objectStore("entries");
}

function request<T>(req: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}
