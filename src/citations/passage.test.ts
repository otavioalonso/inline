import { describe, expect, it } from "vitest";
import { layoutPage, type PageLayout } from "./layout";
import { citingContext, confident, passages, rank, stripCitations, terms } from "./passage";

/** A page of one-column lines, 14 units apart, 5 units per character. */
function page(pageIndex: number, lines: string[]): PageLayout {
  const items = lines.map((str, i) => ({
    str,
    dir: "ltr",
    width: str.length * 5,
    height: 10,
    transform: [10, 0, 0, 10, 72, 740 - i * 14],
    fontName: "f",
    hasEOL: true,
  }));
  return layoutPage(pageIndex, [0, 0, 612, 792], items);
}

describe("terms", () => {
  it("keeps telling words and numbers, drops years, digits and stop words", () => {
    const t = terms("We find H0 = 67.4 ± 0.5 km/s/Mpc using the median statistics of 553 measurements (Chen & Ratra 2011).");
    expect(t.get("67.4")).toBeGreaterThan(t.get("median")!);
    expect(t.has("0.5")).toBe(true);
    expect(t.has("553")).toBe(true);
    expect(t.has("2011")).toBe(false);
    expect(t.has("the")).toBe(false);
    expect(t.has("using")).toBe(false);
    expect(t.has("median statistics")).toBe(true);
    expect(t.has("h0")).toBe(true);
  });

  it("leaves out excluded terms (the reference's authors)", () => {
    const t = terms("as found by Chen and Ratra", new Set(["chen", "ratra"]));
    expect(t.has("chen")).toBe(false);
    expect(t.has("found")).toBe(false);
  });
});

describe("rank and confident", () => {
  const filler = (n: number) =>
    Array.from({ length: n }, (_, i) => `Line ${i} discusses cosmological parameters and observational constraints in general terms here.`);
  const cited = [
    page(0, ["Median statistics and the Hubble constant", "Abstract. We use the compilation of Hubble constant measurements.", ...filler(10)]),
    page(1, [
      ...filler(6),
      "Applying median statistics to the 553 measurements we find",
      "H0 = 68 ± 5.5 km/s/Mpc, where the errors are the 95% statistical",
      "and systematic errors, close to the earlier median estimate.",
      ...filler(6),
    ]),
    page(2, [...filler(12)]),
  ];
  const all = passages(cited);

  it("finds the passage holding the cited result", () => {
    const query = terms("a more accurate result can be derived from their median (Chen & Ratra 2011), H0 = 68 ± 5.5 from 553 measurements");
    const found = confident(rank(all, query));
    expect(found.length).toBeGreaterThan(0);
    expect(found[0].passage.pageIndex).toBe(1);
    expect(found[0].passage.text).toContain("553");
  });

  it("finds nothing for a vague citation", () => {
    const query = terms("cosmological constraints (Chen & Ratra 2011)");
    expect(confident(rank(all, query))).toEqual([]);
  });

  it("leaves the reference list out", () => {
    const withRefs = passages([page(0, ["Body text about median statistics", "References", "Gott et al. median statistics 2001"])], (l) => l.y < 740 - 14 * 0.5);
    expect(withRefs.map((p) => p.text).join(" ")).not.toContain("Gott");
  });
});

describe("citingContext", () => {
  it("cuts the text to the sentence holding the citation", () => {
    const layout = page(0, [
      "The first sentence is about something else entirely. Rather,",
      "to keep errors in check, we use the median (Chen & Ratra 2011). Then",
      "a third sentence follows here.",
    ]);
    // The citation on the second line, around characters 40–62.
    const rect = [72 + 40 * 5, 740 - 14 - 2, 72 + 62 * 5, 740 - 14 + 8];
    const c = citingContext(layout, rect);
    const text = `${c.rest} ${c.near}`;
    expect(c.near).toContain("we use the median");
    expect(text).toContain("Rather");
    expect(c.general).toBe(false);
    expect(text).not.toContain("first sentence");
    expect(text).not.toContain("third sentence");
  });
});

describe("stripCitations", () => {
  it.each([
    ["precise distances (3% per source; Riess et al. 2019a, hereafter R19), and", "precise distances"],
    ["thanks to their periodicity (Leavitt & Pickering 1912), obey", "periodicity"],
    ["as shown by Chen and Ratra (2011) using", "as shown by"],
    ["the CTE (e.g., Whitmore et al. 1999);", "the CTE"],
    ["the LMC distance by Pietrzy´nski et al. (2019) from eclipsing binaries", "eclipsing binaries"],
  ])("%s", (text, kept) => {
    const out = stripCitations(text);
    expect(out).toContain(kept);
    expect(out).not.toMatch(/Riess|Leavitt|Pickering|Chen|Ratra|Whitmore|Pietrzy|R19|19\d\d|20\d\d/);
  });
});

describe("citingContext sentence ends", () => {
  it("does not end a sentence at et al.", () => {
    const layout = page(0, [
      "Something unrelated. The calibration of the LMC distance by Pietrzynski et al.",
      "(2019) relies on detached eclipsing binaries. Another sentence.",
    ]);
    const rect = [72 + 62 * 5, 740 - 2, 72 + 76 * 5, 740 + 8];
    const c = citingContext(layout, rect);
    const text = `${c.near} ${c.rest}`;
    expect(text).toContain("detached eclipsing binaries");
    expect(text).toContain("calibration of the LMC");
  });
});

describe("citingContext general citations", () => {
  const at = (lines: string[], line: number, from: number, to: number) =>
    citingContext(page(0, lines), [72 + from * 5, 740 - 14 * line - 2, 72 + to * 5, 740 - 14 * line + 8]);
  it("calls a citation after e.g. or in a group general", () => {
    expect(at(["dark energy, with negative pressure [for reviews, see, e.g., 3, 4]. Next."], 0, 50, 56).general).toBe(true);
    expect(at(["strengthened the results for the accelerated expansion (e.g., [5-9]). Next."], 0, 60, 66).general).toBe(true);
    expect(at(["as measured before (Smith et al. 2019; Jones 2020; Brown 2021). Next."], 0, 40, 52).general).toBe(true);
  });
  it("does not for a single citation", () => {
    const c = at(["the CTE correction from Whitmore et al. (1999) is applied. Next."], 0, 24, 45);
    expect(c.general).toBe(false);
    expect(c.near).toContain("CTE correction");
  });
});
