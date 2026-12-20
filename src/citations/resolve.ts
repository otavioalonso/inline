// Turns a bibliography entry into an arXiv id, cheapest evidence first:
// an explicit id in the text or a link, then a DOI lookup, then a title search.
import type { BibEntry } from "./bibliography";

export type Resolution =
  | { status: "found"; arxivId: string; via: "id" | "link" | "doi" | "title"; title?: string }
  | { status: "not-found"; tried: string[] }
  | { status: "error"; message: string; tried: string[] };

const OLD_ARCHIVES =
  "astro-ph|cond-mat|gr-qc|hep-ex|hep-lat|hep-ph|hep-th|math-ph|nlin|nucl-ex|nucl-th|physics|quant-ph|math|cs|q-bio|q-fin|stat|chao-dyn|solv-int|patt-sol|adap-org|comp-gas|cmp-lg|alg-geom|dg-ga|funct-an|q-alg|mtrl-th|supr-con|acc-phys|ao-sci|atom-ph|bayes-an|chem-ph|plasm-ph";
const OLD_ID = new RegExp(`\\b((?:${OLD_ARCHIVES})(?:\\.[A-Z]{2})?/\\d{7})(?:v\\d+)?\\b`);
const NEW_ID_PREFIXED = /(?:arxiv\s*[:.]?\s*|arxiv\.org\/(?:abs|pdf)\/|\babs\/)(\d{4}\.\d{4,5})(?:v\d+)?/i;
const NEW_ID_BARE = /\b(\d{4}\.\d{4,5})(?:v\d+)?\b/;
const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+)/;

export function findArxivId(text: string): string | null {
  const prefixed = NEW_ID_PREFIXED.exec(text)?.[1];
  if (prefixed) return prefixed;
  const old = OLD_ID.exec(text)?.[1];
  if (old) return old;
  // A bare yymm.nnnnn only counts when the entry mentions arXiv or CoRR.
  if (/arxiv|corr/i.test(text)) return validMonth(NEW_ID_BARE.exec(text)?.[1]);
  return null;
}

function validMonth(id: string | undefined) {
  if (!id) return null;
  const month = Number(id.slice(2, 4));
  return month >= 1 && month <= 12 ? id : null;
}

export function findArxivUrl(urls: string[]): string | null {
  for (const url of urls) {
    const m = /arxiv\.org\/(?:abs|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?$/i.exec(url);
    if (m) return m[1];
  }
  return null;
}

export function findDoi(text: string, urls: string[]): string | null {
  for (const url of urls) {
    const m = /doi\.org\/(10\.\d{4,9}\/.+)$/i.exec(url);
    if (m) return decodeURIComponent(m[1]);
  }
  return DOI.exec(text)?.[1].replace(/[.,;)\]]+$/, "") ?? null;
}

// Author lists, for stripping them off the front of an entry.
const NAME = String.raw`\p{Lu}[\p{L}'’´¨˛-]*`;
const INITIALS = String.raw`(?:\p{Lu}\.\s?-?)+`;
const SEP = String.raw`(?:\s*[,;]\s*(?:and\s+|&\s*)?|\s+and\s+|\s*&\s*)`;
const ET_AL = String.raw`(?:,?\s*et\s+al\.?)?`;
const AUTHOR_LISTS = [
  // Inverted: "Hu, B., Zhao, C., and Liu, B." / "Hebb, D." / "Ozumi, M.; Tononi, G."
  new RegExp(String.raw`^(?:${NAME}(?:\s${NAME})*,\s*${INITIALS}${SEP}?)+${ET_AL}\s*`, "u"),
  // Initials first: "D. P. Kingma and J. Ba." / "D.M. Priest and M. Shrader,"
  new RegExp(String.raw`^(?:${INITIALS}\s?${NAME}${SEP})*${INITIALS}\s?${NAME}${ET_AL}\s*[.,]\s+`, "u"),
  // Initials after the surname: "Tononi G." / "Vityaev E.E., Martynovich V.V."
  new RegExp(String.raw`^(?:${NAME}\s+${INITIALS}${SEP}?)+${ET_AL}\s*`, "u"),
];

