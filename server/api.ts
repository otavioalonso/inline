// Dev/preview-server API. arXiv, ADS and INSPIRE do not all send CORS
// headers, so a web page cannot call them; these routes do it server-side with
// the shared lookup core (src/backend/lookup.ts). The browser extension calls
// the same core directly instead.
//
//   GET /api/arxiv/<id>.pdf           PDF for an arXiv id (fixtures, then disk cache, then arxiv.org)
//   GET /api/resolve/title?q=&year=   {arxivId, title} | {arxivId: null}  arXiv title search
//   GET /api/resolve/doi?doi=         … via INSPIRE-HEP, then Semantic Scholar
//   GET /api/resolve/journal?j=&v=&p=&y=&b=&s=
//                                     … via INSPIRE-HEP, then the NASA ADS link gateway
//   GET /api/paper?arxiv=<id>         title, authors, abstract, year, citations
//   GET /api/bibtex?arxiv=<id>        BibTeX (text)
//   GET /api/listing?cat=&start=&max= newest submissions in an arXiv category
//   GET /api/papers?ids=a,b           listing records of given papers
//   GET /api/citing?ids=a,b&since=    recent papers citing them (INSPIRE)
//   GET /api/citedby?arxiv=&page=     papers citing one, newest first
//   GET /api/search?q=&page=          search (INSPIRE), papers on arXiv
//   GET /api/updates?items=id:v,…      latest arXiv version and journal of papers
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { ARXIV_ID, createLookup, LookupError } from "../src/backend/lookup";

type Next = (err?: unknown) => void;

const USER_AGENT = "inline-pdf-viewer/0.2 (local development server)";

export function createApi(root: string) {
  const fixturesDir = join(root, "fixtures/arxiv");
  const cacheDir = join(root, ".cache/arxiv");
  const cachePath = join(root, ".cache/resolve.json");
  mkdirSync(cacheDir, { recursive: true });
  const store: Record<string, unknown> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};

  const withAgent = (init?: RequestInit): RequestInit => ({ ...init, headers: { ...(init?.headers ?? {}), "User-Agent": USER_AGENT } });
  const lookup = createLookup({
    fetch: (url, init) => fetch(url, withAgent(init)),
    async probeRedirect(url) {
      const res = await fetch(url, withAgent({ redirect: "manual" }));
      return { status: res.status, location: res.headers.get("location") };
    },
    cache: {
      get: (key) => store[key],
      set(key, value) {
        store[key] = value;
        writeFileSync(cachePath, JSON.stringify(store, null, 1));
      },
    },
  });

  const inflight = new Map<string, Promise<Buffer>>();
  async function getPdf(id: string): Promise<Buffer> {
    const file = id.replace("/", "_") + ".pdf";
    for (const dir of [fixturesDir, cacheDir]) {
      const path = join(dir, file);
      if (existsSync(path)) return readFileSync(path);
    }
    let pending = inflight.get(id);
    if (!pending) {
      pending = (async () => {
        const res = await fetch(`https://arxiv.org/pdf/${id}`, withAgent());
        const type = res.headers.get("content-type") ?? "";
        if (!res.ok || !type.includes("pdf")) throw new LookupError(`arxiv.org answered ${res.status} (${type || "no type"})`);
        const buf = Buffer.from(await res.arrayBuffer());
        writeFileSync(join(cacheDir, file), buf);
        return buf;
      })().finally(() => inflight.delete(id));
      inflight.set(id, pending);
    }
    return pending;
  }

  const arxivParam = (url: URL) => {
    const id = url.searchParams.get("arxiv") ?? "";
    if (!ARXIV_ID.test(id)) throw new BadRequest(`not an arXiv id: ${id}`);
    return id;
  };

  return async function api(req: IncomingMessage, res: ServerResponse, next: Next) {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      const pdf = /^\/api\/arxiv\/(.+)\.pdf$/.exec(url.pathname);
      if (pdf) {
        const id = decodeURIComponent(pdf[1]);
        if (!ARXIV_ID.test(id)) throw new BadRequest(`not an arXiv id: ${id}`);
        const buf = await getPdf(id);
        res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": buf.length, "Cache-Control": "max-age=86400" });
        res.end(buf);
        return;
      }
      const resolve = /^\/api\/resolve\/(title|doi|journal)$/.exec(url.pathname);
      if (resolve) return json(res, await lookup.resolve(resolve[1], Object.fromEntries(url.searchParams)));
      if (url.pathname === "/api/paper") return json(res, await lookup.paperInfo(arxivParam(url)));
      if (url.pathname === "/api/papers") {
        const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean).slice(0, 50);
        for (const id of ids) if (!ARXIV_ID.test(id)) throw new BadRequest(`not an arXiv id: ${id}`);
        return json(res, await lookup.papers(ids));
      }
      if (url.pathname === "/api/updates") {
        const items = (url.searchParams.get("items") ?? "")
          .split(",")
          .filter(Boolean)
          .slice(0, 200)
          .map((x) => {
            const [arxivId, v] = x.split(":");
            return { arxivId, version: Number(v) || 0 };
          })
          .filter((i) => /^[\w.\/-]+$/.test(i.arxivId));
        return json(res, await lookup.updates(items));
      }
      if (url.pathname === "/api/search") {
        const q = (url.searchParams.get("q") ?? "").slice(0, 300);
        if (!q.trim()) throw new BadRequest("empty search");
        return json(res, await lookup.search(q, Math.max(0, Number(url.searchParams.get("page")) || 0)));
      }
      if (url.pathname === "/api/citedby") {
        const page = Math.max(0, Number(url.searchParams.get("page")) || 0);
        return json(res, await lookup.citedBy(arxivParam(url), page));
      }
      if (url.pathname === "/api/citing") {
        const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean).slice(0, 100);
        for (const id of ids) if (!ARXIV_ID.test(id)) throw new BadRequest(`not an arXiv id: ${id}`);
        const since = url.searchParams.get("since") ?? "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new BadRequest(`not a date: ${since}`);
        return json(res, await lookup.citing(ids, since));
      }
      if (url.pathname === "/api/listing") {
        const cat = url.searchParams.get("cat") ?? "";
        if (!/^[a-z-]+(\.[A-Za-z-]+)?$/.test(cat)) throw new BadRequest(`not an arXiv category: ${cat}`);
        const start = Math.max(0, Number(url.searchParams.get("start")) || 0);
        const max = Math.min(200, Math.max(1, Number(url.searchParams.get("max")) || 100));
        return json(res, await lookup.listing(cat, start, max));
      }
      if (url.pathname === "/api/bibtex") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(await lookup.bibtex(arxivParam(url)));
        return;
      }
      next();
    } catch (err) {
      const status = err instanceof BadRequest ? 400 : 502;
      const cause = err instanceof Error && err.cause instanceof Error ? `: ${err.cause.message}` : "";
      json(res, { error: (err instanceof Error ? err.message : String(err)) + cause }, status);
    }
  };
}

class BadRequest extends Error {}

function json(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}
