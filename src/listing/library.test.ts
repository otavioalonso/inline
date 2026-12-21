import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";

// localStorage for the module's settings.
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
vi.mock("../backend", () => ({
  backend: {
    listing: async () => [paper("2612.00001"), paper("2612.00002"), paper("2612.00003")],
  },
}));

function paper(arxivId: string) {
  return { arxivId, title: arxivId, authors: ["A"], abstract: "", published: "2026-12-18", updated: "2026-12-18", primary: "astro-ph.CO", categories: ["astro-ph.CO"], comment: null, journal: null };
}

const lib = await import("./library");

describe("library merging (sync)", () => {
  beforeAll(async () => {
    await lib.refresh(true);
  });

  it("fetched papers carry no move, so any remote move wins over them", async () => {
    const before = await lib.get("2612.00001");
    expect(before?.folder).toBe("inbox");
    expect(before?.changed).toBe(0);
    await lib.merge([{ ...paper("2612.00001"), folder: "dismissed", changed: 1000 }]);
    expect((await lib.get("2612.00001"))?.folder).toBe("dismissed");
  });

  it("a later local move wins over an earlier remote one, and is pending upload", async () => {
    await lib.move("2612.00002", "saved");
    await lib.merge([{ ...paper("2612.00002"), folder: "dismissed", changed: 1000 }]);
    expect((await lib.get("2612.00002"))?.folder).toBe("saved");
    expect((await lib.pending()).map((e) => e.arxivId)).toContain("2612.00002");
  });

  it("uploaded entries are no longer pending, unless they moved again", async () => {
    const pending = await lib.pending();
    await lib.uploaded(pending);
    expect(await lib.pending()).toEqual([]);
  });

  it("adds papers it did not know, as moved", async () => {
    await lib.merge([{ ...paper("2612.09999"), folder: "saved", changed: Date.now() }]);
    expect((await lib.get("2612.09999"))?.folder).toBe("saved");
    expect(await lib.pending()).toEqual([]);
  });

  it("a fetch does not undo a remote dismissal", async () => {
    await lib.refresh(true);
    expect((await lib.get("2612.00001"))?.folder).toBe("dismissed");
  });
});
