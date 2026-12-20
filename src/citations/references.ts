// Parses a paper's reference list from its text layout, and finds in-text
// citations ("[3]", "[5-8]", "(Hebb, 1949)", "Mill (1983)") that point at it.
//
// The list starts after the last "References"-like heading (or, without one,
// at the first entry) and runs, in reading order, across columns and pages
// until something ends it.
// Entries are split by their labels ("[12]", "12."), else by hanging indent,
// else by the extra space between entries.
import { inMarginBand, isMarginLine, rectOf, type Line, type PageLayout } from "./layout";

export interface RefEntry {
  index: number;
  label?: string;
  text: string;
  lines: Line[];
  /** First author's surname, lower case without diacritics. */
  surname?: string;
  /** Year with any letter suffix, e.g. "2019b". */
  year?: string;
}

export interface References {
  entries: RefEntry[];
  style: "bracket" | "number" | "plain" | "hanging" | "spacing";
  /** The list's first line. */
  start: Line;
  /** The line that ended the list, and why. */
  end?: { line: Line; reason: "heading" | "blank" | "larger font" };
}

export interface Citation {
  rect: number[];
  entry: RefEntry;
}

const HEADING = /^(?:[\dIVXA-Z]{1,4}\.?\s+)?(?:references?(?:\s+and\s+notes)?|bibliography|literature\s+cited|works\s+cited|cited\s+literature)\s*:?$/i;
const END =
  /^(?:[\dIVXA-Z]{1,4}[.:]?\s+)?(?:appendix|appendices|supplementary|supplemental|acknowledg|author\s+contributions?|checklist|broader\s+impact|ethics\s+statement|limitations)\b/i;
/** An all-capitals section heading: "A LARGE LANGUAGE MODELS STILL NEED UPDATES". */
const CAPS_HEADING = /^(?:[A-Z]|\d+)(?:\.\d+)*\.?\s+[\p{Lu}\d][\p{Lu}\d\s:,'’-]{8,}$/u;
// Labels may follow a stray punctuation run: ", [15] M. V. Polyakov".
const BRACKET_LABEL = /^[\s,.;]*\[(\d{1,4})\]\s*/;
/** Numbers without brackets or dot, as some revtex setups print them: "1 A. G. Riess". */
const PLAIN_LABEL = /^\s*(\d{1,4})\s+(?=\p{Lu})/u;
const NUMBER_LABEL = /^\s*(\d{1,3})[.)]\s*(?=\S)/;

/** Where a reference list starts: a line of a page's layout. */
export interface ListStart {
  pageIndex: number;
  /** Index into that page's `lines`. */
  index: number;
}

/**
 * Finds and parses the reference list. `layout(i)` gives page i's layout.
 * The list starts after the last "References"-like heading; failing that
 * (revtex prints none), at the last "[1]" followed by a "[2]"; failing that,
 * where `fallbackStart` says (the first citation anchor, for linked PDFs).
 */
export async function parseReferences(
  numPages: number,
  layout: (pageIndex: number) => Promise<PageLayout>,
  fallbackStart?: () => Promise<ListStart | null>,
): Promise<References | null> {
  const start =
    (await findHeading(numPages, layout)) ?? (await findFirstLabel(numPages, layout)) ?? (await fallbackStart?.()) ?? null;
  if (!start) return null;

  // Lines of the list, in reading order, until something ends it.
  const lines: Line[] = [];
  let end: References["end"];
  for (let i = start.pageIndex; i < numPages && !end; i++) {
    const page = await layout(i);
    for (const line of page.lines.slice(i === start.pageIndex ? start.index : 0)) {
      const text = line.text.trim();
      // A bare number is a page number only near the edge; elsewhere it can be
      // the end of an entry ("…, MNRAS, 457," / "4340").
      if (!text || isMarginLine(page, line) || (/^\d{1,4}$/.test(text) && inMarginBand(page, line))) continue;
      const prev = lines[lines.length - 1];
      const reason =
        END.test(text) || isCapsHeading(text)
          ? "heading"
          : // Entries never hold a blank of several lines: after one comes something else.
            prev && sameColumn(prev, line) && prev.y - line.y > 3.5 * line.size
            ? "blank"
            : // A line in a larger font than the list so far is the next heading.
              lines.length >= 5 &&
                line.size > median(lines.map((l) => l.size)) * 1.15 &&
                text.length < 80 &&
                !BRACKET_LABEL.test(text)
              ? "larger font"
              : null;
      if (reason) {
        end = { line, reason };
        break;
      }
      lines.push(line);
    }
  }
  if (!lines.length) return null;

  const { groups, style } = split(lines);
  const entries: RefEntry[] = [];
  for (const group of groups) entries.push(makeEntry(group, entries.length, entries[entries.length - 1], style === "plain"));
  return { entries: entries.filter((e) => e.text.length > 10), style, start: lines[0], end };
}

