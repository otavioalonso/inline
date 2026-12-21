import { describe, expect, it } from "vitest";
import { createLookup } from "./lookup";

/** A lookup whose INSPIRE answers one record; records the queries asked. */
function fake() {
  const asked: URL[] = [];
  const lookup = createLookup({
    fetch: async (url) => {
      asked.push(new URL(url));
      const metadata = {
        titles: [{ title: "Cosmic <i>tension</i>" }],
        authors: [{ full_name: "Riess, Adam G." }],
        arxiv_eprints: [{ value: "2112.04510", categories: ["astro-ph.CO"] }],
        abstracts: [{ value: "We measure H0." }],
        preprint_date: "2021-12-08",
      };
      return new Response(JSON.stringify({ hits: { total: 1, hits: [{ metadata }] } }));
    },
    probeRedirect: async () => ({ status: 404, location: null }),
    cache: { get: () => undefined, set: () => {} },
  });
  return { lookup, asked };
}

describe("search", () => {
  it("asks INSPIRE for an arXiv id, an author, or the words as typed", async () => {
    const { lookup, asked } = fake();
    await lookup.search("2112.04510v2");
    await lookup.search("arXiv:2112.04510");
    await lookup.search("author: Ratra");
    await lookup.search("hubble tension cepheids", 2);
    expect(asked.map((u) => u.searchParams.get("q"))).toEqual(["arxiv:2112.04510", "arxiv:2112.04510", "a Ratra", "hubble tension cepheids"]);
    expect(asked[3].searchParams.get("page")).toBe("3");
    expect(asked[3].searchParams.get("sort")).toBe("mostrelevant");
  });

  it("returns cards' records and the total", async () => {
    const { lookup } = fake();
    const { total, papers } = await lookup.search("a Riess");
    expect(total).toBe(1);
    expect(papers[0]).toMatchObject({ arxivId: "2112.04510", title: "Cosmic tension", authors: ["Adam G. Riess"] });
  });
});
