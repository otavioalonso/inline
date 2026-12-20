// Entries below are taken from real papers, as the bibliography reader
// extracts them (line breaks joined, labels removed).
import { describe, expect, it } from "vitest";
import { authorInitials, findArxivId, findArxivUrl, findDoi, findYear, guessTitle, isValidNewId } from "./resolve";

describe("guessTitle", () => {
  const cases: [string, string][] = [
    // Initials first, period after authors (most LaTeX numeric styles)
    ["A. Author and B. Writer. Lattice methods for inline reading. arXiv:9912.00001, 2024.", "Lattice methods for inline reading"],
    [
      "D. P. Kingma and J. Ba. Adam: A method for stochastic optimization. In International Conference on Learning Representations, 2015.",
      "Adam: A method for stochastic optimization",
    ],
    [
      "A. Vaswani, N. Shazeer, N. Parmar, J. Uszkoreit, L. Jones, A. N. Gomez, Ł. Kaiser, and I. Polosukhin. Attention is all you need. In Advances in Neural Information Processing Systems, 2017.",
      "Attention is all you need",
    ],
    [
      "J. Maldacena. The large N limit of superconformal field theories and supergravity. Adv. Theor. Math. Phys., 2:231– 252, 1998. hep-th/9711200.",
      "The large N limit of superconformal field theories and supergravity",
    ],
    ["D. E. Knuth. The TEXbook. Addison-Wesley, 1984.", "The TEXbook"],
    // Full names (plainnat, ACL)
    ["Sepp Hochreiter and Jürgen Schmidhuber. Long short-term memory. Neural computation, 9(8):1735–1780, 1997.", "Long short-term memory"],
    [
      "Matthew Peters, Mark Neumann, Mohit Iyyer, Matt Gardner, Christopher Clark, Kenton Lee, and Luke Zettlemoyer. 2018a. Deep contextualized word representations. In NAACL.",
      "Deep contextualized word representations",
    ],
    [
      "Łukasz Kaiser and Samy Bengio. Can active memory replace attention? In Advances in Neural Information Processing Systems, (NIPS), 2016.",
      "Can active memory replace attention?",
    ],
    // Inverted names: "Surname, I." (ICML, APA)
    [
      "Hu, B., Zhao, C., Zhang, P., Zhou, Z., Yang, Y., Xu, Z., and Liu, B. Enabling intelligent interactions between an agent and an llm: A reinforcement learning approach, 2023.",
      "Enabling intelligent interactions between an agent and an llm: A reinforcement learning approach",
    ],
    ["Ecoffet, A., Huizinga, J., Lehman, J., Stanley, K. O., and Clune, J. First return, then explore. Nature, 590(7847):580–586, 2021.", "First return, then explore"],
    [
      "Berner, C., Brockman, G., Chan, B., Cheung, V., D˛ebiak, P., Dennison, C., Farhi, D., Fischer, Q., Hashme, S., Hesse, C., et al. Dota 2 with large scale deep reinforcement learning, 2019.",
      "Dota 2 with large scale deep reinforcement learning",
    ],
    ["Weng, L. Curriculum for reinforcement learning. lilianweng.github.io, Jan 2020.", "Curriculum for reinforcement learning"],
    [
      "Trott, A., Zheng, S., Xiong, C., and Socher, R. Keeping your distance: Solving sparse reward tasks using selfbalancing shaped rewards, 2019.",
      "Keeping your distance: Solving sparse reward tasks using selfbalancing shaped rewards",
    ],
    ["Hebb, D. (1949). The organization of behavior. A neurophysiological theory, NY.", "The organization of behavior"],
    ["Berlyne, D. E. (1960), Conflict, arousal, and curiosity, 350. New York: McGraw-Hill Book Company.", "Conflict, arousal, and curiosity"],
    [
      "Ozumi, M.; Albantakis, L.; Tononi, G. (2014) From the Phenomenology to the Mechanisms of Consciousness: Integrated Information Theory 3.0 // PLOS Computational Biology May, 10:5.",
      "From the Phenomenology to the Mechanisms of Consciousness: Integrated Information Theory 3.0",
    ],
    // Initials after the surname, "//" before the venue (GOST)
    [
      "Anokhin K.V. Cognitom: in search of a general theory of cognitive science // The Sixth International Conference on Cognitive Science, Kaliningrad, 2014, pp. 26-",
      "Cognitom: in search of a general theory of cognitive science",
    ],
    [
      'Vityaev E.E., Martynovich V.V. Formalization of "natural" classification and systematics through fixed points of predictions // SEMR. News. V. 12, IM SB RAS, 2015.',
      'Formalization of "natural" classification and systematics through fixed points of predictions',
    ],
    [
      "Tononi G. Information integration: its relevance to brain function and consciousness. Arch. Ital. Biol., 148: 299-322, 2010.",
      "Information integration: its relevance to brain function and consciousness",
    ],
    ["Smirnov E.S. The construction of a species from a taxonomic point of view. Zool. Journal. (1938). 17:3, pp. 387-418. (in Russian)", "The construction of a species from a taxonomic point of view"],
    // Initials first, comma after authors (IEEE and physics without quotes)
    [
      "D.M. Priest and M. Shrader, The klystrode-an unusual transmitting tube with potential for UHF-TV, Proc. IEEE, vol. 70, pp. 1318-1325, Nov. 1982.",
      "The klystrode-an unusual transmitting tube with potential for UHF-TV",
    ],
    [
      "H.P. Freund, R.L. Ives and W.D. Sessions, High- Efficiency Inductive Output Tubes Using a Third Harmonic Drive on the Grid, IEEE Trans. Plasma Sci. 48, 3827 (2020).",
      "High- Efficiency Inductive Output Tubes Using a Third Harmonic Drive on the Grid",
    ],
    // Quoted titles
    [
      'A. Gumaei, R. Sammouda, A. M. Al-Salman and A. Alsanad, "An effective palmprint recognition approach for visible and multispectral sensor images", Sensors, vol. 18, 2018.',
      "An effective palmprint recognition approach for visible and multispectral sensor images",
    ],
  ];
  it.each(cases)("%s", (entry, title) => expect(guessTitle(entry)).toBe(title));

  it("gives up on entries without a title", () => {
    expect(guessTitle("Meyer, P., Parker, E., & Simpson, J. 1956, Physical Review, 104, 768")).toBeNull();
  });
});

