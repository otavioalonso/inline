// Looks references and papers up on arXiv, INSPIRE-HEP, NASA ADS and
// Semantic Scholar. Runs wherever it is given a fetch: the dev server
// (server/api.ts) and the browser extension, whose pages may call these
// services directly.

export interface LookupEnv {
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /**
   * Requests `url` without following redirects. `location` is the redirect
   * target (null when unknown: a browser following a redirect into a site it
   * may not read).
   */
  probeRedirect(url: string): Promise<{ status: number; location: string | null }>;
  cache: { get(key: string): unknown; set(key: string, value: unknown): void };
  /**
   * Whether the arXiv API (export.arxiv.org) can be called. A web page on
   * its own site cannot (arXiv's API sends no CORS headers): listings,
   * records and title searches then come from INSPIRE and Semantic Scholar.
   */
  arxivApi?: boolean;
  /**
   * Whether ADS's link gateway answers can be read (not from a web page):
   * otherwise a journal reference's guessed bibcode is offered unchecked.
   */
  adsGateway?: boolean;
}

export interface LookupResult {
  arxivId: string | null;
  title?: string;
  /** An ADS bibcode known to exist. */
  bibcode?: string;
}

/** A paper citing another (a "Cited by" row). */
export interface CitingPaper {
  arxivId: string | null;
  title: string;
  /** "Riess, Adam G." or "Planck Collaboration". */
  firstAuthor: string;
  authorCount: number;
  year: number | null;
  citations: number | null;
  journal: string | null;
}

export interface CitedBy {
  /** How many cite it in all (null when the source does not say). */
  total: number | null;
  papers: CitingPaper[];
  source: "INSPIRE" | "Semantic Scholar";
}

/** A paper as an arXiv listing gives it. */
export interface ListedPaper {
  arxivId: string;
  title: string;
  authors: string[];
  abstract: string;
  /** ISO dates: first version, latest version. */
  published: string;
  updated: string;
  primary: string;
  categories: string[];
  comment: string | null;
  journal: string | null;
}

export interface PaperInfo {
  arxivId: string;
  title: string | null;
  authors: string[];
  authorCount: number;
  abstract: string | null;
  year: number | null;
  /** "Astrophys.J.Lett. 934, L7" */
  journal: string | null;
  citations: number | null;
  inspireId: number | null;
}

/** What changed about a paper: its latest arXiv version, and its journal reference. */
export interface PaperUpdate {
  arxivId: string;
  /** Latest arXiv version (1, 2, …); null when it could not be told. */
  version: number | null;
  /** "Mon.Not.Roy.Astron.Soc. 530, 12", from INSPIRE; null if not published (or unknown). */
  journal: string | null;
}

export class LookupError extends Error {}

const STOP_WORDS = new Set(
  "the and for with from into onto over under via are was were its their this that these those not but can".split(" "),
);
export const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?$/;

interface InspireHit {
  control_number?: number;
  first_author?: { full_name?: string; last_name?: string };
  author_count?: number;
  arxiv_eprints?: { value: string; categories?: string[] }[];
  authors?: { full_name: string }[];
  titles?: { title: string }[];
  abstracts?: { value: string; source?: string }[];
  citation_count?: number;
  publication_info?: { year?: number; journal_title?: string; journal_volume?: string; artid?: string; page_start?: string }[];
  preprint_date?: string;
  collaborations?: { value: string }[];
}

