// Finding the passage of a cited paper that a citation refers to: the
// sentence around the citation is matched against the cited paper's text,
// in overlapping windows of a few lines, weighting the terms that are rare
// in that paper (numbers, symbols, jargon) the most.
import type { Line, PageLayout } from "./layout";

export interface Passage {
  pageIndex: number;
  lines: Line[];
  text: string;
}

export interface PassageMatch {
  passage: Passage;
  score: number;
  /** The shared terms, best first, for showing why. */
  terms: string[];
}

const ABBREVIATION = /(?:\bal|\be\.g|\bi\.e|\bcf|\bvs|\bFigs?|\bEqs?|\bSecs?|\bRefs?|\bTab|\bNo|\b\p{Lu})\.$/u;

/**
 * Removes author–year citations ("Riess et al. 2019a", "Chen & Ratra
 * (2011)", "hereafter R19"): names of other papers, not words of the claim.
 */
export function stripCitations(text: string): string {
  const name = "\\p{Lu}[\\p{L}'’´`-]+";
  const cite = new RegExp(
    `(?:${name}(?:\\s+(?:et\\s+al\\.?|(?:&|and)\\s+${name}))?(?:\\s+Collaboration)?,?\\s*\\(?(?:19|20)\\d\\d[a-z]?\\)?)|hereafter\\s+\\S+`,
    "gu",
  );
  return text.replace(cite, " ").replace(/\(\s*[;,]?\s*\)/g, " ").replace(/\s{2,}/g, " ");
}

/** Lines per window, and the step between windows. */
const WINDOW = 3;
const STEP = 2;

const STOP = new Set(
  `the and for with that this from are was were been have has had not but its our their they them than then there these those which while where when what who whom into onto over under also such both each other more most less least many much some any all can may might could would should will shall one two three four five six seven eight nine ten first second third using used use uses based between within without about above below after before during through however therefore thus hence since because although though here well very only same different new previous recent recently show shows shown find found finding obtain obtained result results paper work study studies analysis data model models method methods approach value values case cases due given give gives see e.g i.e etc et al fig figs figure figures table tables section sections eq eqs equation equations appendix ref refs reference references value large small high low higher lower larger smaller respectively similar similarly consistent order following follow follows also`.split(
    /\s+/,
  ),
);

/**
 * Weighted terms of a text: words (lower case, no stop words), decimal
 * numbers ("67.4", worth more: they are the most telling), symbols (Greek
 * letters), and pairs of neighbouring words.
 */
export function terms(text: string, exclude: Set<string> = new Set()): Map<string, number> {
  const out = new Map<string, number>();
  const add = (t: string, w: number) => {
    if (!exclude.has(t)) out.set(t, Math.max(out.get(t) ?? 0, w));
  };
  const norm = text.normalize("NFKC").replace(/[−–]/g, "-").replace(/-\s*\n\s*/g, "").toLowerCase();
  let prev: string | null = null;
  for (const m of norm.matchAll(/\d+(?:\.\d+)?|[\p{L}][\p{L}\p{N}]*/gu)) {
    const tok = m[0];
    if (/^\d/.test(tok)) {
      prev = null;
      // Years are about citations, single digits about everything.
      if (/^(1[89]|20)\d\d$/.test(tok) || /^\d$/.test(tok)) continue;
      add(tok, tok.includes(".") ? 2.2 : 1.2);
      continue;
    }
    const greek = /^[\u0370-\u03ff]$/u.test(tok);
    if ((tok.length < 3 && !greek && !/^[a-z]\d$/.test(tok)) || STOP.has(tok)) {
      prev = null;
      continue;
    }
    add(tok, greek ? 1.3 : 1);
    if (prev) add(`${prev} ${tok}`, 1.6);
    prev = tok;
  }
  return out;
}

/**
 * The cited paper's passages: windows of lines in reading order, page by
 * page, leaving out the reference list (`skip` says whether a line is in it).
 */
export function passages(layouts: PageLayout[], skip: (line: Line) => boolean = () => false): Passage[] {
  const out: Passage[] = [];
  for (const layout of layouts) {
    const lines = layout.lines.filter((l) => !skip(l) && l.text.trim().length > 0);
    for (let i = 0; i < lines.length; i += STEP) {
      const window = lines.slice(i, i + WINDOW);
      if (!window.length) break;
      out.push({ pageIndex: layout.pageIndex, lines: window, text: window.map((l) => l.text).join("\n") });
      if (i + WINDOW >= lines.length) break;
    }
  }
  return out;
}

/** Passages ranked by how well they match `query`, best first. */
export function rank(all: Passage[], query: Map<string, number>): PassageMatch[] {
  const docs = all.map((p) => terms(p.text));
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.keys()) if (query.has(t)) df.set(t, (df.get(t) ?? 0) + 1);
  const n = all.length;
  const idf = (t: string) => Math.log(1 + n / (df.get(t) ?? n));
  const out: PassageMatch[] = [];
  all.forEach((passage, i) => {
    const shared: [string, number][] = [];
    for (const [t, w] of query) if (docs[i].has(t)) shared.push([t, w * idf(t)]);
    if (!shared.length) return;
    shared.sort((a, b) => b[1] - a[1]);
    out.push({ passage, score: shared.reduce((s, [, v]) => s + v, 0), terms: shared.map(([t]) => t) });
  });
  return out.sort((a, b) => b.score - a.score);
}

/**
 * The matches worth jumping to: up to `max`, distinct (not overlapping the
 * page region of a better one), and only when the best one stands out;
 * otherwise none, and the paper opens at its start.
 */
