// What a resolved paper is, before its PDF arrives: title, authors, year,
// journal, citations and abstract.
import type { PaperInfo } from "../backend";
import { div } from "./PageView";

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ",
  kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", varphi: "φ",
  chi: "χ", psi: "ψ", omega: "ω", Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Sigma: "Σ", Phi: "Φ", Psi: "Ψ",
  Omega: "Ω", sim: "∼", approx: "≈", simeq: "≃", pm: "±", mp: "∓", times: "×", cdot: "·", leq: "≤", le: "≤",
  geq: "≥", ge: "≥", lesssim: "≲", gtrsim: "≳", ll: "≪", gg: "≫", propto: "∝", infty: "∞", rightarrow: "→",
  to: "→", odot: "⊙", sun: "☉", prime: "′", ell: "ℓ", partial: "∂", nabla: "∇", circ: "°", deg: "°",
  // Macros astronomers define for units; common enough to know.
  kms: "km s⁻¹", kmsmpc: "km s⁻¹ Mpc⁻¹", kmsMpc: "km s⁻¹ Mpc⁻¹", Mpc: "Mpc", hMpc: "h⁻¹ Mpc", Msun: "M⊙", msun: "M⊙",
  Msol: "M⊙", Lsun: "L⊙", LCDM: "ΛCDM", lcdm: "ΛCDM", arcsec: "″", arcmin: "′",
  // Font switches without braces ("{\rm m}") show nothing themselves.
  rm: "", it: "", bf: "", sf: "", tt: "", cal: "", mathrm: "", mathit: "", mathbf: "", mathcal: "",
};
const SUPERSCRIPT: Record<string, string> = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻", "−": "⁻", "+": "⁺" };
const SUBSCRIPT: Record<string, string> = { "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉" };

/** Turns the LaTeX in titles and abstracts ("$H_0$", "\sigma", "km s$^{-1}$") into plain text. */
export function cleanTex(text: string): string {
  const script = (map: Record<string, string>) => (_: string, a?: string, b?: string) => {
    const s = (a ?? b ?? "").trim();
    return [...s].every((c) => c in map) ? [...s].map((c) => map[c]).join("") : s;
  };
  return text
    .replace(/\\(?:mathrm|rm|textrm|mathit|textit|emph|textbf|mathbf|mbox|text|it|bf)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\([A-Za-z]+)/g, (m, name: string) => SYMBOLS[name] ?? m.slice(1))
    .replace(/\^\{([^{}]*)\}|\^(\S)/g, script(SUPERSCRIPT))
    .replace(/_\{([^{}]*)\}|_(\S)/g, script(SUBSCRIPT))
    .replace(/[${}]/g, "")
    .replace(/\\,|~/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "Adam G. Riess et al." from INSPIRE's "Riess, Adam G." or arXiv's "Adam G. Riess". */
export function authorLine(info: PaperInfo): string {
  const first = info.authors[0];
  if (!first) return "";
  const name = /^([^,]+),\s*(.+)$/.exec(first);
  const shown = name ? `${name[2]} ${name[1]}` : first;
  return info.authorCount > 1 && !/Collaboration$/.test(shown) ? `${shown} et al.` : shown;
}

/** "Adam G. Riess et al. · 2022 · Astrophys.J.Lett. 934, L7 · 2,341 citations" */
export function metaLine(info: PaperInfo): string {
  const parts = [authorLine(info), info.year ? String(info.year) : "", info.journal ?? ""];
  if (info.citations !== null) parts.push(`${info.citations.toLocaleString("en")} citation${info.citations === 1 ? "" : "s"}`);
  return parts.filter(Boolean).join(" · ");
}

export function paperCard(info: PaperInfo): HTMLElement {
  const card = div("paper-card");
  const title = div("paper-title");
  title.textContent = cleanTex(info.title ?? `arXiv:${info.arxivId}`);
  const meta = div("paper-meta");
  meta.textContent = metaLine(info);
  if (info.citations !== null) meta.title = "Citations counted by INSPIRE-HEP";
  card.append(title, meta);
  if (info.abstract) {
    const abstract = div("paper-abstract");
    abstract.textContent = cleanTex(info.abstract);
    abstract.title = "Click to show all";
    abstract.addEventListener("click", () => abstract.classList.toggle("expanded"));
    card.append(abstract);
  }
  return card;
}
