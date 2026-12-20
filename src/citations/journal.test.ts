// Entries from astro-ph.CO papers (December 2026) and classic cosmology papers.
import { describe, expect, it } from "vitest";
import { adsBibcode, findJournalRef } from "./journal";

describe("findJournalRef", () => {
  const cases: [string, string | null][] = [
    // AAS / A&A: "Authors Year, Journal, Volume, Page"
    ["Stanek, R., Evrard, A. E., Böhringer, H., Schuecker, P., & Nord, B. 2006, ApJ, 648, 956", "Astrophys.J. 648 956"],
    ["Pacaud, F., Pierre, M., Adami, C., et al. 2007, MNRAS, 382, 1289–1308", "Mon.Not.Roy.Astron.Soc. 382 1289"],
    ["Planck Collaboration, Aghanim, N., Akrami, Y., et al. 2020, A&A, 641, A6", "Astron.Astrophys. 641 A6"],
    ["Riess, A. G., Yuan, W., Macri, L. M., et al. 2022, ApJL, 934, L7, doi: 10.3847/2041-8213/ac5c5b", "Astrophys.J.Lett. 934 L7"],
    ["Steer, I. 2020, AJ, 160, 199", "Astron.J. 160 199"],
    ["Chen, G., & Ratra, B. 2011, PASP, 123, 1127", "Publ.Astron.Soc.Pac. 123 1127"],
    ["Miller, A.D., et al., 1999, ApJ, 524, L1", "Astrophys.J. 524 L1"],
    ["de Bernardis, P., et al., 2000, Nature, 404, 995", "Nature 404 995"],
    ["Aasi, J., et al. 2015, Class. Quant. Grav., 32, 074001", "Class.Quant.Grav. 32 074001"],
    ["Komatsu, E., et al. 2011, ApJS, 192, 18", "Astrophys.J.Suppl. 192 18"],
    // MNRAS: "Author I., Year, Journal, Volume, Page"
    ["Riess A. G., et al., 2022, ApJ, 934, L7", "Astrophys.J. 934 L7"],
    ["Eisenstein D. J., Hu W., 1998, ApJ, 496, 605", "Astrophys.J. 496 605"],
    // revtex: "Journal Volume, Page (Year)"
    ["R. H. Becker et al., Astron. J. 122, 2850 (2001), astro-ph/0108097.", "Astron.J. 122 2850 2001"],
    ["I. D. McGreer, A. Mesinger, and V. D’Odorico, Mon. Not. R. Astron. Soc. 447, 499 (2015), 1411.5375.", "Mon.Not.Roy.Astron.Soc. 447 499 2015"],
    ["J. Qin, P. Zhang, Z. Chen, et al., Phys. Rev. D 112, 103514 (2025), arXiv:2505.16420 [astro-ph.CO].", "Phys.Rev.D 112 103514 2025"],
    ["M. Bartelmann and P. Schneider, Phys. Rep. 340, 291 (2001), arXiv:astro-ph/9912508 [astro-ph].", "Phys.Rept. 340 291 2001"],
    ["P. Gaikwad, F. B. Davies, and M. G. Haehnelt, JCAP 09, 057 (2025), 2503.04893.", "JCAP 09 057 2025"],
    ["B. P. Abbott et al., Phys. Rev. Lett. 116, 061102 (2016).", "Phys.Rev.Lett. 116 061102 2016"],
    // JHEP/JCAP style: "Journal Volume (Year) Page"
    ["M. Ouchi, K. Shimasaku, et al., 207 Lyα Emitters at a Redshift Near 7, ApJ 723 (2010) 869 [1007.2961].", "Astrophys.J. 723 869 2010"],
    ["D. Blas, J. Lesgourgues and T. Tram, The Cosmic Linear Anisotropy Solving System (CLASS) II, JCAP 07 (2011) 034", "JCAP 07 034 2011"],
    // Plain styles
    ["N. Aghanim et al. Planck 2018 results. VI. Cosmological parameters. Astron. Astrophys., 641:A6, 2020.", "Astron.Astrophys. 641 A6"],
    ["Weinberg, S., Rev. Mod. Phys. 61, 1 (1989)", "Rev.Mod.Phys. 61 1 1989"],
    ["Abdalla E., et al., 2022, JHEAp, 34, 49; Nature Astronomy, 1, 0121", "JHEAp 34 49"],
    ["Bucciantini N., 2017, Nature Astronomy, 1, 0121", "Nature Astron. 1 0121"],
    // Year first (MDPI, ACS)
    ["45. Navarro, J.F.; Frenk, C.S.; White, S.D.M. ApJ 1997, 490, 493.", "Astrophys.J. 490 493 1997"],
    ["Gil-Marín, H.; Wagner, C.; Fragkoudi, F.; Jimenez, R.; Verde, L. JCAP 2012, 02, 047.", "JCAP 02 047 2012"],
    ["Bernardeau, F.; Colombi, S.; Gaztañaga, E.; Scoccimarro, R. Phys. Rep. 2002, 367, 1.", "Phys.Rept. 367 1 2002"],
    ["Gitti, M., Brighenti, F., & McNamara, B. R. 2012, Advances in Astronomy, 2012, 950641", "Adv.Astron. 2012 950641"],
    // JCAP by year and month
    ["X. Fang, E. Krause, T. Eifler, and N. MacCrann, Journal of Cosmology and Astroparticle Physics 2020 (05), 010.", "JCAP 05 010 2020"],
    // Names in lower case, or hyphenated across lines
    ["Neyrinck, M. C. 2008, Monthly notices of the royal astronomical society, 386, 2101", "Mon.Not.Roy.Astron.Soc. 386 2101"],
    ["Hamaus, N., Sutter, P., & Wandelt, B. D. 2014, Physical review letters, 112, 251302", "Phys.Rev.Lett. 112 251302"],
    ["Sefusatti, E., Crocce, M., Scoccimarro, R., & Couchman, H. M. P. 2016, MN- RAS, 460, 3624", "Mon.Not.Roy.Astron.Soc. 460 3624"],
    // More journals
    ["J. S. Schwinger, Phys. Rev. 82, 664 (1951).", "Phys.Rev. 82 664 1951"],
    ["Contarini, S., Verza, G., & Pisani, A. 2026, The Astronomy and Astrophysics Review, 34, 1", "Astron.Astrophys.Rev. 34 1"],
    ["Potter, D., Stadel, J., & Teyssier, R. 2017, CompAC, 4, 2", "Comput.Astrophys.Cosmol. 4 2"],
    ["J. Gaite, Phys. Usp. 56, 919 (2013).", "Phys.Usp. 56 919 2013"],
    // Nothing to look up
    ["Leavitt, H. S., & Pickering, E. C. 1912, Harvard College Observatory Circular, 173, 1", null],
    ["A. Mesinger and S.R. Furlanetto, Lyα emitters during the early stages of reionization 386 (2008) 199", null],
    ["Lewis, A. 2019, arXiv e-prints, arXiv:1910.13970", null],
  ];
  it.each(cases)("%s", (text, expected) => {
    const ref = findJournalRef(text);
    expect(ref && [ref.journal, ref.volume, ref.page, ref.year].filter(Boolean).join(" ")).toBe(expected);
  });
});

