import { describe, expect, it } from "vitest";
import { authorKey, rankForYou } from "./foryou";
import type { Entry } from "./library";

const entry = (arxivId: string, title: string, abstract: string, authors: string[] = ["A. Nobody"]): Entry => ({
  arxivId, title, abstract, authors, published: "2026-12-18", updated: "2026-12-18", primary: "astro-ph.CO", categories: [], comment: null, journal: null,
  folder: "inbox", added: 0, changed: 0,
});

const inbox = [
  entry("1", "Hubble tension from Cepheid calibrated supernovae", "We measure the Hubble constant with Cepheids and type Ia supernovae, finding tension with the CMB."),
  entry("2", "Galaxy rotation curves in dwarf galaxies", "We study rotation curves of dwarf galaxies and dark matter cores."),
  entry("3", "Primordial black holes from inflation", "Primordial black holes form from enhanced curvature perturbations during inflation.", ["Jane Doe"]),
  entry("4", "Gravitational waves from cosmic strings", "Cosmic string networks emit a stochastic gravitational wave background."),
];
const saved = [
  { title: "A 1% measurement of the Hubble constant with Cepheids", abstract: "Cepheids calibrate type Ia supernovae to measure the Hubble constant; the Hubble tension with the CMB persists.", authors: ["Adam Riess"] },
  { title: "Primordial black hole dark matter", abstract: "Primordial black holes as dark matter.", authors: ["J. Doe"] },
  { title: "Black holes formed in the early universe", abstract: "Curvature perturbations collapse into primordial black holes.", authors: ["Doe, Jane"] },
];

describe("rankForYou", () => {
  it("ranks papers like the saved ones first, unrelated ones last", () => {
    const ranked = rankForYou(inbox, saved, [], []);
    const ids = ranked.map((r) => r.entry.arxivId);
    expect(ids.slice(0, 2).sort()).toEqual(["1", "3"]);
    // (In a four-paper corpus every shared word is rare: on real listings
    // the threshold leaves such papers out; see MIN_SCORE.)
    expect(ids.indexOf("2")).toBeGreaterThan(1);
    expect(ranked.find((r) => r.entry.arxivId === "1")!.reasons.join(" ")).toContain("Like: A 1% measurement");
  });

  it("counts authors saved more than once", () => {
    const r = rankForYou(inbox, saved, [], []).find((x) => x.entry.arxivId === "3")!;
    expect(r.reasons.join(" ")).toContain("Author: Jane Doe");
  });

  it("raises papers citing saved ones", () => {
    const plain = rankForYou(inbox, saved, [], []);
    const boosted = rankForYou(inbox, saved, [], [], new Set(["4"]));
    expect(plain.map((r) => r.entry.arxivId)).not.toContain("4");
    expect(boosted.find((r) => r.entry.arxivId === "4")?.reasons).toContain("Cites your saved papers");
  });

  it("lowers papers like dismissed ones", () => {
    const base = rankForYou(inbox, saved, [], []).find((r) => r.entry.arxivId === "1")!.score;
    const dismissed = [{ title: "Hubble tension Cepheid supernovae", abstract: "Cepheids, supernovae, Hubble constant tension, CMB, measure, type Ia." }];
    const after = rankForYou(inbox, saved, [], dismissed).find((r) => r.entry.arxivId === "1")?.score ?? 0;
    expect(after).toBeLessThan(base);
  });

  it("is empty with nothing saved or read", () => {
    expect(rankForYou(inbox, [], [], [])).toEqual([]);
  });
});

describe("authorKey", () => {
  it.each([
    ["Adam G. Riess", "riess a"],
    ["Riess, Adam G.", "riess a"],
    ["A. G. Riess", "riess a"],
    ["Adam G. Riess et al.", "riess a"],
    ["Pietrzyński, G.", "pietrzynski g"],
  ])("%s", (name, key) => expect(authorKey(name)).toBe(key));
});
