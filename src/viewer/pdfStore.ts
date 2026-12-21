// arXiv PDFs, downloaded once: kept in memory for the session and in
// IndexedDB between sessions, and fetched ahead of time when the reader
// hovers a citation, so opening it is instant.
import { backend } from "../backend";

/** Total kept in IndexedDB; the least recently used papers go first. */
const STORE_LIMIT = 400e6;
/** Papers kept in memory (as bytes), most recent last. */
const MEMORY_SLOTS = 8;
/** Without a version in the id, arXiv serves the latest: refetch after this long. */
const UNVERSIONED_TTL = 14 * 24 * 3600e3;

type Progress = (loaded: number, total: number) => void;

interface Download {
  promise: Promise<Uint8Array>;
  loaded: number;
  total: number;
  listeners: Set<Progress>;
}

const memory = new Map<string, Download>();

/**
 * The PDF of an arXiv paper. Returns a copy each time: pdf.js takes over
 * (detaches) the buffer it is given.
 */
export async function fetchPdf(arxivId: string, onProgress?: Progress): Promise<Uint8Array> {
  let dl = memory.get(arxivId);
  if (dl) memory.delete(arxivId); // re-inserted below: most recent last
  else dl = start(arxivId);
  memory.set(arxivId, dl);
  while (memory.size > MEMORY_SLOTS) memory.delete(memory.keys().next().value!);
  if (onProgress) {
    dl.listeners.add(onProgress);
    if (dl.loaded) onProgress(dl.loaded, dl.total);
  }
  try {
    return (await dl.promise).slice();
  } catch (err) {
    if (memory.get(arxivId) === dl) memory.delete(arxivId); // let a later try start afresh
    throw err;
  } finally {
    if (onProgress) dl.listeners.delete(onProgress);
  }
}

/** Whether a paper's PDF is kept here (memory or IndexedDB), without reading it. */
export async function isStored(arxivId: string): Promise<boolean> {
  if (memory.has(arxivId)) return true;
  try {
    return (await request((await db()).transaction("meta").objectStore("meta").count(arxivId))) > 0;
  } catch {
    return false;
  }
}

let keeping = false;

/**
 * Fetches, one at a time, the PDFs of these papers not kept here yet (for
 * reading offline). A call while one runs is dropped: the next one catches up.
 */
export async function keepOffline(ids: string[]) {
  const conn = (navigator as { connection?: { saveData?: boolean } }).connection;
  if (keeping || conn?.saveData || !navigator.onLine) return;
  keeping = true;
  try {
    for (const id of ids) if (!(await isStored(id))) await fetchPdf(id).catch(() => {});
  } finally {
    keeping = false;
  }
}

// --- Fetching ahead ---------------------------------------------------------------
// One at a time, and only the latest few hovered: arXiv asks for restraint.

const queue: string[] = [];
let prefetching = false;

export function prefetchPdf(arxivId: string) {
  const conn = (navigator as { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData || memory.has(arxivId) || queue.includes(arxivId)) return;
  queue.push(arxivId);
  if (queue.length > 3) queue.shift();
  void pump();
}

async function pump() {
  if (prefetching) return;
  prefetching = true;
  try {
    for (let id = queue.pop(); id; id = queue.pop()) {
      if (!memory.has(id)) await fetchPdf(id).catch(() => {});
    }
  } finally {
    prefetching = false;
  }
}

function start(arxivId: string): Download {
  const dl: Download = { promise: Promise.resolve(new Uint8Array()), loaded: 0, total: 0, listeners: new Set() };
  dl.promise = (async () => {
    const stored = await dbGet(arxivId).catch(() => undefined);
    const fresh = stored && (/v\d+$/.test(arxivId) || Date.now() - stored.saved < UNVERSIONED_TTL);
    if (stored && fresh) {
      const { data, ...meta } = stored;
      void dbTouch(meta).catch(() => {});
      return new Uint8Array(data);
    }
    const data = await download(backend.pdfUrl(arxivId), (loaded, total) => {
      dl.loaded = loaded;
      dl.total = total;
      for (const fn of dl.listeners) fn(loaded, total);
    });
    const now = Date.now();
    void dbPut({ id: arxivId, data: data.slice().buffer, size: data.length, saved: now, used: now })
      .then(evict)
      .catch(() => {});
    return data;
  })();
  return dl;
}

/** Fetches `url` with progress; errors from the API carry its message. */
export async function download(url: string, onProgress: Progress): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length")) || 0;
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  const data = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}

export function formatBytes(n: number) {
  return n < 1e6 ? `${Math.round(n / 1e3)} kB` : `${(n / 1e6).toFixed(1)} MB`;
}

// --- IndexedDB ------------------------------------------------------------------------
// Two stores: "meta" (small: sizes and dates, indexed by last use) and "data"
// (the bytes), so eviction never reads the PDFs.

interface Meta {
  id: string;
  size: number;
  saved: number;
  used: number;
}
type Stored = Meta & { data: ArrayBuffer };

let dbPromise: Promise<IDBDatabase> | undefined;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("inline-pdfs", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("meta", { keyPath: "id" }).createIndex("used", "used");
      req.result.createObjectStore("data");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGet(id: string): Promise<Stored | undefined> {
  const tx = (await db()).transaction(["meta", "data"]);
  const [meta, data] = await Promise.all([
    request<Meta | undefined>(tx.objectStore("meta").get(id)),
    request<ArrayBuffer | undefined>(tx.objectStore("data").get(id)),
  ]);
  return meta && data ? { ...meta, data } : undefined;
}

async function dbPut({ data, ...meta }: Stored) {
  const tx = (await db()).transaction(["meta", "data"], "readwrite");
  tx.objectStore("meta").put(meta);
  tx.objectStore("data").put(data, meta.id);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbTouch(meta: Meta) {
  await request((await db()).transaction("meta", "readwrite").objectStore("meta").put({ ...meta, used: Date.now() }));
}

/** Deletes the least recently used papers while the store is over its limit. */
async function evict() {
  const tx = (await db()).transaction(["meta", "data"], "readwrite");
  const metas = await request<Meta[]>(tx.objectStore("meta").index("used").getAll()); // oldest use first
  let total = metas.reduce((sum, m) => sum + m.size, 0);
  for (const m of metas) {
    if (total <= STORE_LIMIT) break;
    tx.objectStore("meta").delete(m.id);
    tx.objectStore("data").delete(m.id);
    total -= m.size;
  }
}
