// Dev/preview-server API. arXiv does not send CORS headers, so the browser
// cannot fetch PDFs or query its API directly; these routes do it server-side.
//
//   GET /api/arxiv/<id>.pdf          PDF for an arXiv id (fixtures, then disk cache, then arxiv.org)
//   GET /api/resolve/title?q=<title>[&year=<cited year>]
//                                    {arxivId, title} | {arxivId: null}  via the arXiv search API
//   GET /api/resolve/doi?doi=<doi>   {arxivId, title} | {arxivId: null}  via INSPIRE-HEP, then Semantic Scholar
//   GET /api/title?arxiv=<id>         {title} | {title: null}  via INSPIRE-HEP, then the arXiv API
//   GET /api/resolve/journal?j=<INSPIRE journal>&v=<volume>&p=<page>[&y=<year>][&b=<bibcode>,…]
//                                    {arxivId, title} | {arxivId: null}  via INSPIRE-HEP, then the
//                                    NASA ADS link gateway for the candidate bibcodes (no token needed)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";

type Next = (err?: unknown) => void;

const USER_AGENT = "inline-pdf-viewer/0.1 (local development server)";
const STOP_WORDS = new Set(
  "the and for with from into onto over under via are was were its their this that these those not but can".split(" "),
);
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

  function resolveTitle(title: string, year: number | null) {
    return cached(`title:${normalize(title)}:${year ?? ""}`, async () => {
      // arXiv drops stop words from its index, so a ti:for term matches nothing.
      // Numbers ("100,000+") rarely survive arXiv's title tokenizer either.
      const words = normalize(title)
        .split(" ")
        .filter((w) => w.length > 2 && !STOP_WORDS.has(w) && !/\d/.test(w))
        .slice(0, 12);
      if (words.length === 0) return { arxivId: null };
      const query = words.map((w) => `ti:${w}`).join("+AND+");
      const res = await arxivApiFetch(`https://export.arxiv.org/api/query?search_query=${query}&max_results=5`);
      if (!res.ok) throw new HttpError(502, `arXiv API answered ${res.status}`);
      const xml = await res.text();
      let best: { arxivId: string; title: string; score: number } | null = null;
      for (const entry of xml.split("<entry>").slice(1)) {
        const id = /<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)(v\d+)?<\/id>/.exec(entry)?.[1];
        const found = /<title>([\s\S]*?)<\/title>/.exec(entry)?.[1]?.replace(/\s+/g, " ").trim();
        const published = Number(/<published>(\d{4})/.exec(entry)?.[1]);
        if (!id || !found) continue;
        // A preprint does not appear long after the work citing it was published.
        if (year && published > year + 1) continue;
        const score = titleMatch(title, found);
        if (!best || score > best.score) best = { arxivId: id, title: found, score };
      }
      return best && best.score >= 0.9 ? { arxivId: best.arxivId, title: best.title } : { arxivId: null };
    });
  }

  // INSPIRE allows 15 requests per 5 seconds; stay well below.
  let inspireChain: Promise<unknown> = Promise.resolve();
  function inspireSearch(query: string, size = 5): Promise<InspireHit[]> {
    const fields = "arxiv_eprints,titles,publication_info,first_author";
    const url = `https://inspirehep.net/api/literature?size=${size}&fields=${fields}&q=${encodeURIComponent(query)}`;
    const run = inspireChain.then(() => fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } }));
    inspireChain = run.catch(() => undefined).then(() => new Promise((r) => setTimeout(r, 400)));
    return run.then(async (res) => {
      if (!res.ok) throw new HttpError(502, `INSPIRE answered ${res.status}`);
      const data = (await res.json()) as { hits: { hits: { metadata: InspireHit }[] } };
      return data.hits.hits.map((h) => h.metadata);
    });
  }
  const fromInspire = (hit: InspireHit | undefined) =>
    hit?.arxiv_eprints?.[0] ? { arxivId: hit.arxiv_eprints[0].value, title: hit.titles?.[0]?.title } : null;

  // The ADS link gateway redirects a bibcode to its arXiv page if it has one,
  // to the publisher if it exists without one, and answers 404 otherwise.
  let adsChain: Promise<unknown> = Promise.resolve();
  function adsEprint(bibcode: string): Promise<{ arxivId: string | null; exists: boolean }> {
    const url = `https://ui.adsabs.harvard.edu/link_gateway/${encodeURIComponent(bibcode)}/EPRINT_HTML`;
    const run = adsChain.then(() => fetch(url, { redirect: "manual", headers: { "User-Agent": USER_AGENT } }));
    adsChain = run.catch(() => undefined).then(() => new Promise((r) => setTimeout(r, 300)));
    return run.then((res) => {
      const location = res.headers.get("location") ?? "";
      if (res.status >= 300 && res.status < 400) {
        return { arxivId: /arxiv\.org\/abs\/(.+?)(?:v\d+)?$/.exec(location)?.[1] ?? null, exists: true };
      }
      if (res.status === 404) return { arxivId: null, exists: false };
      throw new HttpError(502, `ADS answered ${res.status}`);
    });
  }

  function resolveJournal(
    journal: string,
    volume: string,
    page: string,
    year: number | null,
    bibcodes: string[],
    surname: string | null,
  ) {
    // "journal2": results now carry bibcodes that exist without an eprint.
    const key = `journal2:${journal},${volume},${page},${year ?? ""},${bibcodes.join(",")},${surname ?? ""}`;
    return cached(key, async () => {
      let hit: InspireHit | undefined;
      const monthly = /^(JCAP|JHEP)$/.test(journal);
      if (monthly && /^(19|20)\d\d$/.test(volume)) {
        // "JCAP 2021, 020": the volume is the month, which the reference
        // omits. Ask for all twelve and pick by first author.
        const months = Array.from({ length: 12 }, (_, i) => `j ${journal},${String(i + 1).padStart(2, "0")},${page}`);
        const hits = await inspireSearch(`(${months.join(" or ")}) and jy ${volume}`, 12);
        hit = surname ? hits.find((h) => normalizeName(h.first_author?.last_name ?? "").startsWith(surname)) : undefined;
        if (!hit && hits.length === 1) hit = hits[0];
      } else {
        // JCAP and JHEP number volumes by month, so the year tells them apart.
        const byYear = year && monthly ? ` and jy ${year}` : "";
        const hits = await inspireSearch(`j ${journal},${volume},${page}${byYear}`);
        // Several hits: prefer the one published in the cited year.
        hit = hits.length > 1 && year ? (hits.find((h) => h.publication_info?.some((p) => p.year === year)) ?? hits[0]) : hits[0];
      }
      const found = fromInspire(hit);
      if (found) return found;
      // INSPIRE holds less of astronomy than ADS does.
      for (const bibcode of bibcodes.slice(0, 3)) {
        const { arxivId, exists } = await adsEprint(bibcode);
        // A bibcode that exists without an eprint still gives an ADS page to link to.
        if (exists) return { arxivId, bibcode };
      }
      return { arxivId: null };
    });
  }

  function arxivTitle(id: string) {
    return cached(`arxiv-title:${id}`, async () => {
      const hit = (await inspireSearch(`arxiv:${id}`))[0];
      if (hit?.titles?.[0]) return { title: hit.titles[0].title };
      const res = await arxivApiFetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`);
      const xml = res.ok ? await res.text() : "";
      const title = /<entry>[\s\S]*?<title>([\s\S]*?)<\/title>/.exec(xml)?.[1]?.replace(/\s+/g, " ").trim();
      return { title: title ?? null };
    });
  }

  async function resolveDoi(doi: string): Promise<{ arxivId: string | null; title?: string }> {
    const key = doi.toLowerCase();
    const inspire = await cached(`doi-inspire:${key}`, async () => fromInspire((await inspireSearch(`doi ${doi}`))[0]) ?? { arxivId: null });
    if (inspire.arxivId) return inspire;
    try {
      return await cached(`doi-s2:${key}`, async () => {
        const res = await fetch(
          `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=title,externalIds`,
          { headers: { "User-Agent": USER_AGENT } },
        );
        if (res.status === 404) return { arxivId: null };
        // 429 is common without an API key: not cached, and not an error to
        // the client since INSPIRE already answered.
        if (!res.ok) throw new HttpError(502, `Semantic Scholar answered ${res.status}`);
        const data = (await res.json()) as { title?: string; externalIds?: { ArXiv?: string } };
        return { arxivId: data.externalIds?.ArXiv ?? null, title: data.title };
      });
    } catch {
      return { arxivId: null };
    }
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
      if (url.pathname === "/api/resolve/title") {
        const year = Number(url.searchParams.get("year")) || null;
        return json(res, await resolveTitle(url.searchParams.get("q") ?? "", year));
      }
      if (url.pathname === "/api/title") {
        const id = url.searchParams.get("arxiv") ?? "";
        if (!ARXIV_ID.test(id)) throw new HttpError(400, `not an arXiv id: ${id}`);
        return json(res, await arxivTitle(id));
      }
      if (url.pathname === "/api/resolve/doi") return json(res, await resolveDoi(url.searchParams.get("doi") ?? ""));
      if (url.pathname === "/api/resolve/journal") {
        const q = url.searchParams;
        const [journal, volume, page] = [q.get("j"), q.get("v"), q.get("p")];
        if (!journal || !volume || !page) throw new HttpError(400, "j, v and p are required");
        const bibcodes = (q.get("b") ?? "").split(",").filter((b) => /^\d{4}.{14}[A-Z]$/.test(b));
        const surname = q.get("s") ? normalizeName(q.get("s")!) : null;
        return json(res, await resolveJournal(journal, volume, page, Number(q.get("y")) || null, bibcodes, surname));
      }
      next();
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 502;
      const cause = err instanceof Error && err.cause instanceof Error ? `: ${err.cause.message}` : "";
      json(res, { error: (err instanceof Error ? err.message : String(err)) + cause }, status);
    }
  };
}

/** Lower case, no diacritics, for comparing surnames. */
function normalizeName(name: string) {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

interface InspireHit {
  first_author?: { last_name?: string };
  arxiv_eprints?: { value: string }[];
  titles?: { title: string }[];
  publication_info?: { year?: number }[];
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

/**
 * How well an arXiv title matches a cited one: 1 when equal, 0.9 when the
 * citation is a shortened form (a prefix of at least three words), else the
 * token similarity. Loose matches pick the wrong paper ("Long short-term
 * memory" vs "Associative long short-term memory"), so callers want >= 0.9.
 */
function titleMatch(cited: string, found: string) {
  const a = normalize(cited);
  const b = normalize(found);
  if (a === b) return 1;
  if (b.startsWith(`${a} `) && a.split(" ").length >= 3) return 0.9;
  return similarity(a, b);
}

/** Token-set Dice coefficient between two titles. */
function similarity(a: string, b: string) {
  const ta = new Set(normalize(a).split(" "));
  const tb = new Set(normalize(b).split(" "));
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return (2 * common) / (ta.size + tb.size || 1);
}
