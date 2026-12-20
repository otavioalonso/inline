import type { TextContent, TextItem } from "pdfjs-dist/types/src/display/api";

export type { TextItem };

export function textItems(content: TextContent): TextItem[] {
  return content.items.filter((it): it is TextItem => "str" in it);
}

/** Baseline y of an item in PDF user space (y grows upwards). */
export const baseline = (it: TextItem) => it.transform[5];
export const left = (it: TextItem) => it.transform[4];
/** Font size, which is a better line-height estimate than `height` (0 for spaces). */
export const fontSize = (it: TextItem) => Math.hypot(it.transform[2], it.transform[3]);

/** Joins items into reading-order text: lines top to bottom, de-hyphenated. */
export function joinLines(items: TextItem[]): string {
  const sorted = [...items].sort((a, b) => baseline(b) - baseline(a) || left(a) - left(b));
  const lines: string[] = [];
  let current: TextItem[] = [];
  const flush = () => {
    if (current.length) lines.push(current.sort((a, b) => left(a) - left(b)).map((i) => i.str).join(""));
    current = [];
  };
  for (const it of sorted) {
    if (current.length && Math.abs(baseline(current[0]) - baseline(it)) > 2) flush();
    current.push(it);
  }
  flush();
  return lines.reduce((acc, line) => {
    line = line.trim();
    if (!acc) return line;
    if (/[a-z]-$/.test(acc) && /^[a-z]/.test(line)) return acc.slice(0, -1) + line;
    if (/[/:]$/.test(acc)) return acc + line; // URLs broken across lines
    return `${acc} ${line}`;
  }, "");
}
