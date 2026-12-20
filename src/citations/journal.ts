// Reads a journal reference ("ApJ, 648, 956", "Phys. Rev. D 112, 103514
// (2025)", "JCAP 09 (2025) 057", "Astron. Astrophys., 641:A6") out of a
// bibliography entry. Astronomy styles (AAS, MNRAS, A&A) cite papers by
// journal, volume and page only, without a title, so this is how most
// astro-ph references are found. Journal names are given as INSPIRE-HEP
// spells them, for its "j" search.

export interface JournalRef {
  /** INSPIRE's journal name, e.g. "Astrophys.J.". */
  journal: string;
  /** NASA ADS's journal abbreviation, e.g. "ApJ". */
  bibstem: string;
  volume: string;
  /** First page or article id: "956", "A6", "L7", "103514". */
  page: string;
  /** Year printed next to the volume, when there is one. */
  year?: number;
}

/**
 * [INSPIRE name, ADS bibstem, ...ways references write it]; specific names
 * before general ones.
 */
const JOURNALS: [string, string, ...string[]][] = [
  ["Astrophys.J.Lett.", "ApJL", "ApJL", "ApJ Lett", "ApJ Letters", "Astrophys. J. Lett", "Astrophys. J. Letters", "Astrophysical Journal Letters"],
  ["Astrophys.J.Suppl.", "ApJS", "ApJS", "ApJ Suppl", "Astrophys. J. Suppl", "Astrophys. J. Supp", "Astrophysical Journal Supplement Series", "Astrophysical Journal Supplement"],
  ["Astrophys.J.", "ApJ", "ApJ", "Astrophys. J", "Astrophysical Journal", "Ap. J"],
  ["Mon.Not.Roy.Astron.Soc.", "MNRAS", "MNRAS", "Mon. Not. R. Astron. Soc", "Mon. Not. Roy. Astron. Soc", "Monthly Notices of the Royal Astronomical Society"],
  ["Astron.Astrophys.", "A&A", "A&A", "A & A", "Astron. Astrophys", "Astronomy & Astrophysics", "Astronomy and Astrophysics"],
  ["Astron.Comput.", "A&C", "A&C", "Astron. Comput", "Astronomy and Computing"],
  ["Astron.J.", "AJ", "AJ", "Astron. J", "Astronomical Journal"],
  ["Publ.Astron.Soc.Pac.", "PASP", "PASP", "Publ. Astron. Soc. Pac", "Publ. Astron. Soc. Pacific"],
  ["Publ.Astron.Soc.Jap.", "PASJ", "PASJ", "Publ. Astron. Soc. Jpn", "Publ. Astron. Soc. Japan", "Publ. Astron. Soc. Jap"],
  ["Publ.Astron.Soc.Austral.", "PASA", "PASA", "Publ. Astron. Soc. Aust", "Publ. Astron. Soc. Austral", "Publications of the Astronomical Society of Australia"],
  ["Ann.Rev.Astron.Astrophys.", "ARA&A", "ARA&A", "Annu. Rev. Astron. Astrophys", "Ann. Rev. Astron. Astrophys"],
  ["Nature Astron.", "NatAs", "NatAs", "Nature Astronomy", "Nat. Astron", "Nature Astron"],
  ["Nature Commun.", "NatCo", "Nature Commun", "Nat. Commun", "Nature Communications"],
  ["Nature", "Natur", "Nature"],
  ["Science", "Sci", "Science"],
  ["Phys.Rev.Lett.", "PhRvL", "PhRvL", "PRL", "Phys. Rev. Lett", "Physical Review Letters"],
  ["Phys.Rev.D", "PhRvD", "PhRvD", "PRD", "Phys. Rev. D", "Physical Review D"],
  ["Phys.Rev.X", "PhRvX", "PhRvX", "Phys. Rev. X"],
  ["Phys.Rev.Res.", "PhRvR", "PhRvR", "Phys. Rev. Research", "Phys. Rev. Res"],
  ["Phys.Rev.", "PhRv", "PhRv", "Phys. Rev", "Physical Review"],
  ["JCAP", "JCAP", "JCAP", "J. Cosmol. Astropart. Phys", "J. Cosmology Astropart. Phys", "Journal of Cosmology and Astroparticle Physics"],
  ["JHEAp", "JHEAp", "JHEAp", "J. High Energy Astrophys", "Journal of High Energy Astrophysics"],
  ["JHEP", "JHEP", "JHEP", "J. High Energy Phys"],
  ["Phys.Rept.", "PhR", "PhR", "Phys. Rep", "Phys. Rept", "Physics Reports"],
  ["Class.Quant.Grav.", "CQGra", "CQGra", "Class. Quantum Grav", "Class. Quant. Grav", "Classical and Quantum Gravity"],
  ["Rev.Mod.Phys.", "RvMP", "RvMP", "Rev. Mod. Phys", "Reviews of Modern Physics"],
  ["Phys.Dark Univ.", "PDU", "PDU", "Phys. Dark Univ", "Physics of the Dark Universe"],
  ["Open J.Astrophys.", "OJAp", "OJAp", "Open J. Astrophys", "Open Journal of Astrophysics"],
  ["Astropart.Phys.", "APh", "APh", "Astropart. Phys", "Astroparticle Physics"],
  ["Living Rev.Rel.", "LRR", "LRR", "Living Rev. Rel", "Living Rev. Relativ", "Living Reviews in Relativity"],
  ["New Astron.Rev.", "NewAR", "NewAR", "New Astron. Rev", "New Astronomy Reviews"],
  ["New Astron.", "NewA", "NewA", "New Astron", "New Astronomy"],
  ["Phys.Lett.B", "PhLB", "PhLB", "Phys. Lett. B", "Physics Letters B"],
  ["Nucl.Phys.B", "NuPhB", "NuPhB", "Nucl. Phys. B", "Nuclear Physics B"],
  ["Eur.Phys.J.C", "EPJC", "EPJC", "Eur. Phys. J. C", "European Physical Journal C"],
  ["Gen.Rel.Grav.", "GReGr", "GReGr", "Gen. Rel. Grav", "Gen. Relativ. Gravit"],
  ["Int.J.Mod.Phys.D", "IJMPD", "IJMPD", "Int. J. Mod. Phys. D"],
  ["Astrophys.Space Sci.", "Ap&SS", "Ap&SS", "Astrophys. Space Sci"],
  ["Space Sci.Rev.", "SSRv", "SSRv", "Space Sci. Rev", "Space Science Reviews"],
  ["Res.Notes AAS", "RNAAS", "RNAAS", "Res. Notes AAS", "Research Notes of the AAS"],
  ["Astron.Astrophys.Rev.", "A&ARv", "A&ARv", "Astron. Astrophys. Rev", "The Astronomy and Astrophysics Review", "Astronomy and Astrophysics Review"],
  ["Phys.Usp.", "PhyU", "Phys. Usp", "Physics Uspekhi", "Phys. Uspekhi"],
  ["Int.J.Theor.Phys.", "IJTP", "Int. J. Theor. Phys", "International Journal of Theoretical Physics"],
  ["Comput.Astrophys.Cosmol.", "ComAC", "CompAC", "ComAC", "Comput. Astrophys. Cosmol", "Computational Astrophysics and Cosmology"],
  ["J.Open Source Softw.", "JOSS", "JOSS", "J. Open Source Softw", "Journal of Open Source Software"],
  ["Universe", "Univ", "Universe"],
  ["J.Comput.Phys.", "JCoPh", "J. Comput. Phys", "Journal of Computational Physics"],
  ["Adv.Astron.", "AdAst", "Adv. Astron", "Advances in Astronomy"],
  ["Astron.Nachr.", "AN", "AN", "Astron. Nachr", "Astronomische Nachrichten"],
];

