import { describe, expect, it } from "vitest";
import { authorLine, cleanTex, metaLine } from "./paperCard";

describe("cleanTex", () => {
  it.each([
    ["Uncertainty from the HST: 1 km s$^{−1}$ Mpc$^{−1}$", "Uncertainty from the HST: 1 km s⁻¹ Mpc⁻¹"],
    ["$H_0 = 73.04 \\pm 1.04$", "H₀ = 73.04 ± 1.04"],
    ["a $5\\sigma$ tension with $\\Lambda$CDM", "a 5σ tension with ΛCDM"],
    ["$z\\lesssim 0.15$ and $M_\\odot$", "z≲ 0.15 and M⊙"],
    ["$\\sim 2$ per cent", "∼ 2 per cent"],
    ["$H_0=68 \\pm 5.5$ $\\kmsmpc$", "H₀=68 ± 5.5 km s⁻¹ Mpc⁻¹"],
    ["the \\textit{Planck} satellite", "the Planck satellite"],
    ["$\\Omega_{\\rm m}$", "Ωm"],
  ])("%s", (tex, text) => expect(cleanTex(tex)).toBe(text));
});

describe("author and meta lines", () => {
  const info = {
    arxivId: "2112.04510",
    title: "",
    authors: ["Riess, Adam G."],
    authorCount: 18,
    abstract: null,
    year: 2022,
    journal: "Astrophys.J.Lett. 934, L7",
    citations: 2341,
    inspireId: 1,
  };
  it("turns INSPIRE's names around", () => expect(authorLine(info)).toBe("Adam G. Riess et al."));
  it("joins what is known", () => expect(metaLine(info)).toBe("Adam G. Riess et al. · 2022 · Astrophys.J.Lett. 934, L7 · 2,341 citations"));
  it("keeps collaborations whole", () => expect(authorLine({ ...info, authors: ["Planck Collaboration"], authorCount: 200 })).toBe("Planck Collaboration"));
});
