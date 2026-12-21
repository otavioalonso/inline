// The reader's papers from arXiv listings, sorted into folders the way
// swipe does it: new ones land in the inbox; swiping right saves, left
// dismisses. Kept in IndexedDB, local first. Every move is timestamped, so
// a sync backend can later merge two devices' libraries entry by entry,
// the latest move winning (see `changes` and `merge`).
import { backend, type ListedPaper } from "../backend";
import { readingLog } from "../viewer/readingLog";
import { rankForYou, type Ranked } from "./foryou";

export type Folder = "inbox" | "saved" | "dismissed";

export interface Entry extends ListedPaper {
  folder: Folder;
  /**
   * When the paper was added, and when the reader last moved it (ms since
   * the epoch). A paper only fetched into the inbox has `changed` 0: any
   * move made on another device wins over it.
   */
  added: number;
  changed: number;
  /** Moved here and not yet uploaded by sync. */
  dirty?: boolean;
  /** The reader's tags ("H0 tension", "review"), and when they last changed. */
  tags?: string[];
  tagsChanged?: number;
  /** Saved papers, checked daily: the latest arXiv version known, and when last checked. */
  version?: number;
  checkedAt?: number;
  /** Something new since it was saved: a new version, or a journal reference. Cleared when read or dismissed. */
  update?: SavedUpdate;
}

export interface SavedUpdate {
  kind: "version" | "journal";
  /** "v3" or "Mon.Not.Roy.Astron.Soc. 530, 12". */
  text: string;
  at: number;
}

/** What syncing needs of an entry: which folder, as of when. */
export interface FolderState {
  arxivId: string;
  folder: Folder;
  changed: number;
}

const CATEGORIES_KEY = "inline:categories";
const LAST_FETCH_KEY = "inline:listing-fetched";
const CATEGORIES_AT_KEY = "inline:categories-at";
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

/** `at`: when they were chosen (another device's time, when synced). */
export function setCategories(list: string[], at = Date.now()) {
  localStorage.setItem(CATEGORIES_KEY, list.join(" "));
  localStorage.setItem(CATEGORIES_AT_KEY, String(at));
  localStorage.removeItem(LAST_FETCH_KEY);
  changed();
}

/** When the followed categories were last chosen (0: the default). */
export function categoriesChangedAt(): number {
  return Number(localStorage.getItem(CATEGORIES_AT_KEY)) || 0;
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
  await request(s.put({ ...entry, folder, changed: Date.now(), dirty: true }));
  changed();
  return from;
}

/** Sets a paper's tags (trimmed, without repeats). */
export async function setTags(arxivId: string, tags: string[]) {
  const s = await store("readwrite");
  const entry = await request<Entry | undefined>(s.get(arxivId));
  if (!entry) return;
  const clean = [...new Set(tags.map((t) => t.trim().replace(/\s+/g, " ")).filter(Boolean))];
  await request(s.put({ ...entry, tags: clean, tagsChanged: Date.now(), dirty: true }));
  changed();
}

