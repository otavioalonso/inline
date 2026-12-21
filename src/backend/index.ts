// Where lookups and PDFs come from. On the dev server: its /api routes. In
// the browser extension (built with `--mode extension`): the lookup core runs
// in the page, which the extension's host permissions let call arXiv, INSPIRE
// and ADS directly; results are cached in localStorage.
import { createLookup, type CitedBy, type CitingPaper, type ListedPaper, type LookupResult, type PaperInfo, type PaperUpdate } from "./lookup";

export type { CitedBy, CitingPaper, ListedPaper, LookupResult, PaperInfo, PaperUpdate };

export interface Backend {
  resolve(kind: "title" | "doi" | "journal", params: Record<string, string>): Promise<LookupResult>;
  paperInfo(arxivId: string): Promise<PaperInfo>;
  bibtex(arxivId: string): Promise<string>;
  /** The newest submissions in an arXiv category, newest first. */
  listing(category: string, start?: number, max?: number): Promise<ListedPaper[]>;
  /** Listing records of given papers. */
  papers(ids: string[]): Promise<ListedPaper[]>;
  /** Recent papers (since an ISO date) citing any of these: arXiv ids. */
  citing(ids: string[], since: string): Promise<string[]>;
  /** Papers citing one, newest first, 25 a page. */
  citedBy(arxivId: string, page?: number): Promise<CitedBy>;
  /** Search by author, keywords or arXiv id (INSPIRE), 25 a page. */
  search(query: string, page?: number): Promise<{ total: number; papers: ListedPaper[] }>;
  /** Latest arXiv version and journal reference of papers (versions known so far given). */
  updates(items: { arxivId: string; version: number }[]): Promise<PaperUpdate[]>;
  pdfUrl(arxivId: string): string;
}

export const isExtension = import.meta.env.MODE === "extension";
/** A static site: no server, and the arXiv API and ADS out of reach (CORS). */
export const isWeb = import.meta.env.MODE === "web";
const base = import.meta.env.BASE_URL;

/** Local fixtures served as if from arXiv (impossible ids, see fixtures/src). */
const isFixture = (id: string) => /^9912\./.test(id);

function serverBackend(): Backend {
  async function get(path: string, params: Record<string, string>) {
    const res = await fetch(`${base}api/${path}?${new URLSearchParams(params)}`);
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
    return res;
  }
  return {
    resolve: async (kind, params) => (await get(`resolve/${kind}`, params)).json(),
    paperInfo: async (arxivId) => (await get("paper", { arxiv: arxivId })).json(),
    bibtex: async (arxivId) => (await get("bibtex", { arxiv: arxivId })).text(),
    listing: async (cat, start = 0, max = 100) => (await get("listing", { cat, start: String(start), max: String(max) })).json(),
    papers: async (ids) => (ids.length ? (await get("papers", { ids: ids.join(",") })).json() : []),
    citing: async (ids, since) => (ids.length ? (await get("citing", { ids: ids.join(","), since })).json() : []),
    citedBy: async (arxivId, page = 0) => (await get("citedby", { arxiv: arxivId, page: String(page) })).json(),
    search: async (q, page = 0) => (await get("search", { q, page: String(page) })).json(),
    updates: async (items) => (items.length ? (await get("updates", { items: items.map((i) => `${i.arxivId}:${i.version}`).join(",") })).json() : []),
    pdfUrl: (arxivId) => `${base}api/arxiv/${arxivId}.pdf`,
  };
}

function directBackend(): Backend {
  const prefix = "inline:lookup:";
  const lookup = createLookup({
    arxivApi: !isWeb,
    adsGateway: !isWeb,
    fetch: (url, init) => fetch(url, init),
    async probeRedirect(url) {
      // Pages cannot read a redirect's target without following it. Following
      // into arxiv.org (a permitted host) shows the final URL; a publisher's
      // site refuses to be read, which still tells that the bibcode exists.
      try {
        const res = await fetch(url, { redirect: "follow" });
        if (res.redirected) return { status: 302, location: res.url };
        return { status: res.status, location: null };
      } catch {
        return { status: 302, location: null };
      }
    },
    cache: {
      get(key) {
        const raw = localStorage.getItem(prefix + key);
        return raw === null ? undefined : JSON.parse(raw);
      },
      set(key, value) {
        try {
          localStorage.setItem(prefix + key, JSON.stringify(value));
        } catch {
          // Storage full: lookups still work, uncached.
        }
      },
    },
  });
  return {
    resolve: (kind, params) => lookup.resolve(kind, params),
    paperInfo: (arxivId) => lookup.paperInfo(arxivId),
    listing: (cat, start, max) => lookup.listing(cat, start, max),
    papers: (ids) => lookup.papers(ids),
    citing: (ids, since) => lookup.citing(ids, since),
    citedBy: (arxivId, page) => lookup.citedBy(arxivId, page),
    search: (q, page) => lookup.search(q, page),
    updates: (items) => lookup.updates(items),
    bibtex: (arxivId) => lookup.bibtex(arxivId),
    pdfUrl: (arxivId) => (isFixture(arxivId) ? `${base}fixtures/${arxivId}.pdf` : `https://arxiv.org/pdf/${arxivId}`),
  };
}

export const backend: Backend = isExtension || isWeb ? directBackend() : serverBackend();