export function createLookup(env: LookupEnv) {
  async function cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
    const hit = env.cache.get(key);
    if (hit !== undefined) return hit as T;
    const value = await compute();
    env.cache.set(key, value);
    return value;
  }

  /** Runs requests one at a time, `gap` ms apart. */
  function throttle(gap: number) {
    let chain: Promise<unknown> = Promise.resolve();
    return <T>(task: () => Promise<T>): Promise<T> => {
      const run = chain.then(task);
      chain = run.catch(() => undefined).then(() => new Promise((r) => setTimeout(r, gap)));
      return run;
    };
  }
  const arxivQueue = throttle(3000); // arXiv asks API clients for 3 s between requests
  const inspireQueue = throttle(400); // INSPIRE allows 15 requests per 5 s
  const adsQueue = throttle(300);
  // Probing arXiv's PDF links for a next version (the web build): gently.
  const pdfProbeQueue = throttle(1000);

  const INSPIRE_FIELDS =
    "control_number,arxiv_eprints,titles,publication_info,first_author,author_count,abstracts,citation_count,preprint_date,collaborations";

  function inspireSearch(query: string, size = 5): Promise<InspireHit[]> {
    const url = `https://inspirehep.net/api/literature?size=${size}&fields=${INSPIRE_FIELDS}&q=${encodeURIComponent(query)}`;
    return inspireQueue(async () => {
      const res = await env.fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new LookupError(`INSPIRE answered ${res.status}`);
      const data = (await res.json()) as { hits: { hits: { metadata: InspireHit }[] } };
      return data.hits.hits.map((h) => h.metadata);
    });
  }
  const fromInspire = (hit: InspireHit | undefined): LookupResult | null =>
    hit?.arxiv_eprints?.[0] ? { arxivId: hit.arxiv_eprints[0].value, title: hit.titles?.[0]?.title && stripTags(hit.titles[0].title) } : null;

  function arxivQuery(params: string): Promise<string> {
    return arxivQueue(async () => {
      const res = await env.fetch(`https://export.arxiv.org/api/query?${params}`);
      if (!res.ok) throw new LookupError(`arXiv API answered ${res.status}`);
      return res.text();
    });
  }

  function resolveTitle(title: string, year: number | null): Promise<LookupResult> {
    if (env.arxivApi === false) return resolveTitleInspire(title, year);
    return cached(`title:${normalize(title)}:${year ?? ""}`, async () => {
      // arXiv drops stop words from its index, so a ti:for term matches nothing.
      // Numbers ("100,000+") rarely survive arXiv's title tokenizer either.
      const words = normalize(title)
        .split(" ")
        .filter((w) => w.length > 2 && !STOP_WORDS.has(w) && !/\d/.test(w))
        .slice(0, 12);
      if (words.length === 0) return { arxivId: null };
      const xml = await arxivQuery(`search_query=${words.map((w) => `ti:${w}`).join("+AND+")}&max_results=5`);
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

  /** Title search in INSPIRE, for when the arXiv API is out of reach. */
  function resolveTitleInspire(title: string, year: number | null): Promise<LookupResult> {
    return cached(`title-inspire:${normalize(title)}:${year ?? ""}`, async () => {
      const words = normalize(title).split(" ").filter((w) => w.length > 2 && !STOP_WORDS.has(w)).slice(0, 12);
      if (!words.length) return { arxivId: null };
      const hits = await inspireSearch(words.map((w) => `t ${w}`).join(" and "), 5);
      let best: { hit: InspireHit; score: number } | null = null;
      for (const hit of hits) {
        const found = hit.titles?.[0]?.title;
        if (!found || !hit.arxiv_eprints?.[0]) continue;
        if (year && Number(hit.preprint_date?.slice(0, 4)) > year + 1) continue;
        const score = titleMatch(title, found);
        if (!best || score > best.score) best = { hit, score };
      }
      return best && best.score >= 0.9 ? fromInspire(best.hit)! : { arxivId: null };
    });
  }

  // The ADS link gateway redirects a bibcode to its arXiv page if it has one,
  // to the publisher if it exists without one, and answers 404 otherwise.
  function adsEprint(bibcode: string): Promise<{ arxivId: string | null; exists: boolean }> {
    const url = `https://ui.adsabs.harvard.edu/link_gateway/${encodeURIComponent(bibcode)}/EPRINT_HTML`;
    return adsQueue(async () => {
      const { status, location } = await env.probeRedirect(url);
      if (status >= 300 && status < 400) {
        return { arxivId: /arxiv\.org\/abs\/(.+?)(?:v\d+)?$/.exec(location ?? "")?.[1] ?? null, exists: true };
      }
      if (status === 404) return { arxivId: null, exists: false };
      throw new LookupError(`ADS answered ${status}`);
    });
  }

  function resolveJournal(
    journal: string,
    volume: string,
    page: string,
    year: number | null,
    bibcodes: string[],
    surname: string | null,
  ): Promise<LookupResult> {
    // "journal2": results carry bibcodes that exist without an eprint.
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
      // Unable to ask ADS (a web page): offer the likeliest bibcode, unchecked.
      if (env.adsGateway === false) return bibcodes[0] ? { arxivId: null, bibcode: bibcodes[0] } : { arxivId: null };
      for (const bibcode of bibcodes.slice(0, 3)) {
        const { arxivId, exists } = await adsEprint(bibcode);
        // A bibcode that exists without an eprint still gives an ADS page to link to.
        if (exists) return { arxivId, bibcode };
      }
      return { arxivId: null };
    });
  }

  async function resolveDoi(doi: string): Promise<LookupResult> {
    const key = doi.toLowerCase();
    const inspire = await cached(`doi-inspire:${key}`, async () => fromInspire((await inspireSearch(`doi ${doi}`))[0]) ?? { arxivId: null });
    if (inspire.arxivId) return inspire;
    try {
      return await cached(`doi-s2:${key}`, async () => {
        const res = await env.fetch(`https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=title,externalIds`);
        if (res.status === 404) return { arxivId: null };
        // 429 is common without an API key: not cached, and not an error to
        // the caller since INSPIRE already answered.
        if (!res.ok) throw new LookupError(`Semantic Scholar answered ${res.status}`);
        const data = (await res.json()) as { title?: string; externalIds?: { ArXiv?: string } };
        return { arxivId: data.externalIds?.ArXiv ?? null, title: data.title };
      });
    } catch {
      return { arxivId: null };
    }
  }

  /** Title, authors, abstract, year and citations of an arXiv paper. */
  function paperInfo(id: string): Promise<PaperInfo> {
    const bare = id.replace(/v\d+$/, "");
    return cached(`paper:${bare}`, async () => {
      const hit = (await inspireSearch(`arxiv:${bare}`, 1))[0];
      if (hit?.titles?.[0]) {
        const pub = hit.publication_info?.find((p) => p.journal_title);
        const collaboration = hit.collaborations?.[0]?.value;
        const first = hit.first_author?.full_name;
        return {
          arxivId: bare,
          title: stripTags(hit.titles[0].title),
          authors: collaboration ? [`${collaboration} Collaboration`] : first ? [first] : [],
          authorCount: hit.author_count ?? 0,
          abstract: (hit.abstracts?.find((a) => a.source === "arXiv") ?? hit.abstracts?.[0])?.value ?? null,
          year: pub?.year ?? (Number(hit.preprint_date?.slice(0, 4)) || null),
          journal: pub ? `${pub.journal_title} ${pub.journal_volume ?? ""}${pub.artid || pub.page_start ? `, ${pub.artid ?? pub.page_start}` : ""}`.trim() : null,
          citations: hit.citation_count ?? null,
          inspireId: hit.control_number ?? null,
        };
      }
      // Not in INSPIRE (most of computer science, much of astronomy): arXiv,
      // or Semantic Scholar when arXiv's API is out of reach.
      if (env.arxivApi === false) return semanticScholarInfo(bare);
      const xml = await arxivQuery(`id_list=${encodeURIComponent(bare)}`);
      const entry = xml.split("<entry>")[1] ?? "";
      const tag = (name: string) => new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(entry)?.[1]?.replace(/\s+/g, " ").trim() ?? null;
      const authors = [...entry.matchAll(/<author>\s*<name>([^<]+)<\/name>/g)].map((m) => m[1].trim());
      return {
        arxivId: bare,
        title: tag("title"),
        authors: authors.slice(0, 1),
        authorCount: authors.length,
        abstract: tag("summary"),
        year: Number(tag("published")?.slice(0, 4)) || null,
        journal: tag("arxiv:journal_ref"),
        citations: null,
        inspireId: null,
      };
    });
  }

  /** BibTeX for an arXiv paper: INSPIRE's when it has the paper, else built from arXiv's record. */
  function bibtex(id: string): Promise<string> {
    const bare = id.replace(/v\d+$/, "");
    return cached(`bibtex:${bare}`, async () => {
      const text = await inspireQueue(async () => {
        const res = await env.fetch(`https://inspirehep.net/api/literature?q=${encodeURIComponent(`arxiv:${bare}`)}&format=bibtex&size=1`);
        return res.ok ? res.text() : "";
      });
      if (text.trim().startsWith("@")) return text.trim();
      const info = await paperInfo(bare);
      const surname = (info.authors[0] ?? "Unknown").split(/[\s,]+/).filter(Boolean).pop() ?? "Unknown";
      const key = `${surname.replace(/[^A-Za-z]/g, "")}:${info.year ?? ""}`;
      return [
        `@article{${key},`,
        `    author = "${info.authors[0] ?? ""}${info.authorCount > 1 ? " and others" : ""}",`,
        `    title = "{${info.title ?? ""}}",`,
        `    eprint = "${bare}",`,
        `    archivePrefix = "arXiv",`,
        info.year ? `    year = "${info.year}"` : "",
        "}",
      ]
        .filter(Boolean)
        .join("\n");
    });
  }

  /** The lookups references need, by the names the client uses. */
  function resolve(kind: string, params: Record<string, string>): Promise<LookupResult> {
    const year = Number(params.y ?? params.year) || null;
    if (kind === "title") return resolveTitle(params.q ?? "", year);
    if (kind === "doi") return resolveDoi(params.doi ?? "");
    if (kind === "journal") {
      const { j, v, p } = params;
      if (!j || !v || !p) throw new LookupError("j, v and p are required");
      const bibcodes = (params.b ?? "").split(",").filter((b) => /^\d{4}.{14}[A-Z]$/.test(b));
      return resolveJournal(j, v, p, year, bibcodes, params.s ? normalizeName(params.s) : null);
    }
    throw new LookupError(`unknown lookup: ${kind}`);
  }

  async function semanticScholarInfo(bare: string): Promise<PaperInfo> {
    const res = await env.fetch(
      `https://api.semanticscholar.org/graph/v1/paper/arXiv:${encodeURIComponent(bare)}?fields=title,authors,abstract,year,venue,citationCount`,
    );
    if (!res.ok) throw new LookupError(`Semantic Scholar answered ${res.status}`);
    const d = (await res.json()) as { title?: string; authors?: { name: string }[]; abstract?: string; year?: number; venue?: string; citationCount?: number };
    return {
      arxivId: bare,
      title: d.title ?? null,
      authors: (d.authors ?? []).slice(0, 1).map((a) => a.name),
      authorCount: d.authors?.length ?? 0,
      abstract: d.abstract ?? null,
      year: d.year ?? null,
      journal: d.venue || null,
      citations: d.citationCount ?? null,
      inspireId: null,
    };
  }

  const LISTING_FIELDS = "arxiv_eprints,titles,abstracts,authors.full_name,author_count,preprint_date,publication_info,collaborations";

  /** INSPIRE records as listing entries (authors turned "First Last"). */
  function listedFromInspire(hit: InspireHit): ListedPaper | null {
    const eprint = hit.arxiv_eprints?.[0];
    if (!eprint || !hit.titles?.[0]) return null;
    const pub = hit.publication_info?.find((p) => p.journal_title);
    const date = hit.preprint_date ?? "";
    return {
      arxivId: eprint.value,
      title: stripTags(hit.titles[0].title),
      authors: (hit.authors ?? []).map((a) => a.full_name.replace(/^([^,]+),\s*(.+)$/, "$2 $1")),
      abstract: (hit.abstracts?.find((a) => a.source === "arXiv") ?? hit.abstracts?.[0])?.value ?? "",
      published: date,
      updated: date,
      primary: eprint.categories?.[0] ?? "",
      categories: eprint.categories ?? [],
      comment: null,
      journal: pub ? `${pub.journal_title} ${pub.journal_volume ?? ""}${pub.artid || pub.page_start ? `, ${pub.artid ?? pub.page_start}` : ""}`.trim() : null,
    };
  }

  async function inspireListing(query: string, size: number): Promise<ListedPaper[]> {
    return (await inspireQuery(query, size, 0, "mostrecent")).papers.sort((a, b) => b.arxivId.localeCompare(a.arxivId));
  }

  /** INSPIRE records as listing entries (those on arXiv), and how many match in all. */
  async function inspireQuery(query: string, size: number, page: number, sort: "mostrecent" | "mostrelevant") {
    const url = `https://inspirehep.net/api/literature?sort=${sort}&size=${size}&page=${page + 1}&fields=${LISTING_FIELDS}&q=${encodeURIComponent(query)}`;
    return inspireQueue(async () => {
      const res = await env.fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new LookupError(`INSPIRE answered ${res.status}`);
      const data = (await res.json()) as { hits: { total: number; hits: { metadata: InspireHit }[] } };
      return {
        total: data.hits.total,
        papers: data.hits.hits.map((h) => listedFromInspire(h.metadata)).filter((p): p is ListedPaper => p !== null),
      };
    });
  }

  /**
   * Search: an arXiv id, INSPIRE's own syntax ("a Riess", "t hubble
   * tension", "refersto:…"), or plain words; most relevant first, 25 a
   * page. Only papers on arXiv come back (cards need an id).
   */
  async function search(text: string, page = 0): Promise<{ total: number; papers: ListedPaper[] }> {
    const q = text.trim();
    const id = /^(?:arxiv:)?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?$/i.exec(q)?.[1];
    const query = id ? `arxiv:${id}` : /^author:\s*/i.test(q) ? `a ${q.replace(/^author:\s*/i, "")}` : q;
    return inspireQuery(query, 25, page, "mostrelevant");
  }

  /**
   * The newest submissions in an arXiv category (cross-lists included),
   * newest first. Not cached: listings change daily.
   */
  async function listing(category: string, start = 0, max = 100): Promise<ListedPaper[]> {
    if (env.arxivApi === false) {
      // INSPIRE holds astro-ph.CO, hep-* and gr-qc whole: the last week's.
      const since = new Date(Date.now() - 7 * 86400e3).toISOString().slice(0, 10);
      return inspireListing(`arxiv_eprints.categories:${category} and de >= ${since}`, Math.min(250, start + max));
    }
    const xml = await arxivQuery(
      `search_query=cat:${encodeURIComponent(category)}&sortBy=submittedDate&sortOrder=descending&start=${start}&max_results=${max}`,
    );
    return parseAtom(xml);
  }

  /** Listing records of given papers (for saving one, or syncing). */
  async function papers(ids: string[]): Promise<ListedPaper[]> {
    if (!ids.length) return [];
    if (env.arxivApi === false) return inspireListing(ids.map((id) => `arxiv:${id}`).join(" or "), ids.length);
    const xml = await arxivQuery(`id_list=${ids.map(encodeURIComponent).join(",")}&max_results=${ids.length}`);
    return parseAtom(xml);
  }

  /**
   * Recent papers (since the ISO date) citing any of the given arXiv papers,
   * from INSPIRE: their arXiv ids. Not cached: new ones appear daily.
   * (INSPIRE's "refersto:arxiv:…" matches nearly everything; its record
   * ids are asked for first, and "refersto:recid:…" used.)
   */
  async function citing(ids: string[], since: string): Promise<string[]> {
    const out = new Set<string>();
    const query = async (q: string, fields: string) => {
      const url = `https://inspirehep.net/api/literature?size=250&fields=${fields}&q=${encodeURIComponent(q)}`;
      return inspireQueue(async () => {
        const res = await env.fetch(url, { headers: { Accept: "application/json" } });
        if (!res.ok) throw new LookupError(`INSPIRE answered ${res.status}`);
        return ((await res.json()) as { hits: { total: number; hits: { metadata: InspireHit }[] } }).hits;
      });
    };
    for (let i = 0; i < ids.length; i += 20) {
      const records = await query(ids.slice(i, i + 20).map((id) => `arxiv:${id}`).join(" or "), "control_number");
      const recids = records.hits.map((h) => h.metadata.control_number).filter((n): n is number => typeof n === "number");
      if (!recids.length) continue;
      const found = await query(`(${recids.map((r) => `refersto:recid:${r}`).join(" or ")}) and de >= ${since}`, "arxiv_eprints");
      // A query INSPIRE did not understand matches everything: no answer.
      if (found.total > 1000) continue;
      for (const h of found.hits) for (const e of h.metadata.arxiv_eprints ?? []) out.add(e.value);
    }
    return [...out];
  }

  /**
   * Papers citing an arXiv paper, newest first, `page` from 0 (25 a page):
   * from INSPIRE by record id, else from Semantic Scholar.
   */
  async function citedBy(arxivId: string, page = 0): Promise<CitedBy> {
    const bare = arxivId.replace(/v\d+$/, "");
    const size = 25;
    const record = (await inspireSearch(`arxiv:${bare}`, 1))[0];
    if (record?.control_number) {
      const url = `https://inspirehep.net/api/literature?sort=mostrecent&size=${size}&page=${page + 1}&fields=titles,first_author,author_count,collaborations,arxiv_eprints,citation_count,preprint_date,publication_info&q=${encodeURIComponent(`refersto:recid:${record.control_number}`)}`;
      const data = await inspireQueue(async () => {
        const res = await env.fetch(url, { headers: { Accept: "application/json" } });
        if (!res.ok) throw new LookupError(`INSPIRE answered ${res.status}`);
        return ((await res.json()) as { hits: { total: number; hits: { metadata: InspireHit }[] } }).hits;
      });
      return {
        total: data.total,
        source: "INSPIRE",
        papers: data.hits.map(({ metadata: h }) => {
          const pub = h.publication_info?.find((p) => p.journal_title);
          const collaboration = h.collaborations?.[0]?.value;
          return {
            arxivId: h.arxiv_eprints?.[0]?.value ?? null,
            title: stripTags(h.titles?.[0]?.title ?? ""),
            firstAuthor: collaboration ? `${collaboration} Collaboration` : (h.first_author?.full_name ?? ""),
            authorCount: h.author_count ?? 0,
            year: pub?.year ?? (Number(h.preprint_date?.slice(0, 4)) || null),
            citations: h.citation_count ?? null,
            journal: pub ? `${pub.journal_title} ${pub.journal_volume ?? ""}`.trim() : null,
          };
        }),
      };
    }
    const res = await env.fetch(
      `https://api.semanticscholar.org/graph/v1/paper/arXiv:${encodeURIComponent(bare)}/citations?fields=title,authors,year,citationCount,externalIds,venue&limit=${size}&offset=${page * size}`,
    );
    if (!res.ok) throw new LookupError(`Semantic Scholar answered ${res.status}`);
    const d = (await res.json()) as {
      data: { citingPaper: { title?: string; authors?: { name: string }[]; year?: number; citationCount?: number; externalIds?: { ArXiv?: string }; venue?: string } }[];
    };
    return {
      total: null,
      source: "Semantic Scholar",
      papers: d.data.map(({ citingPaper: c }) => ({
        arxivId: c.externalIds?.ArXiv ?? null,
        title: c.title ?? "",
        firstAuthor: c.authors?.[0]?.name ?? "",
        authorCount: c.authors?.length ?? 0,
        year: c.year ?? null,
        citations: c.citationCount ?? null,
        journal: c.venue || null,
      })),
    };
  }

  /**
   * The latest version and journal reference of papers, given the version
   * already known (0: none). Versions from the arXiv API where it can be
   * called; else by asking arXiv whether the next version's PDF exists (its
   * PDF links are open to web pages). Journals from INSPIRE.
   */
  async function updates(items: { arxivId: string; version: number }[]): Promise<PaperUpdate[]> {
    const ids = items.map((i) => i.arxivId.replace(/v\d+$/, ""));
    const version = new Map<string, number | null>();
    if (env.arxivApi !== false) {
      for (let i = 0; i < ids.length; i += 100) {
        const xml = await arxivQuery(`id_list=${ids.slice(i, i + 100).join(",")}&max_results=100`);
        for (const m of xml.matchAll(/<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)v(\d+)<\/id>/g)) version.set(m[1], Number(m[2]));
      }
    } else {
      for (const [i, id] of ids.entries()) {
        let v = Math.max(1, items[i].version);
        for (;;) {
          const exists = await pdfProbeQueue(async () => {
            try {
              return (await env.fetch(`https://arxiv.org/pdf/${id}v${v + 1}`, { method: "HEAD" })).ok;
            } catch {
              return false; // (a missing version answers without CORS headers: a failed fetch)
            }
          });
          if (!exists) break;
          v++;
        }
        version.set(id, v);
      }
    }
    const journal = new Map<string, string | null>();
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const { papers } = await inspireQuery(chunk.map((id) => `arxiv:${id}`).join(" or "), chunk.length, 0, "mostrecent");
      for (const p of papers) journal.set(p.arxivId, p.journal);
    }
    return ids.map((id) => ({ arxivId: id, version: version.get(id) ?? null, journal: journal.get(id) ?? null }));
  }

  return { resolve, paperInfo, bibtex, listing, papers, citing, citedBy, search, updates };
}