/** Every tag in use, with how many papers carry it, most used first. */
export async function allTags(): Promise<{ tag: string; count: number }[]> {
  const counts = new Map<string, number>();
  for (const e of await request<Entry[]>((await store()).getAll())) for (const t of e.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Adds a paper (say, from the reader: "Save") to `folder`, or moves it there. */
export async function put(paper: ListedPaper, folder: Folder) {
  const s = await store("readwrite");
  const old = await request<Entry | undefined>(s.get(paper.arxivId));
  const now = Date.now();
  // (Keeping what the reader added: tags.)
  await request(s.put({ ...old, ...paper, folder, added: old?.added ?? now, changed: now, dirty: true }));
  changed();
}

// --- Fetching new papers ------------------------------------------------------------

/**
 * Asks arXiv for the newest papers in the reader's categories and puts the
 * ones not seen before in the inbox. Returns how many were new. At most
 * once every `minGap` ms unless forced.
 */
let refreshing: Promise<number> | undefined;

export function refresh(force = false, minGap = 30 * 60e3): Promise<number> {
  // One fetch at a time: views opened meanwhile share it.
  refreshing ??= fetchNew(force, minGap).finally(() => (refreshing = undefined));
  return refreshing;
}

async function fetchNew(force: boolean, minGap: number): Promise<number> {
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
    s.put({ ...p, folder: "inbox", added: now, changed: 0 } satisfies Entry);
    added++;
  }
  // Forget long-dismissed papers.
  for (const e of await request<Entry[]>(s.index("folder").getAll("dismissed"))) {
    if (now - Math.max(e.changed, e.added) > DISMISSED_TTL && !e.dirty) s.delete(e.arxivId);
  }
  localStorage.setItem(LAST_FETCH_KEY, String(now));
  changed();
  return added;
}

// --- Curated ---------------------------------------------------------------------------

/**
 * The inbox ranked by closeness to the saved and read papers (see
 * foryou.ts). `withCitations` also asks INSPIRE, once a day, which new
 * papers cite saved ones.
 */
export async function forYou(withCitations = true): Promise<Ranked[]> {
  const [inbox, saved, dismissed] = await Promise.all([list("inbox"), list("saved"), list("dismissed")]);
  const read = readingLog()
    .slice(0, 100)
    .filter((r) => r.title)
    .map((r) => ({ title: r.title!, authors: r.authors ? [r.authors] : [] }));
  const citing = withCitations ? await citingSaved(saved.slice(0, 60).map((e) => e.arxivId)) : cachedCiting();
  return rankForYou(inbox, saved, read, dismissed.slice(0, 150), citing);
}

const CITING_KEY = "inline:citing";

function cachedCiting(): Set<string> {
  try {
    return new Set((JSON.parse(localStorage.getItem(CITING_KEY) ?? "{}") as { ids?: string[] }).ids ?? []);
  } catch {
    return new Set();
  }
}

/** New papers citing saved ones: asked once a day (or when the saved set changes). */
async function citingSaved(savedIds: string[]): Promise<Set<string>> {
  if (!savedIds.length) return new Set();
  const day = new Date().toISOString().slice(0, 10);
  const key = `${day}:${[...savedIds].sort().join(",")}`;
  try {
    const cached = JSON.parse(localStorage.getItem(CITING_KEY) ?? "{}") as { key?: string; ids?: string[] };
    if (cached.key === key) return new Set(cached.ids);
    const since = new Date(Date.now() - 10 * 86400e3).toISOString().slice(0, 10);
    const ids = await backend.citing(savedIds, since);
    localStorage.setItem(CITING_KEY, JSON.stringify({ key, ids }));
    return new Set(ids);
  } catch {
    return cachedCiting();
  }
}

// --- Sync hooks ----------------------------------------------------------------------
// A sync backend uploads `pending()` entries and marks them `uploaded`, and
// hands what other devices uploaded to `merge`. Each paper ends up where its
// latest move put it.

/** Marks every paper the reader moved as to upload (a device's first sync). */
export async function markMovedDirty() {
  const s = await store("readwrite");
  for (const e of await request<Entry[]>(s.getAll())) if (e.changed > 0 && !e.dirty) s.put({ ...e, dirty: true });
}

/** Entries moved here and not uploaded yet. */
export async function pending(): Promise<Entry[]> {
  const all = await request<Entry[]>((await store()).getAll());
  return all.filter((e) => e.dirty);
}

/** Marks entries as uploaded, unless they changed again meanwhile. */
export async function uploaded(done: { arxivId: string; changed: number; tagsChanged?: number }[]) {
  const s = await store("readwrite");
  for (const d of done) {
    const e = await request<Entry | undefined>(s.get(d.arxivId));
    if (e?.dirty && e.changed === d.changed && e.tagsChanged === d.tagsChanged) s.put({ ...e, dirty: false });
  }
}

/**
 * Takes entries from another device: new papers are added, known ones move
 * when the remote move is the later one. Returns how many changed here.
 */
export async function merge(remote: (ListedPaper & { folder: Folder; changed: number; tags?: string[]; tagsChanged?: number })[]): Promise<number> {
  const s = await store("readwrite");
  let n = 0;
  for (const r of remote) {
    const local = await request<Entry | undefined>(s.get(r.arxivId));
    if (!local) {
      s.put({ ...r, added: r.changed, dirty: false } satisfies Entry);
      n++;
      continue;
    }
    // Folder and tags each go by their own latest change.
    let next = local;
    if (r.changed > local.changed) next = { ...next, folder: r.folder, changed: r.changed };
    if ((r.tagsChanged ?? 0) > (local.tagsChanged ?? 0)) next = { ...next, tags: r.tags ?? [], tagsChanged: r.tagsChanged };
    if (next !== local) {
      // Still dirty if this device has a newer change of the other kind.
      const stillMine = local.dirty && (local.changed > r.changed || (local.tagsChanged ?? 0) > (r.tagsChanged ?? 0));
      s.put({ ...next, dirty: stillMine });
      n++;
    }
  }
  if (n) changed();
  return n;
}

// --- Updates to saved papers ------------------------------------------------------------

const UPDATES_KEY = "inline:updates-checked";
/** At most this many papers a day (the least recently checked first), to be gentle with arXiv. */
const UPDATES_PER_DAY = 60;

/**
 * Once a day: whether saved papers have a new arXiv version or a journal
 * reference since they were saved. The first check of a paper only notes
 * where it stands; later ones flag what changed (`update`).
 */
export async function checkSavedUpdates(force = false): Promise<number> {
  const today = new Date().toISOString().slice(0, 10);
  if (!force && localStorage.getItem(UPDATES_KEY) === today) return 0;
  localStorage.setItem(UPDATES_KEY, today);
  const saved = (await list("saved")).sort((a, b) => (a.checkedAt ?? 0) - (b.checkedAt ?? 0)).slice(0, UPDATES_PER_DAY);
  if (!saved.length) return 0;
  const found = await backend.updates(saved.map((e) => ({ arxivId: e.arxivId, version: e.version ?? 0 })));
  const s = await store("readwrite");
  let flagged = 0;
  const now = Date.now();
  for (const u of found) {
    const e = await request<Entry | undefined>(s.get(u.arxivId));
    if (!e) continue;
    const first = !e.checkedAt;
    let update = e.update;
    if (!first && u.version && e.version && u.version > e.version) update = { kind: "version", text: `v${u.version}`, at: now };
    else if (!first && u.journal && !e.journal) update = { kind: "journal", text: u.journal, at: now };
    if (update !== e.update) flagged++;
    s.put({ ...e, version: u.version ?? e.version, journal: u.journal ?? e.journal, checkedAt: now, update });
  }
  if (flagged) changed();
  return flagged;
}

/** The reader saw it (opened the paper, or dismissed the note). */
export async function clearUpdate(arxivId: string) {
  const s = await store("readwrite");
  const e = await request<Entry | undefined>(s.get(arxivId));
  if (!e?.update) return;
  const { update: _seen, ...rest } = e;
  await request(s.put(rest));
  changed();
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