describe("adsBibcode", () => {
  const code = (text: string, year: number, initial: string) => adsBibcode(findJournalRef(text)!, year, initial);
  it.each([
    ["2020, A&A, 641, A6", 2020, "P", "2020A&A...641A...6P"],
    ["2022, ApJL, 934, L7", 2022, "R", "2022ApJ...934L...7R"],
    ["Phys. Rev. D 112, 103514 (2025)", 2025, "Q", "2025PhRvD.112j3514Q"],
    ["Phys. Rev. Lett. 116, 061102 (2016)", 2016, "A", "2016PhRvL.116f1102A"],
    ["JCAP 07 (2011) 034", 2011, "B", "2011JCAP...07..034B"],
    ["2008, MNRAS, 390, L64", 2008, "D", "2008MNRAS.390L..64D"],
    ["Class. Quant. Grav., 32, 074001", 2015, "L", "2015CQGra..32g4001L"],
    ["2006, ApJ, 648, 956", 2006, "S", "2006ApJ...648..956S"],
    ["2021, PASJ, 73, 817", 2021, "O", "2021PASJ...73..817O"],
    ["2000, Nature, 404, 995", 2000, "D", "2000Natur.404..995D"],
    // Pages past 9999 put their first digit in the qualifier (not checked against a real paper).
    ["2019, MNRAS, 486, 10021", 2019, "K", "2019MNRAS.48610021K"],
  ])("%s", (text, year, initial, bibcode) => expect(code(text, year, initial)).toBe(bibcode));
});