export type Lookup = ReturnType<typeof createLookup>;

/** Lower case, no diacritics, for comparing surnames. */
function normalizeName(name: string) {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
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
export function titleMatch(cited: string, found: string) {
  const a = normalize(cited);
  const b = normalize(found);
  if (a === b) return 1;
  if (b.startsWith(`${a} `) && a.split(" ").length >= 3) return 0.9;
  const ta = new Set(a.split(" "));
  const tb = new Set(b.split(" "));
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return (2 * common) / (ta.size + tb.size || 1);
}

/** Entries of an arXiv API (Atom) answer. */
export function parseAtom(xml: string): ListedPaper[] {
  const out: ListedPaper[] = [];
  for (const entry of xml.split("<entry>").slice(1)) {
    const tag = (name: string) => {
      const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(entry);
      return m ? decodeXml(m[1].replace(/\s+/g, " ").trim()) : null;
    };
    const id = /<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)(?:v\d+)?<\/id>/.exec(entry)?.[1];
    if (!id) continue;
    out.push({
      arxivId: id,
      title: tag("title") ?? "",
      authors: [...entry.matchAll(/<author>\s*<name>([^<]+)<\/name>/g)].map((m) => decodeXml(m[1].trim())),
      abstract: tag("summary") ?? "",
      published: tag("published") ?? "",
      updated: tag("updated") ?? "",
      primary: /<arxiv:primary_category[^>]*term="([^"]+)"/.exec(entry)?.[1] ?? "",
      categories: [...entry.matchAll(/<category[^>]*term="([^"]+)"/g)].map((m) => m[1]),
      comment: tag("arxiv:comment"),
      journal: tag("arxiv:journal_ref"),
    });
  }
  return out;
}

function decodeXml(s: string) {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[\da-f]+);/gi, (m, e: string) => {
    const named: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
    if (e[0] !== "#") return named[e.toLowerCase()] ?? m;
    return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
}

/** INSPIRE titles can hold MathML or HTML ("<math>…<mi>f</mi>…</math>"): their text is enough. */
export function stripTags(text: string): string {
  return text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}
