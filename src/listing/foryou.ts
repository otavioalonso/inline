// "Curated" (formerly "For you"): the inbox ranked by closeness to what the reader saved and
// read. Not a folder: papers stay in the inbox until swiped, and swiping one
// here moves it out of both. Three signals, each with a reason to show:
//   - text: title and abstract against saved papers (and titles of read
//     ones), by tf-idf cosine, nearest paper and overall profile;
//   - authors the reader saved more than once;
//   - citing a saved paper (from INSPIRE, passed in).
// Likeness to dismissed papers counts against.
import { terms } from "../citations/passage";
import type { Entry } from "./library";

export interface ProfilePaper {
  title: string;
  abstract?: string;
  authors?: string[];
}

export interface Ranked {
  entry: Entry;
  score: number;
  /** Why it is here, best first: "Like: …", "Author: …", "Cites your saved papers". */
  reasons: string[];
}

/**
 * Below this a paper is left out of "Curated" (it stays in the inbox).
 * Calibrated on a day of astro-ph.CO (150 papers) against five saved
 * cosmology papers: about one in fifteen passes, the H0, BAO and SN ones.
 */
export const MIN_SCORE = 0.12;

type Vec = Map<string, number>;

/** "A. G. Riess", "Adam G. Riess", "Riess, Adam G." → "riess a". */
export function authorKey(name: string): string {
  const n = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+et al\.?$/i, "").trim();
  const m = /^([^,]+),\s*(.+)$/.exec(n);
  const [first, last] = m ? [m[2], m[1]] : [n.split(/\s+/).slice(0, -1).join(" "), n.split(/\s+/).pop() ?? ""];
  return `${last.toLowerCase()} ${first.charAt(0).toLowerCase()}`.trim();
}

export function rankForYou(
  inbox: Entry[],
  saved: ProfilePaper[],
  read: ProfilePaper[],
  dismissed: ProfilePaper[],
  citing: Set<string> = new Set(),
): Ranked[] {
  if (!saved.length && !read.length) return [];
  const text = (p: ProfilePaper) => `${p.title}\n${p.title}\n${p.abstract ?? ""}`; // the title counts twice
  const docs = [...inbox.map(text), ...saved.map(text), ...read.map(text), ...dismissed.map(text)].map((t) => terms(t));
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const n = docs.length;
  const vec = (d: Map<string, number>): Vec => {
    const v: Vec = new Map();
    let norm = 0;
    for (const [t, w] of d) {
      // Terms in a single paper say nothing about likeness.
      if ((df.get(t) ?? 0) < 2) continue;
      const x = w * Math.log(1 + n / df.get(t)!);
      v.set(t, x);
      norm += x * x;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [t, x] of v) v.set(t, x / norm);
    return v;
  };
  const cos = (a: Vec, b: Vec) => {
    let s = 0;
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    for (const [t, x] of small) s += x * (big.get(t) ?? 0);
    return s;
  };
  const inboxVecs = inbox.map((_, i) => vec(docs[i]));
  let k = inbox.length;
  const profile = [
    ...saved.map((p) => ({ p, v: vec(docs[k++]), weight: 1 })),
    // Read papers count, a little less: opening is not choosing.
    ...read.map((p) => ({ p, v: vec(docs[k++]), weight: 0.7 })),
  ];
  const dismissedVecs = dismissed.map(() => vec(docs[k++]));
  // The profile's centre: what the reader's papers share.
  const centre: Vec = new Map();
  for (const { v, weight } of profile) for (const [t, x] of v) centre.set(t, (centre.get(t) ?? 0) + x * weight);
  const cn = Math.sqrt([...centre.values()].reduce((s, x) => s + x * x, 0)) || 1;
  for (const [t, x] of centre) centre.set(t, x / cn);

  // Authors saved more than once, and how often.
  const authorCounts = new Map<string, { count: number; name: string }>();
  for (const p of saved) {
    for (const a of new Set((p.authors ?? []).slice(0, 30).map(authorKey))) {
      const name = (p.authors ?? []).find((x) => authorKey(x) === a) ?? a;
      const c = authorCounts.get(a) ?? { count: 0, name };
      c.count++;
      authorCounts.set(a, c);
    }
  }

  const out: Ranked[] = [];
  inbox.forEach((entry, i) => {
    const v = inboxVecs[i];
    let best = 0;
    let like: ProfilePaper | null = null;
    for (const { p, v: pv, weight } of profile) {
      const s = cos(v, pv) * weight;
      if (s > best) {
        best = s;
        like = p;
      }
    }
    const sim = 0.6 * best + 0.4 * cos(v, centre);
    const unlike = dismissedVecs.reduce((m, dv) => Math.max(m, cos(v, dv)), 0);
    const authors = entry.authors
      .slice(0, 30)
      .map((a) => ({ a, c: authorCounts.get(authorKey(a)) }))
      .filter((x) => x.c && x.c.count >= 2);
    const authorScore = Math.min(0.3, authors.reduce((s, x) => s + 0.1 * Math.log2(1 + x.c!.count), 0));
    const cites = citing.has(entry.arxivId) ? 0.25 : 0;
    const score = sim + authorScore + cites - 0.3 * Math.max(0, unlike - best);
    const reasons: string[] = [];
    if (cites) reasons.push("Cites your saved papers");
    if (authors.length) reasons.push(`Author: ${authors.map((x) => x.a).slice(0, 2).join(", ")}`);
    if (like && best >= 0.08) reasons.push(`Like: ${like.title}`);
    out.push({ entry, score, reasons });
  });
  return out.filter((r) => r.score >= MIN_SCORE).sort((a, b) => b.score - a.score);
}
