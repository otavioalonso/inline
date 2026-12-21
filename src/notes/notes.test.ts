import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
const notes = await import("./notes");

const base = { page: 2, rects: [[72, 500, 300, 512]], text: "H0 = 73.04" };

describe("notes", () => {
  beforeEach(() => store.clear());

  it("adds, edits and deletes, and orders by page then height", () => {
    const a = notes.addAnnotation("2112.04510", base);
    notes.addAnnotation("2112.04510", { ...base, page: 1, rects: [[72, 300, 200, 312]] });
    notes.addAnnotation("2112.04510", { ...base, page: 2, rects: [[72, 700, 200, 712]] });
    expect(notes.notesFor("2112.04510").map((x) => [x.page, x.rects[0][1]])).toEqual([[1, 300], [2, 700], [2, 500]]);
    notes.updateAnnotation("2112.04510", a.id, { note: "the headline number" });
    expect(notes.noteCounts("2112.04510")).toEqual({ notes: 1, highlights: 2 });
    notes.deleteAnnotation("2112.04510", a.id);
    expect(notes.notesFor("2112.04510")).toHaveLength(2);
  });

  it("uploads changed papers, deletions included, then forgets them", () => {
    const a = notes.addAnnotation("1105.5206", base);
    notes.deleteAnnotation("1105.5206", a.id);
    const pending = notes.pendingNotes();
    expect(pending).toHaveLength(1);
    expect(pending[0].items[0].deleted).toBe(true);
    notes.notesUploaded(pending);
    expect(notes.pendingNotes()).toEqual([]);
  });

  it("merges highlight by highlight: the later change wins, new ones are added", () => {
    const a = notes.addAnnotation("1105.5206", base);
    const older = { ...a, note: "older", changed: a.changed - 1000 };
    const newer = { ...a, note: "newer", changed: a.changed + 1000 };
    const other = { ...base, id: "x", created: 1, changed: 1, note: "from the phone" };
    expect(notes.mergeNotes("1105.5206", [older, other])).toBe(1);
    expect(notes.notesFor("1105.5206").find((x) => x.id === a.id)?.note).toBeUndefined();
    notes.mergeNotes("1105.5206", [newer]);
    expect(notes.notesFor("1105.5206").map((x) => x.note).sort()).toEqual(["from the phone", "newer"]);
  });
});
