// Dev/preview-server API. arXiv does not send CORS headers, so the browser
// cannot fetch PDFs or query its API directly; these routes do it server-side.
//
//   GET /api/arxiv/<id>.pdf          PDF for an arXiv id (fixtures, then disk cache, then arxiv.org)
//   GET /api/resolve/title?q=<title> {arxivId, title} | {arxivId: null}  via the arXiv search API
//   GET /api/resolve/doi?doi=<doi>   {arxivId, title} | {arxivId: null}  via Semantic Scholar
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";

type Next = (err?: unknown) => void;

const USER_AGENT = "inline-pdf-viewer/0.1 (local development server)";
const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?$/;

export function createApi(root: string) {
  const fixturesDir = join(root, "fixtures/arxiv");
  const cacheDir = join(root, ".cache/arxiv");
  const resolveCachePath = join(root, ".cache/resolve.json");
  mkdirSync(cacheDir, { recursive: true });

  const resolveCache: Record<string, unknown> = existsSync(resolveCachePath)
    ? JSON.parse(readFileSync(resolveCachePath, "utf8"))
    : {};
  const inflight = new Map<string, Promise<Buffer>>();

  // arXiv asks API clients to space requests by at least 3 seconds.
  let arxivApiChain: Promise<unknown> = Promise.resolve();
  function arxivApiFetch(url: string): Promise<Response> {
    const run = arxivApiChain.then(() => fetch(url, { headers: { "User-Agent": USER_AGENT } }));
    arxivApiChain = run.catch(() => undefined).then(() => new Promise((r) => setTimeout(r, 3000)));
    return run;
  }

  async function getPdf(id: string): Promise<Buffer> {
    const file = id.replace("/", "_") + ".pdf";
    for (const dir of [fixturesDir, cacheDir]) {
      const path = join(dir, file);
      if (existsSync(path)) return readFileSync(path);
    }
    let pending = inflight.get(id);
    if (!pending) {
      pending = (async () => {
        const res = await fetch(`https://arxiv.org/pdf/${id}`, { headers: { "User-Agent": USER_AGENT } });
        const type = res.headers.get("content-type") ?? "";
        if (!res.ok || !type.includes("pdf")) throw new HttpError(502, `arxiv.org answered ${res.status} (${type || "no type"})`);
        const buf = Buffer.from(await res.arrayBuffer());
        writeFileSync(join(cacheDir, file), buf);
        return buf;
      })().finally(() => inflight.delete(id));
      inflight.set(id, pending);
    }
    return pending;
  }

  async function cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
    if (key in resolveCache) return resolveCache[key] as T;
    const value = await compute();
    resolveCache[key] = value;
    writeFileSync(resolveCachePath, JSON.stringify(resolveCache, null, 1));
    return value;
  }

  function resolveTitle(title: string) {
    return cached(`title:${normalize(title)}`, async () => {
      const words = normalize(title).split(" ").filter((w) => w.length > 2).slice(0, 12);
      if (words.length === 0) return { arxivId: null };
      const query = words.map((w) => `ti:${w}`).join("+AND+");
      const res = await arxivApiFetch(`https://export.arxiv.org/api/query?search_query=${query}&max_results=5`);
      if (!res.ok) throw new HttpError(502, `arXiv API answered ${res.status}`);
      const xml = await res.text();
      let best: { arxivId: string; title: string; score: number } | null = null;
      for (const entry of xml.split("<entry>").slice(1)) {
        const id = /<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)(v\d+)?<\/id>/.exec(entry)?.[1];
        const found = /<title>([\s\S]*?)<\/title>/.exec(entry)?.[1]?.replace(/\s+/g, " ").trim();
        if (!id || !found) continue;
        const score = similarity(title, found);
        if (!best || score > best.score) best = { arxivId: id, title: found, score };
      }
      return best && best.score >= 0.8 ? { arxivId: best.arxivId, title: best.title } : { arxivId: null };
    });
  }

  function resolveDoi(doi: string) {
    return cached(`doi:${doi.toLowerCase()}`, async () => {
      const res = await fetch(
        `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=title,externalIds`,
        { headers: { "User-Agent": USER_AGENT } },
      );
      if (res.status === 404) return { arxivId: null };
      // 429 is common without an API key; do not cache it.
      if (!res.ok) throw new HttpError(502, `Semantic Scholar answered ${res.status}`);
      const data = (await res.json()) as { title?: string; externalIds?: { ArXiv?: string } };
      return { arxivId: data.externalIds?.ArXiv ?? null, title: data.title };
    });
  }

  return async function api(req: IncomingMessage, res: ServerResponse, next: Next) {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      const pdf = /^\/api\/arxiv\/(.+)\.pdf$/.exec(url.pathname);
      if (pdf) {
        const id = decodeURIComponent(pdf[1]);
        if (!ARXIV_ID.test(id)) throw new HttpError(400, `not an arXiv id: ${id}`);
        const buf = await getPdf(id);
        res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": buf.length, "Cache-Control": "max-age=86400" });
        res.end(buf);
        return;
      }
      if (url.pathname === "/api/resolve/title") return json(res, await resolveTitle(url.searchParams.get("q") ?? ""));
      if (url.pathname === "/api/resolve/doi") return json(res, await resolveDoi(url.searchParams.get("doi") ?? ""));
      next();
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 502;
      const cause = err instanceof Error && err.cause instanceof Error ? `: ${err.cause.message}` : "";
      json(res, { error: (err instanceof Error ? err.message : String(err)) + cause }, status);
    }
  };
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function json(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function normalize(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Token-set Dice coefficient between two titles. */
function similarity(a: string, b: string) {
  const ta = new Set(normalize(a).split(" "));
  const tb = new Set(normalize(b).split(" "));
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return (2 * common) / (ta.size + tb.size || 1);
}
