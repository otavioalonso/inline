// Runs the bibliography reader on the fixture PDFs (fixtures/src) in Node.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { describe, expect, it } from "vitest";
import { Bibliography } from "./bibliography";

const root = join(import.meta.dirname, "../..");

async function open(path: string) {
  const data = new Uint8Array(readFileSync(join(root, path)));
  const doc = (await getDocument({ data, verbosity: 0 }).promise) as unknown as PDFDocumentProxy;
  return new Bibliography(doc);
}

/** Every citation the reader finds in the text, as "[shown text] → entry". */
async function allTextCitations(bib: Bibliography) {
  const found: string[] = [];
  for (let i = 0; i < bib.doc.numPages; i++) {
    for (const c of await bib.textCitations(i)) {
      const entry = await bib.entry(c.dest);
      found.push(entry!.text.split(/[.,]/)[0]);
    }
  }
  return found;
}

describe("linked PDF (hyperref)", async () => {
  const bib = await open("public/samples/demo.pdf");

  it("parses the reference list", async () => {
    const refs = await bib.references();
    expect(refs?.style).toBe("bracket");
    expect(refs?.entries.map((e) => e.label)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  });

  it("maps each cite.* destination to its entry", async () => {
    const expected: Record<string, string> = {
      lattice: "A. Author and B. Writer. Lattice methods",
      margins: "C. Scribe. Margin notes",
      vaswani: "A. Vaswani, N. Shazeer",
      he: "K. He, X. Zhang",
      kingma: "D. P. Kingma and J. Ba.",
      maldacena: "J. Maldacena.",
      knuth: "D. E. Knuth.",
    };
    for (const [key, start] of Object.entries(expected)) {
      const entry = await bib.entry(`cite.${key}`);
      expect(entry?.text.startsWith(start), `${key}: ${entry?.text}`).toBe(true);
    }
    expect((await bib.entry("cite.vaswani"))?.text).toContain("arXiv:1706.03762");
    expect((await bib.entry("cite.margins"))?.urls).toEqual(["https://arxiv.org/abs/9912.00002"]);
  });

  it("does not look for citations in the text", async () => {
    expect(await bib.textCitations(0)).toEqual([]);
  });
});

describe("numeric citations without links", async () => {
  const bib = await open("fixtures/test/numeric-nolinks.pdf");

  it("finds single, grouped and ranged citations", async () => {
    const found = await allTextCitations(bib);
    expect(found).toEqual([
      "A", // [1] A. Author and B. Writer
      "C", // [2] C. Scribe
      "A", // [3] A. Vaswani
      "K", // [4] (range start) K. He
      "J", // [6] (range end) J. Maldacena
      "D", // [7] D. E. Knuth
      "K", // [4] K. He
      "D", // [5] D. P. Kingma
    ]);
  });
});

describe("author-year citations without links", async () => {
  const bib = await open("fixtures/test/authoryear.pdf");

  it("splits a hanging-indent list and stops at the appendix", async () => {
    const refs = await bib.references();
    expect(refs?.style).toBe("hanging");
    expect(refs?.entries.map((e) => `${e.surname} ${e.year}`)).toEqual([
      "berlyne 1966",
      "hebb 1949",
      "kingma 2015",
      "schulman 2017",
      "tononi 2004",
      "tononi 2016",
    ]);
    expect(refs?.entries.at(-1)?.text).toMatch(/450–461\.$/);
  });

  it("finds parenthetical and narrative citations", async () => {
    const found = await allTextCitations(bib);
    expect(found).toEqual(["Hebb", "Tononi", "Tononi", "Berlyne", "Schulman", "Kingma"]);
  });
});
