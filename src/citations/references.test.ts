import { describe, expect, it } from "vitest";
import { layoutPage, type Line, type PageLayout } from "./layout";
import { CitationIndex, firstSurname, type RefEntry } from "./references";

describe("firstSurname", () => {
  it.each([
    ["Hu, B., Zhao, C., and Liu, B. Enabling intelligent interactions", "hu"],
    ["Tononi G. Information integration: its relevance", "tononi"],
    ["Vityaev E.E., Martynovich V.V. Formalization of", "vityaev"],
    ["D. P. Kingma and J. Ba. Adam: A method", "kingma"],
    ["D.M. Priest and M. Shrader, The klystrode", "priest"],
    ["Armen Aghajanyan, Luke Zettlemoyer, and Sonal Gupta. Intrinsic", "aghajanyan"],
    ["Diederik P. Kingma and Jimmy Ba. Adam", "kingma"],
    ["Vald´es-Galicia, J., Muraki, Y., Watanabe, K., et al. 2009", "valdes-galicia"],
    ["van der Maaten, L. and Hinton, G. Visualizing data using t-SNE", "maaten"],
  ])("%s", (text, surname) => expect(firstSurname(text)).toBe(surname));
});

describe("CitationIndex", () => {
  // A one-line page whose text runs are 5 units per character wide.
  function page(text: string): PageLayout {
    const item = { str: text, dir: "ltr", width: text.length * 5, height: 10, transform: [10, 0, 0, 10, 100, 500], fontName: "f", hasEOL: false };
    return layoutPage(0, [0, 0, 600, 800], [item]);
  }
  const entry = (index: number, text: string, label?: string): RefEntry => {
    const year = /\b((?:19|20)\d{2})([a-z])?\b/.exec(text)!;
    return { index, label, text, lines: [], surname: firstSurname(text), year: year[1] + (year[2] ?? "") };
  };
  const start = { pageIndex: 5, col: 0, y: 700 } as Line; // list on a later page
  const authorYear = new CitationIndex({
    style: "hanging",
    start,
    entries: [
      entry(0, "Friston, K., et al. (2017). Active inference: a process theory."),
      entry(1, "Parr, T., Pezzulo, G., & Friston, K. J. (2022). Active inference."),
      entry(2, "Hebb, D. (1949). The organization of behavior."),
      entry(3, "Planck Collaboration, Aghanim, N., et al. 2020a, A&A, 641, A6"),
    ],
  });
  const shown = (layout: PageLayout, index: CitationIndex) =>
    index.scan(layout).map((c) => {
      const line = layout.lines[0];
      const [x1, , x2] = c.rect;
      return `${line.text.slice((x1 - 100) / 5, (x2 - 100) / 5)} → ${c.entry.index}`;
    });

  it("finds author-year citations with one, two, three or many authors", () => {
    const layout = page("value (Friston et al., 2017; Parr, Pezzulo, & Friston, 2022) as Hebb (1949) showed");
    expect(shown(layout, authorYear)).toEqual(["Friston et al., 2017 → 0", "Parr, Pezzulo, & Friston, 2022 → 1", "Hebb (1949 → 2"]);
  });

  it("finds collaborations", () => {
    const layout = page("(Planck Collaboration VI 2020a) and Planck Collaboration et al. (2020)");
    expect(shown(layout, authorYear)).toEqual(["Planck Collaboration VI 2020a → 3", "Planck Collaboration et al. (2020 → 3"]);
  });

  it("ignores names and years that match no entry", () => {
    expect(shown(page("Smith (2020) and Hebb, 1950 disagree"), authorYear)).toEqual([]);
  });

  it("links each number of grouped and ranged numeric citations", () => {
    const numeric = new CitationIndex({
      style: "bracket",
      start,
      entries: [1, 2, 3, 4, 5, 6].map((n) => entry(n - 1, `A. Author. Title ${n}. 2020.`, String(n))),
    });
    expect(shown(page("as in [1], [2, 3] and [4–6]; not [9] or [x]"), numeric)).toEqual(["1 → 0", "2 → 1", "3 → 2", "4 → 3", "6 → 5"]);
  });
});

describe("collaborations", () => {
  it("names the collaboration as first author", () => {
    expect(firstSurname("Planck Collaboration, Aghanim, N., Akrami, Y., et al. 2020, A&A, 641, A6")).toBe("planck");
    expect(firstSurname("DESI Collaboration et al. 2025, Phys. Rev. D, 112, 083515")).toBe("desi");
  });
});