async function findHeading(numPages: number, layout: (i: number) => Promise<PageLayout>): Promise<ListStart | null> {
  for (let i = numPages - 1; i >= 0; i--) {
    const lines = (await layout(i)).lines;
    for (let j = lines.length - 1; j >= 0; j--) {
      const text = lines[j].text.trim();
      // Small capitals come out letter-spaced: "R EFERENCES".
      if (HEADING.test(text) || (text.length < 30 && HEADING.test(text.replace(/\s+/g, "")))) return { pageIndex: i, index: j + 1 };
    }
  }
  return null;
}

/** The last "[1]" (else "1 ") line that a "[2]" ("2 ") line follows closely. */
async function findFirstLabel(numPages: number, layout: (i: number) => Promise<PageLayout>): Promise<ListStart | null> {
  for (const label of [BRACKET_LABEL, PLAIN_LABEL]) {
    for (let i = numPages - 1; i >= 0; i--) {
      const lines = (await layout(i)).lines;
      const next = i + 1 < numPages ? (await layout(i + 1)).lines : [];
      for (let j = lines.length - 1; j >= 0; j--) {
        if (label.exec(lines[j].text)?.[1] !== "1") continue;
        const after = [...lines.slice(j + 1), ...next].slice(0, 20);
        if (after.some((l) => label.exec(l.text)?.[1] === "2")) return { pageIndex: i, index: j };
      }
    }
  }
  return null;
}

function split(lines: Line[]): { groups: Line[][]; style: References["style"] } {
  // Labelled styles start with entry 1 (an unlabelled first line can precede it).
  const startsAtOne = (label: RegExp) => lines.slice(0, 3).some((l) => label.exec(l.text)?.[1] === "1");
  const bracket = lines.filter((l) => BRACKET_LABEL.test(l.text)).length;
  const number = lines.filter((l) => NUMBER_LABEL.test(l.text)).length;
  if (bracket >= 2 && startsAtOne(BRACKET_LABEL)) return { groups: splitByLabel(lines, BRACKET_LABEL), style: "bracket" };
  if (number >= 2 && startsAtOne(NUMBER_LABEL)) {
    const groups = splitByLabel(lines, NUMBER_LABEL);
    if (groups.length >= 2) return { groups, style: "number" };
  }
  const plain = lines.filter((l) => PLAIN_LABEL.test(l.text)).length;
  if (plain >= 3 && startsAtOne(PLAIN_LABEL)) {
    const groups = splitByLabel(lines, PLAIN_LABEL);
    if (groups.length >= 3) return { groups, style: "plain" };
  }

  // Hanging indent: entries start at the column's left edge, continuation
  // lines are indented. Measured per page column.
  const minX = new Map<string, number>();
  const key = (l: Line) => `${l.pageIndex}:${l.band}:${l.col}`;
  for (const l of lines) minX.set(key(l), Math.min(minX.get(key(l)) ?? Infinity, l.x0));
  const indented = (l: Line) => l.x0 > minX.get(key(l))! + 3;
  // Astronomy lists are mostly one-line entries, so few lines are indented.
  const indentedCount = lines.filter(indented).length;
  const share = indentedCount / lines.length;
  if (indentedCount >= 2 && share >= 0.03 && share <= 0.85) {
    return { groups: splitWhere(lines, (l) => !indented(l)), style: "hanging" };
  }

  // Otherwise entries are separated by extra vertical space.
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const [a, b] = [lines[i - 1], lines[i]];
    if (sameColumn(a, b) && a.y - b.y > 0.6 * a.size && a.y - b.y < 3 * a.size) {
      gaps.push(a.y - b.y);
    }
  }
  // Most gaps are between lines of one entry; the lower quartile is the
  // plain line spacing, robust to a stray superscript line.
  gaps.sort((a, b) => a - b);
  const lineGap = gaps.length ? gaps[Math.floor(gaps.length / 4)] : Infinity;
  return {
    groups: splitWhere(lines, (l, prev) => {
      if (!prev) return true;
      if (!sameColumn(prev, l)) {
        // New column: a new entry only if the last one looked finished.
        return /[.)]$/.test(prev.text.trim()) && /^\p{Lu}/u.test(l.text.trim());
      }
      return prev.y - l.y > lineGap * 1.25;
    }),
    style: "spacing",
  };
}

