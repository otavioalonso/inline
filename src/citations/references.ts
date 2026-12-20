// Parses a paper's reference list from its text layout, and finds in-text
// citations ("[3]", "[5-8]", "(Hebb, 1949)", "Mill (1983)") that point at it.
//
// The list starts after the last "References"-like heading and runs, in
// reading order, across columns and pages until a heading that ends it.
// Entries are split by their labels ("[12]", "12."), else by hanging indent,
// else by the extra space between entries.
import { isMarginLine, rectOf, type Line, type PageLayout } from "./layout";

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
  style: "bracket" | "number" | "hanging" | "spacing";
  heading: Line;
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
const BRACKET_LABEL = /^\s*\[(\d{1,4})\]\s*/;
const NUMBER_LABEL = /^\s*(\d{1,3})[.)]\s*(?=\S)/;

/**
 * Finds and parses the reference list. `layout(i)` gives page i's layout;
 * pages are read from the end of the document until the heading is found.
 */
export async function parseReferences(
  numPages: number,
  layout: (pageIndex: number) => Promise<PageLayout>,
): Promise<References | null> {
  let headingPage = -1;
  let heading: Line | undefined;
  for (let i = numPages - 1; i >= 0 && !heading; i--) {
    const found = (await layout(i)).lines.filter((l) => HEADING.test(l.text.trim()));
    if (found.length) {
      heading = found[found.length - 1];
      headingPage = i;
    }
  }
  if (!heading) return null;

  // Lines of the list, in reading order, until something ends it.
  const lines: Line[] = [];
  let ended = false;
  for (let i = headingPage; i < numPages && !ended; i++) {
    const page = await layout(i);
    const start = i === headingPage ? page.lines.indexOf(heading) + 1 : 0;
    for (const line of page.lines.slice(start)) {
      const text = line.text.trim();
      if (!text || isMarginLine(page, line) || /^\d{1,4}$/.test(text)) continue;
      // A line in a larger font than the list so far is the next heading.
      const big = lines.length >= 5 && line.size > median(lines.map((l) => l.size)) * 1.15 && text.length < 80;
      // Entries never hold a blank of several lines: after one comes something else.
      const prev = lines[lines.length - 1];
      const blank = prev && prev.pageIndex === line.pageIndex && prev.col === line.col && prev.y - line.y > 3.5 * line.size;
      if (END.test(text) || CAPS_HEADING.test(text) || blank || (big && !BRACKET_LABEL.test(text))) {
        ended = true;
        break;
      }
      lines.push(line);
    }
  }
  if (!lines.length) return null;

  const { groups, style } = split(lines);
  const entries = groups.map((group, index) => makeEntry(group, index));
  return { entries: entries.filter((e) => e.text.length > 10), style, heading };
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

  // Hanging indent: entries start at the column's left edge, continuation
  // lines are indented. Measured per page column.
  const minX = new Map<string, number>();
  const key = (l: Line) => `${l.pageIndex}:${l.col}`;
  for (const l of lines) minX.set(key(l), Math.min(minX.get(key(l)) ?? Infinity, l.x0));
  const indented = (l: Line) => l.x0 > minX.get(key(l))! + 3;
  const share = lines.filter(indented).length / lines.length;
  if (share >= 0.15 && share <= 0.85) {
    return { groups: splitWhere(lines, (l) => !indented(l)), style: "hanging" };
  }

  // Otherwise entries are separated by extra vertical space.
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const [a, b] = [lines[i - 1], lines[i]];
    if (a.pageIndex === b.pageIndex && a.col === b.col && a.y - b.y > 0.6 * a.size && a.y - b.y < 3 * a.size) {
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
      if (prev.pageIndex !== l.pageIndex || prev.col !== l.col) {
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

function makeEntry(lines: Line[], index: number): RefEntry {
  let text = joinText(lines.map((l) => l.text));
  const labelMatch = BRACKET_LABEL.exec(text) ?? NUMBER_LABEL.exec(text);
  const label = labelMatch?.[1];
  if (labelMatch) text = text.slice(labelMatch[0].length);
  const surname = firstSurname(text);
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
  String.raw`(${NAME})(?:\s+et\s+al\.?|(?:,\s+${NAME})*,?\s+(?:and|&)\s+${NAME})?,?\s+\(?((?:19|20)\d{2})([a-z]?)`,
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
    const { heading } = this.refs;
    const out: Citation[] = [];
    page.lines.forEach((line, i) => {
      if (this.inReferenceList(line, heading)) return;
      // Citations may wrap ("Kingma and Ba" / "(2015)"): matches are sought in
      // the line plus the start of the next one, and kept if they begin on
      // this line. The link covers the part on this line.
      const next = page.lines[i + 1];
      const tail = next && next.col === line.col ? next.text.slice(0, 60) : "";
      const text = tail ? `${line.text} ${tail}` : line.text;
      if (this.byLabel.size) this.scanNumeric(line, text, out);
      if (this.byAuthorYear.size) this.scanAuthorYear(line, text, out);
    });
    return out;
  }

  private inReferenceList(line: Line, heading: Line) {
    if (line.pageIndex !== heading.pageIndex) return line.pageIndex > heading.pageIndex;
    return line.col > heading.col || (line.col === heading.col && line.y < heading.y);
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

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
