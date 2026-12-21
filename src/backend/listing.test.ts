import { describe, expect, it } from "vitest";
import { parseAtom } from "./lookup";

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2412.01234v2</id>
    <updated>2024-12-03T10:00:00Z</updated>
    <published>2024-12-02T18:00:00Z</published>
    <title>DESI constraints on $w_0w_a$
      dark energy &amp; neutrinos</title>
    <summary>  We find $\\Sigma m_\\nu &lt; 0.07$ eV.
    </summary>
    <author><name>A. Author</name></author>
    <author><name>B. Écrivain</name></author>
    <arxiv:comment xmlns:arxiv="http://arxiv.org/schemas/atom">12 pages, 5 figures</arxiv:comment>
    <arxiv:primary_category xmlns:arxiv="http://arxiv.org/schemas/atom" term="astro-ph.CO" scheme="http://arxiv.org/schemas/atom"/>
    <category term="astro-ph.CO" scheme="http://arxiv.org/schemas/atom"/>
    <category term="hep-ph" scheme="http://arxiv.org/schemas/atom"/>
  </entry>
</feed>`;

describe("parseAtom", () => {
  it("reads a listing entry", () => {
    const [p] = parseAtom(XML);
    expect(p.arxivId).toBe("2412.01234");
    expect(p.title).toBe("DESI constraints on $w_0w_a$ dark energy & neutrinos");
    expect(p.abstract).toBe("We find $\\Sigma m_\\nu < 0.07$ eV.");
    expect(p.authors).toEqual(["A. Author", "B. Écrivain"]);
    expect(p.primary).toBe("astro-ph.CO");
    expect(p.categories).toEqual(["astro-ph.CO", "hep-ph"]);
    expect(p.comment).toBe("12 pages, 5 figures");
    expect(p.journal).toBeNull();
    expect(p.published.startsWith("2024-12-02")).toBe(true);
  });
});

import { stripTags } from "./lookup";
describe("stripTags", () => {
  it("keeps the text of MathML in titles", () => {
    expect(stripTags('Bulk viscous matter in <math altimg="x" display="inline"><mrow><mi>f</mi><mo>(</mo><mi>Q</mi><mo>,</mo><mi>T</mi><mo>)</mo></mrow></math> gravity')).toBe("Bulk viscous matter in f(Q,T) gravity");
  });
});