export function confident(ranked: PassageMatch[], max = 3): PassageMatch[] {
  const best = ranked[0];
  if (!best) return [];
  if (globalThis.localStorage?.getItem("inline:debug")) console.debug("ranked", JSON.stringify(ranked.slice(0, 6).map((m) => [m.passage.pageIndex + 1, m.score.toFixed(1), m.terms.slice(0, 6)])));
  // Enough evidence: a high score (several rare shared terms), or a shared
  // decimal number, which is telling on its own; and clearly ahead of the
  // typical good passage. Thresholds from astro-ph citations: specific
  // matches score 25–100, generic ones ("cepheids observed") under 20.
  const number = best.terms.some((t) => /^\d+\.\d+$/.test(t));
  const fifth = ranked[Math.min(4, ranked.length - 1)].score;
  // A decimal number found in the best passage and in none of the next few
  // ("71.9") is decisive, however close the scores.
  const others = new Set(ranked.slice(1, 5).flatMap((m) => m.terms));
  const unique = best.terms.some((t) => /^\d+\.\d+$/.test(t) && !others.has(t));
  if (best.score < (number ? 12 : 20) || (!unique && ranked.length > 4 && best.score < fifth * 1.35)) return [];
  // The abstract matching nearly as well: the citation is to the paper's
  // main result, and the start of the paper shows it.
  if (best.passage.pageIndex > 0 && ranked.some((m) => m.passage.pageIndex === 0 && m.score >= best.score * 0.75)) return [];
  const out: PassageMatch[] = [];
  for (const m of ranked) {
    if (out.length >= max || m.score < best.score * 0.6) break;
    const overlaps = out.some((o) => o.passage.pageIndex === m.passage.pageIndex && o.passage.lines.some((l) => m.passage.lines.includes(l)));
    if (!overlaps) out.push(m);
  }
  return out;
}

export interface CitingContext {
  /** The clause leading up to the citation: what it most likely supports. */
  near: string;
  /** The rest of the sentence. */
  rest: string;
  /**
   * An illustrative citation: in a group of three or more, or after "e.g."
   * or "see". Such citations are to the work as a whole, not a passage.
   */
  general: boolean;
}

/**
 * The citing sentence around a citation at `rect` (PDF space): whether the
 * claim comes before the citation or after it, the sentence holds it.
 */
export function citingContext(layout: PageLayout, rect: number[]): CitingContext {
  const empty = { near: "", rest: "", general: false };
  const [x1, y1, x2, y2] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
  const lines = layout.lines;
  const at = lines.findIndex((l) => l.y >= y1 - l.size * 0.6 && l.y <= y2 + l.size * 0.2 && l.x1 >= x1 && l.x0 <= x2);
  if (at < 0) return empty;
  const window = lines.slice(Math.max(0, at - 3), at + 3);
  const before = lines.slice(Math.max(0, at - 3), at).map((l) => l.text).join(" ");
  const line = lines[at];
  // Where in its line the citation sits, by its x.
  const frac = Math.min(1, Math.max(0, ((x1 + x2) / 2 - line.x0) / Math.max(1, line.x1 - line.x0)));
  const text = window.map((l) => l.text).join(" ");
  const pos = before.length + (before ? 1 : 0) + Math.round(frac * line.text.length);
  // Sentence ends, but not after "et al.", "e.g.", "Fig.", initials and the like.
  const ends = [...text.matchAll(/[.!?]\s+(?=[\p{Lu}(\[])/gu)]
    .filter((m) => !ABBREVIATION.test(text.slice(Math.max(0, m.index! - 6), m.index! + 1)))
    .map((m) => m.index! + 1);
  // The sentence, and of a long one only the words around the citation: a
  // sentence citing several papers holds several claims.
  const start = Math.max(0, pos - 240, ...ends.filter((e) => e <= pos));
  const end = Math.min(text.length, pos + 140, ...ends.filter((e) => e > pos));
  // The citation itself starts some way before its centre: the clause before
  // it ends at the last comma, semicolon or opening bracket before that.
  const citeStart = Math.max(start, pos - 12);
  const lead = text.slice(start, citeStart);
  const cut = Math.max(-1, ...[",", ";", ":", "—"].map((c) => lead.lastIndexOf(c, lead.length - 25)));
  const nearStart = start + cut + 1;
  // The bracket holding the citation, for telling a group of citations.
  const open = Math.max(text.lastIndexOf("(", pos), text.lastIndexOf("[", pos));
  const close = Math.min(...[text.indexOf(")", pos), text.indexOf("]", pos)].filter((i) => i >= 0), text.length);
  const group = open >= start ? text.slice(open, close + 1) : "";
  const general =
    /\be\.\s?g\.|\bsee\b|\breviews?\b|references therein/i.test(text.slice(Math.max(start, pos - 60), pos + 10)) ||
    (group.match(/;/g)?.length ?? 0) >= 2 ||
    /\[\s*\d+\s*[–-]\s*\d+|\[\s*\d+\s*(,\s*\d+\s*){2,}/.test(group);
  return {
    near: stripCitations(text.slice(nearStart, pos)).trim(),
    rest: stripCitations(text.slice(start, nearStart) + " " + text.slice(pos, end)).trim(),
    general,
  };
}

/** The query for a citing context: the clause before the citation counts double (numbers aside). */
export function contextTerms(context: CitingContext, exclude: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  // Numbers quoted after a citation are its results: they keep full weight.
  for (const [t, w] of terms(context.rest, exclude)) out.set(t, /^\d/.test(t) ? w : w * 0.5);
  for (const [t, w] of terms(context.near, exclude)) out.set(t, Math.max(out.get(t) ?? 0, w));
  return out;
}