/** Where a title ends: a sentence end (not after an initial), or a comma before venue, volume or year. */
const TITLE_END = new RegExp(
  String.raw`(?<!(?:^|[\s.~-])\p{Lu})(?<!\bal)\.\s+|(?<=[?!])\s+|,\s+(?=(?:In\s|in\s|Proc|IEEE|Phys|J\.|Journal|Trans|vol|pp|arXiv|\d))`,
  "u",
);

/**
 * Guesses the title of an entry: a quoted title if there is one, else the
 * text after the author list (and any year), up to the end of the sentence.
 */
export function guessTitle(text: string): string | null {
  const quoted = /[“"‘]([^”"’]{12,300})[”"’]/.exec(text)?.[1];
  if (quoted) return quoted.replace(/[,.]$/, "");

  let t = text.trim();
  if (t.includes("//")) t = t.slice(0, t.indexOf("//")).trim(); // "Authors Title // Venue"
  let rest: string | null = null;
  for (const authors of AUTHOR_LISTS) {
    const m = authors.exec(t);
    if (m && m[0].trim().length > 2) {
      rest = t.slice(m[0].length);
      break;
    }
  }
  // Full names: "Sepp Hochreiter and Jürgen Schmidhuber. Long short-term memory."
  if (rest === null) rest = t.split(TITLE_END).slice(1).join(". ");
  // "Simpson, J. 1956, Physical Review, 104, 768": astronomy styles omit titles.
  if (/^\d{4}[a-z]?,\s/.test(rest)) return null;

  const title = rest
    .replace(/^\(?\d{4}[a-z]?\)?[.,]?\s*/, "") // year after the authors
    .split(TITLE_END)[0]
    .replace(/^In\s+/, "")
    .replace(/[.,]$/, "")
    .replace(/,\s*\d+$/, "")
    .trim();
  return title.split(/\s+/).length >= 2 && /\p{L}/u.test(title) ? title : null;
}

/** The publication year of an entry: its last plausible 4-digit year. */
export function findYear(text: string): number | null {
  const years = [...text.matchAll(/\b(19[5-9]\d|20\d\d)[a-z]?\b/g)].map((m) => Number(m[1]));
  return years.length ? years[years.length - 1] : null;
}

export async function resolveEntry(entry: BibEntry): Promise<Resolution> {
  const fromText = findArxivId(entry.text);
  if (fromText) return { status: "found", arxivId: fromText, via: "id" };
  const fromUrl = findArxivUrl(entry.urls);
  if (fromUrl) return { status: "found", arxivId: fromUrl, via: "link" };

  const tried: string[] = [];
  let failure: string | null = null;
  const year = findYear(entry.text);
  const lookup = async (kind: "doi" | "title", value: string) => {
    tried.push(`${kind} “${value}”`);
    const query = new URLSearchParams(kind === "doi" ? { doi: value } : { q: value });
    if (kind === "title" && year) query.set("year", String(year));
    const res = await fetch(`${import.meta.env.BASE_URL}api/resolve/${kind}?${query}`);
    const body = (await res.json()) as { arxivId?: string | null; title?: string; error?: string };
    if (!res.ok || body.error) {
      failure = body.error ?? `HTTP ${res.status}`;
      return null;
    }
    return body.arxivId ? { arxivId: body.arxivId, title: body.title } : null;
  };

  const doi = findDoi(entry.text, entry.urls);
  if (doi) {
    const hit = await lookup("doi", doi);
    if (hit) return { status: "found", via: "doi", ...hit };
  }
  const title = guessTitle(entry.text);
  if (title) {
    const hit = await lookup("title", title);
    if (hit) return { status: "found", via: "title", ...hit };
  }
  return failure ? { status: "error", message: failure, tried } : { status: "not-found", tried };
}
