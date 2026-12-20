// Turns a bibliography entry into an arXiv id, cheapest evidence first:
// an explicit id in the text or a link, then a DOI lookup, then a title search.
import type { BibEntry } from "./bibliography";
import { adsBibcode, findJournalRef } from "./journal";
import { firstSurname } from "./references";

export type Resolution =
  | { status: "found"; arxivId: string; via: "id" | "link" | "doi" | "journal" | "title"; title?: string; bibcode?: string }
  | { status: "not-found"; tried: string[]; bibcode?: string }
  | { status: "error"; message: string; tried: string[]; bibcode?: string };

const OLD_ARCHIVES =
  "astro-ph|cond-mat|gr-qc|hep-ex|hep-lat|hep-ph|hep-th|math-ph|nlin|nucl-ex|nucl-th|physics|quant-ph|math|cs|q-bio|q-fin|stat|chao-dyn|solv-int|patt-sol|adap-org|comp-gas|cmp-lg|alg-geom|dg-ga|funct-an|q-alg|mtrl-th|supr-con|acc-phys|ao-sci|atom-ph|bayes-an|chem-ph|plasm-ph";
const OLD_ID = new RegExp(`\\b((?:${OLD_ARCHIVES})(?:\\.[A-Z]{2})?/\\d{7})(?:v\\d+)?\\b`);
const NEW_ID_PREFIXED = /(?:arxiv\s*[:.]?\s*|arxiv\.org\/(?:abs|pdf)\/|\babs\/)(\d{4}\.\d{4,5})(?:v\d+)?/i;
const NEW_ID_BARE = /(?<![\d.])(\d{4}\.\d{4,5})(?:v\d+)?(?![\d.]\d)/g;
const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+)/;

export function findArxivId(text: string): string | null {
  const prefixed = NEW_ID_PREFIXED.exec(text)?.[1];
  if (prefixed) return prefixed;
  const old = OLD_ID.exec(text)?.[1];
  if (old) return old;
  // Bare ids, as revtex and JHEP-style bibliographies print them
  // ("…(2015), 1411.5375." / "[1007.2961]"), when they are valid for their date.
  for (const m of text.matchAll(NEW_ID_BARE)) if (isValidNewId(m[1])) return m[1];
  return null;
}

/**
 * Whether yymm.nnnn(n) can be a real arXiv id: month 01–12, from April 2007
 * to now, four digits after the dot before 2015 and five from then on.
 */
export function isValidNewId(id: string, now = new Date()) {
  const [yymm, number] = id.split(".");
  const year = 2000 + Number(yymm.slice(0, 2));
  const month = Number(yymm.slice(2));
  if (month < 1 || month > 12 || year * 12 + month < 2007 * 12 + 4) return false;
  if (year * 12 + month > now.getUTCFullYear() * 12 + now.getUTCMonth() + 1) return false;
  return number.length === (year >= 2015 ? 5 : 4);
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

/** The first plausible 4-digit year: the publication year in author-year styles. */
export function findFirstYear(text: string): number | null {
  const m = /\b(19[5-9]\d|20\d\d)[a-z]?\b/.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * Initials an ADS bibcode may end with, most likely first: the first
 * author's surname, a leading particle ("de Bernardis" is filed under D),
 * a named collaboration ("Planck Collaboration", "(Planck)").
 */
export function authorInitials(text: string): string[] {
  const out: string[] = [];
  const add = (s: string | undefined) => {
    const c = s?.normalize("NFD").charAt(0).toUpperCase();
    if (c && /[A-Z]/.test(c) && !out.includes(c)) out.push(c);
  };
  const collaboration = /\b(\p{Lu}[\p{L}-]+)\s+Collaboration\b|\((\p{Lu}[\p{L}-]+)(?:\s+Collaboration)?\)/u.exec(text);
  if (/^\s*\p{Lu}[\p{L}-]+\s+Collaboration/u.test(text)) add(collaboration?.[1]);
  add(firstSurname(text));
  add(/^\s*(van|von|de|der|den|di|da|le|la|du)\s/i.exec(text)?.[1]);
  add(collaboration?.[1] ?? collaboration?.[2]);
  return out;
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
  // Whether any service answered: a lookup that some service answered "no"
  // to is "not found", not an error, whatever the others did.
  let answered = false;
  // An ADS bibcode confirmed to exist, for linking even without an arXiv version.
  let bibcode: string | undefined;
  const year = findYear(entry.text);
  const lookup = async (kind: "doi" | "journal" | "title", label: string, params: Record<string, string>) => {
    tried.push(`${kind} “${label}”`);
    const res = await fetch(`${import.meta.env.BASE_URL}api/resolve/${kind}?${new URLSearchParams(params)}`);
    const body = (await res.json()) as { arxivId?: string | null; title?: string; bibcode?: string; error?: string };
    if (!res.ok || body.error) {
      failure = body.error ?? `HTTP ${res.status}`;
      return null;
    }
    answered = true;
    bibcode ??= body.bibcode;
    return body.arxivId ? { arxivId: body.arxivId, title: body.title, bibcode: body.bibcode } : null;
  };

  const doi = findDoi(entry.text, entry.urls);
  if (doi) {
    const hit = await lookup("doi", doi, { doi });
    if (hit) return { status: "found", via: "doi", ...hit };
  }
  // Astronomy references usually have no title, only journal, volume, page.
  const ref = findJournalRef(entry.text);
  if (ref) {
    const params: Record<string, string> = { j: ref.journal, v: ref.volume, p: ref.page };
    const surname = firstSurname(entry.text);
    if (surname) params.s = surname;
    const refYear = ref.year ?? findFirstYear(entry.text);
    if (refYear) {
      params.y = String(refYear);
      const bibcodes = authorInitials(entry.text)
        .map((initial) => adsBibcode(ref, refYear, initial))
        .filter((b): b is string => !!b);
      if (bibcodes.length) params.b = bibcodes.join(",");
    }
    const hit = await lookup("journal", `${ref.journal} ${ref.volume}, ${ref.page}`, params);
    if (hit) return { status: "found", via: "journal", ...hit };
  }
  const title = guessTitle(entry.text);
  if (title) {
    const hit = await lookup("title", title, year ? { q: title, year: String(year) } : { q: title });
    if (hit) return { status: "found", via: "title", ...hit };
  }
  return failure && !answered ? { status: "error", message: failure, tried, bibcode } : { status: "not-found", tried, bibcode };
}