/** Starts an entry at each line whose label continues the 1, 2, 3, … sequence. */
function splitByLabel(lines: Line[], label: RegExp): Line[][] {
  const groups: Line[][] = [];
  let expected: number | null = null;
  for (const line of lines) {
    const n = Number(label.exec(line.text)?.[1] ?? NaN);
    const starts = expected === null ? !Number.isNaN(n) : n === expected;
    if (starts) {
      groups.push([line]);
      expected = n + 1;
    } else if (groups.length) {
      groups[groups.length - 1].push(line);
    } else {
      groups.push([line]); // text before the first label (unlabelled first entry)
    }
  }
  return groups;
}

function splitWhere(lines: Line[], starts: (line: Line, prev: Line | undefined) => boolean): Line[][] {
  const groups: Line[][] = [];
  lines.forEach((line, i) => {
    if (!groups.length || starts(line, lines[i - 1])) groups.push([line]);
    else groups[groups.length - 1].push(line);
  });
  return groups;
}

function makeEntry(lines: Line[], index: number, prev?: RefEntry, plainLabels = false): RefEntry {
  let text = joinText(lines.map((l) => l.text));
  const labelMatch = BRACKET_LABEL.exec(text) ?? NUMBER_LABEL.exec(text) ?? (plainLabels ? PLAIN_LABEL.exec(text) : null);
  const label = labelMatch?.[1];
  if (labelMatch) text = text.slice(labelMatch[0].length);
  // "—. 2021, MNRAS, 505, 3866": same authors as the entry before.
  const surname = /^[—–-]{1,3}[.,]?\s/.test(text) || /^[—–]{2,}/.test(text) ? prev?.surname : firstSurname(text);
  const year = /\b((?:19|20)\d{2})([a-z])?\b/.exec(text);
  return {
    index,
    label,
    text,
    lines,
    surname: surname ? normalizeName(surname) : undefined,
    year: year ? year[1] + (year[2] ?? "") : undefined,
  };
}

const WORD = String.raw`\p{Lu}[\p{L}'’´¨˛ˆ˜-]+`;
const PARTICLES = String.raw`(?:(?:van|von|de|der|den|di|da|le|la|du)\s+)*`;

/**
 * The first author's surname, in any of the usual orders: "Hu, B." /
 * "Tononi G." / "D. P. Kingma" / "Armen Aghajanyan".
 */
export function firstSurname(text: string): string | undefined {
  const t = text.trim();
  // "Planck Collaboration, Aghanim, N., …" / "DESI Collaboration et al."
  const collaboration = new RegExp(String.raw`^(?:The\s+)?(${WORD})\s+Collaboration\b`, "u").exec(t);
  if (collaboration) return normalizeName(collaboration[1]);
  const patterns = [
    new RegExp(String.raw`^${PARTICLES}(${WORD}),`, "u"), // Surname, I.
    // Firstname [I.] Surname, ending where the name does ("Diederik P. Kingma and").
    new RegExp(String.raw`^${WORD}\s+(?:\p{Lu}\.\s+)?${PARTICLES}(${WORD})(?=\s*(?:,|\.|\sand\s|&))`, "u"),
    new RegExp(String.raw`^${PARTICLES}(${WORD})\s+(?:\p{Lu}\.\s?)+`, "u"), // Surname I.
    new RegExp(String.raw`^(?:\p{Lu}\.\s?-?)+${PARTICLES}(${WORD})`, "u"), // I. Surname
  ];
  for (const p of patterns) {
    const m = p.exec(t);
    if (m) return normalizeName(m[1]);
  }
  return undefined;
}

export function joinText(lines: string[]) {
  return lines.reduce((acc, line) => {
    line = line.trim();
    if (!acc) return line;
    if (/[a-z]-$/.test(acc) && /^[a-z]/.test(line)) return acc.slice(0, -1) + line;
    if (/[/:]$/.test(acc)) return acc + line;
    return `${acc} ${line}`;
  }, "");
}