/** "Astrophys. J. Lett" → a pattern tolerant of missing dots and spaces. */
function formPattern(form: string) {
  const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return escaped.replace(/\\\.\s*/g, "\\.?\\s*").replace(/\s+/g, "\\s*").replace(/&/g, "\\s*&\\s*");
}

// Abbreviations ("AJ", "PRL") must match exactly; names written out may come
// in any case ("Monthly notices of the royal astronomical society").
const isAbbreviation = (form: string) => !/\s/.test(form) && form.length <= 6;
const journalPattern = (forms: string[], flags: string) =>
  forms.length ? new RegExp(`(?<![A-Za-z])(?:${forms.map(formPattern).join("|")})\\.?(?![A-Za-z])`, flags) : null;

const MATCHERS = JOURNALS.map(([inspire, bibstem, ...forms]) => ({
  inspire,
  bibstem,
  patterns: [journalPattern(forms.filter(isAbbreviation), "g"), journalPattern(forms.filter((f) => !isAbbreviation(f)), "gi")].filter(
    (p): p is RegExp => p !== null,
  ),
}));

// After the journal: volume, an optional "(year)", then page or article id,
// and perhaps "(year)" after it.
//   ", 648, 956"  " 122, 2850 (2001)"  " 723 (2010) 869"  ", 641:A6"  " 09, 057"
const VOLUME_PAGE =
  /^\s*[,.]?\s*(?:vol\.?\s*)?(\d{1,4})\s*(?:\((\d{4})\))?\s*[,:]?\s*(?:pp?\.\s*|id\.?\s*)?([A-Z]{0,2}\d{1,7})\b(?:[–-]\d+)?(?:\s*\((\d{4})\))?/;