describe("findArxivId", () => {
  it.each([
    ["arXiv preprint arXiv:1706.03762, 2017.", "1706.03762"],
    ["arXiv:2106.09685v2 [cs.CL]", "2106.09685"],
    ["CoRR, abs/1412.6980, 2014.", "1412.6980"],
    ["https://arxiv.org/abs/9912.00002, 2025.", "9912.00002"],
    ["Adv. Theor. Math. Phys., 2:231–252, 1998. hep-th/9711200.", "hep-th/9711200"],
    ["math.AG/0501001", "math.AG/0501001"],
  ])("%s", (text, id) => expect(findArxivId(text)).toBe(id));

  it("ignores numbers that are not arXiv ids", () => {
    expect(findArxivId("Neural computation, 9(8):1735–1780, 1997. doi:10.1162/neco.1997.9.8.1735")).toBeNull();
    expect(findArxivId("Proceedings, pages 2015.12345")).toBeNull();
  });
});

describe("findArxivUrl, findDoi, findYear", () => {
  it("reads arXiv links", () => expect(findArxivUrl(["https://arxiv.org/pdf/2005.14165v4.pdf"])).toBe("2005.14165"));
  it("reads DOIs from text and links", () => {
    expect(findDoi("In CVPR, 2016. doi:10.1109/CVPR.2016.90.", [])).toBe("10.1109/CVPR.2016.90");
    expect(findDoi("", ["https://doi.org/10.1038/nature14539"])).toBe("10.1038/nature14539");
  });
  it("takes the last year", () => expect(findYear("Vol. 48, No. 1. (Mar., 1993), pp. 65-91.")).toBe(1993));
});

describe("bare arXiv ids", () => {
  it.each([
    ["I. D. McGreer, et al., Mon. Not. R. Astron. Soc. 447, 499 (2015), 1411.5375.", "1411.5375"],
    ["M. Ouchi et al., ApJ 723 (2010) 869 [1007.2961].", "1007.2961"],
    ["P. Gaikwad et al., JCAP 09, 057 (2025), 2503.04893.", "2503.04893"],
  ])("%s", (text, id) => expect(findArxivId(text)).toBe(id));

  it("rejects numbers that cannot be ids", () => {
    expect(isValidNewId("1311.12345")).toBe(false); // five digits before 2015
    expect(isValidNewId("1611.1234")).toBe(false); // four digits from 2015
    expect(isValidNewId("0612.1234")).toBe(false); // before April 2007
    expect(isValidNewId("2513.01234")).toBe(false); // month 13
    expect(isValidNewId("9901.00001", new Date("2026-12-20"))).toBe(false); // the future
    expect(findArxivId("Geochim. Cosmochim. Acta, 53, 197; pp. 1234.5678")).toBeNull();
  });
});

describe("authorInitials", () => {
  it.each([
    ["Riess, A. G., Yuan, W., et al. 2022, ApJL, 934, L7", ["R"]],
    ["Planck Collaboration, Aghanim, N., et al. 2020, A&A, 641, A6", ["P"]],
    ["N. Aghanim et al. (Planck), Astron. Astrophys. 641, A6 (2020)", ["A", "P"]],
    ["de Bernardis, P., et al., 2000, Nature, 404, 995", ["B", "D"]],
    ["Böhringer, H., et al. 2004, A&A, 425, 367", ["B"]],
  ])("%s", (text, initials) => expect(authorInitials(text)).toEqual(initials));
});