export function normalizeName(name: string) {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f´¨`ˆ˜]/g, "")
    .toLowerCase();
}

// --- In-text citations -----------------------------------------------------------

const NUMERIC = /\[(\s*\d{1,4}(?:\s*[,;–-]\s*\d{1,4})*\s*)\]/g;
const NAME = String.raw`\p{Lu}[\p{L}'’´¨-]+`;
const AUTHOR_YEAR = new RegExp(
  // "Hebb, 1949" / "Kingma and Ba (2015)" / "Parr, Pezzulo, & Friston, 2022" / "Friston et al., 2017"
  // "Planck Collaboration VI 2020"
  String.raw`(${NAME})(?:\s+Collaboration(?:\s+[IVXL]+\b)?)?(?:\s+et\s+al\.?|(?:,\s+${NAME})*,?\s+(?:and|&)\s+${NAME})?,?\s+\(?((?:19|20)\d{2})([a-z]?)`,
  "gu",
);

export class CitationIndex {
  private byLabel = new Map<string, RefEntry>();
  private byAuthorYear = new Map<string, RefEntry>();

  constructor(readonly refs: References) {
    for (const e of refs.entries) {
      if (e.label && !this.byLabel.has(e.label)) this.byLabel.set(e.label, e);
      if (e.surname && e.year) {
        for (const key of [`${e.surname}|${e.year}`, `${e.surname}|${e.year.slice(0, 4)}`]) {
          if (!this.byAuthorYear.has(key)) this.byAuthorYear.set(key, e);
        }
      }
    }
  }

  /** Citations on a page, outside the reference list itself. */
  scan(page: PageLayout): Citation[] {
    const { start } = this.refs;
    const out: Citation[] = [];
    page.lines.forEach((line, i) => {
      if (this.inReferenceList(line, start)) return;
      // Citations may wrap ("Kingma and Ba" / "(2015)"): matches are sought in
      // the line plus the start of the next one, and kept if they begin on
      // this line. The link covers the part on this line.
      const next = page.lines[i + 1];
      const tail = next && sameColumn(next, line) ? next.text.slice(0, 60) : "";
      const text = tail ? `${line.text} ${tail}` : line.text;
      if (this.byLabel.size) this.scanNumeric(line, text, out);
      if (this.byAuthorYear.size) this.scanAuthorYear(line, text, out);
    });
    return out;
  }

  private inReferenceList(line: Line, start: Line) {
    if (line.pageIndex !== start.pageIndex) return line.pageIndex > start.pageIndex;
    return line.order >= start.order;
  }

  private scanNumeric(line: Line, text: string, out: Citation[]) {
    const len = line.text.length;
    for (const m of text.matchAll(NUMERIC)) {
      if (m.index! >= len) continue;
      const innerStart = m.index! + 1;
      for (const n of m[1].matchAll(/\d+/g)) {
        const entry = this.byLabel.get(n[0]);
        const start = innerStart + n.index!;
        if (!entry || start >= len) continue; // numbers on the next line are found there
        out.push({ rect: rectOf(line, start, Math.min(len, start + n[0].length)), entry });
      }
    }
  }

  private scanAuthorYear(line: Line, text: string, out: Citation[]) {
    const len = line.text.length;
    for (const m of text.matchAll(AUTHOR_YEAR)) {
      if (m.index! >= len) continue;
      const surname = normalizeName(m[1]);
      const entry = this.byAuthorYear.get(`${surname}|${m[2]}${m[3]}`) ?? this.byAuthorYear.get(`${surname}|${m[2]}`);
      if (!entry) continue;
      out.push({ rect: rectOf(line, m.index!, Math.min(len, m.index! + m[0].length)), entry });
    }
  }
}

/** An all-capitals heading, mostly letters: not "L. 2017, MNRAS, 471, 987". */
function isCapsHeading(text: string) {
  if (!CAPS_HEADING.test(text)) return false;
  const letters = text.replace(/[^\p{L}]/gu, "").length;
  const digits = text.replace(/\D/g, "").length;
  return letters >= 10 && digits <= 3;
}

/** Consecutive lines of one column of one band of one page. */
function sameColumn(a: Line, b: Line) {
  return a.pageIndex === b.pageIndex && a.band === b.band && a.col === b.col;
}

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