// Year first (MDPI, ACS): "ApJ 2000, 539, 522" / "JCAP 2012, 02, 047".
const YEAR_VOLUME_PAGE = /^\s*[,.]?\s*((?:19|20)\d{2})\s*,\s*(\d{1,4})\s*,\s*([A-Z]{0,2}\d{1,7})\b/;
// JCAP and JHEP by year and month: "Journal of Cosmology … 2020 (05), 010".
const YEAR_MONTH_PAGE = /^\s*[,.]?\s*((?:19|20)\d{2})\s*\((\d{1,2})\)\s*,?\s*(\d{1,4})\b/;

function volumeAndPage(after: string): Omit<JournalRef, "journal" | "bibstem"> | null {
  const m = YEAR_MONTH_PAGE.exec(after) ?? YEAR_VOLUME_PAGE.exec(after);
  if (m) return { year: Number(m[1]), volume: m[2], page: m[3] };
  const v = VOLUME_PAGE.exec(after);
  if (!v) return null;
  return { volume: v[1], page: v[3], year: v[2] || v[4] ? Number(v[2] ?? v[4]) : undefined };
}

export function findJournalRef(input: string): JournalRef | null {
  // Rejoin words hyphenated across lines: "MN- RAS".
  const text = input.replace(/(\p{L})- (\p{L})/gu, "$1$2");
  let best: (JournalRef & { at: number }) | null = null;
  for (const { inspire, bibstem, patterns } of MATCHERS) {
    for (const pattern of patterns) {
      for (const m of text.matchAll(pattern)) {
        const found = volumeAndPage(text.slice(m.index! + m[0].length));
        if (!found) continue;
        // The earliest match in the text wins (a cited erratum comes later).
        if (!best || m.index! < best.at) best = { journal: inspire, bibstem, ...found, at: m.index! };
        break;
      }
    }
  }
  if (!best) return null;
  const { at: _, ...ref } = best;
  return ref;
}

// Journals numbering articles with six digits whose first two are the issue,
// which ADS bibcodes write as a letter: PRD 103514 → "j3514" (issue 10).
const ISSUE_LETTER = new Set(["PhRvD", "PhRvL", "PhRvX", "PhRvR", "CQGra"]);

/**
 * The ADS bibcode of a journal reference: year, journal, volume, page and the
 * first author's initial, in fixed-width fields ("2022ApJ...934L...7R").
 * Null when the page cannot be encoded.
 */
export function adsBibcode(ref: JournalRef, year: number, initial: string): string | null {
  let stem = ref.bibstem;
  let page = ref.page;
  let qualifier = ".";
  const lettered = /^([A-Z])(\d+)$/.exec(page);
  if (lettered) [, qualifier, page] = lettered; // A&A "A6", letters "L7"
  else if (stem === "ApJL") qualifier = "L";
  else if (/^\d{6}$/.test(page) && ISSUE_LETTER.has(stem)) {
    qualifier = String.fromCharCode(96 + Number(page.slice(0, 2)));
    page = page.slice(2);
  } else if (/^\d{5}$/.test(page)) [qualifier, page] = [page[0], page.slice(1)]; // pages past 9999
  if (stem === "ApJL") stem = "ApJ"; // ADS files ApJ Letters under ApJ, with an L
  if (page.length > 4 || ref.volume.length > 4 || !/^\p{Lu}$/u.test(initial)) return null;
  // "JCAP 2021, 020": the bibcode needs the month, which the reference omits.
  if ((stem === "JCAP" || stem === "JHEP") && ref.volume.length === 4) return null;
  return `${year}${stem.padEnd(5, ".")}${ref.volume.padStart(4, ".")}${qualifier}${page.padStart(4, ".")}${initial}`;
}
